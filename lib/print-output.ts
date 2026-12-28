import { localDocument } from './local-document';
import { pageNumbers, type Job } from './print-client';

const sizes: Record<string, [number, number]> = {
  A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4], Legal: [215.9, 355.6],
};

type ImageResource = { mime: string; data: string };
export type PrintOutput = {
  id: string;
  requestId: string;
  ticket: string;
  html: string;
  images: ImageResource[];
  paper: string;
  sides: Job['settings']['sides'];
  colour: Job['settings']['colour'];
  sheetCount: number;
};

function imageData(image: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(new Error('Could not prepare a page for the printer.'));
    reader.readAsDataURL(image);
  });
}

export async function preparePrintOutput(job: Job, signal: AbortSignal): Promise<Omit<PrintOutput, 'id' | 'requestId' | 'ticket'>> {
  const source = localDocument(job.id);
  if (!source || !job.received || !job.pages) throw new Error('The file needs to reach this dashboard before it can print.');
  const pages = pageNumbers(job.settings.range, source.pages);
  if (!pages.length) throw new Error('This request has no printable pages.');
  const paper = Object.hasOwn(sizes, job.paper) ? job.paper : 'A4';
  const [width, height] = sizes[paper];
  const grayscale = job.settings.colour === 'bw' ? ' grayscale' : '';
  const images: ImageResource[] = [];
  const templates: string[] = [];

  for (let index = 0; index < pages.length; index += 2) {
    signal.throwIfAborted();
    const pair = await Promise.all(pages.slice(index, index + 2).map(async page => {
      const content = await source.page(page);
      if (content.image) return { resource: { mime: content.image.type, data: await imageData(content.image) } };
      if (content.html) return { markup: `<div class="local-word-page">${content.html}</div>` };
      throw new Error(`Page ${page} could not be rendered.`);
    }));
    for (const page of pair) {
      const markup = page.markup || `<img src="images/${images.length}" alt="">`;
      if (page.resource) images.push(page.resource);
      templates.push(`<div class="print-sheet${grayscale}">${markup}</div>`);
    }
  }
  signal.throwIfAborted();

  const sheets: string[] = [];
  for (let copy = 0; copy < job.settings.copies; copy++) {
    if (copy && job.settings.sides === 'double' && templates.length % 2) {
      sheets.push('<div class="print-sheet print-blank"></div>');
    }
    sheets.push(...templates);
  }
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Scaprin print request</title><style>
  @page { size: ${paper}; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  .print-sheet {
    width: ${width - 0.5}mm; height: ${height - 0.5}mm; padding: 10mm;
    display: flex; align-items: center; justify-content: center; overflow: hidden;
    break-after: page; break-inside: avoid; print-color-adjust: exact;
  }
  .print-sheet:last-child { break-after: auto; }
  .print-sheet img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .grayscale { filter: grayscale(1); }
  .local-word-page { width: 100%; align-self: flex-start; overflow: hidden; }
  .local-word-page section.docx { width: 100% !important; height: auto !important; min-height: 0 !important; margin: 0 !important; box-shadow: none !important; }
</style></head><body>${sheets.join('')}</body></html>`;
  return { html, images, paper, sides: job.settings.sides, colour: job.settings.colour, sheetCount: sheets.length };
}
