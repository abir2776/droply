import { prepareDocument, type DocumentReceiver, type LocalDocument } from './local-document';
import { paperDimensions } from './print-client';

export async function prepareCombinedSheet(files: File[], paper: string, receiver: DocumentReceiver): Promise<LocalDocument> {
  const sources: LocalDocument[] = [];
  const canvas = document.createElement('canvas');
  try {
    for (const [index, file] of files.entries()) {
      sources.push(await prepareDocument(file, { ...receiver, index }));
    }

    const [width, height] = paperDimensions[paper];
    canvas.width = Math.round((width - 20) * 8);
    canvas.height = Math.round((height - 20) * 8);
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not prepare the combined sheet.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    const count = sources.reduce((sum, source) => sum + source.pages, 0);
    const columns = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / columns);
    const gap = 16;
    const cellWidth = (canvas.width - (columns - 1) * gap) / columns;
    const cellHeight = (canvas.height - (rows - 1) * gap) / rows;
    let cell = 0;
    for (const source of sources) {
      for (let page = 1; page <= source.pages; page++) {
        receiver.signal?.throwIfAborted();
        const { image } = await source.page(page, Math.ceil(Math.max(cellWidth, cellHeight)));
        if (!image) throw new Error('Could not prepare the combined sheet.');
        const bitmap = await createImageBitmap(image);
        try {
          const scale = Math.min(cellWidth / bitmap.width, cellHeight / bitmap.height);
          const w = bitmap.width * scale, h = bitmap.height * scale;
          const x = (cell % columns) * (cellWidth + gap) + (cellWidth - w) / 2;
          const y = Math.floor(cell / columns) * (cellHeight + gap) + (cellHeight - h) / 2;
          context.drawImage(bitmap, x, y, w, h);
        } finally {
          bitmap.close();
        }
        cell++;
      }
    }
    const image = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not prepare the combined sheet.')), 'image/png');
    });
    return { files, pages: 1, page: async () => ({ image }), dispose: () => {} };
  } finally {
    sources.forEach(source => source.dispose());
    canvas.width = 0;
    canvas.height = 0;
  }
}
