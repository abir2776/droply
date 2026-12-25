import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrintQueue, selectedPages } from '../server/print-queue.mjs';
import { MAX_PRINT_BYTES, printFileError } from '../lib/print-limits.mjs';

async function setup(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'droply-no-storage-test-'));
  const queue = await createPrintQueue({ origins: ['http://print.test'], storageRoot: root, ...options });
  const server = createServer(async (req, res) => { if (!(await queue.route(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await queue.close(); await rm(root, { recursive: true, force: true }); });
  const request = (route, secret, data, method, extraHeaders = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/print/${route}`, { method: method || (data ? 'POST' : 'GET'), headers: { ...extraHeaders, ...(secret ? { Authorization: `Bearer ${secret}` } : {}), ...(data && !(data instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) }, body: data ? data instanceof FormData ? data : JSON.stringify(data) : undefined });
  const shop = await (await request('shops', null, { name: 'Campus Print', bw: 2, colour: 10 })).json();
  const create = async (overrides = {}) => {
    const response = await request(`shops/${shop.code}/jobs`, null, { name: 'notes.pdf', size: 200, pages: 2, ...overrides });
    assert.equal(response.status, 201, await response.clone().text());
    return response.json();
  };
  const received = (job, value = true) => request(`jobs/${job.id}/received`, shop.token, { received: value });
  const submit = (job, allowEdit = false, overrides = {}) => request(`jobs/${job.id}/submit`, job.token, { colour: 'bw', sides: 'double', range: 'all', copies: 2, allowEdit, ...overrides });
  return { queue, request, shop, create, received, submit, root };
}

test('metadata queue accepts no document uploads, serves no files, and writes no storage', async t => {
  const { request, shop, create, received, submit, root } = await setup(t);
  const job = await create();
  assert.equal(job.received, false);
  const form = new FormData(); form.set('file', new File(['private document contents'], 'secret.pdf'));
  assert.equal((await request(`shops/${shop.code}/jobs`, null, form)).status, 415);
  assert.equal((await submit(job)).status, 409);
  assert.equal((await request(`jobs/${job.id}/received`, job.token, { received: true })).status, 409);
  assert.equal((await received(job)).status, 200);
  assert.equal((await submit(job, true)).status, 200);
  for (const endpoint of ['original', 'pages/1']) assert.equal((await request(`jobs/${job.id}/${endpoint}`, shop.token)).status, 410);
  assert.deepEqual(await readdir(root), []);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'approve' })).status, 200);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'complete' })).status, 200);
  assert.deepEqual(await readdir(root), []);
});

test('size checks accept exactly 20 MB, reject larger selections and invalid file types', async t => {
  assert.equal(printFileError({ name: 'valid.pdf', size: MAX_PRINT_BYTES }), null);
  assert.match(printFileError({ name: 'large.pdf', size: MAX_PRINT_BYTES + 1 }), /Maximum file size is 20 MB/);
  assert.match(printFileError({ name: 'empty.pdf', size: 0 }), /non-empty/);
  assert.match(printFileError({ name: 'run.html', size: 10 }), /Supported files/);
  const { request, shop, create } = await setup(t);
  await create({ size: MAX_PRINT_BYTES });
  for (const size of [MAX_PRINT_BYTES + 1, 0, -1, 1.5]) assert.equal((await request(`shops/${shop.code}/jobs`, null, { name: 'large.pdf', size, pages: 1 })).status, 413);
  for (const pages of [0, 101, 1.5]) assert.equal((await request(`shops/${shop.code}/jobs`, null, { name: 'pages.pdf', size: 100, pages })).status, 400);
  assert.equal((await request(`shops/${shop.code}/jobs`, null, { name: 'run.html', size: 100, pages: 1 })).status, 400);
});

test('PDF settings open before the shop confirms the page count', async t => {
  const { request, shop, create, received, submit } = await setup(t);
  const draft = { pages: null, requestKey: 'e4f76fce-30fa-4d21-afa8-9e56e547ace9' };
  const job = await create(draft);
  assert.equal(job.pages, null);
  assert.equal((await submit(job)).status, 409);
  assert.equal((await received(job)).status, 400);
  assert.equal((await request(`jobs/${job.id}/received`, job.token, { received: true, pages: 2 })).status, 409);
  const fail = await request(`jobs/${job.id}/received`, shop.token, { received: false, error: 'Could not read this PDF.' });
  assert.equal((await fail.json()).fileError, 'Could not read this PDF.');
  const receive = await request(`jobs/${job.id}/received`, shop.token, { received: true, pages: 3 });
  const ready = await receive.json();
  assert.equal(ready.pages, 3);
  assert.equal(ready.received, true);
  assert.equal(ready.fileError, undefined);
  const retry = await request(`shops/${shop.code}/jobs`, null, { name: 'notes.pdf', size: 200, ...draft });
  assert.equal((await retry.json()).id, job.id);
  assert.equal((await request(`jobs/${job.id}/received`, shop.token, { received: true, pages: 4 })).status, 409);
  assert.equal((await (await submit(job)).json()).total, 12);
});

test('shop isolation, consent changes, authenticated connection roles and forged settings', async t => {
  const { queue, request, shop, create, received, submit } = await setup(t);
  const other = await (await request('shops', null, { name: 'Other', bw: 1, colour: 5 })).json();
  const job = await create();
  assert.equal(queue.authenticate(job.id, job.token).role, 'customer');
  assert.equal(queue.authenticate(job.id, shop.token).role, 'shop');
  assert.throws(() => queue.authenticate(job.id, other.token));
  assert.equal((await request(`jobs/${job.id}`, other.token)).status, 403);
  assert.equal((await request(`jobs/${job.id}`, 'é'.repeat(64))).status, 403);
  assert.equal((await request(`shops/${shop.code}/jobs`)).status, 403);
  await received(job);
  assert.equal((await submit(job, 'true')).status, 400);
  assert.equal((await submit(job, false, { copies: 21 })).status, 400);
  assert.equal((await submit(job, false, { range: '1-3' })).status, 400);
  const sent = await (await submit(job, true)).json();
  assert.equal(sent.total, 8);
  assert.equal((await request(`jobs/${job.id}/permission`, shop.token, { allowEdit: false })).status, 403);
  assert.equal((await request(`jobs/${job.id}/permission`, job.token, { allowEdit: false })).status, 200);
  assert.equal((await request(`jobs/${job.id}/action`, job.token, { action: 'approve' })).status, 409);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'reject' })).status, 200);
  assert.throws(() => queue.authenticate(job.id, job.token));
  assert.equal((await submit(job)).status, 409);
});

test('prices, receipt recovery and print transitions are enforced', async t => {
  const { request, shop, create, received, submit } = await setup(t);
  const job = await create(); await received(job);
  const sent = await (await submit(job, false, { range: '2', colour: 'colour', copies: 3 })).json();
  assert.equal(sent.total, 30);
  await received(job, false);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'approve' })).status, 409);
  await received(job);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'approve' })).status, 200);
  assert.equal((await request(`jobs/${job.id}/action`, job.token, { action: 'cancel' })).status, 409);
  assert.equal((await request(`jobs/${job.id}/action`, shop.token, { action: 'complete' })).status, 200);
  const cancelled = await create(); await received(cancelled); await submit(cancelled);
  assert.equal((await request(`jobs/${cancelled.id}/action`, cancelled.token, { action: 'cancel' })).status, 200);
  assert.equal((await request(`jobs/${cancelled.id}/action`, shop.token, { action: 'approve' })).status, 409);
});

test('expiry and closing a shop revoke connection capabilities; public metadata excludes keys', async t => {
  let now = Date.now();
  const { request, shop, create, received, submit, queue } = await setup(t, { now: () => now });
  const job = await create(); await received(job); await submit(job, true);
  assert.equal((await (await request(`shops/${shop.code}`)).json()).token, undefined);
  const list = await (await request(`shops/${shop.code}/jobs`, shop.token)).json();
  assert.equal(list[0].token, undefined); assert.equal(list[0].original, undefined);
  now += 61 * 60_000; await queue.expire();
  assert.equal((await (await request(`jobs/${job.id}`, job.token)).json()).status, 'expired');
  assert.throws(() => queue.authenticate(job.id, job.token));
  const next = await create();
  assert.equal((await request(`shops/${shop.code}`, shop.token, undefined, 'DELETE')).status, 200);
  assert.equal((await request(`jobs/${next.id}`, next.token)).status, 404);
});

test('page ranges, metadata body bounds and cross-origin mutations are checked', async t => {
  assert.deepEqual(selectedPages('3,1-2,2', 5), [1, 2, 3]);
  for (const range of ['0', '5-1', '1-99999999999', 'x', '', '1,']) assert.throws(() => selectedPages(range, 5));
  const { request, shop } = await setup(t);
  assert.equal((await request('shops', null, { name: 'Fake', bw: 2, colour: 10 }, 'POST', { Origin: 'https://evil.test' })).status, 403);
  assert.equal((await request(`shops/${shop.code}/jobs`, null, { contents: 'x'.repeat(5000) })).status, 413);
  assert.equal((await request(`shops/${shop.code}`, 'stranger', undefined, 'DELETE')).status, 403);
});
