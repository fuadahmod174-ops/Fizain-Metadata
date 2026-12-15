const IGNORED_SYSTEM_FILES = new Set([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.localized',
]);

const BROWSER_PREVIEWABLE_IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'avif',
  'svg',
  'ico',
]);

export function isBrowserPreviewableImage(filename: string): boolean {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  return BROWSER_PREVIEWABLE_IMAGE_EXTENSIONS.has(ext);
}

export interface DetectedImageFile {
  file?: File;
  relativePath: string;
  storageId?: string;
  name?: string;
  size?: number;
  mimeType?: string;
  r2Key?: string;
  uploaded?: boolean;
}

export function getDetectedFileName(item: DetectedImageFile): string {
  return item.file?.name || item.name || item.relativePath.split('/').pop() || 'file';
}

export function getDetectedFileSize(item: DetectedImageFile): number {
  return item.file?.size ?? item.size ?? 0;
}

export function isSupportedImageFile(file: File): boolean {
  const name = file.name || '';
  const lower = name.toLowerCase();
  if (!name || IGNORED_SYSTEM_FILES.has(lower) || name.startsWith('._')) {
    return false;
  }
  return true;
}

export function getRelativePath(file: File): string {
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  return rel && rel.length > 0 ? rel : file.name;
}

export function extractFolderName(items: DetectedImageFile[]): string {
  for (const item of items) {
    if (item.relativePath.includes('/')) {
      return item.relativePath.split('/')[0];
    }
  }
  return `Batch (${items.length} files)`;
}

export function normalizeSelectedFiles(rawFiles: File[]): DetectedImageFile[] {
  return rawFiles
    .filter(isSupportedImageFile)
    .map((file) => ({
      file,
      relativePath: getRelativePath(file),
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true }));
}

export async function readDroppedFilesByPredicate(
  dataTransfer: DataTransfer,
  predicate: (file: File) => boolean,
  fallbackNoun = 'files'
): Promise<{ files: DetectedImageFile[]; folderName: string }> {
  const items = Array.from(dataTransfer.items || []);
  const collected: DetectedImageFile[] = [];
  let rootFolderName = '';

  const readEntry = async (entry: FileSystemEntry, parentPath: string): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      await new Promise<void>((resolve) => {
        fileEntry.file(
          (file) => {
            if (predicate(file)) {
              const rel = parentPath ? `${parentPath}/${file.name}` : file.name;
              collected.push({ file, relativePath: rel });
            }
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      if (!rootFolderName) rootFolderName = entry.name;
      const nextPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      await new Promise<void>((resolve) => {
        const readBatch = () => {
          reader.readEntries(
            async (entries) => {
              if (!entries.length) {
                resolve();
                return;
              }
              for (const child of entries) {
                await readEntry(child, nextPath);
              }
              readBatch();
            },
            () => resolve()
          );
        };
        readBatch();
      });
    }
  };

  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  if (entries.length > 0) {
    for (const entry of entries) {
      await readEntry(entry, '');
    }
  } else {
    const rawFiles = Array.from(dataTransfer.files || []).filter(predicate);
    for (const f of rawFiles) {
      collected.push({ file: f, relativePath: getRelativePath(f) });
    }
  }

  collected.sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true })
  );

  let folderName = rootFolderName;
  if (!folderName) {
    const nested = collected.find((item) => item.relativePath.includes('/'));
    folderName = nested ? nested.relativePath.split('/')[0] : `Batch (${collected.length} ${fallbackNoun})`;
  }

  return {
    files: collected,
    folderName,
  };
}

export async function readDroppedItems(
  dataTransfer: DataTransfer
): Promise<{ files: DetectedImageFile[]; folderName: string }> {
  return readDroppedFilesByPredicate(dataTransfer, isSupportedImageFile, 'files');
}

