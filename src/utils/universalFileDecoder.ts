import JSZip from 'jszip';

export type PreviewSourceKind =
  | 'xmp'
  | 'tiff'
  | 'ai7'
  | 'begin_preview'
  | '8bim'
  | 'pdf_render'
  | 'psd_composite'
  | 'psd_thumb'
  | 'embedded_jpeg'
  | 'ps_vector'
  | 'zip_image'
  | 'native';

export interface DecodedVisualResult {
  base64: string;
  mimeType: string;
  source?: PreviewSourceKind;
}

const IMAGE_IN_ZIP_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']);
const MAX_SCAN_BYTES = 48 * 1024 * 1024;
const MAX_DECODE_FILE_BYTES = 180 * 1024 * 1024;
const EXOTIC_DECODE_TIMEOUT_MS = 8500;
const XMP_HEAD_BYTES = 2 * 1024 * 1024;
const XMP_TAIL_BYTES = 1536 * 1024;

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
  quality = 0.66
): string {
  const safeW = Math.max(1, srcW);
  const safeH = Math.max(1, srcH);
  const longest = Math.max(safeW, safeH);
  let scale = 1;
  if (longest > maxDim) {
    scale = maxDim / longest;
  } else if (longest < 160) {
    scale = Math.min(8, 320 / longest);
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

async function decodeBitmapBlobToBase64(
  blob: Blob,
  minDim = 32,
  maxDim = 512,
  quality = 0.66
): Promise<{ base64: string; width: number; height: number } | null> {
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    if (bmp.width < minDim || bmp.height < minDim) return null;
    const base64 = encodeCanvasToJpegBase64(bmp, bmp.width, bmp.height, maxDim, quality);
    if (!base64) return null;
    return { base64, width: bmp.width, height: bmp.height };
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
}

function base64ToUint8Array(rawB64: string): Uint8Array | null {
  try {
    const cleaned = rawB64
      .replace(/&#x0*a;/gi, '')
      .replace(/&#x0*d;/gi, '')
      .replace(/&#0*10;/g, '')
      .replace(/&#0*13;/g, '')
      .replace(/\\n|\\r/g, '')
      .replace(/\s+/g, '');
    if (cleaned.length < 128) return null;
    const binary = atob(cleaned);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Extracts Adobe XMP embedded thumbnail (<xmpGImg:image> / <xapGImg:image>)
 * from EPS, AI, PDF, PSD, or INDD files in ~2ms without spawning PDF.js.
 */
async function extractXmpThumbnailPreview(
  file: File,
  minLongestDim = 96
): Promise<DecodedVisualResult | null> {
  const sampleSlices: Array<{ start: number; end: number }> = [];
  const headEnd = Math.min(file.size, XMP_HEAD_BYTES);
  if (headEnd > 64) sampleSlices.push({ start: 0, end: headEnd });
  if (file.size > XMP_HEAD_BYTES) {
    const tailStart = Math.max(headEnd, file.size - XMP_TAIL_BYTES);
    sampleSlices.push({ start: tailStart, end: file.size });
  }

  let best: { base64: string; score: number } | null = null;
  const tagRegex = /<(?:xmpGImg|xapGImg|xmpG|xapG):image[^>]*>([\s\S]{100,1500000}?)<\/(?:xmpGImg|xapGImg|xmpG|xapG):image>/gi;

  for (const slice of sampleSlices) {
    try {
      const text = await file.slice(slice.start, slice.end).text();
      if (!text.includes('GImg:image') && !text.includes('xmpG:image') && !text.includes('xapG:image')) {
        continue;
      }
      tagRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = tagRegex.exec(text)) !== null) {
        const bytes = base64ToUint8Array(match[1]);
        if (!bytes || bytes.length < 256 || bytes[0] !== 0xff || bytes[1] !== 0xd8) continue;
        const decoded = await decodeBitmapBlobToBase64(
          new Blob([bytes.buffer as ArrayBuffer], { type: 'image/jpeg' }),
          32
        );
        if (!decoded) continue;
        const longest = Math.max(decoded.width, decoded.height);
        if (longest < minLongestDim) continue;
        const score = decoded.width * decoded.height;
        if (!best || score > best.score) {
          best = { base64: decoded.base64, score };
          if (longest >= 240) {
            return { base64: best.base64, mimeType: 'image/jpeg', source: 'xmp' };
          }
        }
      }
    } catch {
      // ignore slice error
    }
  }

  return best ? { base64: best.base64, mimeType: 'image/jpeg', source: 'xmp' } : null;
}

/**
 * Reads a Photoshop 8BIM resource block (ID 0x040C or 0x0409) JPEG thumbnail from binary bytes.
 */
function extractPhotoshop8BimThumbnail(buf: Uint8Array): Uint8Array | null {
  for (let i = 0; i < buf.length - 36; i++) {
    if (
      buf[i] === 0x38 && // '8'
      buf[i + 1] === 0x42 && // 'B'
      buf[i + 2] === 0x49 && // 'I'
      buf[i + 3] === 0x4d // 'M'
    ) {
      const resourceId = (buf[i + 4] << 8) | buf[i + 5];
      if (resourceId !== 0x040c && resourceId !== 0x0409) continue;
      let cursor = i + 6;
      const nameLen = buf[cursor];
      cursor += 1 + nameLen;
      if ((cursor - (i + 6)) % 2 !== 0) cursor += 1;
      if (cursor + 32 > buf.length) continue;

      const dataLen =
        ((buf[cursor] << 24) >>> 0) +
        (buf[cursor + 1] << 16) +
        (buf[cursor + 2] << 8) +
        buf[cursor + 3];
      cursor += 4;
      if (dataLen < 32 || cursor + dataLen > buf.length) continue;

      const format =
        ((buf[cursor] << 24) >>> 0) +
        (buf[cursor + 1] << 16) +
        (buf[cursor + 2] << 8) +
        buf[cursor + 3];
      if (format === 1 && dataLen > 28) {
        const jpegSlice = buf.subarray(cursor + 28, cursor + dataLen);
        if (jpegSlice.length > 128 && jpegSlice[0] === 0xff && jpegSlice[1] === 0xd8) {
          return jpegSlice;
        }
      }
    }
  }
  return null;
}

function parseHexBytesFromLines(rawBlock: string): number[] {
  const bytes: number[] = [];
  const lines = rawBlock.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('%')) {
      if (trimmed.length > 0 && !/^[0-9A-Fa-f]+$/.test(trimmed)) break;
      continue;
    }
    if (trimmed.startsWith('%%')) break;
    const hex = trimmed.slice(1).replace(/[^0-9A-Fa-f]/g, '');
    for (let i = 0; i + 1 < hex.length; i += 2) {
      bytes.push(parseInt(hex.slice(i, i + 2), 16));
    }
  }
  return bytes;
}

/**
 * Decodes Adobe Illustrator `%%AI7_Thumbnail: width height bits` hex-encoded indexed RGB preview.
 * Extremely common in EPS 10 stock vectors and legacy .ai files.
 */
async function extractAi7ThumbnailPreview(file: File): Promise<DecodedVisualResult | null> {
  const sampleSize = Math.min(file.size, 2 * 1024 * 1024);
  try {
    const text = await file.slice(0, sampleSize).text();
    const headerMatch = text.match(/%%AI7_Thumbnail:\s*(\d+)\s+(\d+)\s+(\d+)/i);
    if (!headerMatch) return null;

    const width = parseInt(headerMatch[1], 10);
    const height = parseInt(headerMatch[2], 10);
    const bits = parseInt(headerMatch[3], 10);
    if (width < 8 || height < 8 || width > 1024 || height > 1024) return null;
    if (bits !== 8 && bits !== 24) return null;

    let startIdx = headerMatch.index! + headerMatch[0].length;
    const afterHeader = text.slice(startIdx, startIdx + 256);
    const beginDataMatch = afterHeader.match(/%%BeginData:[^\r\n]*\r?\n/i);
    if (beginDataMatch) {
      startIdx += beginDataMatch.index! + beginDataMatch[0].length;
    } else {
      const nl = text.indexOf('\n', startIdx);
      if (nl === -1) return null;
      startIdx = nl + 1;
    }

    const endMarkers = ['%%EndData', '%%EndComments', '%%EndSetup', '%%AI7_Thumbnail'];
    let endIdx = text.length;
    for (const marker of endMarkers) {
      const found = text.indexOf(marker, startIdx);
      if (found !== -1 && found < endIdx) endIdx = found;
    }

    const rawBytes = parseHexBytesFromLines(text.slice(startIdx, Math.min(endIdx, startIdx + 512_000)));
    if (rawBytes.length < 64) return null;

    const pixelCount = width * height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const imgData = ctx.createImageData(width, height);
      const out = imgData.data;

      if (bits === 8) {
        if (rawBytes.length < 768 + 8) return null;
        const palette = rawBytes.slice(0, 768);
        const indices: number[] = [];
        let p = 768;
        while (p < rawBytes.length && indices.length < pixelCount) {
          const b = rawBytes[p++];
          if (b === 0xfd && p < rawBytes.length) {
            const next = rawBytes[p++];
            if (next === 0xfd) {
              indices.push(0xfd);
            } else if (p < rawBytes.length) {
              const count = next;
              const val = rawBytes[p++];
              for (let r = 0; r < count && indices.length < pixelCount; r++) {
                indices.push(val);
              }
            }
          } else {
            indices.push(b);
          }
        }
        if (indices.length < pixelCount * 0.5) return null;

        for (let idx = 0; idx < pixelCount; idx++) {
          const palIdx = (indices[idx] ?? 0) * 3;
          const o = idx * 4;
          out[o] = palette[palIdx] ?? 255;
          out[o + 1] = palette[palIdx + 1] ?? 255;
          out[o + 2] = palette[palIdx + 2] ?? 255;
          out[o + 3] = 255;
        }
      } else {
        // 24-bit RGB
        for (let idx = 0; idx < pixelCount && idx * 3 + 2 < rawBytes.length; idx++) {
          const o = idx * 4;
          out[o] = rawBytes[idx * 3];
          out[o + 1] = rawBytes[idx * 3 + 1];
          out[o + 2] = rawBytes[idx * 3 + 2];
          out[o + 3] = 255;
        }
      }

      ctx.putImageData(imgData, 0, 0);
      const b64 = encodeCanvasToJpegBase64(canvas, width, height, 512, 0.68);
      return b64 ? { base64: b64, mimeType: 'image/jpeg', source: 'ai7' } : null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return null;
  }
}

/**
 * Decodes standard EPS `%%BeginPreview: width height depth lines` hex bitmap previews.
 */
async function extractEpsBeginPreview(file: File): Promise<DecodedVisualResult | null> {
  const sampleSize = Math.min(file.size, 2 * 1024 * 1024);
  try {
    const text = await file.slice(0, sampleSize).text();
    const headerMatch = text.match(/%%BeginPreview:\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/i);
    if (!headerMatch) return null;

    const width = parseInt(headerMatch[1], 10);
    const height = parseInt(headerMatch[2], 10);
    const depth = parseInt(headerMatch[3], 10);
    if (width < 8 || height < 8 || width > 1024 || height > 1024) return null;
    if (![1, 2, 4, 8, 24].includes(depth)) return null;

    const nl = text.indexOf('\n', headerMatch.index! + headerMatch[0].length);
    if (nl === -1) return null;
    const endIdx = text.indexOf('%%EndPreview', nl);
    const block = text.slice(nl + 1, endIdx === -1 ? Math.min(text.length, nl + 512_000) : endIdx);
    const bytes = parseHexBytesFromLines(block);
    if (bytes.length < 16) return null;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const imgData = ctx.createImageData(width, height);
      const out = imgData.data;

      if (depth === 1) {
        const bytesPerRow = Math.ceil(width / 8);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const byte = bytes[y * bytesPerRow + (x >> 3)] ?? 0;
            const bit = (byte >> (7 - (x & 7))) & 1;
            const c = bit ? 0 : 255;
            const o = (y * width + x) * 4;
            out[o] = c;
            out[o + 1] = c;
            out[o + 2] = c;
            out[o + 3] = 255;
          }
        }
      } else if (depth === 4) {
        const bytesPerRow = Math.ceil(width / 2);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const byte = bytes[y * bytesPerRow + (x >> 1)] ?? 0xff;
            const nibble = x % 2 === 0 ? byte >> 4 : byte & 0x0f;
            const c = Math.round((nibble / 15) * 255);
            const o = (y * width + x) * 4;
            out[o] = c;
            out[o + 1] = c;
            out[o + 2] = c;
            out[o + 3] = 255;
          }
        }
      } else if (depth === 8) {
        for (let i = 0; i < width * height; i++) {
          const c = bytes[i] ?? 255;
          const o = i * 4;
          out[o] = c;
          out[o + 1] = c;
          out[o + 2] = c;
          out[o + 3] = 255;
        }
      } else if (depth === 24) {
        for (let i = 0; i < width * height && i * 3 + 2 < bytes.length; i++) {
          const o = i * 4;
          out[o] = bytes[i * 3];
          out[o + 1] = bytes[i * 3 + 1];
          out[o + 2] = bytes[i * 3 + 2];
          out[o + 3] = 255;
        }
      } else {
        // depth 2
        const bytesPerRow = Math.ceil(width / 4);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const byte = bytes[y * bytesPerRow + (x >> 2)] ?? 0xff;
            const shift = 6 - (x & 3) * 2;
            const c = Math.round((((byte >> shift) & 3) / 3) * 255);
            const o = (y * width + x) * 4;
            out[o] = c;
            out[o + 1] = c;
            out[o + 2] = c;
            out[o + 3] = 255;
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);
      const b64 = encodeCanvasToJpegBase64(canvas, width, height, 512, 0.68);
      return b64 ? { base64: b64, mimeType: 'image/jpeg', source: 'begin_preview' } : null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return null;
  }
}

