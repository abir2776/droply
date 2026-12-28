import { isPdfName, isPresentationName, printFileError } from './print-limits.mjs';
import { convertedPdf } from './print-client';
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';

export type LocalPage = { image?: Blob; html?: string };
export type LocalDocument = { files: File[]; pages: number; page: (number: number, maxPixels?: number) => Promise<LocalPage>; dispose: () => void };
export type DocumentReceiver = { id: string; secret?: string; index?: number; signal?: AbortSignal };
const documents = new Map<string, LocalDocument>();
export function rememberDocument(id: string, document: LocalDocument) {
  forgetDocument(id);
  documents.set(id, document);
}
export function localDocument(id: string) { return documents.get(id); }
export function forgetDocument(id: string) { documents.get(id)?.dispose(); documents.delete(id); }
export function forgetAllDocuments() { for (const id of documents.keys()) forgetDocument(id); }

export async function prepareDocument(file: File, receiver?: DocumentReceiver): Promise<LocalDocument> {
  const invalid = printFileError(file);
  if (invalid) throw new Error(invalid);
  const controller = new AbortController();
  const signal = receiver?.signal ? AbortSignal.any([controller.signal, receiver.signal]) : controller.signal;
  const convert = isPresentationName(file.name) || (receiver?.index !== undefined && /\.docx$/i.test(file.name));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Checking this file took too long. Retry or choose another file.'));
      controller.abort();
    }, convert ? 65_000 : isPdfName(file.name) ? 25_000 : 15_000);
  });
  try {
    const open = async () => {
      signal.throwIfAborted();
      if (!convert) return openDocument(file, signal);
      if (!receiver) throw new Error('PowerPoint is prepared on the receiving device.');
      const pdf = await convertedPdf(file, receiver.id, receiver.secret, signal, receiver.index);
      const document = await openPdf(new File([pdf], 'slides.pdf', { type: 'application/pdf' }), signal);
      return { ...document, files: [file] };
    };
    return await Promise.race([open(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function openPdf(file: File, signal: AbortSignal): Promise<LocalDocument> {
  const [pdfjs, bytes] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    file.arrayBuffer(),
  ]);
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
  try {
    loading = pdfjs.getDocument({
      worker,
      data: new Uint8Array(bytes),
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
    async function renderPdfPage(number: number, maxPixels = 2000): Promise<LocalPage> {
      const page = await pdf.getPage(number);
      const original = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, maxPixels / Math.max(original.width, original.height)) });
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
    return { files: [file], pages: pdf.numPages, dispose, page: (number, maxPixels) => Promise.race([renderPdfPage(number, maxPixels), failed]) };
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
    return { files: [file], pages: contents.length, dispose: () => {}, page: async number => ({ html: contents[number - 1] }) };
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
  return { files: [file], pages: 1, dispose: () => {}, page: async () => ({ image: new Blob([file], { type: extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : `image/${extension}` }) }) };
}
