import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import bridge from '../printer-companion/bridge.cjs';
import dispatcher from '../printer-companion/dispatch.cjs';

test('native bridge authenticates the Scaprin site, requires a printer and queues each dispatch once', async () => {
  const key = 'ab'.repeat(32);
  const queued = [];
  let printer = null;
  let finish;
  const printed = new Promise(resolve => { finish = resolve; });
  const reports = [];
  const dispatch = dispatcher.createDispatcher({
    getPrinter: async () => printer,
    spool: async (job, destination, document, monitoring) => {
      assert.equal(await monitoring, true);
      assert.equal(document, `Scaprin ${job.id}`);
      queued.push({ job, destination });
    },
    monitor: () => ({ started: Promise.resolve(true), finished: printed, close() {} }),
    sendStatus: async (_job, state) => { reports.push(state); },
  });
  const server = bridge.createBridge({
    getKey: () => key,
    getPrinter: async () => printer,
    print: dispatch,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  async function call(path, { origin = bridge.origin, token = key, job, method = job ? 'POST' : 'GET', host = `127.0.0.1:${bridge.port}` } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path,
        method,
        headers: { Host: host, Origin: origin, 'X-Scaprin-Key': token, ...(job ? { 'Content-Type': 'application/json' } : {}) },
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({
          status: res.statusCode,
          body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null,
          headers: res.headers,
        }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(job ? JSON.stringify(job) : undefined);
    });
  }

  try {
    assert.equal((await call('/status', { origin: 'https://example.org' })).status, 403);
    assert.equal((await call('/status', { host: 'example.org' })).status, 403);
    assert.equal((await call('/status', { token: 'cd'.repeat(32) })).status, 401);
    const preflight = await call('/print', { method: 'OPTIONS', token: '' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], bridge.origin);
    assert.deepEqual((await call('/status')).body, { printer: null, version: 2 });
    const job = {
      id: 'a'.repeat(32), requestId: 'b'.repeat(32), ticket: 'c'.repeat(64), paper: 'A4', sides: 'double', colour: 'colour',
      html: '<!doctype html><title>Scaprin print</title><img src="images/0">',
      images: [{ mime: 'image/png', data: 'aGVsbG8=' }],
    };
    assert.equal((await call('/print', { job })).status, 502);
    printer = 'Test physical printer';
    assert.equal((await call('/print', { job: { ...job, paper: 'invalid' } })).status, 400);
    const retry = { ...job, id: 'd'.repeat(32) };
    assert.equal((await call('/print', { job: retry })).status, 200);
    assert.equal((await call('/print', { job: retry })).status, 200);
    assert.deepEqual(queued, [{ job: retry, destination: printer }]);
    assert.deepEqual(reports, ['failed', 'queued']);
    finish('finished');
    await printed;
    assert.deepEqual(reports, ['failed', 'queued', 'finished']);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
