import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { isPdfName, MAX_PRINT_BYTES } from '../lib/print-limits.mjs';
const ACTIVE = new Set(['draft', 'pending', 'printing']);
const validPageCount = pages => Number.isInteger(pages) && pages >= 1 && pages <= 100;
const token = () => randomBytes(32).toString('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const bearer = req => String(req.headers.authorization || '').replace(/^Bearer /, '');

export function selectedPages(value, count) {
  if (value === 'all') return Array.from({ length: count }, (_, i) => i + 1);
  if (typeof value !== 'string' || !value.length || value.length > 500) throw fail(400, 'Enter a page range, for example 1-3, 5.');
  const pages = new Set();
  for (const part of value.split(',')) {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) throw fail(400, 'Enter a valid page range, for example 1-3, 5.');
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    if (first < 1 || last < first || last > count) throw fail(400, `Pages must be between 1 and ${count}.`);
    for (let n = first; n <= last; n++) pages.add(n);
  }
  return [...pages].sort((a, b) => a - b);
}

async function body(req, limit = 4096) {
  if (Number(req.headers['content-length']) > limit) { req.resume(); throw fail(413, 'Request metadata is too large.'); }
  const chunks = []; let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) { req.resume(); throw fail(413, 'Request metadata is too large.'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function json(req) {
  try { return JSON.parse((await body(req)).toString()); }
  catch (error) { if (error.status) throw error; throw fail(400, 'Invalid request.'); }
}

export async function createPrintQueue({ origins = [], dev = false, now = Date.now, trustProxy = false } = {}) {
  // Metadata only. Document bytes are never accepted or written by this service.
  const shops = new Map(), jobs = new Map(), rates = new Map();
  const check = (req, secret) => { if (!equal(bearer(req), secret)) throw fail(403, 'You do not have permission to access this request.'); };
  const info = job => ({ id: job.id, code: job.code, shopCode: job.shopCode, name: job.name, pages: job.pages, size: job.size, received: job.received, fileError: job.fileError, status: job.status, settings: job.settings, allowEdit: job.allowEdit, total: job.total, created: job.created, expires: job.expires });
  const purge = async (job, status) => {
    job.status = status;
    job.expires = now() + 60 * 60_000;
  };
  const expire = async () => {
    for (const [id, job] of jobs) if (job.expires <= now()) {
      if (ACTIVE.has(job.status)) await purge(job, 'expired');
      else jobs.delete(id);
    }
    for (const [code, shop] of shops) if (shop.expires <= now()) {
      for (const job of jobs.values()) if (job.shopCode === code && ACTIVE.has(job.status)) await purge(job, 'expired');
      shops.delete(code);
    }
    for (const [key, bucket] of rates) if (bucket.until <= now()) rates.delete(key);
  };
  const timer = setInterval(() => { void expire(); }, 30_000); timer.unref();
  const limited = (req, kind, max) => {
    const ip = trustProxy ? String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim() : req.socket.remoteAddress;
    const key = `${ip}:${kind}`;
    let bucket = rates.get(key);
    if (!bucket || bucket.until <= now()) { if (rates.size > 10000) throw fail(503, 'The service is busy.'); bucket = { count: 0, until: now() + 60_000 }; rates.set(key, bucket); }
    if (++bucket.count > max) throw fail(429, 'Too many requests. Try again in a minute.');
  };
  const send = (res, status, data, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
    res.end(type === 'application/json' ? JSON.stringify(data) : data);
  };
  const authenticate = (id, secret) => {
    const job = jobs.get(id), shop = job && shops.get(job.shopCode);
    if (!job || !shop || shop.expires <= now() || job.expires <= now() || !ACTIVE.has(job.status)) throw fail(410, 'Print request closed or expired.');
    if (equal(secret, shop.token)) return { role: 'shop', job: info(job) };
    if (equal(secret, job.token)) return { role: 'customer', job: info(job) };
    throw fail(403, 'You do not have permission to connect to this request.');
  };
  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/print/')) return false;
    try {
      const origin = req.headers.origin;
      if (origin && !(origins.includes(origin) || (dev && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)))) throw fail(403, 'Open this shop on the same website.');
      const parts = url.pathname.slice('/api/print/'.length).split('/');
      if (parts[0] === 'shops' && parts.length === 1 && req.method === 'POST') {
        limited(req, 'create', 10);
        if (shops.size >= 100 || jobs.size >= 5000) throw fail(503, 'Too many open requests. Try again later.');
        const data = await json(req);
        const name = String(data.name || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 60);
        if (!name) throw fail(400, 'Enter your shop name.');
        const bw = Number(data.bw), colour = Number(data.colour);
        if (![bw, colour].every(n => Number.isFinite(n) && n >= 0 && n <= 1000)) throw fail(400, 'Enter valid prices per printed page.');
        let code; do { code = randomBytes(5).toString('hex').toUpperCase(); } while (shops.has(code));
        const shop = { code, name, bw, colour, token: token(), expires: now() + 8 * 60 * 60_000, sequence: randomInt(10, 50) };
        shops.set(code, shop);
        send(res, 201, shop); return true;
      }
      if (parts[0] === 'shops' && parts[1]) {
        const shop = shops.get(parts[1]);
        if (!shop || shop.expires <= now()) throw fail(404, 'Shop code expired or unavailable. Ask the shop for a new QR code.');
        if (parts.length === 2 && req.method === 'GET') { send(res, 200, { code: shop.code, name: shop.name, bw: shop.bw, colour: shop.colour, expires: shop.expires }); return true; }
        if (parts.length === 2 && req.method === 'DELETE') {
          check(req, shop.token); shop.expires = 0; await expire(); send(res, 200, { ok: true }); return true;
        }
        if (parts[2] === 'jobs' && parts.length === 3 && req.method === 'GET') {
          check(req, shop.token);
          send(res, 200, [...jobs.values()].filter(j => j.shopCode === shop.code).map(info)); return true;
        }
        if (parts[2] === 'jobs' && parts.length === 3 && req.method === 'POST') {
          limited(req, 'upload', 15);
          if (!String(req.headers['content-type']).startsWith('application/json')) { req.resume(); throw fail(415, 'Document uploads are disabled. Files transfer between devices.'); }
          const data = await json(req);
          if (shop.expires <= now()) throw fail(404, 'Shop code expired or unavailable. Ask the shop for a new QR code.');
          const name = typeof data.name === 'string' ? data.name.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 160) : '';
          if (!name || !/\.(pdf|docx|png|jpe?g|webp)$/i.test(name)) throw fail(400, 'Choose a PDF, Word document or image.');
          if (!Number.isSafeInteger(data.size) || data.size < 1 || data.size > MAX_PRINT_BYTES) throw fail(413, 'File is too large. Maximum file size is 20 MB.');
          const { pages } = data;
          if (!(pages === null && isPdfName(name)) && !validPageCount(pages)) throw fail(400, 'Choose a document with 1 to 100 pages.');
          const { requestKey } = data;
          if (requestKey !== undefined) {
            if (typeof requestKey !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(requestKey)) throw fail(400, 'Invalid print request.');
            const prior = [...jobs.values()].find(job => job.shopCode === shop.code && job.requestKey === requestKey);
            if (prior) {
              if (prior.status !== 'draft' || prior.expires <= now() || prior.name !== name || prior.size !== data.size || (pages !== null && prior.pages !== pages)) throw fail(409, 'This request can no longer be opened. Try again.');
              send(res, 200, { ...info(prior), token: prior.token }); return true;
            }
          }
          if (jobs.size >= 5000 || [...jobs.values()].filter(j => ACTIVE.has(j.status)).length >= 20) throw fail(503, 'The print service is busy. Please try again shortly.');
          const id = randomBytes(16).toString('hex');
          const job = { id, code: `A-${++shop.sequence}`, shopCode: shop.code, token: token(), requestKey, name, pages: data.pages, size: data.size, received: false, status: 'draft', allowEdit: false, settings: { colour: 'bw', sides: 'single', range: 'all', copies: 1 }, total: 0, created: now(), expires: now() + 15 * 60_000 };
          jobs.set(id, job);
          send(res, 201, { ...info(job), token: job.token }); return true;
        }
      }
      if (parts[0] === 'jobs' && parts[1]) {
        const job = jobs.get(parts[1]), shop = job && shops.get(job.shopCode);
        if (!job || !shop || shop.expires <= now()) throw fail(404, 'Print request is no longer available.');
        if (job.expires <= now() && ACTIVE.has(job.status)) await purge(job, 'expired');
        const owner = equal(bearer(req), shop.token), customer = equal(bearer(req), job.token);
        if (!owner && !customer) throw fail(403, 'You do not have permission to access this request.');
        if (parts.length === 2 && req.method === 'GET') { send(res, 200, info(job)); return true; }
        if (parts[2] === 'received' && req.method === 'POST' && parts.length === 3) {
          if (!owner || !ACTIVE.has(job.status)) throw fail(409, 'Only the shop can confirm receipt of an active file.');
          const data = await json(req);
          if (!ACTIVE.has(job.status)) throw fail(409, 'This request is closed.');
          if (typeof data.received !== 'boolean') throw fail(400, 'Invalid receipt.');
          if (data.received) {
            const pages = data.pages === undefined ? job.pages : data.pages;
            if (!validPageCount(pages)) throw fail(400, 'Choose a document with 1 to 100 pages.');
            if (job.pages !== null && job.pages !== pages) throw fail(409, 'The page count does not match this print request.');
            job.pages = pages;
          } else if (data.error !== undefined && (typeof data.error !== 'string' || data.error.length > 200)) {
            throw fail(400, 'Invalid document error.');
          }
          job.fileError = data.received ? undefined : data.error;
          job.received = data.received; send(res, 200, info(job)); return true;
        }
        if (parts[2] === 'submit' && req.method === 'POST' && parts.length === 3) {
          if (!customer || job.status !== 'draft') throw fail(409, 'This request has already been sent or closed.');
          if (!job.received) throw fail(409, 'Keep both devices open until the file reaches the shop.');
          const data = await json(req);
          // Recheck after reading the body: cancellation or receipt recovery may have happened.
          if (job.status !== 'draft' || !job.received) throw fail(409, 'This request is closed.');
          if (!['bw', 'colour'].includes(data.colour) || !['single', 'double'].includes(data.sides) || !Number.isInteger(data.copies) || data.copies < 1 || data.copies > 20 || typeof data.allowEdit !== 'boolean') throw fail(400, 'Check the print settings. Copies must be between 1 and 20.');
          const pages = selectedPages(data.range, job.pages);
          if (pages.length * data.copies > 200) throw fail(400, 'Use at most 200 printed pages including copies.');
          job.settings = { colour: data.colour, sides: data.sides, copies: data.copies, range: data.range };
          job.total = Math.round(pages.length * data.copies * shop[data.colour] * 100) / 100;
          job.allowEdit = data.allowEdit; job.status = 'pending'; job.expires = now() + 60 * 60_000;
          send(res, 200, info(job)); return true;
        }
        if (parts[2] === 'permission' && req.method === 'POST' && parts.length === 3) {
          if (!customer) throw fail(403, 'Only the customer can change download permission.');
          const data = await json(req);
          if (!ACTIVE.has(job.status) || typeof data.allowEdit !== 'boolean') throw fail(409, 'This request is closed.');
          job.allowEdit = data.allowEdit; send(res, 200, info(job)); return true;
        }
        if (parts[2] === 'action' && req.method === 'POST' && parts.length === 3) {
          const { action } = await json(req);
          if (action === 'cancel' && customer && ['draft', 'pending'].includes(job.status)) await purge(job, 'cancelled');
          else if (action === 'reject' && owner && job.status === 'pending') await purge(job, 'rejected');
          else if (action === 'approve' && owner && job.received && job.status === 'pending') job.status = 'printing';
          else if (action === 'complete' && owner && job.status === 'printing') await purge(job, 'ready');
          else throw fail(409, 'This action is unavailable for the current request.');
          send(res, 200, info(job)); return true;
        }
        if (['original', 'pages'].includes(parts[2])) throw fail(410, 'Files are available only in the shop browser. The server stores no documents.');
      }
      throw fail(404, 'Not found.');
    } catch (error) {
      if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : 'Unable to process this request. Please retry.' });
      else res.end();
    }
    return true;
  }
  return { route, expire, authenticate, close: async () => { clearInterval(timer); shops.clear(); jobs.clear(); rates.clear(); } };
}
