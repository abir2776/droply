import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readdir } from 'node:fs/promises';
import sharp from 'sharp';
import JSZip from 'jszip';
import { createPrintQueue, selectedPages } from '../server/print-queue.mjs';

async function setup(t, options = {}) {
  const queue = await createPrintQueue({ origins: ['http://print.test'], ...options });
  const server = createServer(async (req, res) => { if (!(await queue.route(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await queue.close(); });
  const request = (route, secret, data, method, extraHeaders = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/print/${route}`, { method: method || (data ? 'POST' : 'GET'), headers: { ...extraHeaders, ...(secret ? { Authorization: `Bearer ${secret}` } : {}), ...(data && !(data instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, body: data ? data instanceof FormData ? data : JSON.stringify(data) : undefined });
  const shop = await (await request('shops', null, { name: 'Campus Print', bw: 2, colour: 10 })).json();
  const bytes = await sharp({ create: { width: 30, height: 50, channels: 3, background: '#aabbcc' } }).png().toBuffer();
  const upload = async (name = 'notes.png', content = bytes) => {
    const form = new FormData(); form.set('file', new File([content], name));
    const response = await request(`shops/${shop.code}/jobs`, null, form);
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const submit = (job, allowEdit = false, overrides = {}) => request(`jobs/${job.id}/submit`, job.token, { colour: 'bw', sides: 'double', range: 'all', copies: 2, allowEdit, ...overrides });
  return { queue, request, shop, bytes, upload, submit };
}

function pdfFixture(count = 2) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({length:count},(_,i)=>`${i*2+3} 0 R`).join(' ')}] /Count ${count} >>`];
  for (let i = 0; i < count; i++) objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> /Contents ${i*2+4} 0 R >>`, '<< /Length 0 >>\nstream\n\nendstream');
  let pdf = '%PDF-1.4\n', offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i+1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf); pdf += `xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10,'0')} 00000 n \n`;
  return Buffer.from(`${pdf}trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('original downloads require customer consent at the server, including direct URLs and revocation', async t => {
  const { request, shop, bytes, upload, submit, queue } = await setup(t);
  const job = await upload();
  assert.equal(job.allowEdit, false);
  assert.deepEqual(await (await request(`shops/${shop.code}/jobs`, shop.token)).json(), []);
  assert.equal((await request(`shops/${shop.code}/jobs`)).status, 403);
  assert.equal((await request(`jobs/${job.id}/original`, shop.token)).status, 403);
  assert.equal((await submit(job)).status, 200);
  assert.equal((await request(`jobs/${job.id}/original`, shop.token)).status, 403);
  assert.equal((await request(`jobs/${job.id}/permission`, shop.token, { allowEdit: true })).status, 403);
  assert.equal((await request(`jobs/${job.id}/permission`, job.token, { allowEdit: true })).status, 200);
  const response = await request(`jobs/${job.id}/original`, shop.token);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal((await request(`jobs/${job.id}/original`, job.token)).status, 403);
  assert.equal((await request(`jobs/${job.id}/permission`, job.token, { allowEdit: false })).status, 200);
  assert.equal((await request(`jobs/${job.id}/original`, shop.token)).status, 403);
  assert.equal((await request(`jobs/${job.id}/pages/1`)).status, 403);
  const preview = await request(`jobs/${job.id}/pages/1`, shop.token);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).width, 30);
  assert.equal((await request(`jobs/${job.id}/action`, job.token, { action: 'approve' })).status, 409);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'approve' })).status, 200);
  assert.equal((await request(`jobs/${job.id}/action`, job.token, { action: 'cancel' })).status, 409);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'complete' })).status, 200);
  assert.equal((await request(`jobs/${job.id}/pages/1`, shop.token)).status, 410);
  assert.deepEqual(await readdir(queue.root), []);
});

