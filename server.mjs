import { createServer } from 'node:http';
import next from 'next';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT || 3001);
const hostname = process.env.HOSTNAME || '0.0.0.0';
const app = next({ dev, hostname, port });
await app.prepare();
createServer(app.getRequestHandler())
  .on('upgrade', app.getUpgradeHandler())
  .listen(port, hostname, () => console.log(`Scaprin frontend listening on ${port}`));