/**
 * Lightweight PostScript vector path renderer for stripped ASCII EPS files
 * that contain zero embedded raster thumbnails.
 */
async function renderEpsVectorPathPreview(file: File): Promise<DecodedVisualResult | null> {
  if (file.size > 10 * 1024 * 1024) return null;
  try {
    const sample = await file.slice(0, Math.min(file.size, 1_500_000)).text();
    if (!sample.includes('%!PS')) return null;

    const bbMatch = sample.match(
      /%%(?:HiRes)?BoundingBox:\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/i
    );
    if (!bbMatch) return null;
    const minX = parseFloat(bbMatch[1]);
    const minY = parseFloat(bbMatch[2]);
    const maxX = parseFloat(bbMatch[3]);
    const maxY = parseFloat(bbMatch[4]);
    const boxW = maxX - minX;
    const boxH = maxY - minY;
    if (!(boxW > 1 && boxH > 1 && boxW < 100000 && boxH < 100000)) return null;

    const target = 480;
    const scale = Math.min(target / boxW, target / boxH);
    const canvasW = Math.max(128, Math.round(boxW * scale));
    const canvasH = Math.max(128, Math.round(boxH * scale));

    const bodyStart = sample.indexOf('%%EndProlog');
    const body = bodyStart !== -1 ? sample.slice(bodyStart + 11) : sample;
    const tokens = body.match(/-?\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*/g);
    if (!tokens || tokens.length < 12) return null;

    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvasW, canvasH);
      ctx.save();
      ctx.translate(-minX * scale, canvasH + minY * scale);
      ctx.scale(scale, -scale);

      let fillColor = '#111111';
      let strokeColor = '#111111';
      let lineWidth = 1 / scale;
      let pathActive = false;
      let drawOps = 0;
      const numStack: number[] = [];

      const cmykToCss = (c: number, m: number, y: number, k: number) => {
        const r = Math.round(255 * (1 - Math.min(1, Math.max(0, c))) * (1 - Math.min(1, Math.max(0, k))));
        const g = Math.round(255 * (1 - Math.min(1, Math.max(0, m))) * (1 - Math.min(1, Math.max(0, k))));
        const b = Math.round(255 * (1 - Math.min(1, Math.max(0, y))) * (1 - Math.min(1, Math.max(0, k))));
        return `rgb(${r},${g},${b})`;
      };

      const maxOps = 2500;
      for (let i = 0; i < tokens.length && drawOps < maxOps; i++) {
        const tok = tokens[i];
        const num = Number(tok);
        if (!Number.isNaN(num)) {
          numStack.push(num);
          if (numStack.length > 24) numStack.shift();
          continue;
        }

        switch (tok) {
          case 'newpath':
          case 'N':
            ctx.beginPath();
            pathActive = true;
            numStack.length = 0;
            break;
          case 'moveto':
          case 'm':
            if (numStack.length >= 2) {
              const y = numStack.pop()!;
              const x = numStack.pop()!;
              if (!pathActive) {
                ctx.beginPath();
                pathActive = true;
              }
              ctx.moveTo(x, y);
            }
            numStack.length = 0;
            break;
          case 'lineto':
          case 'l':
          case 'L':
            if (numStack.length >= 2 && pathActive) {
              const y = numStack.pop()!;
              const x = numStack.pop()!;
              ctx.lineTo(x, y);
              drawOps++;
            }
            numStack.length = 0;
            break;
          case 'curveto':
          case 'c':
          case 'C':
            if (numStack.length >= 6 && pathActive) {
              const y3 = numStack.pop()!;
              const x3 = numStack.pop()!;
              const y2 = numStack.pop()!;
              const x2 = numStack.pop()!;
              const y1 = numStack.pop()!;
              const x1 = numStack.pop()!;
              ctx.bezierCurveTo(x1, y1, x2, y2, x3, y3);
              drawOps++;
            }
            numStack.length = 0;
            break;
          case 'closepath':
          case 'h':
            if (pathActive) ctx.closePath();
            numStack.length = 0;
            break;
          case 'rectfill':
            if (numStack.length >= 4) {
              const rh = numStack.pop()!;
              const rw = numStack.pop()!;
              const ry = numStack.pop()!;
              const rx = numStack.pop()!;
              ctx.fillStyle = fillColor;
              ctx.fillRect(rx, ry, rw, rh);
              drawOps++;
            }
            numStack.length = 0;
            break;
          case 'rectstroke':
            if (numStack.length >= 4) {
              const rh = numStack.pop()!;
              const rw = numStack.pop()!;
              const ry = numStack.pop()!;
              const rx = numStack.pop()!;
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = lineWidth;
              ctx.strokeRect(rx, ry, rw, rh);
              drawOps++;
            }
            numStack.length = 0;
            break;
          case 'setrgbcolor':
          case 'rg':
          case 'RG':
            if (numStack.length >= 3) {
              const b = Math.round(Math.min(1, Math.max(0, numStack.pop()!)) * 255);
              const g = Math.round(Math.min(1, Math.max(0, numStack.pop()!)) * 255);
              const r = Math.round(Math.min(1, Math.max(0, numStack.pop()!)) * 255);
              const css = `rgb(${r},${g},${b})`;
              if (tok === 'RG') strokeColor = css;
              else {
                fillColor = css;
                strokeColor = css;
              }
            }
            numStack.length = 0;
            break;
          case 'setcmykcolor':
          case 'k':
          case 'K':
            if (numStack.length >= 4) {
              const k = numStack.pop()!;
              const y = numStack.pop()!;
              const m = numStack.pop()!;
              const c = numStack.pop()!;
              const css = cmykToCss(c, m, y, k);
              if (tok === 'K') strokeColor = css;
              else {
                fillColor = css;
                strokeColor = css;
              }
            }
            numStack.length = 0;
            break;
          case 'setgray':
          case 'g':
          case 'G':
            if (numStack.length >= 1) {
              const v = Math.round(Math.min(1, Math.max(0, numStack.pop()!)) * 255);
              const css = `rgb(${v},${v},${v})`;
              if (tok === 'G') strokeColor = css;
              else {
                fillColor = css;
                strokeColor = css;
              }
            }
            numStack.length = 0;
            break;
          case 'setlinewidth':
          case 'w':
            if (numStack.length >= 1) {
              lineWidth = Math.max(0.5 / scale, numStack.pop()!);
            }
            numStack.length = 0;
            break;
          case 'fill':
          case 'eofill':
          case 'f':
          case 'F':
            if (pathActive) {
              ctx.fillStyle = fillColor;
              ctx.fill(tok === 'eofill' ? 'evenodd' : 'nonzero');
              pathActive = false;
              drawOps++;
            }
            numStack.length = 0;
            break;
          case 'stroke':
          case 'S':
            if (pathActive) {
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = lineWidth;
              ctx.stroke();
              pathActive = false;
              drawOps++;
            }
            numStack.length = 0;
            break;
          case 'B':
          case 'b':
            if (pathActive) {
              if (tok === 'b') ctx.closePath();
              ctx.fillStyle = fillColor;
              ctx.fill();
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = lineWidth;
              ctx.stroke();
              pathActive = false;
              drawOps++;
            }
            numStack.length = 0;
            break;
          default:
            numStack.length = 0;
            break;
        }
      }

      ctx.restore();
      if (drawOps < 3) return null;

      const b64 = encodeCanvasToJpegBase64(canvas, canvasW, canvasH, 512, 0.66);
      return b64 ? { base64: b64, mimeType: 'image/jpeg', source: 'ps_vector' } : null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return null;
  }
}

