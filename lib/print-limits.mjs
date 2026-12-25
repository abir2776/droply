export const MAX_PRINT_BYTES = 20 * 1024 * 1024;
export const isPdfName = name => /\.pdf$/i.test(name);

export function printFileError(file) {
  if (!file || !file.size) return 'Choose a non-empty file.';
  if (file.size > MAX_PRINT_BYTES) return 'File is too large. Maximum file size is 20 MB. Choose a smaller file.';
  if (typeof file.name !== 'string' || file.name.length > 160 || /[\x00-\x1f\x7f]/.test(file.name)) return 'Choose a file with a name of at most 160 characters and no control characters.';
  if (!/\.(pdf|docx|png|jpe?g|webp)$/i.test(file.name)) return 'Supported files: PDF, Word (.docx), PNG, JPG and WebP.';
  return null;
}
