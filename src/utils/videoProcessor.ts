import {
  getRelativePath,
  isDirectSelectedFolderFile,
  isSupportedImageFile,
  readDroppedFilesByPredicate,
  renderFallbackDescriptorJpeg,
} from './imageProcessor';

export interface DetectedVideoFile {
  file?: File;
  relativePath: string;
  storageId?: string;
  name?: string;
  size?: number;
  mimeType?: string;
  r2Key?: string;
  uploaded?: boolean;
}

export interface VideoStoryboardPayload {
  base64: string;
  mimeType: string;
  durationSec?: number;
  width?: number;
  height?: number;
  hasTransparency?: boolean;
}

async function detectVideoHasTransparency(file: File): Promise<boolean> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!['mov', 'webm', 'mkv'].includes(ext)) return false;
  try {
    const headBytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    if (ext === 'mov') {
      // Apple ProRes 4444 / 4444 XQ FourCCs carry alpha channels
      const latin = new TextDecoder('latin1').decode(headBytes);
      if (latin.includes('ap4h') || latin.includes('ap4x') || latin.includes('argb')) {
        return true;
      }
    } else if (ext === 'webm' || ext === 'mkv') {
      // Matroska/WebM EBML AlphaMode element (0x53 0xC0 0x81 0x01)
      for (let i = 0; i + 3 < headBytes.length; i++) {
        if (
          headBytes[i] === 0x53 &&
          headBytes[i + 1] === 0xc0 &&
          headBytes[i + 2] === 0x81 &&
          headBytes[i + 3] === 0x01
        ) {
          return true;
        }
      }
    }
  } catch {
    // ignore header read failures
  }
  return false;
}

export function isSupportedVideoFile(file: File): boolean {
  return isSupportedImageFile(file);
}

export function extractVideoFolderName(items: DetectedVideoFile[]): string {
  for (const item of items) {
    if (item.relativePath.includes('/')) {
      return item.relativePath.split('/')[0];
    }
  }
  return `Batch (${items.length} videos)`;
}

export function normalizeSelectedVideoFiles(rawFiles: File[]): DetectedVideoFile[] {
  return rawFiles
    .filter((file) => isSupportedVideoFile(file) && isDirectSelectedFolderFile(getRelativePath(file)))
    .map((file) => ({
      file,
      relativePath: getRelativePath(file),
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true }));
}

export async function readDroppedVideoItems(
  dataTransfer: DataTransfer
): Promise<{ files: DetectedVideoFile[]; folderName: string }> {
  return readDroppedFilesByPredicate(dataTransfer, isSupportedVideoFile, 'videos');
}

// Allow up to 6 concurrent browser <video> hardware decoders for fast video batches
const MAX_VIDEO_DECODERS = 6;
let activeDecoders = 0;
const decoderQueue: Array<() => void> = [];

function acquireDecoderSlot(): Promise<void> {
  if (activeDecoders < MAX_VIDEO_DECODERS) {
    activeDecoders += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    decoderQueue.push(() => {
      activeDecoders += 1;
      resolve();
    });
  });
}

function releaseDecoderSlot(): void {
  activeDecoders = Math.max(0, activeDecoders - 1);
  const next = decoderQueue.shift();
  if (next) next();
}

function waitForVideoFrameReady(video: HTMLVideoElement, filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 2 && video.videoWidth > 0) {
      resolve();
      return;
    }

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('error', onError);
      if (err) reject(err);
      else resolve();
    };

    const onReady = () => {
      if (video.videoWidth > 0 && video.readyState >= 2) {
        finish();
      }
    };

    const onError = () => {
      finish(
        new Error(
          `Browser cannot decode video codec for ${filename}. Convert to H.264 MP4/WebM or compatible MOV.`
        )
      );
    };

    const timer = window.setTimeout(() => {
      if (video.videoWidth > 0) {
        finish();
      } else {
        finish(new Error(`Timed out decoding ${filename} in browser.`));
      }
    }, 8500);

    video.addEventListener('loadeddata', onReady);
    video.addEventListener('canplay', onReady);
    video.addEventListener('error', onError);
  });
}

function seekVideoTo(video: HTMLVideoElement, targetSec: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve(ok);
    };

    const onSeeked = () => finish(true);
    const onError = () => finish(false);
    const timer = window.setTimeout(() => finish(false), 2200);

    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    try {
      video.currentTime = Math.max(0, targetSec);
    } catch {
      finish(false);
    }
  });
}

/**
 * Decodes up to 4 chronological keyframes (start, early-mid, late-mid, end) into a crisp
 * 2x2 storyboard grid JPEG so vision models accurately see exact subjects, text, shapes,
 * and motion transformations across the full clip (e.g. a shockwave forming a love/heart shape).
 */
