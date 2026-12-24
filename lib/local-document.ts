import { printFileError } from './print-limits.mjs';
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';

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
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Checking this file took too long. Retry or choose another file.'));
      controller.abort();
    }, 15_000);
  });
  try {
    return await Promise.race([openDocument(file, signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function openPdf(file: File, signal: AbortSignal): Promise<LocalDocument> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  signal.throwIfAborted();
  const assets = `/pdfjs/${pdfjs.version}/`;
  const port = new Worker(`${assets}pdf.worker.min.mjs`, { type: 'module' });
  let fail!: (error: Error) => void;
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  const worker = pdfjs.PDFWorker.create({ port });
  let loading: PDFDocumentLoadingTask | undefined;
  let disposed = false;
  const stopWorker = () => {
    worker.destroy();
    port.terminate();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (!loading) {
      stopWorker();
      return;
    }
    // A worker that stopped responding may never acknowledge destruction.
    const stopTimer = setTimeout(stopWorker, 500);
    void loading.destroy().catch(() => {}).finally(() => {
      clearTimeout(stopTimer);
      stopWorker();
    });
  };
  port.addEventListener('error', () => fail(new Error('The PDF reader could not start. Reload the page and try again.')), { once: true });
  const abort = () => {
    fail(new Error('Checking this file took too long.'));
    dispose();
  };
  signal.addEventListener('abort', abort, { once: true });
  class FileRange extends pdfjs.PDFDataRangeTransport {
    requestDataRange(begin: number, end: number) {
      void file.slice(begin, end).arrayBuffer().then(bytes => {
        if (!disposed) this.onDataRange(begin, new Uint8Array(bytes));
      }).catch(() => {
        if (!disposed) fail(new Error('Could not read the selected PDF. Select the file again.'));
      });
    }
  }
  try {
    loading = pdfjs.getDocument({
      worker,
      range: new FileRange(file.size, null, true),
      // Read the page tree on demand without loading the page images first.
      disableAutoFetch: true,
      disableStream: true,
      cMapUrl: `${assets}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${assets}standard_fonts/`,
      wasmUrl: `${assets}wasm/`,
    });
    loading.onPassword = () => fail(new Error('This PDF is password-protected. Unlock it and try again.'));
    const pdf = await Promise.race([
      loading.promise.catch(() => { throw new Error('Could not read this PDF. Choose a valid, unlocked PDF.'); }),
      failed,
    ]);
    if (pdf.numPages < 1 || pdf.numPages > 100) throw new Error('Choose a document with 1 to 100 pages.');
    async function renderPdfPage(number: number): Promise<LocalPage> {
      const page = await pdf.getPage(number);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 2000 / Math.max(original.width, original.height)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
        const image = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not render this page.')), 'image/png'));
        return { image };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    }
    return { file, pages: pdf.numPages, dispose, page: number => Promise.race([renderPdfPage(number), failed]) };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function openDocument(file: File, signal: AbortSignal): Promise<LocalDocument> {
  const extension = file.name.split('.').pop()!.toLowerCase();
  if (extension === 'pdf') return openPdf(file, signal);
  if (extension === 'docx') {
    const [{ renderAsync }, { default: DOMPurify }] = await Promise.all([import('docx-preview'), import('dompurify')]);
    signal.throwIfAborted();
    const body = document.createElement('div'), styles = document.createElement('div');
    await renderAsync(file, body, styles, { inWrapper: false, useBase64URL: true, renderAltChunks: false, ignoreLastRenderedPageBreak: false });
    signal.throwIfAborted();
    const pages = [...body.querySelectorAll('section.docx')];
    if (!pages.length || pages.length > 100) throw new Error('Choose a document with 1 to 100 pages. Export Word documents as PDF for exact page counts.');
    const css = [...styles.querySelectorAll('style')].map(style => style.outerHTML).join('');
    const contents = pages.map(page => DOMPurify.sanitize(`<div>${css}${page.outerHTML}</div>`, { ADD_TAGS: ['style'], FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input'], FORBID_ATTR: ['srcset'] }));
    return { file, pages: contents.length, dispose: () => {}, page: async number => ({ html: contents[number - 1] }) };
  }
  const url = URL.createObjectURL(file);
  const release = () => URL.revokeObjectURL(url);
  signal.addEventListener('abort', release, { once: true });
  try {
    await new Promise<void>((resolve, reject) => { const image = new Image(); image.onload = () => { if (image.naturalWidth * image.naturalHeight > 40_000_000) reject(new Error('Choose an image smaller than 40 megapixels.')); else resolve(); }; image.onerror = () => reject(new Error('Could not read this image.')); image.src = url; });
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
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
