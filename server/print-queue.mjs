import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);
const MAX_BYTES = 20 * 1024 * 1024;
const ACTIVE = new Set(['draft', 'pending', 'printing']);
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
  if (Number(req.headers['content-length']) > limit) { req.resume(); throw fail(413, 'Choose a file smaller than 20 MB.'); }
  const chunks = []; let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) { req.resume(); throw fail(413, 'Choose a file smaller than 20 MB.'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function json(req) {
  try { return JSON.parse((await body(req)).toString()); }
  catch (error) { if (error.status) throw error; throw fail(400, 'Invalid request.'); }
}

export async function createPrintQueue({ origins = [], dev = false, now = Date.now, storageRoot, trustProxy = false } = {}) {
  if (storageRoot) { await rm(storageRoot, { recursive: true, force: true }); await mkdir(storageRoot, { mode: 0o700 }); }
  const root = storageRoot || await mkdtemp(path.join(tmpdir(), 'droply-print-'));
  await chmod(root, 0o700);
  const shops = new Map(), jobs = new Map(), rates = new Map(), renders = new Map();
  let processing = 0, rendering = 0;
  const check = (req, secret) => { if (!equal(bearer(req), secret)) throw fail(403, 'You do not have permission to access this request.'); };
  const info = job => ({ id: job.id, code: job.code, shopCode: job.shopCode, name: job.name, pages: job.pages, size: job.size, status: job.status, settings: job.settings, allowEdit: job.allowEdit, total: job.total, created: job.created, expires: job.expires });
  const purge = async (job, status) => {
    job.status = status;
    job.expires = now() + 60 * 60_000;
    await rm(job.dir, { recursive: true, force: true });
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
  async function render(job, page) {
    if (job.image) return readFile(path.join(job.dir, 'page.png'));
    const output = path.join(job.dir, `page-${page}`);
    if (renders.has(output)) return renders.get(output);
    try { return await readFile(`${output}.png`); } catch { /* Render on demand. */ }
    if (renders.has(output)) return renders.get(output);
    if (rendering >= 2) throw fail(503, 'The printer is preparing other pages. Please retry.');
    rendering++;
    const pending = (async () => {
      await run('pdftoppm', ['-f', String(page), '-l', String(page), '-scale-to', '2480', '-singlefile', '-png', path.join(job.dir, 'document.pdf'), output], { timeout: 30_000, maxBuffer: 1024 * 1024 });
      return await readFile(`${output}.png`);
    })();
    renders.set(output, pending);
    try { return await pending; } finally { rendering--; renders.delete(output); }
  }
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
          send(res, 200, [...jobs.values()].filter(j => j.shopCode === shop.code && j.status !== 'draft').map(info)); return true;
        }
        if (parts[2] === 'jobs' && parts.length === 3 && req.method === 'POST') {
          limited(req, 'upload', 15);
          if (processing >= 2 || jobs.size >= 5000 || [...jobs.values()].filter(j => ACTIVE.has(j.status)).length >= 20) throw fail(503, 'The print service is busy. Please try again shortly.');
          processing++;
          let dir;
          try {
            const buffer = await body(req, MAX_BYTES + 65536);
            const form = await new Request('http://localhost', { method: 'POST', headers: { 'content-type': req.headers['content-type'] || '' }, body: buffer }).formData().catch(() => { throw fail(400, 'Choose a PDF, Word document or image.'); });
            const file = form.get('file');
            if (!(file instanceof File) || !file.size || file.size > MAX_BYTES) throw fail(400, 'Choose a non-empty file up to 20 MB.');
            const extension = path.extname(file.name).toLowerCase();
            if (!['.pdf', '.docx', '.png', '.jpg', '.jpeg', '.webp'].includes(extension)) throw fail(400, 'Supported files: PDF, Word (.docx), PNG, JPG and WebP.');
            dir = await mkdtemp(path.join(root, 'job-'));
            const original = path.join(dir, `original${extension}`);
            await writeFile(original, Buffer.from(await file.arrayBuffer()), { mode: 0o600 });
            let pages = 1;
            const image = ['.png', '.jpg', '.jpeg', '.webp'].includes(extension);
            if (image) await sharp(original, { limitInputPixels: 40_000_000 }).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).png().toFile(path.join(dir, 'page.png'));
            else {
              if (extension === '.docx') {
                await run('libreoffice', [`-env:UserInstallation=file://${dir}/lo-profile`, '--headless', '--convert-to', 'pdf', '--outdir', dir, original], { timeout: 45_000, maxBuffer: 1024 * 1024 });
                await writeFile(path.join(dir, 'document.pdf'), await readFile(path.join(dir, 'original.pdf')), { mode: 0o600 });
              } else await writeFile(path.join(dir, 'document.pdf'), await readFile(original), { mode: 0o600 });
              const result = await run('pdfinfo', [path.join(dir, 'document.pdf')], { timeout: 15_000, maxBuffer: 1024 * 1024 });
              pages = Number(result.stdout.match(/^Pages:\s+(\d+)/m)?.[1]);
              if (!pages || pages > 100) throw fail(400, 'Choose a document with 1 to 100 pages.');
            }
            if (!shops.has(shop.code) || shop.expires <= now()) throw fail(410, 'This shop has closed.');
            const id = randomBytes(16).toString('hex');
            const job = { id, code: `A-${++shop.sequence}`, shopCode: shop.code, token: token(), name: path.basename(file.name).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 160), pages, size: file.size, dir, original, image, status: 'draft', allowEdit: false, settings: { colour: 'bw', sides: 'single', range: 'all', copies: 1 }, total: 0, created: now(), expires: now() + 15 * 60_000 };
            jobs.set(id, job);
            send(res, 201, { ...info(job), token: job.token }); return true;
          } catch (error) {
            if (dir) await rm(dir, { recursive: true, force: true });
            if (error.status) throw error;
            throw fail(400, 'Could not read this file. Use an unlocked PDF, a valid DOCX or an image. Check that Poppler and LibreOffice are installed on the server.');
          } finally { processing--; }
        }
      }
      if (parts[0] === 'jobs' && parts[1]) {
        const job = jobs.get(parts[1]), shop = job && shops.get(job.shopCode);
        if (!job || !shop || shop.expires <= now()) throw fail(404, 'Print request is no longer available.');
        if (job.expires <= now() && ACTIVE.has(job.status)) await purge(job, 'expired');
        const owner = equal(bearer(req), shop.token), customer = equal(bearer(req), job.token);
        if (!owner && !customer) throw fail(403, 'You do not have permission to access this request.');
        if (parts.length === 2 && req.method === 'GET') { send(res, 200, info(job)); return true; }
        if (parts[2] === 'submit' && req.method === 'POST' && parts.length === 3) {
          if (!customer || job.status !== 'draft') throw fail(409, 'This request has already been sent or closed.');
          const data = await json(req);
          // Recheck after reading the body: cancellation may have happened in the meantime.
          if (job.status !== 'draft') throw fail(409, 'This request is closed.');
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
          else if (action === 'approve' && owner && job.status === 'pending') job.status = 'printing';
          else if (action === 'complete' && owner && job.status === 'printing') await purge(job, 'ready');
          else throw fail(409, 'This action is unavailable for the current request.');
          send(res, 200, info(job)); return true;
        }
        if (parts[2] === 'original' && req.method === 'GET' && parts.length === 3) {
          if (!owner || !job.allowEdit) throw fail(403, 'The customer has not allowed editing or downloading.');
          if (!['pending', 'printing'].includes(job.status)) throw fail(410, 'This file has been removed.');
          const bytes = await readFile(job.original);
          if (!job.allowEdit || !['pending', 'printing'].includes(job.status)) throw fail(410, 'Download permission was revoked or the request closed.');
          res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(job.name).replace(/'/g, '%27')}`);
          send(res, 200, bytes, 'application/octet-stream'); return true;
        }
        if (parts[2] === 'pages' && parts.length === 4 && req.method === 'GET') {
          if (!owner) throw fail(403, 'Only the shop operator can preview this request.');
          if (!['pending', 'printing'].includes(job.status)) throw fail(410, 'This file has been removed.');
          const page = Number(parts[3]);
          if (!Number.isInteger(page) || page < 1 || page > job.pages) throw fail(400, 'Page unavailable.');
          const bytes = await render(job, page);
          if (!['pending', 'printing'].includes(job.status)) { await rm(job.dir, { recursive: true, force: true }); throw fail(410, 'This file has been removed.'); }
          send(res, 200, bytes, 'image/png'); return true;
        }
      }
      throw fail(404, 'Not found.');
    } catch (error) {
      if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : 'Unable to process this request. Please retry.' });
      else res.end();
    }
    return true;
  }
  return { route, expire, root, close: async () => { clearInterval(timer); await rm(root, { recursive: true, force: true }); } };
}
