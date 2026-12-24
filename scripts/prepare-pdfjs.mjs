import { cp, mkdir, readFile } from 'node:fs/promises';

const source = 'node_modules/pdfjs-dist';
const { version } = JSON.parse(await readFile(`${source}/package.json`, 'utf8'));
const destination = `public/pdfjs/${version}`;
await mkdir(destination, { recursive: true });
await cp(`${source}/legacy/build/pdf.worker.min.mjs`, `${destination}/pdf.worker.min.mjs`);
for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
  await cp(`${source}/${directory}`, `${destination}/${directory}`, { recursive: true });
}
