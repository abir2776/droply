import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { CODE_PATTERN, normalizeCode } from '../lib/protocol.mjs';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WAIT_MS = 15 * 60_000;
const SESSION_MS = 60 * 60_000;
const reply = (ack, data) => { if (typeof ack === 'function') ack(data); };

export function makeIceConfig(mode, env = process.env) {
  if (mode === 'wifi') return { iceServers: [] };
  const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (env.TURN_HOST && env.TURN_SECRET) {
    const username = `${Math.floor(Date.now() / 1000) + 7200}:${randomBytes(8).toString('hex')}`;
    const credential = createHmac('sha1', env.TURN_SECRET).update(username).digest('base64');
    iceServers.push({ urls: [`turn:${env.TURN_HOST}:3478?transport=udp`, `turn:${env.TURN_HOST}:3478?transport=tcp`], username, credential });
  }
  return { iceServers, iceTransportPolicy: env.FORCE_TURN === 'true' ? 'relay' : 'all' };
}

export function attachSignaling(io, { env = process.env, now = Date.now } = {}) {
  const rooms = new Map();
  const rateBuckets = new Map();
  // IP values are trusted only when the explicitly configured reverse proxy is used.
  const ipOf = socket => env.TRUST_PROXY === 'true'
    ? String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address).split(',')[0].trim()
    : socket.handshake.address;
  const limit = (socket, key, maximum, window = 60_000) => {
    const id = `${ipOf(socket)}:${key}`;
    const t = now();
    let bucket = rateBuckets.get(id);
    if (!bucket || bucket.until < t) {
      if (rateBuckets.size >= 20_000) return false;
      bucket = { count: 0, until: t + window };
      rateBuckets.set(id, bucket);
    }
    return ++bucket.count <= maximum;
  };
  const notify = (id, event, payload) => io.sockets.sockets.get(id)?.emit(event, payload);
  const closeRoom = (code, reason) => {
    const room = rooms.get(code);
    if (!room) return;
    rooms.delete(code);
    for (const id of [room.receiver, room.sender]) {
      const socket = io.sockets.sockets.get(id);
      if (socket) { socket.data.code = undefined; socket.emit('session:closed', { reason }); }
    }
  };
  const cleanup = setInterval(() => {
    for (const [code, room] of rooms) if (room.expires <= now()) closeRoom(code, 'Session expired. Create a new code.');
    for (const [key, bucket] of rateBuckets) if (bucket.until < now()) rateBuckets.delete(key);
  }, 10_000);
  cleanup.unref();

  io.on('connection', socket => {
    socket.on('room:create', (data, ack) => {
      if (!limit(socket, 'create', 20)) return reply(ack, { error: 'Too many requests. Try again in a minute.' });
      if (!data || !['wifi', 'internet'].includes(data.mode)) return reply(ack, { error: 'Choose Wi-Fi or mobile internet.' });
      if (socket.data.code) return reply(ack, { error: 'Leave your current session first.' });
      if (rooms.size >= 5000) return reply(ack, { error: 'The service is busy. Please try again shortly.' });
      let code;
      do { code = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''); } while (rooms.has(code));
      const room = { receiver: socket.id, sender: null, approved: false, mode: data.mode, expires: now() + WAIT_MS };
      rooms.set(code, room);
      socket.data.code = code;
      reply(ack, { code, expires: room.expires, relayAvailable: Boolean(env.TURN_HOST && env.TURN_SECRET) });
    });

    socket.on('room:join', (data, ack) => {
      if (!limit(socket, 'join', 30)) return reply(ack, { error: 'Too many attempts. Wait a minute and try again.' });
      if (socket.data.code) return reply(ack, { error: 'Leave your current session first.' });
      const code = normalizeCode(data?.code);
      const room = CODE_PATTERN.test(code) && rooms.get(code);
      if (!room || room.expires <= now() || room.sender) return reply(ack, { error: 'Code unavailable. Check the code or ask for a new one.' });
      if (room.mode !== data?.mode) return reply(ack, { error: `Choose the same connection as the receiver: ${room.mode === 'wifi' ? 'Wi-Fi / hotspot' : 'Mobile internet'}.` });
      room.sender = socket.id;
      room.verification = String(randomInt(100000, 1000000));
      room.senderName = String(data?.name || 'Another device').replace(/[\x00-\x1f]/g, '').slice(0, 40);
      socket.data.code = code;
      notify(room.receiver, 'peer:request', { name: room.senderName, verification: room.verification });
      reply(ack, { code, verification: room.verification, expires: room.expires });
    });

    socket.on('peer:approve', (data, ack) => {
      const room = rooms.get(socket.data.code);
      if (!room || room.expires <= now() || room.receiver !== socket.id || !room.sender || room.approved) return reply(ack, { error: 'No pending sender. The invitation may have expired.' });
      if (data?.accept !== true) {
        const sender = io.sockets.sockets.get(room.sender);
        if (sender) { sender.data.code = undefined; sender.emit('session:closed', { reason: 'The receiver declined this connection.' }); }
        room.sender = null;
        return reply(ack, { ok: true });
      }
      room.approved = true;
      room.expires = now() + SESSION_MS;
      const config = makeIceConfig(room.mode, env);
      const payload = { config, expires: room.expires, relayAvailable: Boolean(env.TURN_HOST && env.TURN_SECRET) };
      notify(room.receiver, 'peer:ready', { ...payload, initiator: false });
      notify(room.sender, 'peer:ready', { ...payload, initiator: true });
      reply(ack, { ok: true });
    });

    socket.on('signal', (data) => {
      if (!limit(socket, 'signal', 500)) return;
      const room = rooms.get(socket.data.code);
      if (!room?.approved || room.expires <= now() || !data || !['offer', 'answer', 'candidate'].includes(data.kind)) return;
      if (Buffer.byteLength(JSON.stringify(data)) > 48_000) return;
      const other = room.receiver === socket.id ? room.sender : room.receiver;
      if (room.receiver !== socket.id && room.sender !== socket.id) return;
      notify(other, 'signal', data);
    });

    const leave = () => {
      const room = rooms.get(socket.data.code);
      if (!room) return;
      if (room.sender === socket.id && !room.approved) {
        room.sender = null;
        socket.data.code = undefined;
        notify(room.receiver, 'peer:withdrawn', {});
      } else closeRoom(socket.data.code, 'The other device left. Start a new session to reconnect.');
    };
    socket.on('room:leave', (_, ack) => { leave(); reply(ack, { ok: true }); });
    socket.on('disconnect', leave);
  });

  return { rooms, close: () => { clearInterval(cleanup); for (const code of rooms.keys()) closeRoom(code, 'Server restarting. Please reconnect.'); } };
}
