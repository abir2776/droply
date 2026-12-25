import { makeIceConfig } from './signaling.mjs';

/** Relays bounded connection descriptions only, never file messages. */
export function attachPrintSignaling(io, queue, { env = process.env } = {}) {
  const pairs = new Map();
  let nextAttempt = 0;
  const remove = (socket, id) => {
    const pair = pairs.get(id);
    if (!pair) return;
    for (const role of ['shop', 'customer']) if (pair[role] === socket.id) {
      delete pair[role];
      delete pair.attempt;
      const other = io.sockets.sockets.get(pair[role === 'shop' ? 'customer' : 'shop']);
      other?.emit('print:peer-left', { id });
    }
    socket.data.printJobs?.delete(id);
    if (!pair.shop && !pair.customer) pairs.delete(id);
  };
  io.on('connection', socket => {
    socket.data.printJobs = new Map();
    socket.on('print:join', (data, ack) => {
      try {
        if (typeof ack !== 'function' || !data || typeof data.id !== 'string' || typeof data.token !== 'string') return;
        if (socket.data.printJobs.size >= 20 && !socket.data.printJobs.has(data.id)) throw new Error('Too many active connections.');
        const { role } = queue.authenticate(data.id, data.token);
        const mode = data.mode === undefined ? 'internet' : data.mode;
        if (role === 'customer' && mode !== 'wifi' && mode !== 'internet') throw new Error('Choose Wi-Fi / hotspot or Internet.');
        const pair = pairs.get(data.id) || {};
        if (pair[role] && pair[role] !== socket.id) throw new Error('This request is already connected in another tab.');
        const already = pair[role] === socket.id;
        if (!already && role === 'customer') pair.mode = mode;
        pair[role] = socket.id; pairs.set(data.id, pair);
        socket.data.printJobs.set(data.id, { token: data.token, role });
        ack({ ok: true });
        if (pair.shop && pair.customer && !already) {
          const config = makeIceConfig(pair.mode, env);
          pair.attempt = ++nextAttempt;
          for (const side of ['shop', 'customer']) io.sockets.sockets.get(pair[side])?.emit('print:ready', {
            id: data.id, config, mode: pair.mode, attempt: pair.attempt, initiator: side === 'customer',
          });
        }
      } catch (error) { if (typeof ack === 'function') ack({ error: error.message }); }
    });
    socket.on('print:signal', data => {
      if (!data || typeof data.id !== 'string' || !['offer', 'answer', 'candidate'].includes(data.kind)) return;
      const binding = socket.data.printJobs.get(data.id);
      if (!binding) return;
      try {
        queue.authenticate(data.id, binding.token);
        if (Buffer.byteLength(JSON.stringify(data)) > 48_000) return;
        const minute = Math.floor(Date.now() / 60_000);
        if (socket.data.signalMinute !== minute) { socket.data.signalMinute = minute; socket.data.signalCount = 0; }
        if (++socket.data.signalCount > 1000) return;
        if (data.kind === 'candidate') {
          if (!data.value || typeof data.value.candidate !== 'string' || data.value.candidate.length > 4096) return;
        } else if (!data.value || data.value.type !== data.kind || typeof data.value.sdp !== 'string' || !data.value.sdp.startsWith('v=0')) return;
        const pair = pairs.get(data.id);
        if (pair?.[binding.role] !== socket.id || !pair.attempt || (data.attempt !== undefined && data.attempt !== pair.attempt)) return;
        io.sockets.sockets.get(pair[binding.role === 'shop' ? 'customer' : 'shop'])?.emit('print:signal', { ...data, attempt: pair.attempt });
      } catch { remove(socket, data.id); }
    });
    socket.on('print:leave', data => { if (typeof data?.id === 'string') remove(socket, data.id); });
    socket.on('disconnect', () => { for (const id of socket.data.printJobs.keys()) remove(socket, id); });
  });
  return { close: () => pairs.clear() };
}
