const { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, session } = require('electron');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createBridge, port } = require('./bridge.cjs');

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
let server;
let configFile;
let settings;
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

async function currentPrinter() {
  const printer = (await printers()).find(item => item.name === settings.printer);
  return printer?.name || null;
}

async function updateSettings(changes) {
  const next = { ...settings, ...changes };
  const temporary = configFile + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
  await fs.rename(temporary, configFile);
  settings = next;
}

async function print(job, printer) {
  const ref = randomBytes(16).toString('hex');
  const output = new BrowserWindow({
    show: false,
    webPreferences: {
      ...secureWebPreferences,
      javascript: false,
      partition: 'scaprin-print-output',
      backgroundThrottling: false,
    },
  });
  closeExternalNavigation(output.webContents);
  documents.set(ref, job);
  try {
    await output.loadURL(`scaprin-output://${ref}/`);
    await new Promise((resolve, reject) => {
      output.webContents.print({
        silent: true,
        deviceName: printer,
        printBackground: true,
        color: job.colour === 'colour',
        duplexMode: job.sides === 'double' ? 'longEdge' : 'simplex',
        pageSize: job.paper,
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
    if (!output.isDestroyed()) output.destroy();
  }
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
    height: 520,
    autoHideMenuBar: true,
    webPreferences: { ...secureWebPreferences, preload: path.join(__dirname, 'preload.cjs') },
  });
  closeExternalNavigation(setupWindow.webContents);
  ipcMain.handle('setup:printers', async event => {
    fromSetupWindow(event);
    return { printers: (await printers()).map(({ name, displayName }) => ({ name, displayName })), selected: settings.printer };
  });
  ipcMain.handle('setup:printer', async (event, printer) => {
    fromSetupWindow(event);
    if (!(await printers()).some(item => item.name === printer)) throw new Error('Choose an installed physical printer.');
    await updateSettings({ printer });
  });
  ipcMain.handle('setup:copy', event => {
    fromSetupWindow(event);
    clipboard.writeText(settings.key);
  });

  server = createBridge({ getKey: () => settings.key, getPrinter: currentPrinter, print });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  await setupWindow.loadFile(path.join(__dirname, 'setup.html'));
}

app.on('before-quit', () => server?.close());
