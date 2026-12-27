const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { join } = require('node:path');
const { origin } = require('./bridge.cjs');

const monitorScript = Buffer.from(readFileSync(join(__dirname, 'spooler.ps1'), 'utf8'), 'utf16le').toString('base64');

function monitorWindows(printer, document) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', monitorScript], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, SCAPRIN_MONITOR_PRINTER: printer, SCAPRIN_MONITOR_DOCUMENT: document },
  });
  const lines = createInterface({ input: child.stdout });
  let ready = false;
  let signalReady, signalResult;
  const started = new Promise(resolve => { signalReady = resolve; });
  const finished = new Promise(resolve => { signalResult = resolve; });
  const startupTimeout = setTimeout(() => child.kill(), 10000);
  const stop = () => {
    clearTimeout(startupTimeout);
    signalReady(ready);
    signalResult('unconfirmed');
  };
  lines.on('line', value => {
    switch (value.trim()) {
      case 'ready':
        ready = true;
        clearTimeout(startupTimeout);
        signalReady(true);
        break;
      case 'finished':
        signalResult('finished');
        break;
      case 'unconfirmed':
        signalResult('unconfirmed');
        break;
    }
  });
  child.on('error', stop);
  child.on('close', stop);
  return { started, finished, close: () => child.kill() };
}

async function report(job, state, fetcher = fetch) {
  for (let attempt = 0; attempt < 7; attempt++) {
    try {
      const response = await fetcher(`${origin}/api/print/jobs/${job.requestId}/dispatch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${job.ticket}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok || [400, 403, 404].includes(response.status)) return;
    } catch { /* Retry status delivery without sending the document to Windows again. */ }
    await delay(Math.min(30000, 500 * 2 ** attempt));
  }
}

function createDispatcher({ getPrinter, spool, monitor = monitorWindows, sendStatus = report }) {
  let pending = Promise.resolve();
  const submitted = new Map();
  return function dispatch(job) {
    const previous = submitted.get(job.id);
    if (previous) return previous;
    const send = pending.then(async () => {
      const printer = await getPrinter();
      if (!printer) {
        void sendStatus(job, 'failed');
        throw new Error('Choose an available physical printer in Scaprin Print.');
      }
      const document = `Scaprin ${job.id}`;
      const watcher = monitor(printer, document);
      try {
        // The watcher starts while Chromium prepares the document.
        await spool(job, printer, document, watcher.started);
      } catch (error) {
        watcher.close();
        void sendStatus(job, 'failed');
        throw error;
      }
      void sendStatus(job, 'queued');
      void watcher.finished.then(state => sendStatus(job, state));
      return printer;
    });
    pending = send.catch(() => {});
    if (submitted.size >= 500) submitted.delete(submitted.keys().next().value);
    submitted.set(job.id, send);
    return send;
  };
}

module.exports = { createDispatcher, report };