/**
 * Scans across up to 48 MB of a binary file in fast chunks to find an embedded JPEG preview
 * (handles PSD, PSB, AI, PDF, EPS, RAW, DNG, CR2, NEF, ARW, TIFF, etc.).
 */
export async function scanEmbeddedJpegPreviewBase64(file: File | Blob): Promise<string | null> {
  const totalBytes = Math.min(file.size, MAX_SCAN_BYTES);
  if (totalBytes < 4096) return null;

  const CHUNK_SIZE = 4 * 1024 * 1024;
  const OVERLAP = 1536 * 1024;
  const MIN_JPEG_BYTES = 2560;
  const MAX_JPEG_BYTES = 2 * 1024 * 1024;

  let bestBase64: string | null = null;
  let bestSize = 0;

  for (let offset = 0; offset < totalBytes; offset += CHUNK_SIZE) {
    const end = Math.min(
      totalBytes,
      offset + CHUNK_SIZE + (offset + CHUNK_SIZE < totalBytes ? OVERLAP : 0)
    );
    const buf = new Uint8Array(await file.slice(offset, end).arrayBuffer());

    // First check fast Photoshop 8BIM JPEG resource inside this chunk
    const eightBimJpeg = extractPhotoshop8BimThumbnail(buf);
    if (eightBimJpeg) {
      const decoded = await decodeBitmapBlobToBase64(
        new Blob([eightBimJpeg.slice().buffer], { type: 'image/jpeg' }),
        32
      );
      if (decoded) {
        return decoded.base64;
      }
    }

    for (let i = 0; i < buf.length - 4; i++) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd8 && buf[i + 2] === 0xff) {
        const nextByte = buf[i + 3];
        if (nextByte < 0xc0 || nextByte > 0xfe) continue;

        const searchLimit = Math.min(buf.length - 1, i + MAX_JPEG_BYTES);
        for (let j = i + MIN_JPEG_BYTES; j < searchLimit; j++) {
          if (buf[j] === 0xff && buf[j + 1] === 0xd9) {
            const len = j + 2 - i;
            if (len > bestSize) {
              const candidate = new Blob([buf.subarray(i, j + 2)], { type: 'image/jpeg' });
              const decoded = await decodeBitmapBlobToBase64(candidate, 48);
              if (decoded) {
                bestBase64 = decoded.base64;
                bestSize = len;
                if (len >= 12_288) return bestBase64;
              }
            }
            break;
          }
        }
      }
    }

    if (bestBase64 && bestSize >= 6144) {
      return bestBase64;
    }
  }

  return bestBase64;
}

