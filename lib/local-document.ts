import { printFileError } from './print-limits.mjs';
import type { PDFDocumentProxy } from 'pdfjs-dist';

export type LocalPage = { image?: Blob; html?: string };
export type LocalDocument = { file: File; pages: number; page: (number: number) => Promise<LocalPage>; dispose: () => void };
const documents = new Map<string, { document: LocalDocument; secret: string }>();
export function rememberDocument(id: string, document: LocalDocument, secret: string) {
  forgetDocument(id); documents.set(id, { document, secret });
}
export function localDocument(id: string) { return documents.get(id)?.document; }
export function forgetDocument(id: string) { documents.get(id)?.document.dispose(); documents.delete(id); }
export function forgetAllDocuments() { for (const id of documents.keys()) forgetDocument(id); }

export async function prepareDocument(file: File): Promise<LocalDocument> {
  const invalid = printFileError(file);
  if (invalid) throw new Error(invalid);
  const extension = file.name.split('.').pop()!.toLowerCase();
  if (extension === 'pdf') {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
    const loading = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/' });
    // Password-protected documents must be unlocked by the customer first.
    loading.onPassword = () => { void loading.destroy(); };
    let pdf: PDFDocumentProxy;
    try { pdf = await loading.promise; } catch { throw new Error('Could not read this PDF. Choose a valid, unlocked PDF.'); }
    if (pdf.numPages > 100) { await loading.destroy(); throw new Error('Choose a document with 1 to 100 pages.'); }
    return { file, pages: pdf.numPages, dispose: () => { void loading.destroy(); }, page: async number => {
      const page = await pdf.getPage(number), original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 2000 / Math.max(original.width, original.height)) });
      const canvas = document.createElement('canvas'); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
        const image = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not render this page.')), 'image/png'));
        return { image };
      } finally { canvas.width = 0; canvas.height = 0; page.cleanup(); }
    } };
  }
  if (extension === 'docx') {
    const [{ renderAsync }, { default: DOMPurify }] = await Promise.all([import('docx-preview'), import('dompurify')]);
    const body = document.createElement('div'), styles = document.createElement('div');
    await renderAsync(file, body, styles, { inWrapper: false, useBase64URL: true, renderAltChunks: false, ignoreLastRenderedPageBreak: false });
    const pages = [...body.querySelectorAll('section.docx')];
    if (!pages.length || pages.length > 100) throw new Error('Choose a document with 1 to 100 pages. Export Word documents as PDF for exact page counts.');
    const css = [...styles.querySelectorAll('style')].map(style => style.outerHTML).join('');
    const contents = pages.map(page => DOMPurify.sanitize(`<div>${css}${page.outerHTML}</div>`, { ADD_TAGS: ['style'], FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input'], FORBID_ATTR: ['srcset'] }));
    return { file, pages: contents.length, dispose: () => {}, page: async number => ({ html: contents[number - 1] }) };
  }
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => { const image = new Image(); image.onload = () => { if (image.naturalWidth * image.naturalHeight > 40_000_000) reject(new Error('Choose an image smaller than 40 megapixels.')); else resolve(); }; image.onerror = () => reject(new Error('Could not read this image.')); image.src = url; });
  } finally { URL.revokeObjectURL(url); }
  return { file, pages: 1, dispose: () => {}, page: async () => ({ image: new Blob([file], { type: extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : `image/${extension}` }) }) };
}

export async function localPage(id: string, page: number, secret: string): Promise<LocalPage> {
  const entry = documents.get(id);
  if (entry) {
    if (entry.secret !== secret) throw new Error('You do not have permission to view this document.');
    return entry.document.page(page);
  }
  if (!window.opener) throw new Error('File is not in this browser. Keep the shop dashboard and customer tab open to transfer it again.');
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('Keep the shop dashboard open, then retry printing.')); }, 30_000);
    channel.port1.onmessage = event => { clearTimeout(timer); channel.port1.close(); if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.page); };
    window.opener.postMessage({ type: 'droply:local-page', id, page, secret }, location.origin, [channel.port2]);
  });
}

export function servePrintWindows() {
  const handle = async (event: MessageEvent) => {
    if (event.origin !== location.origin || event.data?.type !== 'droply:local-page' || !event.ports[0]) return;
    const port = event.ports[0], { id, page, secret } = event.data;
    try {
      const entry = documents.get(id);
      if (!entry || entry.secret !== secret || !Number.isInteger(page) || page < 1 || page > entry.document.pages) throw new Error('File is unavailable in the shop browser. Transfer it again from the customer’s device.');
      port.postMessage({ page: await entry.document.page(page) });
    } catch (error) { port.postMessage({ error: (error as Error).message }); }
    finally { port.close(); }
  };
  window.addEventListener('message', handle);
  return () => window.removeEventListener('message', handle);
}
