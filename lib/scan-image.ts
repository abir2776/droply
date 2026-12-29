export const scanFilters = {
  original: 'none',
  enhanced: 'contrast(1.3) brightness(1.08) saturate(0.8)',
  grayscale: 'grayscale(1)',
  monochrome: 'grayscale(1) contrast(2.6) brightness(1.12)',
} as const;

export type ScanFilter = keyof typeof scanFilters;
export type Crop = { left: number; top: number; right: number; bottom: number };
export const fullImage: Crop = { left: 0, top: 0, right: 0, bottom: 0 };

function jpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('Could not save the image.'));
  }, 'image/jpeg', 0.92));
}

export async function editImage(source: File, crop: Crop, filter: ScanFilter): Promise<File> {
  const bitmap = await createImageBitmap(source);
  const canvas = document.createElement('canvas');
  try {
    const x = Math.round(bitmap.width * crop.left / 100);
    const y = Math.round(bitmap.height * crop.top / 100);
    const width = Math.max(1, Math.round(bitmap.width * (100 - crop.left - crop.right) / 100));
    const height = Math.max(1, Math.round(bitmap.height * (100 - crop.top - crop.bottom) / 100));
    const scale = Math.min(1, 2400 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not edit the image.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.filter = scanFilters[filter];
    context.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height);
    return new File([await jpeg(canvas)], `${source.name.replace(/\.[^.]+$/, '').slice(0, 140) || 'Scan'}.jpg`, { type: 'image/jpeg' });
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export async function createIdSheet(front: File, back: File): Promise<File> {
  // Match the A4 print template's 10 mm margins, with two ID-1 size slots.
  const canvas = document.createElement('canvas');
  canvas.width = 1895;
  canvas.height = 2765;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Could not prepare the ID card sheet.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  try {
    for (const [index, file] of [front, back].entries()) {
      const bitmap = await createImageBitmap(file);
      try {
        const scale = Math.min(856 / bitmap.width, 540 / bitmap.height);
        const width = bitmap.width * scale, height = bitmap.height * scale;
        context.drawImage(bitmap, (canvas.width - width) / 2, 220 + 730 * index + (540 - height) / 2, width, height);
      } finally {
        bitmap.close();
      }
    }
    return new File([await jpeg(canvas)], 'ID card - front and back.jpg', { type: 'image/jpeg' });
  } finally {
    canvas.width = canvas.height = 0;
  }
}