/**
 * Extracts text hints (PostScript %%Title / %%Keywords / XMP dc:title) from both head and tail
 * of EPS/AI/PDF/SVG/text files when no raster preview exists.
 */
export async function extractEmbeddedMetadataHints(file: File): Promise<string[]> {
  const slices: string[] = [];
  try {
    slices.push(await file.slice(0, Math.min(file.size, 524_288)).text());
    if (file.size > 524_288) {
      slices.push(await file.slice(Math.max(524_288, file.size - 262_144), file.size).text());
    }
  } catch {
    return [];
  }

  const text = slices.join('\n');
  const hints: string[] = [];
  const patterns = [
    /%%Title:\s*(.+)/i,
    /%%Subject:\s*(.+)/i,
    /%%Keywords:\s*(.+)/i,
    /\/Title\s*\(([^)]{2,120})\)/i,
    /<dc:title[^>]*>[\s\S]*?<rdf:li[^>]*>([^<]{2,120})<\/rdf:li>/i,
    /<dc:description[^>]*>[\s\S]*?<rdf:li[^>]*>([^<]{2,160})<\/rdf:li>/i,
    /<dc:subject[^>]*>[\s\S]*?<rdf:Bag[^>]*>([\s\S]{2,260}?)<\/rdf:Bag>/i,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1]) {
      const cleaned = m[1]
        .replace(/<[^>]+>/g, ' ')
        .replace(/[()[\]{}\r\n]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned && cleaned.length >= 2 && !hints.includes(cleaned)) {
        hints.push(cleaned.slice(0, 90));
      }
    }
  }
  return hints;
}

