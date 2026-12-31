import type { PreviewSourceKind } from './universalFileDecoder';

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

const STANDARD_RASTER_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']);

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

export interface EncodedPreviewResult {
  base64: string;
  mimeType: string;
  previewSource?: PreviewSourceKind;
  hasTransparency?: boolean;
}

// Bounded browser-memory LRU preview cache (keeps decoded EPS/AI/PSD/image previews in RAM
// so retries, re-runs, and batch workers hit memory instantaneously without re-decoding).
const MAX_PREVIEW_CACHE_ITEMS = 1200;
const MAX_PREVIEW_CACHE_CHARS = 48 * 1024 * 1024;
const previewMemoryCache = new Map<string, EncodedPreviewResult>();
const inFlightPreviewDecode = new Map<string, Promise<EncodedPreviewResult>>();
let cachedPreviewChars = 0;

function makePreviewCacheKey(file: File): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

export function getCachedPreview(file: File): EncodedPreviewResult | null {
  if (file.size <= 0) return null;
  const key = makePreviewCacheKey(file);
  const hit = previewMemoryCache.get(key);
  if (!hit) return null;
  // Refresh LRU order
  previewMemoryCache.delete(key);
  previewMemoryCache.set(key, hit);
  return hit;
}

function setCachedPreview(file: File, value: EncodedPreviewResult): void {
  if (file.size <= 0 || !value.base64) return;
  const key = makePreviewCacheKey(file);
  const prev = previewMemoryCache.get(key);
  if (prev) {
    cachedPreviewChars -= prev.base64.length;
    previewMemoryCache.delete(key);
  }
  previewMemoryCache.set(key, value);
  cachedPreviewChars += value.base64.length;

  while (
    previewMemoryCache.size > MAX_PREVIEW_CACHE_ITEMS ||
    cachedPreviewChars > MAX_PREVIEW_CACHE_CHARS
  ) {
    const oldestKey = previewMemoryCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = previewMemoryCache.get(oldestKey);
    if (oldest) cachedPreviewChars -= oldest.base64.length;
    previewMemoryCache.delete(oldestKey);
  }
}

export function clearImagePreviewCache(): void {
  previewMemoryCache.clear();
  inFlightPreviewDecode.clear();
  cachedPreviewChars = 0;
}

export function getDetectedFileName(item: DetectedImageFile): string {
  return item.file?.name || item.name || item.relativePath.split('/').pop() || 'file';
}

export function getDetectedFileSize(item: DetectedImageFile): number {
  return item.file?.size ?? item.size ?? 0;
}

export function isCsvFile(file: File): boolean {
  const lower = (file.name || '').toLowerCase();
  return lower.endsWith('.csv') || file.type === 'text/csv';
}

export function isIgnoredSystemFile(file: File): boolean {
  const name = file.name || '';
  const lower = name.toLowerCase();
  return !name || IGNORED_SYSTEM_FILES.has(lower) || name.startsWith('._');
}

export function isSupportedImageFile(file: File): boolean {
  if (isIgnoredSystemFile(file) || isCsvFile(file)) {
    return false;
  }
  return true;
}

export function getRelativePath(file: File): string {
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  const raw = rel && rel.length > 0 ? rel : file.name;
  return raw.replace(/\\/g, '/');
}

export function extractFolderName(items: DetectedImageFile[]): string {
  for (const item of items) {
    const normalized = item.relativePath.replace(/\\/g, '/');
    if (normalized.includes('/')) {
      return normalized.split('/')[0];
    }
  }
  return `Batch (${items.length} files)`;
}

export function isDirectSelectedFolderFile(relativePath: string): boolean {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length <= 2;
}

export interface FolderInspectionResult {
  files: DetectedImageFile[];
  folderName: string;
  skippedCsvCount: number;
  skippedSubfolderCount: number;
  skippedSystemCount: number;
  rawFiles: File[];
}

export function inspectFolderFiles(
  rawFiles: File[],
  options?: { skipCsv?: boolean; rootOnly?: boolean; fallbackNoun?: string }
): FolderInspectionResult {
  const skipCsv = options?.skipCsv ?? true;
  const rootOnly = options?.rootOnly ?? true;
  const fallbackNoun = options?.fallbackNoun ?? 'files';

  const accepted: DetectedImageFile[] = [];
  let skippedCsvCount = 0;
  let skippedSubfolderCount = 0;
  let skippedSystemCount = 0;
  let detectedRootFolder = '';

  for (const file of rawFiles) {
    if (isIgnoredSystemFile(file)) {
      skippedSystemCount += 1;
      continue;
    }
    const rel = getRelativePath(file);
    if (!detectedRootFolder && rel.includes('/')) {
      detectedRootFolder = rel.split('/')[0];
    }
    if (rootOnly && !isDirectSelectedFolderFile(rel)) {
      skippedSubfolderCount += 1;
      continue;
    }
    if (skipCsv && isCsvFile(file)) {
      skippedCsvCount += 1;
      continue;
    }
    accepted.push({ file, relativePath: rel });
  }

  accepted.sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true })
  );

  return {
    files: accepted,
    folderName:
      detectedRootFolder ||
      (accepted.length > 0 ? `Selected (${accepted.length} ${fallbackNoun})` : 'Empty Folder'),
    skippedCsvCount,
    skippedSubfolderCount,
    skippedSystemCount,
    rawFiles,
  };
}

