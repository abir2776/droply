export const MAX_PRINT_BYTES = 20 * 1024 * 1024;
export const isPdfName = name => /\.pdf$/i.test(name);
export const isPresentationName = name => /\.pptx?$/i.test(name);
const extensionsByType = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
export const printFileTypes = '.pdf,.docx,.ppt,.pptx,.png,.jpg,.jpeg,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,image/png,image/jpeg,image/webp';

/** @param {File} file */
export function normalizePrintFile(file) {
  const extension = Object.hasOwn(extensionsByType, file.type) && extensionsByType[file.type];
  if (!extension || /\.[^.]+$/.test(file.name)) return file;
  return new File([file], `${file.name}.${extension}`, { type: file.type, lastModified: file.lastModified });
}

export function printFileError(file) {
  if (!file || !file.size) return 'Choose a non-empty file.';
  if (file.size > MAX_PRINT_BYTES) return 'File is too large. Maximum file size is 20 MB. Choose a smaller file.';
  if (typeof file.name !== 'string' || file.name.length > 160 || /[\x00-\x1f\x7f]/.test(file.name)) return 'Choose a file with a name of at most 160 characters and no control characters.';
  if (!/\.(pdf|docx|pptx?|png|jpe?g|webp)$/i.test(file.name)) return 'Supported files: PDF, Word (.docx), PowerPoint, PNG, JPG and WebP.';
  return null;
}