async function decodePsdToResult(file: File): Promise<DecodedVisualResult | null> {
  // Fast XMP check first for PSDs that already carry a crisp embedded thumbnail
  const xmp = await extractXmpThumbnailPreview(file, 160);
  if (xmp) return xmp;

  if (file.size > MAX_DECODE_FILE_BYTES) {
    const scanned = await scanEmbeddedJpegPreviewBase64(file);
    return scanned ? { base64: scanned, mimeType: 'image/jpeg', source: 'embedded_jpeg' } : null;
  }

  try {
    const [{ readPsd }, buffer] = await Promise.all([
      import('ag-psd'),
      file.arrayBuffer(),
    ]);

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
        0.66
      );
      if (b64) return { base64: b64, mimeType: 'image/jpeg', source: 'psd_composite' };
    }

    const thumb = psd.imageResources?.thumbnail;
    if (thumb && thumb.width > 0 && thumb.height > 0) {
      const b64 = encodeCanvasToJpegBase64(
        thumb as HTMLCanvasElement,
        thumb.width,
        thumb.height,
        512,
        0.66
      );
      if (b64) return { base64: b64, mimeType: 'image/jpeg', source: 'psd_thumb' };
    }
  } catch {
    // fallback to raw embedded preview
  }
  const scanned = await scanEmbeddedJpegPreviewBase64(file);
  return scanned ? { base64: scanned, mimeType: 'image/jpeg', source: 'embedded_jpeg' } : null;
}

