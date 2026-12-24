import JSZip from 'jszip';

export interface DecodedVisualResult {
  base64: string;
  mimeType: string;
}

const IMAGE_IN_ZIP_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']);
const MAX_SCAN_BYTES = 40 * 1024 * 1024;
const MAX_DECODE_FILE_BYTES = 180 * 1024 * 1024;
const EXOTIC_DECODE_TIMEOUT_MS = 6500;

let pdfWorkerConfigured = false;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`Timed out decoding ${label}`)), ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function encodeCanvasToJpegBase64(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxDim = 512,
  quality = 0.68
): string {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);
  const longest = Math.max(safeW, safeH);
  let scale = 1;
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
    if (!ctx) return '';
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

async function decodeBitmapBlobToBase64(blob: Blob): Promise<string | null> {
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    if (bmp.width < 32 || bmp.height < 32) return null;
    const base64 = encodeCanvasToJpegBase64(bmp, bmp.width, bmp.height, 512, 0.68);
    return base64 || null;
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
}

/**
 * Scans across up to 40 MB of a binary file in fast chunks to find an embedded JPEG preview
 * (handles PSD, PSB, AI, PDF, EPS, RAW, DNG, CR2, NEF, ARW, TIFF, etc.).
 */
export async function scanEmbeddedJpegPreviewBase64(file: File | Blob): Promise<string | null> {
  const totalBytes = Math.min(file.size, MAX_SCAN_BYTES);
  if (totalBytes < 4096) return null;

  const CHUNK_SIZE = 4 * 1024 * 1024;
  const OVERLAP = 2 * 1024 * 1024;
  const MIN_JPEG_BYTES = 3072;
  const MAX_JPEG_BYTES = 2 * 1024 * 1024;

  for (let offset = 0; offset < totalBytes; offset += CHUNK_SIZE) {
    const end = Math.min(totalBytes, offset + CHUNK_SIZE + (offset + CHUNK_SIZE < totalBytes ? OVERLAP : 0));
    const buf = new Uint8Array(await file.slice(offset, end).arrayBuffer());

    let bestCandidate: Blob | null = null;
    let bestSize = 0;

    for (let i = 0; i < buf.length - 4; i++) {
      // JPEG SOI marker followed by valid APP/DQT/SOF marker
      if (buf[i] === 0xff && buf[i + 1] === 0xd8 && buf[i + 2] === 0xff) {
        const nextByte = buf[i + 3];
        if (nextByte < 0xc0 || nextByte > 0xfe) continue;

        const searchLimit = Math.min(buf.length - 1, i + MAX_JPEG_BYTES);
        for (let j = i + MIN_JPEG_BYTES; j < searchLimit; j++) {
          if (buf[j] === 0xff && buf[j + 1] === 0xd9) {
            const len = j + 2 - i;
            if (len > bestSize) {
              const candidate = new Blob([buf.subarray(i, j + 2)], { type: 'image/jpeg' });
              const b64 = await decodeBitmapBlobToBase64(candidate);
              if (b64) {
                bestCandidate = candidate;
                bestSize = len;
                // If we found a clear >= 16 KB preview, return immediately for speed!
                if (len >= 16_384) return b64;
              }
            }
            break;
          }
        }
      }
    }

    if (bestCandidate) {
      const b64 = await decodeBitmapBlobToBase64(bestCandidate);
      if (b64) return b64;
    }
  }

  return null;
}

/**
 * Extracts text hints (PostScript %%Title / %%Keywords / XMP dc:title) from EPS/AI/PDF/SVG/text files
 * when no raster preview exists, so even text-only or vector-only files produce accurate metadata.
 */
