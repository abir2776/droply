const { createServer } = require('node:http');
const { timingSafeEqual } = require('node:crypto');

const port = 43182;
const origin = 'https://scaprin.com';
const maxBytes = 160 * 1024 * 1024;
const paperSizes = ['A3', 'A4', 'Letter', 'Legal'];

function matchesKey(supplied, expected) {
  return typeof supplied === 'string' && /^[a-f0-9]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'));
}

function validateJob(job) {
  return job && typeof job.id === 'string' && /^[a-f0-9]{32}$/.test(job.id) &&
    typeof job.requestId === 'string' && /^[a-f0-9]{32}$/.test(job.requestId) &&
    typeof job.ticket === 'string' && /^[a-f0-9]{64}$/.test(job.ticket) &&
    paperSizes.includes(job.paper) && ['single', 'double'].includes(job.sides) &&
    ['bw', 'colour'].includes(job.colour) && typeof job.html === 'string' &&
    job.html.startsWith('<!doctype html>') && job.html.length > 15 &&
    (job.sheetCount === undefined || (Number.isInteger(job.sheetCount) && job.sheetCount >= 1 && job.sheetCount <= 219)) &&
    Array.isArray(job.images) && job.images.length <= 100 &&
    job.images.every(image => image && ['image/png', 'image/jpeg', 'image/webp'].includes(image.mime) &&
      typeof image.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data));
}

async function readJob(request, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      const error = new Error('These rendered pages are too large. Print a smaller page range.');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

function createBridge({ getKey, getPrinter, print, startStation, pair }) {
  let processing = false;
  return createServer(async (request, response) => {
    const send = (status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(data));
    };
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== origin ||
      !['/status', '/print', '/station', '/pair'].includes(request.url)) {
      request.resume();
      return send(403, { error: 'This connection is only available to Scaprin.' });
    }
    if (request.url === '/pair') {
      if (!pair || request.method !== 'POST' || request.headers['content-type'] !== 'application/json') {
        request.resume();
        return send(405, { error: 'This printer connection is unavailable.' });
      }
      if (processing) {
        request.resume();
        return send(409, { error: 'Another printer request is still running.' });
      }
      processing = true;
      try {
        const data = await readJob(request, 4096);
        if (!data || !/^[a-f0-9]{64}$/.test(data.ticket) || typeof data.name !== 'string' || data.name.length > 60) {
          return send(400, { error: 'Invalid printer connection.' });
        }
        await pair(data);
        send(200, { connected: true });
      } catch (error) {
        if (!response.destroyed) send(error.status || 502, { error: error.message });
      } finally {
        processing = false;
        request.resume();
      }
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'Content-Type, X-Scaprin-Key',
        'Access-Control-Allow-Private-Network': 'true',
      });
      response.end();
      return;
    }
    const key = request.headers['x-scaprin-key'];
    if (!matchesKey(key, getKey())) {
      request.resume();
      return send(401, { error: 'The connection key changed. Copy it from Scaprin Print and connect again.' });
    }
    if (request.method === 'GET' && request.url === '/status') {
      const printer = await getPrinter().catch(() => null);
      return send(200, { printer, version: 2 });
    }
    if (request.method !== 'POST' || request.headers['content-type'] !== 'application/json') {
      request.resume();
      return send(405, { error: 'This print request is unavailable.' });
    }
    const limit = request.url === '/station' ? 4096 : maxBytes;
    if (Number(request.headers['content-length']) > limit) {
      request.resume();
      return send(413, { error: 'These rendered pages are too large. Print a smaller page range.' });
    }
    if (processing) {
      request.resume();
      return send(409, { error: 'Scaprin Print is already sending a job. Check the Windows print queue before retrying.' });
    }
    processing = true;
    try {
      const job = await readJob(request, limit);
      if (!matchesKey(key, getKey())) return send(401, { error: 'Connect again using the current connection key.' });
      if (request.url === '/station') {
        if (!job || typeof job.key !== 'string' || !/^[a-f0-9]{64}$/.test(job.key) || !startStation) {
          return send(400, { error: 'Invalid automatic printing connection.' });
        }
        const printer = await startStation(job.key);
        return send(200, { printer });
      }
      if (!validateJob(job)) return send(400, { error: 'Invalid print request.' });
      const printer = await print(job);
      send(200, { printer });
    } catch (error) {
      if (!response.destroyed) send(error.status || 502, { error: error.message || 'Windows could not queue this document.' });
    } finally {
      processing = false;
      request.resume();
    }
  });
}

module.exports = { createBridge, validateJob, origin, port };
