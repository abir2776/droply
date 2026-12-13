export const MAX_FILE_BYTES = 256 * 1024 * 1024;
export const MAX_BATCH_BYTES = 512 * 1024 * 1024;
export const MAX_FILES = 200;
export const CHUNK_BYTES = 16 * 1024;
export const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{10}$/;

export function normalizeCode(value) {
  return typeof value === 'string' ? value.toUpperCase().replace(/[\s-]/g, '') : '';
}

export function safePath(value) {
  if (typeof value !== 'string' || !value.length || value.length > 500) return false;
  return !/[\x00-\x1f\x7f\\:]/.test(value) && !value.startsWith('/') &&
    value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..');
}

export function validateManifest(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) return false;
  if (JSON.stringify(files).length > 40_000) return false;
  const paths = new Set();
  let total = 0;
  for (const f of files) {
    if (!f || !safePath(f.path) || paths.has(f.path) || typeof f.name !== 'string' ||
      f.name !== f.path.split('/').at(-1) || !Number.isSafeInteger(f.size) ||
      f.size < 0 || f.size > MAX_FILE_BYTES || typeof f.type !== 'string' || f.type.length > 200) return false;
    total += f.size;
    if (total > MAX_BATCH_BYTES) return false;
    paths.add(f.path);
  }
  return true;
}
