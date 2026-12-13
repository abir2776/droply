import { createServer } from 'node:http';
import next from 'next';
import { Server } from 'socket.io';
import { attachSignaling } from './server/signaling.mjs';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT || 3000);
const hostname = process.env.HOSTNAME || '0.0.0.0';
const allowedOrigins = (process.env.APP_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);
if (!dev && allowedOrigins.length === 0) throw new Error('Set APP_ORIGIN to your public URL (for example http://localhost:3000).');
if (Boolean(process.env.TURN_HOST) !== Boolean(process.env.TURN_SECRET)) throw new Error('TURN_HOST and TURN_SECRET must be set together.');
const app = next({ dev, hostname, port });
await app.prepare();
const handler = app.getRequestHandler();
const httpServer = createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ status: 'ok', service: 'droply' }));
    return;
  }
  handler(req, res);
});
const io = new Server(httpServer, {
  maxHttpBufferSize: 64 * 1024,
  perMessageDeflate: false,
  transports: ['websocket', 'polling'],
  cors: { origin: allowedOrigins.length ? allowedOrigins : false, methods: ['GET', 'POST'] },
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    const permitted = !origin || (allowedOrigins.length ? allowedOrigins.includes(origin) : (dev && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)));
    cb(null, Boolean(permitted));
  },
});
const signaling = attachSignaling(io);
httpServer.listen(port, hostname, () => console.log(`Droply ready on http://${hostname}:${port} (${dev ? 'development' : 'production'})`));
const shutdown = () => {
  signaling.close();
  io.close(() => httpServer.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
