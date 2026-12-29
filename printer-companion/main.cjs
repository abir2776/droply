const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, Tray } = require('electron');
const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { createBridge, validateJob, origin, port } = require('./bridge.cjs');
const { createDispatcher } = require('./dispatch.cjs');

app.setName('Scaprin Print');
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (setupWindow) { setupWindow.restore(); setupWindow.show(); }
  });
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('Scaprin Print', error.message);
    app.quit();
  });
}

const secureWebPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  devTools: false,
};
protocol.registerSchemesAsPrivileged([{ scheme: 'scaprin-output', privileges: { standard: true, secure: true } }]);

let setupWindow;
let stationWindow;
let printWindow;
let closing = false;
let server;
let tray;
let configFile;
let settings;
let saving = Promise.resolve();
const documents = new Map();
// File destinations often show an OS save dialog even with silent printing enabled.
const virtualPrinter = /print to (?:pdf|file)|pdf|xps|fax|onenote|document writer/i;

function closeExternalNavigation(webContents) {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', event => event.preventDefault());
  webContents.on('will-attach-webview', event => event.preventDefault());
}

async function printers() {
  const list = await setupWindow.webContents.getPrintersAsync();
  return list.filter(printer => !virtualPrinter.test(`${printer.name} ${printer.displayName}`));
}

const paperSizes = ['A4', 'A3', 'Letter', 'Legal'];
const run = promisify(execFile);
const printerStateCommand = Buffer.from(`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.Encoding]::UTF8
  $printers = @(Get-CimInstance Win32_Printer | Where-Object {
    -not $_.WorkOffline -and $_.PrinterStatus -ne 7 -and $_.DetectedErrorState -ne 9
  } | ForEach-Object { $_.Name })
  ConvertTo-Json -InputObject $printers -Compress
`, 'utf16le').toString('base64');
let printerState;
let printerStateAt = 0;

function onlinePrinters() {
  if (Date.now() - printerStateAt > 3500) {
    printerStateAt = Date.now();
    printerState = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', printerStateCommand], {
      windowsHide: true, timeout: 5000,
    }).then(({ stdout }) => new Set(JSON.parse(stdout))).catch(() => new Set());
  }
  return printerState;
}

async function currentPrinter(paper) {
  const name = paper ? settings.printers[paper] : settings.printer || Object.values(settings.printers)[0];
  return (await onlinePrinters()).has(name) ? name : null;
}

async function availablePaperSizes() {
  const online = await onlinePrinters();
  return paperSizes.filter(paper => online.has(settings.printers[paper]));
}

function updateSettings(changes) {
  const task = saving.then(async () => {
    const next = { ...settings, ...changes };
    const temporary = configFile + '.tmp';
    await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
    await fs.rename(temporary, configFile);
    settings = next;
  });
  saving = task.catch(() => {});
  return task;
}

async function spool(job, printer, document, monitoring) {
  const ref = `page-${randomBytes(16).toString('hex')}`;
  if (!printWindow || printWindow.isDestroyed()) {
    printWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        ...secureWebPreferences,
        javascript: false,
        partition: 'scaprin-print-output',
        backgroundThrottling: false,
      },
    });
    closeExternalNavigation(printWindow.webContents);
  }
  const output = printWindow;
  documents.set(ref, { ...job, html: job.html.replace(/<title>.*?<\/title>/is, `<title>${document}</title>`) });
  try {
    await output.loadURL(`scaprin-output://${ref}/`);
    await Promise.race([monitoring, delay(2000)]);
    if (output.webContents.getTitle() !== document) throw new Error('Windows could not identify this print job.');
    await new Promise((resolve, reject) => {
      output.webContents.print({
        silent: true,
        deviceName: printer,
        printBackground: true,
        color: job.colour === 'colour',
        duplexMode: job.sides === 'double' ? 'longEdge' : 'simplex',
        pageSize: job.paper,
        ...(job.sheetCount ? { pageRanges: [{ from: 0, to: job.sheetCount - 1 }] } : {}),
        copies: 1,
        header: '',
        footer: '',
        margins: { marginType: 'none' },
      }, (success, reason) => {
        if (success) resolve();
        else reject(new Error(reason ? `Windows could not queue the print job. ${reason}` : 'Windows could not queue the print job.'));
      });
    });
  } finally {
    documents.delete(ref);
    if (!output.isDestroyed()) await output.loadURL('about:blank').catch(() => {});
  }
}