export async function extractVideoStoryboardForAI(file: File): Promise<VideoStoryboardPayload> {
  await acquireDecoderSlot();
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = 'auto';

  const frameCanvases: HTMLCanvasElement[] = [];

  try {
    video.src = objectUrl;
    video.load();
    await waitForVideoFrameReady(video, file.name);

    const srcW = Math.max(1, video.videoWidth || 640);
    const srcH = Math.max(1, video.videoHeight || 360);
    const duration =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;

    // Fit each frame panel inside 448x280 while keeping exact video aspect ratio for clear shape/text recognition
    const scale = Math.min(448 / srcW, 280 / srcH, 1);
    const tileW = Math.max(96, Math.round(srcW * scale));
    const tileH = Math.max(96, Math.round(srcH * scale));

    const captureCurrentFrame = () => {
      const c = document.createElement('canvas');
      c.width = tileW;
      c.height = tileH;
      const cctx = c.getContext('2d');
      if (cctx) {
        cctx.fillStyle = '#09090b';
        cctx.fillRect(0, 0, tileW, tileH);
        cctx.imageSmoothingEnabled = true;
        cctx.imageSmoothingQuality = 'high';
        cctx.drawImage(video, 0, 0, tileW, tileH);
        frameCanvases.push(c);
      }
    };

    if (duration > 1.5) {
      const targets = [
        Math.max(0.05, duration * 0.12),
        duration * 0.38,
        duration * 0.65,
        Math.min(duration - 0.12, duration * 0.88),
      ];
      for (const ts of targets) {
        const ok = await seekVideoTo(video, ts);
        if (ok) {
          captureCurrentFrame();
        }
      }
      if (frameCanvases.length === 0) {
        captureCurrentFrame();
      }
    } else if (duration > 0.6) {
      const targets = [
        Math.max(0.04, duration * 0.15),
        duration * 0.5,
        Math.min(duration - 0.08, duration * 0.85),
      ];
      for (const ts of targets) {
        const ok = await seekVideoTo(video, ts);
        if (ok) {
          captureCurrentFrame();
        }
      }
      if (frameCanvases.length === 0) {
        captureCurrentFrame();
      }
    } else if (duration > 0.25) {
      captureCurrentFrame();
      const ok = await seekVideoTo(video, Math.min(duration - 0.05, duration * 0.78));
      if (ok) {
        captureCurrentFrame();
      }
    } else {
      captureCurrentFrame();
    }

    if (frameCanvases.length === 0) {
      throw new Error(`No video frames captured for ${file.name}`);
    }

    const frameCount = frameCanvases.length;
    const cols = frameCount >= 4 ? 2 : frameCount;
    const rows = Math.ceil(frameCount / cols);
    const gap = frameCount > 1 ? 6 : 0;
    const totalW = cols * tileW + gap * (cols - 1);
    const totalH = rows * tileH + gap * (rows - 1);

    const MAX_BASE64_CHARS = 1_600_000;
    const encodeGrid = (quality: number, scaleDown = 1): string => {
      const scaledTileW = Math.max(64, Math.round(tileW * scaleDown));
      const scaledTileH = Math.max(64, Math.round(tileH * scaleDown));
      const scaledGap = Math.round(gap * scaleDown);
      const outW = cols * scaledTileW + scaledGap * (cols - 1);
      const outH = rows * scaledTileH + scaledGap * (rows - 1);
      const out = document.createElement('canvas');
      out.width = outW;
      out.height = outH;
      try {
        const ctx = out.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D unavailable');
        ctx.fillStyle = '#09090b';
        ctx.fillRect(0, 0, outW, outH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        frameCanvases.forEach((fc, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          ctx.drawImage(
            fc,
            col * (scaledTileW + scaledGap),
            row * (scaledTileH + scaledGap),
            scaledTileW,
            scaledTileH
          );
        });
        const dataUrl = out.toDataURL('image/jpeg', quality);
        return dataUrl.split(',')[1] || '';
      } finally {
        out.width = 0;
        out.height = 0;
      }
    };

    let base64 = encodeGrid(0.78, 1);
    if (!base64 || base64.length > MAX_BASE64_CHARS) {
      base64 = encodeGrid(0.62, 0.78);
    }
    if (!base64) {
      throw new Error(`Failed to encode storyboard for ${file.name}`);
    }

    const hasTransparency = await detectVideoHasTransparency(file);
    return {
      base64,
      mimeType: 'image/jpeg',
      durationSec: duration > 0 ? Number(duration.toFixed(1)) : undefined,
      width: srcW,
      height: srcH,
      hasTransparency,
    };
  } catch {
    try {
      const hasTransparency = await detectVideoHasTransparency(file);
      const { decodeNonNativeFileToBase64, extractEmbeddedMetadataHints } = await import(
        './universalFileDecoder'
      );
      const decoded = await Promise.race([
        decodeNonNativeFileToBase64(file),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000)),
      ]);
      if (decoded) {
        return { base64: decoded, mimeType: 'image/jpeg', hasTransparency };
      }
      const hints = await Promise.race([
        extractEmbeddedMetadataHints(file),
        new Promise<string[]>((resolve) => window.setTimeout(() => resolve([]), 2000)),
      ]);
      const fallbackBase64 = renderFallbackDescriptorJpeg(file, 'STOCK VIDEO', hints);
      if (fallbackBase64) {
        return { base64: fallbackBase64, mimeType: 'image/jpeg', hasTransparency };
      }
    } catch {
      const fallbackBase64 = renderFallbackDescriptorJpeg(file, 'STOCK VIDEO');
      if (fallbackBase64) {
        return { base64: fallbackBase64, mimeType: 'image/jpeg', hasTransparency: false };
      }
    }
    throw new Error(`Unable to prepare preview for ${file.name}`);
  } finally {
    for (const fc of frameCanvases) {
      fc.width = 0;
      fc.height = 0;
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
    releaseDecoderSlot();
  }
}
