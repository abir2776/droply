import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as client } from 'socket.io-client';
import { createPrintQueue } from '../server/print-queue.mjs';
import { attachPrintSignaling } from '../server/print-signaling.mjs';

const once = (socket, name) => new Promise(resolve => socket.once(name, resolve));
const ack = (socket, name, data) => socket.timeout(2000).emitWithAck(name, data);
async function setup(t, env = {}) {
  const queue = await createPrintQueue({ dev: true });
  const http = createServer(async (req, res) => { if (!await queue.route(req, res)) res.end(); });
  const io = new Server(http, { maxHttpBufferSize: 64 * 1024 });
  const signaling = attachPrintSignaling(io, queue, { env });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${http.address().port}`;
  const clients = [];
  t.after(async () => { for (const socket of clients) socket.disconnect(); signaling.close(); await queue.close(); await new Promise(resolve => io.close(resolve)); });
  const request = (route, token, data) => fetch(`${url}/api/print/${route}`, { method: data ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: data ? JSON.stringify(data) : undefined });
  const shop = await (await request('shops', null, { name: 'Test', bw: 2, colour: 10 })).json();
  const job = await (await request(`shops/${shop.code}/jobs`, null, { name: 'private.pdf', size: 100, pages: 1 })).json();
  const connect = async () => { const socket = client(url, { transports: ['websocket'], forceNew: true }); clients.push(socket); await once(socket, 'connect'); return socket; };
  return { connect, job, shop, request };
}

test('only authenticated matching customer and shop receive connection descriptions', async t => {
  const { connect, job, shop, request } = await setup(t);
  const [operator, customer, stranger] = await Promise.all([connect(), connect(), connect()]);
  assert.ok((await ack(stranger, 'print:join', { id: job.id, token: 'wrong' })).error);
  assert.equal((await ack(operator, 'print:join', { id: job.id, token: shop.token })).ok, true);
  const operatorReady = once(operator, 'print:ready'), customerReady = once(customer, 'print:ready');
  assert.equal((await ack(customer, 'print:join', { id: job.id, token: job.token })).ok, true);
  assert.equal((await operatorReady).initiator, false);
  assert.equal((await customerReady).initiator, true);
  let leaked = false;
  stranger.on('print:signal', () => { leaked = true; });
  const forwarded = once(operator, 'print:signal');
  customer.emit('print:signal', { id: job.id, kind: 'offer', value: { type: 'offer', sdp: 'v=0\r\na=test' } });
  assert.equal((await forwarded).value.sdp, 'v=0\r\na=test');
  assert.equal(leaked, false);
  assert.ok((await ack(stranger, 'print:join', { id: job.id, token: shop.token })).error);
  await request(`jobs/${job.id}/action`, job.token, { action: 'cancel' });
  assert.ok((await ack(stranger, 'print:join', { id: job.id, token: job.token })).error);
});

test('file messages cannot be relayed through signaling and disconnected peers can reconnect', async t => {
  const { connect, job, shop } = await setup(t);
  const [operator, customer] = await Promise.all([connect(), connect()]);
  await ack(operator, 'print:join', { id: job.id, token: shop.token });
  await ack(customer, 'print:join', { id: job.id, token: job.token });
  let forwarded = false;
  operator.on('print:signal', () => { forwarded = true; });
  customer.emit('print:signal', { id: job.id, kind: 'file', value: 'private document bytes' });
  customer.emit('print:signal', { id: job.id, kind: 'offer', value: { type: 'offer', sdp: 'private document bytes' } });
  customer.emit('print:signal', { id: job.id, kind: 'offer', value: { type: 'offer', sdp: `v=0${'x'.repeat(49000)}` } });
  const left = once(operator, 'print:peer-left');
  customer.disconnect();
  assert.equal((await left).id, job.id);
  assert.equal(forwarded, false);
  const replacement = await connect(), ready = once(operator, 'print:ready');
  await ack(replacement, 'print:join', { id: job.id, token: job.token });
  assert.equal((await ready).id, job.id);
});

test('customer can switch from direct Wi-Fi to Internet on the same request', async t => {
  const { connect, job, shop } = await setup(t, { TURN_HOST: 'turn.example.test', TURN_SECRET: 'test', FORCE_TURN: 'true' });
  const [operator, customer] = await Promise.all([connect(), connect()]);
  const operatorJoin = { id: job.id, token: shop.token };
  const customerJoin = { id: job.id, token: job.token };
  assert.match((await ack(customer, 'print:join', { ...customerJoin, mode: 'bluetooth' })).error, /Choose Wi-Fi/);
  await ack(operator, 'print:join', { ...operatorJoin, mode: 'internet' });
  const operatorWiFi = once(operator, 'print:ready'), customerWiFi = once(customer, 'print:ready');
  await ack(customer, 'print:join', { ...customerJoin, mode: 'wifi' });
  const wifi = await customerWiFi;
  assert.equal(wifi.mode, 'wifi');
  assert.deepEqual(wifi.config, { iceServers: [] });
  assert.equal((await operatorWiFi).attempt, wifi.attempt);

  customer.emit('print:leave', { id: job.id });
  const operatorInternet = once(operator, 'print:ready'), customerInternet = once(customer, 'print:ready');
  await ack(customer, 'print:join', { ...customerJoin, mode: 'internet' });
  const internet = await customerInternet;
  assert.equal(internet.mode, 'internet');
  assert.equal(internet.config.iceTransportPolicy, 'relay');
  assert.match(internet.config.iceServers[1].urls[0], /turn\.example\.test/);
  assert.deepEqual((await operatorInternet).config, internet.config);
  assert.notEqual(wifi.attempt, internet.attempt);

  const forwarded = once(operator, 'print:signal');
  const offer = { id: job.id, kind: 'offer', value: { type: 'offer', sdp: 'v=0\r\na=test' } };
  customer.emit('print:signal', { ...offer, attempt: wifi.attempt });
  customer.emit('print:signal', { ...offer, attempt: internet.attempt });
  assert.equal((await forwarded).attempt, internet.attempt);
});