const dispatch = createDispatcher({ getPrinter: currentPrinter, spool });
const stationUrl = `${origin}/station`;

function fromStation(event) {
  if (!stationWindow || event.sender !== stationWindow.webContents ||
      event.senderFrame !== stationWindow.webContents.mainFrame || event.senderFrame.url !== stationUrl) {
    throw new Error('This action requires the automatic printing window.');
  }
}

async function openStation() {
  if (stationWindow && !stationWindow.isDestroyed()) stationWindow.destroy();
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      ...secureWebPreferences,
      partition: 'scaprin-station',
      backgroundThrottling: false,
      preload: path.join(__dirname, 'station-preload.cjs'),
    },
  });
  stationWindow = window;
  closeExternalNavigation(window.webContents);
  window.webContents.on('will-redirect', event => event.preventDefault());
  const retry = () => setTimeout(() => {
    if (stationWindow === window && !closing && settings.stationKey) void openStation().catch(() => {});
  }, 5000);
  window.webContents.on('render-process-gone', retry);
  try {
    await window.loadURL(stationUrl);
  } catch (error) {
    retry();
    throw error;
  }
}

async function pairStation({ ticket, name }) {
  if (!(await availablePaperSizes()).length) throw new Error('Assign an available physical printer to a paper size in Scaprin Print.');
  setupWindow.show();
  const answer = await dialog.showMessageBox(setupWindow, {
    type: 'question', title: 'Scaprin Print', message: 'Connect this computer to your shop?', detail: name,
    buttons: ['Connect', 'Cancel'], defaultId: 1, cancelId: 1,
  });
  if (answer.response !== 0) throw new Error('The Windows app did not approve the connection.');
  await redeemStation(ticket);
}