async function decodeTiffBytesToBase64(bytes: ArrayBuffer): Promise<string | null> {
  try {
    const utifMod = await import('utif2');
    const UTIF = utifMod.default ?? utifMod;
    const ifds = UTIF.decode(bytes);
    if (!ifds || ifds.length === 0) return null;
    const first = ifds[0];
    UTIF.decodeImage(bytes, first);
    const rgba = UTIF.toRGBA8(first);
    const rawW = first.width || (Array.isArray(first.t256) ? Number(first.t256[0]) : 0);
    const rawH = first.height || (Array.isArray(first.t257) ? Number(first.t257[0]) : 0);
    const w = Math.floor(rawW);
    const h = Math.floor(rawH);
    if (w <= 0 || h <= 0 || w > 4096 || h > 4096 || !rgba || rgba.length < w * h * 4) {
      return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const imgData = new ImageData(new Uint8ClampedArray(rgba.slice(0, w * h * 4)), w, h);
      ctx.putImageData(imgData, 0, 0);
      const b64 = encodeCanvasToJpegBase64(canvas, w, h, 512, 0.66);
      return b64 || null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return null;
  }
}

async function renderPdfPage1(file: File): Promise<DecodedVisualResult | null> {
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
      const b64 = encodeCanvasToJpegBase64(canvas, canvas.width, canvas.height, 512, 0.66);
      return b64 ? { base64: b64, mimeType: 'image/jpeg', source: 'pdf_render' } : null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }
}

