import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import bridge from '../printer-companion/bridge.cjs';

test('native bridge authenticates the Scaprin site, requires a printer and queues each dispatch once', async () => {
  const key = 'ab'.repeat(32);
  const queued = [];
  let printer = null;
  const server = bridge.createBridge({
    getKey: () => key,
    getPrinter: async () => printer,
    print: async (job, destination) => { queued.push({ job, destination }); },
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
    assert.deepEqual((await call('/status')).body, { printer: null });
    const job = {
      id: 'a'.repeat(32), paper: 'A4', sides: 'double', colour: 'colour',
      html: '<!doctype html><title>Scaprin print</title><img src="images/0">',
      images: [{ mime: 'image/png', data: 'aGVsbG8=' }],
    };
    assert.equal((await call('/print', { job })).status, 409);
    printer = 'Test physical printer';
    assert.equal((await call('/print', { job: { ...job, paper: 'invalid' } })).status, 400);
    assert.equal((await call('/print', { job })).status, 200);
    assert.equal((await call('/print', { job })).status, 200);
    assert.deepEqual(queued, [{ job, destination: printer }]);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
