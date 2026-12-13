import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { Server } from 'socket.io';
import { io as client } from 'socket.io-client';
import { attachSignaling, makeIceConfig } from '../server/signaling.mjs';

async function setup(t, options = {}) {
  const http = createServer();
  const io = new Server(http);
  const signaling = attachSignaling(io, options);
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  const clients = [];
  t.after(async () => { clients.forEach(s => s.disconnect()); signaling.close(); await new Promise(resolve => io.close(resolve)); });
  const connect = async () => {
    const socket = client(`http://127.0.0.1:${http.address().port}`, { transports: ['websocket'], forceNew: true });
    clients.push(socket); await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
    return socket;
  };
  return { connect, rooms: signaling.rooms };
}
const ack = (socket, event, data) => socket.timeout(2000).emitWithAck(event, data);
const once = (socket, event) => new Promise(resolve => socket.once(event, resolve));

test('mode matching, approval and signals remain restricted to the paired devices', async t => {
  const { connect } = await setup(t);
  const [receiver, sender, stranger] = await Promise.all([connect(), connect(), connect()]);
  const room = await ack(receiver, 'room:create', { mode: 'wifi' });
  assert.match(room.code, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.ok((await ack(sender, 'room:join', { code: room.code, mode: 'internet' })).error);
  const request = once(receiver, 'peer:request');
  const joined = await ack(sender, 'room:join', { code: room.code, mode: 'wifi', name: 'Test sender' });
  assert.equal((await request).verification, joined.verification);
  assert.ok((await ack(stranger, 'room:join', { code: room.code, mode: 'wifi' })).error);
  assert.ok((await ack(stranger, 'peer:approve', { accept: true })).error);
  let leaked = false;
  sender.on('signal', () => { leaked = true; });
  receiver.emit('signal', { kind: 'offer', value: { sdp: 'before approval' } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(leaked, false);
  const receiverReady = once(receiver, 'peer:ready');
  const senderReady = once(sender, 'peer:ready');
  assert.equal((await ack(receiver, 'peer:approve', { accept: true })).ok, true);
  assert.equal((await receiverReady).initiator, false);
  assert.deepEqual((await senderReady).config.iceServers, []);
  const forwarded = once(sender, 'signal');
  receiver.emit('signal', { kind: 'offer', value: { sdp: 'approved offer' } });
  assert.equal((await forwarded).value.sdp, 'approved offer');
  const closed = once(receiver, 'session:closed');
  sender.disconnect();
  assert.match((await closed).reason, /left/);
});

test('decline releases the sender slot and a pending sender can withdraw', async t => {
  const { connect } = await setup(t);
  const [receiver, sender] = await Promise.all([connect(), connect()]);
  const room = await ack(receiver, 'room:create', { mode: 'internet' });
  await ack(sender, 'room:join', { code: room.code, mode: 'internet' });
  const declined = once(sender, 'session:closed');
  await ack(receiver, 'peer:approve', { accept: false });
  assert.match((await declined).reason, /declined/);
  assert.equal((await ack(sender, 'room:join', { code: room.code, mode: 'internet' })).code, room.code);
  const withdrawn = once(receiver, 'peer:withdrawn');
  await ack(sender, 'room:leave', {});
  await withdrawn;
  assert.equal((await ack(sender, 'room:join', { code: room.code, mode: 'internet' })).code, room.code);
});

test('expired rooms and unsupported Bluetooth sessions cannot be joined', async t => {
  let now = Date.now();
  const { connect } = await setup(t, { now: () => now });
  const [receiver, sender] = await Promise.all([connect(), connect()]);
  assert.ok((await ack(receiver, 'room:create', { mode: 'bluetooth' })).error);
  const room = await ack(receiver, 'room:create', { mode: 'wifi' });
  now += 16 * 60_000;
  assert.ok((await ack(sender, 'room:join', { code: room.code, mode: 'wifi' })).error);
});

test('join attempts are rate limited', async t => {
  const { connect } = await setup(t);
  const sender = await connect();
  for (let i = 0; i < 30; i++) await ack(sender, 'room:join', { code: 'AAAAAAAAAA', mode: 'wifi' });
  assert.match((await ack(sender, 'room:join', { code: 'AAAAAAAAAA', mode: 'wifi' })).error, /Too many/);
});

test('TURN credentials are time limited HMACs and Wi-Fi has no public ICE servers', () => {
  const config = makeIceConfig('internet', { TURN_HOST: 'turn.example.com', TURN_SECRET: 'test-secret' });
  const server = config.iceServers.at(-1);
  assert.equal(server.credential, createHmac('sha1', 'test-secret').update(server.username).digest('base64'));
  const expiration = Number(server.username.split(':')[0]);
  assert.ok(expiration > Date.now() / 1000 + 7000);
  assert.equal(JSON.stringify(config).includes('test-secret'), false);
  assert.deepEqual(makeIceConfig('wifi'), { iceServers: [] });
});