export function normalizeSelectedFiles(rawFiles: File[]): DetectedImageFile[] {
  return inspectFolderFiles(rawFiles, { skipCsv: true, rootOnly: true }).files;
}

export async function readDroppedFolderDetailed(
  dataTransfer: DataTransfer,
  options?: { skipCsv?: boolean; rootOnly?: boolean; fallbackNoun?: string }
): Promise<FolderInspectionResult> {
  const skipCsv = options?.skipCsv ?? true;
  const rootOnly = options?.rootOnly ?? true;
  const fallbackNoun = options?.fallbackNoun ?? 'files';

  const items = Array.from(dataTransfer.items || []);
  const rawCollected: Array<{ file: File; rel: string }> = [];
  let rootFolderName = '';
  let skippedSubfolderCount = 0;
  let skippedCsvCount = 0;
  let skippedSystemCount = 0;

  const readEntry = async (
    entry: FileSystemEntry,
    parentPath: string,
    depth: number
  ): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      await new Promise<void>((resolve) => {
        fileEntry.file(
          (file) => {
            const rel = (parentPath ? `${parentPath}/${file.name}` : file.name).replace(/\\/g, '/');
            rawCollected.push({ file, rel });
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      if (depth === 0) {
        if (!rootFolderName) rootFolderName = entry.name;
      } else if (rootOnly) {
        skippedSubfolderCount += 1;
        return;
      }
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
                if (child.isFile) {
                  await readEntry(child, nextPath, depth + 1);
                } else if (child.isDirectory) {
                  await readEntry(child, nextPath, depth + 1);
                }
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
      await readEntry(entry, '', 0);
    }
  } else {
    for (const f of Array.from(dataTransfer.files || [])) {
      rawCollected.push({ file: f, rel: getRelativePath(f) });
    }
  }

  const accepted: DetectedImageFile[] = [];
  const rawFiles: File[] = [];

  for (const { file, rel } of rawCollected) {
    if (isIgnoredSystemFile(file)) {
      skippedSystemCount += 1;
      continue;
    }
    rawFiles.push(file);
    if (rootOnly && !isDirectSelectedFolderFile(rel)) {
      skippedSubfolderCount += 1;
      continue;
    }
    if (skipCsv && isCsvFile(file)) {
      skippedCsvCount += 1;
      continue;
    }
    accepted.push({ file, relativePath: rel });
  }

  accepted.sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true })
  );

  return {
    files: accepted,
    folderName:
      rootFolderName ||
      extractFolderName(accepted) ||
      `Batch (${accepted.length} ${fallbackNoun})`,
    skippedCsvCount,
    skippedSubfolderCount,
    skippedSystemCount,
    rawFiles,
  };
}

export async function readDroppedFilesByPredicate(
  dataTransfer: DataTransfer,
  predicate: (file: File) => boolean,
  fallbackNoun = 'files'
): Promise<{ files: DetectedImageFile[]; folderName: string }> {
  const detailed = await readDroppedFolderDetailed(dataTransfer, {
    skipCsv: false,
    rootOnly: true,
    fallbackNoun,
  });
  const filtered = detailed.files.filter((item) => !item.file || predicate(item.file));
  return {
    files: filtered,
    folderName: detailed.folderName,
  };
}

export async function readDroppedItems(
  dataTransfer: DataTransfer
): Promise<{ files: DetectedImageFile[]; folderName: string }> {
  return readDroppedFilesByPredicate(dataTransfer, isSupportedImageFile, 'files');
}

function withDecodeTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

const ALPHA_CAPABLE_IMAGE_EXTS = new Set(['png', 'webp', 'gif', 'svg', 'ico', 'tif', 'tiff', 'psd', 'psb']);