async function hasPdfHeader(file: File): Promise<boolean> {
  try {
    const head = await file.slice(0, Math.min(1024, file.size)).text();
    return head.includes('%PDF-');
  } catch {
    return false;
  }
}

async function decodeAiToResult(file: File): Promise<DecodedVisualResult | null> {
  // 1) Instant Adobe Illustrator XMP embedded JPEG preview (~2ms, full color artwork!)
  const xmp = await extractXmpThumbnailPreview(file, 96);
  if (xmp) return xmp;

  // 2) Only spawn PDF.js if this .ai file actually has a PDF-compatible stream
  if (await hasPdfHeader(file)) {
    try {
      const rendered = await renderPdfPage1(file);
      if (rendered) return rendered;
    } catch {
      // fall through to legacy PostScript/EPS previews
    }
  }

  // 3) Legacy Illustrator AI7 / EPS BeginPreview / embedded JPEG / PostScript path render
  return decodeEpsToResult(file);
}

async function decodePdfToResult(file: File): Promise<DecodedVisualResult | null> {
  // For large PDFs, try instant XMP preview first for immediate speed
  if (file.size > 15 * 1024 * 1024) {
    const xmp = await extractXmpThumbnailPreview(file, 120);
    if (xmp) return xmp;
  }

  try {
    const rendered = await renderPdfPage1(file);
    if (rendered) return rendered;
  } catch {
    // fallback below
  }

  const xmpFallback = await extractXmpThumbnailPreview(file, 64);
  if (xmpFallback) return xmpFallback;

  const scanned = await scanEmbeddedJpegPreviewBase64(file);
  return scanned ? { base64: scanned, mimeType: 'image/jpeg', source: 'embedded_jpeg' } : null;
}