export async function extractEmbeddedMetadataHints(file: File): Promise<string[]> {
  try {
    const sampleSize = Math.min(file.size, 262_144);
    const text = await file.slice(0, sampleSize).text();
    const hints: string[] = [];

    const patterns = [
      /%%Title:\s*(.+)/i,
      /%%Subject:\s*(.+)/i,
      /%%Keywords:\s*(.+)/i,
      /\/Title\s*\(([^)]{2,120})\)/i,
      /<dc:title[^>]*>[\s\S]*?<rdf:li[^>]*>([^<]{2,120})<\/rdf:li>/i,
      /<dc:description[^>]*>[\s\S]*?<rdf:li[^>]*>([^<]{2,160})<\/rdf:li>/i,
    ];

    for (const re of patterns) {
      const m = text.match(re);
      if (m?.[1]) {
        const cleaned = m[1].replace(/[()[\]{}\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleaned && cleaned.length >= 2 && !hints.includes(cleaned)) {
          hints.push(cleaned.slice(0, 90));
        }
      }
    }
    return hints;
  } catch {
    return [];
  }
}

async function decodePsdToBase64(file: File): Promise<string | null> {
  if (file.size > MAX_DECODE_FILE_BYTES) {
    return scanEmbeddedJpegPreviewBase64(file);
  }
  try {
    const [{ readPsd }, buffer] = await Promise.all([
      import('ag-psd'),
      file.arrayBuffer(),
    ]);

    // First try ultra-fast thumbnail / composite read without decoding individual layer pixel buffers
    const psd = readPsd(buffer, {
      skipLayerImageData: true,
      skipThumbnail: false,
      skipCompositeImageData: false,
    });

    if (psd.canvas && psd.canvas.width > 0 && psd.canvas.height > 0) {
      const b64 = encodeCanvasToJpegBase64(
        psd.canvas as HTMLCanvasElement,
        psd.canvas.width,
        psd.canvas.height,
        512,
        0.68
      );
      if (b64) return b64;
    }

    const thumb = psd.imageResources?.thumbnail;
    if (thumb && thumb.width > 0 && thumb.height > 0) {
      const b64 = encodeCanvasToJpegBase64(
        thumb as HTMLCanvasElement,
        thumb.width,
        thumb.height,
        512,
        0.68
      );
      if (b64) return b64;
    }
  } catch {
    // Fallback to raw embedded JPEG preview scan
  }
  return scanEmbeddedJpegPreviewBase64(file);
}

async function decodeTiffBytesToBase64(bytes: ArrayBuffer): Promise<string | null> {
  try {
    const UTIF = (await import('utif2')).default ?? (await import('utif2'));
    const ifds = UTIF.decode(bytes);
    if (!ifds || ifds.length === 0) return null;
    const first = ifds[0];
    UTIF.decodeImage(bytes, first);
    const rgba = UTIF.toRGBA8(first);
    const w = first.width || 0;
    const h = first.height || 0;
    if (w <= 0 || h <= 0 || !rgba || rgba.length === 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const imgData = new ImageData(new Uint8ClampedArray(rgba), w, h);
      ctx.putImageData(imgData, 0, 0);
      const b64 = encodeCanvasToJpegBase64(canvas, w, h, 512, 0.68);
      return b64 || null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return null;
  }
}

async function decodePdfOrAiToBase64(file: File): Promise<string | null> {
  try {
    const [pdfjs, workerMod, buffer] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      file.arrayBuffer(),
    ]);

    if (!pdfWorkerConfigured) {
      pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
      pdfWorkerConfigured = true;
    }

    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
    });
    const doc = await loadingTask.promise;
    try {
      const page = await doc.getPage(1);
      const baseViewport = page.getViewport({ scale: 1 });
      const longest = Math.max(baseViewport.width, baseViewport.height, 1);
      const scale = Math.min(2, 512 / longest);
      const viewport = page.getViewport({ scale: Math.max(0.25, scale) });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(64, Math.round(viewport.width));
      canvas.height = Math.max(64, Math.round(viewport.height));
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({
          canvas,
          canvasContext: ctx,
          viewport,
          intent: 'display',
        }).promise;
        const b64 = encodeCanvasToJpegBase64(canvas, canvas.width, canvas.height, 512, 0.68);
        return b64 || null;
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    } finally {
      await loadingTask.destroy();
    }
  } catch {
    // Non-PDF-compatible older .ai or malformed PDF -> fall through to embedded JPEG scanner
    return scanEmbeddedJpegPreviewBase64(file);
  }
}