function detectCanvasSourceTransparency(
  source: CanvasImageSource,
  srcW: number,
  srcH: number
): boolean {
  const sampleW = Math.max(1, Math.min(48, Math.round(srcW || 48)));
  const sampleH = Math.max(1, Math.min(48, Math.round(srcH || 48)));
  const canvas = document.createElement('canvas');
  canvas.width = sampleW;
  canvas.height = sampleH;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.clearRect(0, 0, sampleW, sampleH);
    ctx.drawImage(source, 0, 0, sampleW, sampleH);
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function loadImageElement(file: Blob, filename: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      URL.revokeObjectURL(url);
      if (err) {
        img.src = '';
        reject(err);
      } else {
        resolve(img);
      }
    };
    const timer = window.setTimeout(() => {
      finish(new Error(`Timed out decoding ${filename}`));
    }, 5000);
    img.onload = () => finish();
    img.onerror = () => finish(new Error(`Unable to decode ${filename}`));
    img.src = url;
  });
}

function uint8ToBase64Fast(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

async function encodeNormalizedJpegFast(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxDim: number,
  quality: number
): Promise<string> {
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
  const offsetX = Math.floor((canvasW - drawW) / 2);
  const offsetY = Math.floor((canvasH - drawH) / 2);

  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const offscreen = new OffscreenCanvas(canvasW, canvasH);
      const ctx = offscreen.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvasW, canvasH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'medium';
        ctx.drawImage(source, offsetX, offsetY, drawW, drawH);
        const blob = await offscreen.convertToBlob({ type: 'image/jpeg', quality });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return uint8ToBase64Fast(bytes);
      }
    } catch {
      // fall back to HTMLCanvasElement
    }
  }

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
    ctx.drawImage(source, offsetX, offsetY, drawW, drawH);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    return dataUrl.split(',')[1] || '';
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function renderFallbackDescriptorJpeg(
  file: File,
  kindLabel: string,
  extraHints: string[] = []
): string {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 270;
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
    ctx.fillText(`${kindLabel} (${ext})`, 28, 56);

    ctx.fillStyle = '#f4f4f5';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(stem.slice(0, 42) || file.name.slice(0, 42), 28, 108);

    ctx.fillStyle = '#a1a1aa';
    ctx.font = '13px monospace';
    ctx.fillText(`File: ${file.name.slice(0, 48)}`, 28, 148);
    ctx.fillText(`Size: ${Math.max(1, Math.round(file.size / 1024))} KB`, 28, 174);

    if (extraHints.length > 0) {
      ctx.fillStyle = '#e4e4e7';
      ctx.font = '13px sans-serif';
      ctx.fillText(`Info: ${extraHints[0].slice(0, 52)}`, 28, 210);
      if (extraHints[1]) {
        ctx.fillStyle = '#d4d4d8';
        ctx.fillText(`${extraHints[1].slice(0, 58)}`, 28, 234);
      }
    }

    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    return dataUrl.split(',')[1] || '';
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

const NON_NATIVE_DESIGN_EXTS = new Set([
  'psd',
  'psb',
  'ai',
  'pdf',
  'eps',
  'tif',
  'tiff',
  'zip',
  'raw',
  'cr2',
  'cr3',
  'nef',
  'arw',
  'dng',
  'orf',
  'rw2',
  'heic',
  'heif',
]);

async function decodeFileToPreviewUncached(file: File): Promise<EncodedPreviewResult> {
  const MAX_BASE64_CHARS = 1_800_000;
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  // Fast path: real decoder for PSD/PSB/AI/PDF/EPS/TIFF/ZIP/RAW so we never stall on failing <img> decode
  if (NON_NATIVE_DESIGN_EXTS.has(ext)) {
    try {
      const { decodeNonNativeFileToResult, extractEmbeddedMetadataHints } = await import(
        './universalFileDecoder'
      );
      const decoded = await decodeNonNativeFileToResult(file);
      if (decoded?.base64) {
        return {
          base64: decoded.base64,
          mimeType: decoded.mimeType,
          previewSource: decoded.source,
        };
      }
      const hints = await extractEmbeddedMetadataHints(file);
      const fallbackWithHints = renderFallbackDescriptorJpeg(file, 'STOCK ASSET', hints);
      if (fallbackWithHints) {
        return { base64: fallbackWithHints, mimeType: 'image/jpeg' };
      }
    } catch {
      // fall through
    }
  }

  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;

  try {
    let source: CanvasImageSource;
    let srcW: number;
    let srcH: number;

    try {
      // Hardware/native downscaled decode skips allocating huge multi-MB full-res bitmaps in RAM!
      const rawBitmapPromise = STANDARD_RASTER_EXTS.has(ext)
        ? createImageBitmap(file, {
            resizeWidth: 512,
            resizeQuality: 'medium',
          }).catch(() => createImageBitmap(file))
        : createImageBitmap(file);
      bitmap = await withDecodeTimeout(rawBitmapPromise, 4500, `Timed out decoding ${file.name}`);
      source = bitmap;
      srcW = bitmap.width || 512;
      srcH = bitmap.height || 512;
    } catch {
      imgEl = await loadImageElement(file, file.name);
      source = imgEl;
      srcW = imgEl.naturalWidth || imgEl.width || 512;
      srcH = imgEl.naturalHeight || imgEl.height || 512;
    }

    const hasTransparency = ALPHA_CAPABLE_IMAGE_EXTS.has(ext)
      ? detectCanvasSourceTransparency(source, srcW, srcH)
      : false;

    const base64 = await encodeNormalizedJpegFast(source, srcW, srcH, 512, 0.72);
    if (base64.length > 0 && base64.length <= MAX_BASE64_CHARS) {
      return { base64, mimeType: 'image/jpeg', previewSource: 'native', hasTransparency };
    }

    const compactBase64 = await encodeNormalizedJpegFast(source, srcW, srcH, 448, 0.62);
    if (compactBase64.length > 0) {
      return { base64: compactBase64, mimeType: 'image/jpeg', previewSource: 'native', hasTransparency };
    }
  } catch {
    try {
      const { decodeNonNativeFileToResult, extractEmbeddedMetadataHints } = await import(
        './universalFileDecoder'
      );
      const decoded = await decodeNonNativeFileToResult(file);
      if (decoded?.base64) {
        return {
          base64: decoded.base64,
          mimeType: decoded.mimeType,
          previewSource: decoded.source,
        };
      }
      const hints = await extractEmbeddedMetadataHints(file);
      const descriptor = renderFallbackDescriptorJpeg(file, 'STOCK ASSET', hints);
      if (descriptor) {
        return { base64: descriptor, mimeType: 'image/jpeg' };
      }
    } catch {
      // fall through
    }
  } finally {
    if (bitmap) bitmap.close();
    if (imgEl) imgEl.src = '';
  }

  const descriptorBase64 = renderFallbackDescriptorJpeg(file, 'STOCK ASSET');
  if (descriptorBase64) {
    return { base64: descriptorBase64, mimeType: 'image/jpeg' };
  }
  throw new Error(`Unable to prepare preview for ${file.name}`);
}

/**
 * Normalizes ANY image, vector, PSD, PSB, AI, PDF, EPS, TIFF, ZIP, RAW, or design file into a
 * compact JPEG using the bounded browser-memory LRU cache and hardware-accelerated decoding.
 */
export async function compressImageForAI(file: File): Promise<EncodedPreviewResult> {
  const cached = getCachedPreview(file);
  if (cached) return cached;

  const key = file.size > 0 ? makePreviewCacheKey(file) : '';
  if (key) {
    const existing = inFlightPreviewDecode.get(key);
    if (existing) return existing;
  }

  const promise = withDecodeTimeout(
    decodeFileToPreviewUncached(file),
    10000,
    `Preview decode timeout for ${file.name}`
  )
    .catch((): EncodedPreviewResult => {
      const descriptor = renderFallbackDescriptorJpeg(file, 'STOCK ASSET');
      if (descriptor) {
        return { base64: descriptor, mimeType: 'image/jpeg', hasTransparency: false };
      }
      throw new Error(`Unable to prepare preview for ${file.name}`);
    })
    .then((result) => {
      if (file.size > 0) {
        setCachedPreview(file, result);
      }
      return result;
    })
    .finally(() => {
      if (key) inFlightPreviewDecode.delete(key);
    });

  if (key) {
    inFlightPreviewDecode.set(key, promise);
  }
  return promise;
}

/**
 * Background-warms previews straight into browser RAM right after folder selection
 * so clicking Start analyzes EPS/AI/PSD/image files immediately in seconds.
 */
export function prewarmImagePreviewsInBrowserMemory(
  items: DetectedImageFile[],
  options?: { shouldAbort?: () => boolean; maxItems?: number }
): void {
  const files = items
    .map((item) => item.file)
    .filter((f): f is File => Boolean(f && f.size > 0))
    .slice(0, options?.maxItems ?? 5000);

  if (files.length === 0) return;

  let cursor = 0;
  const workerCount = Math.min(16, files.length);

  const runWorker = async () => {
    let processed = 0;
    while (!options?.shouldAbort?.()) {
      const idx = cursor++;
      if (idx >= files.length) break;
      const file = files[idx];
      if (getCachedPreview(file)) continue;
      await compressImageForAI(file).catch(() => undefined);
      processed += 1;
      if (processed % 12 === 0) {
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }
  };

  for (let i = 0; i < workerCount; i++) {
    void runWorker();
  }
}
