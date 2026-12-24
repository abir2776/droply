import { createServer } from 'node:http';
import next from 'next';
import { createPrintQueue } from './server/print-queue.mjs';
import { Server } from 'socket.io';
import { attachPrintSignaling } from './server/print-signaling.mjs';
import { brandName } from './lib/brand.mjs';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT || 3001);
const hostname = process.env.HOSTNAME || '0.0.0.0';
const allowedOrigins = (process.env.APP_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);
if (!dev && allowedOrigins.length === 0) throw new Error('Set APP_ORIGIN to your public URL (for example http://localhost:3001).');
const app = next({ dev, hostname, port });
await app.prepare();
const handler = app.getRequestHandler();
let ready;
const queueReady = new Promise(resolve => { ready = resolve; });
const httpServer = createServer(async (req, res) => {
  const queue = await queueReady;
  if (req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ status: 'ok', service: brandName.toLowerCase() }));
    return;
  }
  if (await queue.route(req, res)) return;
  handler(req, res);
});
// Bind first so a duplicate process fails before initializing the queue.
await new Promise((resolve, reject) => { httpServer.once('error', reject); httpServer.listen(port, hostname, resolve); });
const queue = await createPrintQueue({ origins: allowedOrigins, dev, trustProxy: process.env.TRUST_PROXY === 'true' });
const io = new Server(httpServer, {
  maxHttpBufferSize: 64 * 1024,
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    callback(null, Boolean(!origin || allowedOrigins.includes(origin) || (dev && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))));
  },
});
const signaling = attachPrintSignaling(io, queue);
ready(queue);
console.log(`${brandName} ready on http://${hostname}:${port} (${dev ? 'development' : 'production'})`);
const shutdown = () => {
  signaling.close(); io.disconnectSockets(true); io.close();
  httpServer.close(async () => { await queue.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 8000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
