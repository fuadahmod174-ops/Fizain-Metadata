const SUPPORTED_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'avif',
  'tif',
  'tiff',
  'svg',
]);

export interface DetectedImageFile {
  file: File;
  relativePath: string;
}

export function isSupportedImageFile(file: File): boolean {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (SUPPORTED_EXTENSIONS.has(ext)) {
    return true;
  }
  if (file.type && file.type.startsWith('image/')) {
    return true;
  }
  return false;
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
  return `Batch (${items.length} images)`;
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
  fallbackNoun = 'images'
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
  return readDroppedFilesByPredicate(dataTransfer, isSupportedImageFile, 'images');
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Unable to decode ${file.name}`));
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
    // Upscale tiny icons/thumbnails so vision encoders can read details clearly
    scale = Math.min(8, 256 / longest);
  }

  const drawW = Math.max(1, Math.round(safeW * scale));
  const drawH = Math.max(1, Math.round(safeH * scale));

  // Ensure both dimensions are >= 64px (many vision models reject < 28px strips/icons)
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
 * Normalizes any image dimension or file size into a compact, vision-API-compatible JPEG:
 * - Handles huge multi-megapixel files, tiny icons (< 64px), and ultra-wide banners
 * - Enforces <= ~1.8MB base64 payload so all providers upload & decode fast
 * - Immediately closes decoded bitmaps and clears canvas buffers to keep memory flat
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
      imgEl = await loadImageElement(file);
      source = imgEl;
      srcW = imgEl.naturalWidth || imgEl.width || 1024;
      srcH = imgEl.naturalHeight || imgEl.height || 1024;
    }

    const passes: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 640, quality: 0.72 },
      { maxDim: 512, quality: 0.56 },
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
    throw new Error(`Empty image output for ${file.name}`);
  } catch (decodeErr) {
    // Only pass raw bytes when browser cannot decode (e.g. non-Safari TIFF) AND file is within provider payload limits
    if (file.size <= 3 * 1024 * 1024) {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return {
        base64: btoa(binary),
        mimeType: file.type || 'image/jpeg',
      };
    }
    const ext = file.name.split('.').pop()?.toUpperCase() || 'image';
    throw new Error(
      decodeErr instanceof Error
        ? `${decodeErr.message} (oversized ${ext} could not be resized in browser)`
        : `Oversized ${ext} image could not be decoded in browser`
    );
  } finally {
    if (bitmap) {
      bitmap.close();
    }
    if (imgEl) {
      imgEl.src = '';
    }
  }
}
