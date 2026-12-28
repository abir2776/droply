import { CHUNK_BYTES, MAX_FILE_BYTES, MAX_BATCH_BYTES, MAX_FILES, validateManifest } from './protocol.mjs';

export type FileMeta = { name: string; path: string; size: number; type: string };
export type ReceivedFile = FileMeta & { url: string; blob: Blob; verified: boolean };
export type TransferProgress = { bytes: number; total: number; name: string; phase: 'sending' | 'receiving' | 'verifying' | 'done' };
type Hooks = {
  offer: (files: FileMeta[]) => void;
  received: (file: ReceivedFile) => void;
  progress: (value: TransferProgress) => void;
  error: (message: string) => void;
};
type Incoming = { files: FileMeta[]; total: number; approved: boolean; index: number; chunks: ArrayBuffer[]; bytes: number; completed: number; hash?: string; verifying: boolean };
const FILE_READ_BYTES = 512 * 1024;
const SEND_BUFFER_HIGH = 1024 * 1024;
const digest = async (buffer: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)), b => b.toString(16).padStart(2, '0')).join('');

export function fileMeta(file: File): FileMeta {
  return { name: file.name, path: file.webkitRelativePath || file.name, size: file.size, type: file.type || 'application/octet-stream' };
}

export function selectionError(files: File[], manifest = files.map(fileMeta)): string | null {
  if (!files.length) return 'Choose at least one file.';
  if (files.length > MAX_FILES) return `Choose up to ${MAX_FILES} files, or ZIP the project first.`;
  if (files.some(f => f.size > MAX_FILE_BYTES)) return 'Each file can be up to 256 MB. Split larger files before sending.';
  if (files.reduce((n, f) => n + f.size, 0) > MAX_BATCH_BYTES) return 'Choose up to 512 MB in each batch.';
  if (!validateManifest(manifest)) return 'Duplicate or unsupported file paths. Rename files, or ZIP your project first.';
  return null;
}