async function redeemStation(ticket) {
  const response = await fetch(`${origin}/api/print/station/pair`, {
    method: 'POST', headers: { Authorization: `Bearer ${ticket}` }, signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (!response.ok || !/^[a-f0-9]{64}$/.test(data.key)) throw new Error(data.error || 'Generate a new pairing code in Printer setup.');
  await updateSettings({ stationKey: data.key });
  void openStation().catch(() => {});
}

function fromSetupWindow(event) {
  if (!setupWindow || event.sender !== setupWindow.webContents || event.senderFrame !== setupWindow.webContents.mainFrame) {
    throw new Error('This action is available in the Scaprin Print setup window.');
  }
}

async function start() {
  configFile = path.join(app.getPath('userData'), 'printer-settings.json');
  const saved = await fs.readFile(configFile, 'utf8').then(JSON.parse).catch(() => ({}));
  settings = {
    key: typeof saved.key === 'string' && /^[a-f0-9]{64}$/.test(saved.key) ? saved.key : randomBytes(32).toString('hex'),
    printer: typeof saved.printer === 'string' ? saved.printer : '',
    printers: Object.fromEntries(paperSizes.filter(paper => typeof saved.printers?.[paper] === 'string').map(paper => [paper, saved.printers[paper]])),
    stationKey: typeof saved.stationKey === 'string' && /^[a-f0-9]{64}$/.test(saved.stationKey) ? saved.stationKey : '',
  };
  await fs.mkdir(path.dirname(configFile), { recursive: true });
  await updateSettings({});

  const outputSession = session.fromPartition('scaprin-print-output');
  outputSession.protocol.handle('scaprin-output', request => {
    const url = new URL(request.url);
    const document = documents.get(url.hostname);
    if (!document) return new Response(null, { status: 404 });
    const imagePath = url.pathname.match(/^\/images\/(\d{1,3})$/);
    if (imagePath) {
      const resource = document.images[Number(imagePath[1])];
      if (!resource) return new Response(null, { status: 404 });
      return new Response(Buffer.from(resource.data, 'base64'), {
        headers: { 'Content-Type': resource.mime, 'Cache-Control': 'no-store' },
      });
    }
    if (url.pathname !== '/') return new Response(null, { status: 404 });
    return new Response(document.html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; font-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        'Cache-Control': 'no-store',
      },
    });
  });
  outputSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  setupWindow = new BrowserWindow({
    width: 550,
    height: 720,
    minWidth: 380,
    minHeight: 480,
    show: !process.argv.includes('--background'),
    autoHideMenuBar: true,
    webPreferences: { ...secureWebPreferences, preload: path.join(__dirname, 'preload.cjs') },
  });
  closeExternalNavigation(setupWindow.webContents);
  setupWindow.on('close', event => {
    if (closing) return;
    event.preventDefault();
    setupWindow.hide();
  });
  tray = new Tray(path.join(__dirname, 'scaprin.png'));
  tray.setToolTip('Scaprin Print');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Scaprin Print', click: () => setupWindow.show() },
    { label: 'Quit Scaprin Print', click: () => app.quit() },
  ]));
  tray.on('double-click', () => setupWindow.show());
  ipcMain.handle('setup:printers', async event => {
    fromSetupWindow(event);
    return { printers: (await printers()).map(({ name, displayName }) => ({ name, displayName })), selected: settings.printers };
  });
  ipcMain.handle('setup:printer', async (event, assignments) => {
    fromSetupWindow(event);
    const installed = new Set((await printers()).map(printer => printer.name));
    const entries = Object.entries(assignments);
    if (entries.some(([size, name]) => !paperSizes.includes(size) || !installed.has(name))) throw new Error('Choose an installed physical printer.');
    await updateSettings({ printers: Object.fromEntries(entries) });
  });

  ipcMain.handle('setup:pair', async (event, value) => {
    fromSetupWindow(event);
    const ticket = typeof value === 'string' ? value.toLowerCase().replace(/[\s-]/g, '') : '';
    if (!/^[a-f0-9]{12}$/.test(ticket)) throw new Error('Enter the pairing code shown in Printer setup.');
    if (!(await availablePaperSizes()).length) throw new Error('Save an available printer assignment before connecting.');
    await redeemStation(ticket);
  });

  ipcMain.handle('station:key', event => {
    fromStation(event);
    return settings.stationKey;
  });
  ipcMain.handle('station:papers', async event => {
    fromStation(event);
    return availablePaperSizes();
  });
  ipcMain.handle('station:print', async (event, job) => {
    fromStation(event);
    if (!validateJob(job) || !job.sheetCount) throw new Error('Invalid print request.');
    return dispatch(job);
  });
  ipcMain.handle('station:save', async (event, name, bytes) => {
    fromStation(event);
    if (typeof name !== 'string' || !name || name.length > 160 || !(bytes instanceof ArrayBuffer) || bytes.byteLength > 20 * 1024 * 1024) {
      throw new Error('Invalid print file.');
    }
    const suggested = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: path.join(app.getPath('downloads'), suggested) });
    if (!canceled && filePath) await fs.writeFile(filePath, Buffer.from(bytes));
  });

  server = createBridge({ getKey: () => settings.key, getPrinter: currentPrinter, print: dispatch, pair: pairStation });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  await setupWindow.loadFile(path.join(__dirname, 'setup.html'));
  if (settings.stationKey) void openStation().catch(() => {});
}

app.on('before-quit', () => { closing = true; server?.close(); });