test('shop isolation, terminal cleanup, explicit consent defaults and forged settings', async t => {
  const { request, shop, upload, submit, queue } = await setup(t);
  const other = await (await request('shops', null, { name: 'Other', bw: 1, colour: 5 })).json();
  const job = await upload();
  assert.equal((await request(`jobs/${job.id}`, other.token)).status, 403);
  assert.equal((await request(`jobs/${job.id}`, 'é'.repeat(64))).status, 403);
  assert.equal((await submit(job, 'true')).status, 400);
  assert.equal((await submit(job, false, { copies: 21 })).status, 400);
  assert.equal((await submit(job, false, { range: '1-3' })).status, 400);
  const sent = await (await submit(job, true)).json();
  assert.equal(sent.total, 4);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'reject' })).status, 200);
  assert.equal((await request(`jobs/${job.id}/original`, shop.token)).status, 410);
  assert.equal((await submit(job)).status, 409);
  const cancelled = await upload(); await submit(cancelled);
  assert.equal((await request(`jobs/${cancelled.id}/action`, cancelled.token, { action: 'cancel' })).status, 200);
  assert.equal((await request(`jobs/${cancelled.id}/action`, shop.token, { action: 'approve' })).status, 409);
  assert.deepEqual(await readdir(queue.root), []);
});

test('real PDFs detect page counts, enforce ranges and render only authenticated page images', async t => {
  const { request, shop, upload, submit } = await setup(t);
  const job = await upload('two-pages.pdf', pdfFixture());
  assert.equal(job.pages, 2);
  const sent = await (await submit(job, false, { range: '2', colour: 'colour', copies: 3 })).json();
  assert.equal(sent.total, 30);
  const page = await request(`jobs/${job.id}/pages/2`, shop.token);
  assert.equal(page.status, 200);
  assert.equal((await sharp(Buffer.from(await page.arrayBuffer())).metadata()).height, 2480);
  assert.equal((await request(`jobs/${job.id}/pages/3`, shop.token)).status, 400);
  assert.equal((await request(`jobs/${job.id}/pages/1`, job.token)).status, 403);
});

test('Word documents are converted for printing while original downloads remain locked', async t => {
  const { request, shop, upload, submit } = await setup(t);
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Print my assignment</w:t></w:r></w:p></w:body></w:document>');
  const job = await upload('assignment.docx', await zip.generateAsync({ type: 'nodebuffer' }));
  assert.equal(job.pages, 1); await submit(job);
  assert.equal((await request(`jobs/${job.id}/pages/1`, shop.token)).status, 200);
  assert.equal((await request(`jobs/${job.id}/original`, shop.token)).status, 403);
});

test('expiry and closing a shop remove documents; metadata does not expose operator or customer keys', async t => {
  let now = Date.now();
  const { request, shop, upload, submit, queue } = await setup(t, { now: () => now });
  const job = await upload(); await submit(job, true);
  const publicShop = await (await request(`shops/${shop.code}`)).json();
  assert.equal(publicShop.token, undefined);
  const list = await (await request(`shops/${shop.code}/jobs`, shop.token)).json();
  assert.equal(list[0].token, undefined); assert.equal(list[0].original, undefined);
  now += 61 * 60_000; await queue.expire();
  assert.equal((await (await request(`jobs/${job.id}`, job.token)).json()).status, 'expired');
  assert.equal((await request(`jobs/${job.id}/original`, shop.token)).status, 410);
  assert.deepEqual(await readdir(queue.root), []);
  const next = await upload(); await submit(next);
  assert.equal((await request(`shops/${shop.code}`, shop.token, undefined, 'DELETE')).status, 200);
  assert.equal((await request(`jobs/${next.id}`, next.token)).status, 404);
  assert.deepEqual(await readdir(queue.root), []);
});

test('page ranges are bounded and malformed uploads or cross-origin mutations are rejected', async t => {
  assert.deepEqual(selectedPages('3,1-2,2', 5), [1,2,3]);
  for (const range of ['0', '5-1', '1-99999999999', 'x', '', '1,']) assert.throws(() => selectedPages(range, 5));
  const { request, shop } = await setup(t);
  for (const [name, bytes] of [['run.html', 'script'], ['fake.pdf', 'not pdf'], ['broken.jpg', 'bad data']]) {
    const form = new FormData(); form.set('file', new File([bytes], name));
    assert.equal((await request(`shops/${shop.code}/jobs`, null, form)).status, 400);
  }
  assert.equal((await request('shops', null, { name: 'Fake', bw: 2, colour: 10 }, 'POST', { Origin: 'https://evil.test' })).status, 403);
  const tooLarge = new FormData(); tooLarge.set('file', new File([Buffer.alloc(21 * 1024 * 1024)], 'large.pdf'));
  assert.equal((await request(`shops/${shop.code}/jobs`, null, tooLarge)).status, 413);
  const response = await request(`shops/${shop.code}`, 'stranger', undefined, 'DELETE');
  assert.equal(response.status, 403);
});