function loadImageElement(file: Blob, filename: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Unable to decode ${filename}`));
    };
    img.src = url;
  });
}

function encodeNormalizedJpeg(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxDim: number,
  quality: number
): string {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);

  let scale = 1;
  const longest = Math.max(safeW, safeH);
  if (longest > maxDim) {
    scale = maxDim / longest;
  } else if (longest < 128) {
    scale = Math.min(8, 256 / longest);
  }

  const drawW = Math.max(1, Math.round(safeW * scale));
  const drawH = Math.max(1, Math.round(safeH * scale));
  const canvasW = Math.max(64, drawW);
  const canvasH = Math.max(64, drawH);

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;

  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';

    const offsetX = Math.floor((canvasW - drawW) / 2);
    const offsetY = Math.floor((canvasH - drawH) / 2);
    ctx.drawImage(source, offsetX, offsetY, drawW, drawH);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    return dataUrl.split(',')[1] || '';
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Scans up to the first 6 MB of RAW / PSD / EPS / AI / PDF / TIFF files
 * for an embedded JPEG preview thumbnail so AI vision models still see the real artwork.
 */
async function extractEmbeddedJpegPreview(file: File): Promise<Blob | null> {
  try {
    const sliceBytes = new Uint8Array(await file.slice(0, Math.min(file.size, 1_500_000)).arrayBuffer());
    for (let i = 0; i < sliceBytes.length - 4; i++) {
      if (sliceBytes[i] === 0xff && sliceBytes[i + 1] === 0xd8 && sliceBytes[i + 2] === 0xff) {
        const searchLimit = Math.min(sliceBytes.length - 1, i + 250_000);
        for (let j = i + 4096; j < searchLimit; j++) {
          if (sliceBytes[j] === 0xff && sliceBytes[j + 1] === 0xd9) {
            const candidate = new Blob([sliceBytes.subarray(i, j + 2)], { type: 'image/jpeg' });
            try {
              const bmp = await createImageBitmap(candidate);
              const valid = bmp.width >= 64 && bmp.height >= 64;
              bmp.close();
              if (valid) return candidate;
            } catch {
              // continue scanning
            }
            break;
          }
        }
      }
    }
  } catch {
    // ignore scan errors
  }
  return null;
}

export function renderFallbackDescriptorJpeg(file: File, kindLabel: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = 420;
  canvas.height = 240;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = '#0f1014';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 2;
    ctx.strokeRect(12, 12, canvas.width - 24, canvas.height - 24);

    const ext = (file.name.split('.').pop() || 'FILE').toUpperCase();
    const stem = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();

    ctx.fillStyle = '#ef4444';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(`${kindLabel} (${ext})`, 28, 60);

    ctx.fillStyle = '#f4f4f5';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(stem.slice(0, 38) || file.name.slice(0, 38), 28, 118);

    ctx.fillStyle = '#a1a1aa';
    ctx.font = '14px monospace';
    ctx.fillText(`File: ${file.name.slice(0, 44)}`, 28, 162);
    ctx.fillText(`Size: ${Math.max(1, Math.round(file.size / 1024))} KB`, 28, 190);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    return dataUrl.split(',')[1] || '';
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Normalizes any image, vector, RAW, PSD, PDF, or design file into a compact JPEG for AI analysis.
 * Never drops non-browser formats: falls back to embedded JPEG preview extraction or descriptor visual.
 */
export async function compressImageForAI(file: File): Promise<{ base64: string; mimeType: string }> {
  const MAX_BASE64_CHARS = 1_800_000;
  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;

  try {
    let source: CanvasImageSource;
    let srcW: number;
    let srcH: number;

    try {
      bitmap = await createImageBitmap(file);
      source = bitmap;
      srcW = bitmap.width || 1024;
      srcH = bitmap.height || 1024;
    } catch {
      try {
        imgEl = await loadImageElement(file, file.name);
        source = imgEl;
        srcW = imgEl.naturalWidth || imgEl.width || 1024;
        srcH = imgEl.naturalHeight || imgEl.height || 1024;
      } catch {
        const embeddedPreview = await extractEmbeddedJpegPreview(file);
        if (!embeddedPreview) {
          throw new Error('No native or embedded preview');
        }
        bitmap = await createImageBitmap(embeddedPreview);
        source = bitmap;
        srcW = bitmap.width || 640;
        srcH = bitmap.height || 480;
      }
    }

    const passes: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 512, quality: 0.65 },
      { maxDim: 384, quality: 0.5 },
    ];

    for (const pass of passes) {
      const base64 = encodeNormalizedJpeg(source, srcW, srcH, pass.maxDim, pass.quality);
      if (base64.length > 0 && base64.length <= MAX_BASE64_CHARS) {
        return { base64, mimeType: 'image/jpeg' };
      }
    }

    const finalBase64 = encodeNormalizedJpeg(source, srcW, srcH, 384, 0.45);
    if (finalBase64.length > 0) {
      return { base64: finalBase64, mimeType: 'image/jpeg' };
    }
  } catch {
    // Non-raster / vector / RAW / archive fallback so NO file is ever skipped
  } finally {
    if (bitmap) {
      bitmap.close();
    }
    if (imgEl) {
      imgEl.src = '';
    }
  }

  const descriptorBase64 = renderFallbackDescriptorJpeg(file, 'STOCK ASSET');
  if (descriptorBase64) {
    return { base64: descriptorBase64, mimeType: 'image/jpeg' };
  }
  throw new Error(`Unable to prepare preview for ${file.name}`);
}