async function decodeEpsToBase64(file: File): Promise<string | null> {
  // Check DOS EPS binary header: 0xC5 0xD0 0xD3 0xC6 may embed a TIFF preview at offset [20..24] length [24..28]
  try {
    const header = new Uint8Array(await file.slice(0, Math.min(32, file.size)).arrayBuffer());
    if (
      header.length >= 28 &&
      header[0] === 0xc5 &&
      header[1] === 0xd0 &&
      header[2] === 0xd3 &&
      header[3] === 0xc6
    ) {
      const view = new DataView(header.buffer);
      const tiffOffset = view.getUint32(20, true);
      const tiffLength = view.getUint32(24, true);
      if (tiffOffset > 0 && tiffLength > 64 && tiffOffset + tiffLength <= file.size) {
        const tiffBytes = await file.slice(tiffOffset, tiffOffset + tiffLength).arrayBuffer();
        const b64 = await decodeTiffBytesToBase64(tiffBytes);
        if (b64) return b64;
      }
    }
  } catch {
    // continue to JPEG scan
  }
  return scanEmbeddedJpegPreviewBase64(file);
}

async function decodeZipPreviewToBase64(file: File): Promise<string | null> {
  if (file.size > MAX_DECODE_FILE_BYTES) return null;
  try {
    const zip = await JSZip.loadAsync(file);
    const entries = Object.values(zip.files).filter((e) => !e.dir);

    // Prefer direct preview raster image inside the ZIP archive
    const imageEntry = entries.find((e) => {
      const ext = e.name.split('.').pop()?.toLowerCase() || '';
      return IMAGE_IN_ZIP_EXT.has(ext) && !e.name.startsWith('__MACOSX');
    });
    if (imageEntry) {
      const blob = await imageEntry.async('blob');
      const b64 = await decodeBitmapBlobToBase64(blob);
      if (b64) return b64;
    }

    // Fallback: inspect PSD / PDF / AI / EPS / TIFF inside the ZIP
    const designEntry = entries.find((e) => {
      const ext = e.name.split('.').pop()?.toLowerCase() || '';
      return ['psd', 'psb', 'pdf', 'ai', 'eps', 'tif', 'tiff'].includes(ext) && !e.name.startsWith('__MACOSX');
    });
    if (designEntry) {
      const blob = await designEntry.async('blob');
      const nestedFile = new File([blob], designEntry.name);
      return decodeNonNativeFileToBase64(nestedFile);
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * Decodes non-browser-native design, vector, document, archive, or RAW files
 * (.psd, .psb, .ai, .pdf, .eps, .tif, .tiff, .zip, etc.) into a compact JPEG base64 string.
 * Returns null if no visual preview exists (caller falls back to descriptor JPEG).
 */
export async function decodeNonNativeFileToBase64(file: File): Promise<string | null> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  const run = async (): Promise<string | null> => {
    if (ext === 'psd' || ext === 'psb') {
      return decodePsdToBase64(file);
    }
    if (ext === 'pdf' || ext === 'ai') {
      return decodePdfOrAiToBase64(file);
    }
    if (ext === 'tif' || ext === 'tiff') {
      const buf = file.size <= MAX_DECODE_FILE_BYTES ? await file.arrayBuffer() : null;
      if (buf) {
        const b64 = await decodeTiffBytesToBase64(buf);
        if (b64) return b64;
      }
      return scanEmbeddedJpegPreviewBase64(file);
    }
    if (ext === 'eps') {
      return decodeEpsToBase64(file);
    }
    if (ext === 'zip') {
      return decodeZipPreviewToBase64(file);
    }
    return scanEmbeddedJpegPreviewBase64(file);
  };

  try {
    return await withTimeout(run(), EXOTIC_DECODE_TIMEOUT_MS, file.name);
  } catch {
    return null;
  }
}