/** One ordered, reliable data channel. File bytes never use the signaling server. */
export class FileTransport {
  private incoming: Incoming | null = null;
  private busy = false;
  private disposed = false;
  private waiters = new Map<string, { resolve: (value: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor(private channel: RTCDataChannel, private hooks: Hooks, private receiver: boolean) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = SEND_BUFFER_HIGH / 2;
    channel.onmessage = event => { void this.message(event.data).catch(error => this.fail(error instanceof Error ? error.message : 'Invalid transfer data.')); };
  }
  get isBusy() { return this.busy || this.incoming !== null; }
  private control(value: object) {
    if (this.disposed || this.channel.readyState !== 'open') throw new Error('Connection closed. Pair the devices again.');
    this.channel.send(JSON.stringify(value));
  }
  private wait(key: string, ms = 120_000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(key); reject(new Error('The other device did not respond. Keep both tabs open and try again.')); }, ms);
      this.waiters.set(key, { resolve, reject, timer });
    });
  }
  private async request(key: string, value: object) {
    const waiting = this.wait(key);
    try { this.control(value); }
    catch (error) {
      const waiter = this.waiters.get(key);
      if (waiter) { clearTimeout(waiter.timer); this.waiters.delete(key); }
      throw error;
    }
    return await waiting;
  }
  private resolve(key: string, data: Record<string, unknown>) {
    const item = this.waiters.get(key);
    if (!item) throw new Error('Unexpected transfer response.');
    clearTimeout(item.timer); this.waiters.delete(key); item.resolve(data);
  }
  private drain() {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); this.channel.removeEventListener('bufferedamountlow', low); this.channel.removeEventListener('close', closed); };
      const low = () => { cleanup(); resolve(); };
      const closed = () => { cleanup(); reject(new Error('Connection interrupted. Pair again to retry.')); };
      const timer = setTimeout(() => { cleanup(); reject(new Error('Transfer stalled. Check both devices and reconnect.')); }, 30_000);
      this.channel.addEventListener('bufferedamountlow', low);
      this.channel.addEventListener('close', closed);
      if (this.channel.readyState !== 'open') closed();
      else if (this.channel.bufferedAmount <= this.channel.bufferedAmountLowThreshold) low();
    });
  }
  async send(files: File[], numberedPaths = false) {
    if (this.receiver || this.isBusy) throw new Error('A transfer is already in progress.');
    const manifest = files.map((file, index) => {
      const entry = fileMeta(file);
      return numberedPaths ? { ...entry, path: `${index + 1}/${entry.name}` } : entry;
    });
    const invalid = selectionError(files, manifest);
    if (invalid) throw new Error(invalid);
    this.busy = true;
    const total = files.reduce((n, f) => n + f.size, 0);
    let sent = 0;
    try {
      const response = await this.request('decision', { type: 'offer', files: manifest });
      if (!response.accept) throw new Error('The receiver declined the files.');
      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        this.hooks.progress({ bytes: sent, total, name: file.name, phase: 'verifying' });
        const hash = await digest(await file.arrayBuffer());
        if (this.disposed) throw new Error('Transfer cancelled.');
        this.control({ type: 'file-start', index, hash });
        for (let offset = 0; offset < file.size; offset += FILE_READ_BYTES) {
          const block = new Uint8Array(await file.slice(offset, offset + FILE_READ_BYTES).arrayBuffer());
          for (let start = 0; start < block.length; start += CHUNK_BYTES) {
            if (this.channel.bufferedAmount >= SEND_BUFFER_HIGH) await this.drain();
            if (this.disposed) throw new Error('Transfer cancelled.');
            this.channel.send(block.subarray(start, start + CHUNK_BYTES));
          }
          sent += block.byteLength;
          this.hooks.progress({ bytes: sent, total, name: file.name, phase: 'sending' });
        }
        await this.request(`file:${index}`, { type: 'file-end', index });
      }
      await this.request('complete', { type: 'batch-end' });
      this.hooks.progress({ bytes: total, total, name: '', phase: 'done' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Transfer failed. Pair again to retry.';
      if (message !== 'The receiver declined the files.') this.fail(message);
      throw error;
    } finally { this.busy = false; }
  }
  accept(accept: boolean) {
    if (!this.incoming || this.incoming.approved) return;
    this.control({ type: 'decision', accept });
    if (accept) {
      this.incoming.approved = true;
      this.hooks.progress({ bytes: 0, total: this.incoming.total, name: this.incoming.files[0].name, phase: 'receiving' });
    } else this.incoming = null;
  }
  private async message(data: unknown) {
    if (this.disposed) return;
    if (data instanceof ArrayBuffer) {
      const t = this.incoming;
      if (!this.receiver || !t?.approved || !t.hash || t.verifying || !data.byteLength || data.byteLength > CHUNK_BYTES || t.bytes + data.byteLength > t.files[t.index].size) throw new Error('Invalid file chunk. Transfer stopped.');
      t.chunks.push(data); t.bytes += data.byteLength;
      this.hooks.progress({ bytes: t.completed + t.bytes, total: t.total, name: t.files[t.index].name, phase: 'receiving' });
      return;
    }
    if (typeof data !== 'string' || data.length > 128_000) throw new Error('Invalid transfer message.');
    const m = JSON.parse(data);
    if (!m || typeof m !== 'object') throw new Error('Invalid transfer message.');
    if (!this.receiver) {
      if (m.type === 'decision' && typeof m.accept === 'boolean') this.resolve('decision', m);
      else if (m.type === 'file-ok' && Number.isInteger(m.index)) this.resolve(`file:${m.index}`, m);
      else if (m.type === 'complete') this.resolve('complete', m);
      else throw new Error('Unexpected receiver response.');
      return;
    }
    if (m.type === 'offer') {
      if (this.isBusy || !validateManifest(m.files)) throw new Error('Unsupported file list. Transfer stopped.');
      this.incoming = { files: m.files, total: m.files.reduce((n: number, f: FileMeta) => n + f.size, 0), approved: false, index: 0, chunks: [], bytes: 0, completed: 0, verifying: false };
      this.hooks.offer(m.files);
      return;
    }
    const t = this.incoming;
    if (!t?.approved || t.verifying) throw new Error('Files must be accepted before transfer.');
    if (m.type === 'file-start') {
      if (m.index !== t.index || t.index >= t.files.length || t.hash || typeof m.hash !== 'string' || !/^[a-f0-9]{64}$/.test(m.hash)) throw new Error('Invalid file sequence.');
      t.hash = m.hash;
    } else if (m.type === 'file-end') {
      if (m.index !== t.index || !t.hash || t.bytes !== t.files[t.index].size) throw new Error('Incomplete file. Please retry.');
      t.verifying = true;
      const file = t.files[t.index];
      this.hooks.progress({ bytes: t.completed + t.bytes, total: t.total, name: file.name, phase: 'verifying' });
      // Treat every received file as an opaque download, even HTML and SVG.
      const blob = new Blob(t.chunks, { type: 'application/octet-stream' });
      const actualHash = await digest(await blob.arrayBuffer());
      if (this.disposed) return;
      if (actualHash !== t.hash) throw new Error('File integrity check failed. Please send it again.');
      this.hooks.received({ ...file, blob, url: URL.createObjectURL(blob), verified: true });
      const index = t.index;
      t.completed += t.bytes; t.bytes = 0; t.chunks = []; t.hash = undefined; t.index++; t.verifying = false;
      this.control({ type: 'file-ok', index });
    } else if (m.type === 'batch-end') {
      if (t.index !== t.files.length || t.hash) throw new Error('Incomplete transfer.');
      this.hooks.progress({ bytes: t.completed, total: t.completed, name: '', phase: 'done' });
      this.incoming = null;
      this.control({ type: 'complete' });
    } else throw new Error('Unexpected transfer message.');
  }
  private fail(message: string) {
    if (this.disposed) return;
    this.dispose();
    this.channel.close();
    this.hooks.error(message);
  }
  dispose() {
    this.disposed = true;
    this.channel.onmessage = null;
    this.incoming = null;
    for (const w of this.waiters.values()) { clearTimeout(w.timer); w.reject(new Error('Connection closed. Pair again to retry.')); }
    this.waiters.clear();
  }
}