async function decodeEpsToResult(file: File): Promise<DecodedVisualResult | null> {
  // 1) DOS EPS binary header: 0xC5 0xD0 0xD3 0xC6 -> TIFF preview at [20..24] length [24..28]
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
        if (b64) return { base64: b64, mimeType: 'image/jpeg', source: 'tiff' };
      }
    }
  } catch {
    // continue to next preview strategy
  }

  // 2) Instant XMP embedded thumbnail (<xmpGImg:image> / <xapGImg:image>) — ~2ms
  const xmp = await extractXmpThumbnailPreview(file, 64);
  if (xmp) return xmp;

  // 3) Illustrator EPS 10 `%%AI7_Thumbnail:` hex-encoded indexed RGB thumbnail — ~5ms
  const ai7 = await extractAi7ThumbnailPreview(file);
  if (ai7) return ai7;

  // 4) Standard DSC `%%BeginPreview:` hex bitmap preview — ~5ms
  const beginPrev = await extractEpsBeginPreview(file);
  if (beginPrev) return beginPrev;

  // 5) Fast chunked Photoshop 8BIM + embedded JPEG preview scan
  const scanned = await scanEmbeddedJpegPreviewBase64(file);
  if (scanned) return { base64: scanned, mimeType: 'image/jpeg', source: 'embedded_jpeg' };

  // 6) Pure ASCII PostScript vector path preview for stripped EPS files with no raster thumbnail
  return renderEpsVectorPathPreview(file);
}

async function decodeZipPreviewToResult(file: File): Promise<DecodedVisualResult | null> {
  if (file.size > MAX_DECODE_FILE_BYTES) return null;
  try {
    const zip = await JSZip.loadAsync(file);
    const entries = Object.values(zip.files).filter((e) => !e.dir);

    const imageEntry = entries.find((e) => {
      const ext = e.name.split('.').pop()?.toLowerCase() || '';
      return IMAGE_IN_ZIP_EXT.has(ext) && !e.name.startsWith('__MACOSX');
    });
    if (imageEntry) {
      const blob = await imageEntry.async('blob');
      const decoded = await decodeBitmapBlobToBase64(blob);
      if (decoded) return { base64: decoded.base64, mimeType: 'image/jpeg', source: 'zip_image' };
    }

    const designEntry = entries.find((e) => {
      const ext = e.name.split('.').pop()?.toLowerCase() || '';
      return (
        ['psd', 'psb', 'pdf', 'ai', 'eps', 'tif', 'tiff'].includes(ext) &&
        !e.name.startsWith('__MACOSX')
      );
    });
    if (designEntry) {
      const blob = await designEntry.async('blob');
      const nestedFile = new File([blob], designEntry.name);
      return decodeNonNativeFileToResult(nestedFile);
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * Decodes non-browser-native design, vector, document, archive, or RAW files
 * (.psd, .psb, .ai, .pdf, .eps, .tif, .tiff, .zip, etc.) into a compact JPEG base64 preview
 * plus the preview source label.
 */
export async function decodeNonNativeFileToResult(file: File): Promise<DecodedVisualResult | null> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  const run = async (): Promise<DecodedVisualResult | null> => {
    if (ext === 'psd' || ext === 'psb') {
      return decodePsdToResult(file);
    }
    if (ext === 'ai') {
      return decodeAiToResult(file);
    }
    if (ext === 'pdf') {
      return decodePdfToResult(file);
    }
    if (ext === 'tif' || ext === 'tiff') {
      const buf = file.size <= MAX_DECODE_FILE_BYTES ? await file.arrayBuffer() : null;
      if (buf) {
        const b64 = await decodeTiffBytesToBase64(buf);
        if (b64) return { base64: b64, mimeType: 'image/jpeg', source: 'tiff' };
      }
      const scanned = await scanEmbeddedJpegPreviewBase64(file);
      return scanned ? { base64: scanned, mimeType: 'image/jpeg', source: 'embedded_jpeg' } : null;
    }
    if (ext === 'eps') {
      return decodeEpsToResult(file);
    }
    if (ext === 'zip') {
      return decodeZipPreviewToResult(file);
    }
    const xmp = await extractXmpThumbnailPreview(file, 96);
    if (xmp) return xmp;
    const scanned = await scanEmbeddedJpegPreviewBase64(file);
    return scanned ? { base64: scanned, mimeType: 'image/jpeg', source: 'embedded_jpeg' } : null;
  };

  try {
    return await withTimeout(run(), EXOTIC_DECODE_TIMEOUT_MS, file.name);
  } catch {
    return null;
  }
}

export async function decodeNonNativeFileToBase64(file: File): Promise<string | null> {
  const res = await decodeNonNativeFileToResult(file);
  return res ? res.base64 : null;
}
