import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  Grid2x2,
  List,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  compressImageForAI,
  getCachedPreview,
  getDetectedFileName,
  getDetectedFileSize,
  isBrowserPreviewableImage,
  type DetectedImageFile,
} from '../utils/imageProcessor';
import type { PreviewSourceKind } from '../utils/universalFileDecoder';

interface SelectedFilesPreviewProps {
  mode: 'image' | 'video';
  files: DetectedImageFile[];
  folderName: string;
  isProcessing: boolean;
  uploadProgress?: { done: number; total: number } | null;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onChangeFolder: () => void;
  onRemoveFile: (relativePath: string) => void;
  onClearAll: () => void;
}

interface ExtractedThumbEntry {
  url: string;
  source?: PreviewSourceKind | 'video-frame';
  isRealPreview: boolean;
}

const SOURCE_LABELS: Record<string, string> = {
  native: 'Native Image',
  xmp: 'XMP Embedded Preview',
  tiff: 'EPS TIFF Preview',
  'ai-thumbnail': 'Illustrator Thumbnail',
  'dsc-preview': 'PostScript DSC Preview',
  '8bim-jpeg': 'Photoshop Preview',
  'embedded-jpeg': 'Embedded JPEG Preview',
  pdfjs: 'PDF Page 1 Render',
  'vector-path': 'EPS Vector Render',
  'ag-psd': 'PSD Composite Preview',
  utif2: 'TIFF Decode Preview',
  'zip-entry': 'ZIP Artwork Preview',
  'video-frame': 'Video Frame Preview',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getExt(name: string): string {
  return (name.split('.').pop() || '').toLowerCase();
}

function extractQuickVideoThumb(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    let settled = false;
    const finish = (dataUrl: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(dataUrl);
    };

    const drawFrame = () => {
      const vw = video.videoWidth || 0;
      const vh = video.videoHeight || 0;
      if (!vw || !vh) {
        finish(null);
        return;
      }
      const scale = Math.min(360 / vw, 270 / vh, 1);
      const cw = Math.max(48, Math.round(vw * scale));
      const ch = Math.max(48, Math.round(vh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(video, 0, 0, cw, ch);
        finish(canvas.toDataURL('image/jpeg', 0.72));
      } catch {
        finish(null);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    };

    const timer = window.setTimeout(() => {
      if (video.videoWidth > 0) drawFrame();
      else finish(null);
    }, 3500);

    video.onloadeddata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0.6) {
        const onSeeked = () => {
          video.removeEventListener('seeked', onSeeked);
          drawFrame();
        };
        video.addEventListener('seeked', onSeeked);
        try {
          video.currentTime = Math.min(video.duration * 0.2, 2);
        } catch {
          drawFrame();
        }
      } else {
        drawFrame();
      }
    };

    video.onerror = () => finish(null);
    video.src = url;
    video.load();
  });
}

export function SelectedFilesPreview({
  mode,
  files,
  folderName,
  isProcessing,
  uploadProgress,
  onAddFiles,
  onAddFolder,
  onChangeFolder,
  onRemoveFile,
  onClearAll,
}: SelectedFilesPreviewProps) {
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [previewLimit, setPreviewLimit] = useState(120);
  const [extractedThumbs, setExtractedThumbs] = useState<Record<string, ExtractedThumbEntry>>({});
  const [decodingPendingCount, setDecodingPendingCount] = useState(0);
  const [lightboxPath, setLightboxPath] = useState<string | null>(null);
  const finishedKeysRef = useRef<Set<string>>(new Set());
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const displayedFiles = useMemo(
    () => files.slice(0, previewLimit),
    [files, previewLimit]
  );

  // Create instant object URLs for browser-renderable images
  const nativeUrls = useMemo(() => {
    const map = new Map<string, string>();
    if (mode !== 'image') return map;
    for (const item of displayedFiles) {
      const name = getDetectedFileName(item);
      if (item.file && isBrowserPreviewableImage(name)) {
        map.set(item.relativePath, URL.createObjectURL(item.file));
      }
    }
    return map;
  }, [mode, displayedFiles]);

  useEffect(() => {
    return () => {
      nativeUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [nativeUrls]);

  // Clear stale state & close lightbox if removed file disappears
  useEffect(() => {
    if (files.length === 0) {
      finishedKeysRef.current.clear();
      inFlightKeysRef.current.clear();
      setExtractedThumbs({});
      setDecodingPendingCount(0);
      setLightboxPath(null);
      setPreviewLimit(120);
      return;
    }
    if (lightboxPath && !files.some((f) => f.relativePath === lightboxPath)) {
      setLightboxPath(null);
    }
  }, [files, lightboxPath]);

  // Immediately decode EPS/AI/PSD/PSB/PDF/TIFF/RAW/HEIC/ZIP image previews (or video frame thumbnails)
  useEffect(() => {
    const toHydrateSync: Record<string, ExtractedThumbEntry> = {};
    const toDecode: DetectedImageFile[] = [];

    for (const item of displayedFiles) {
      if (!item.file || item.file.size <= 0) continue;
      const name = getDetectedFileName(item);
      if (mode === 'image' && isBrowserPreviewableImage(name)) continue;

      const cacheKey = `${item.relativePath}::${item.file.size}::${item.file.lastModified}`;
      if (finishedKeysRef.current.has(cacheKey) || inFlightKeysRef.current.has(cacheKey)) {
        continue;
      }

      if (mode === 'image') {
        const cached = getCachedPreview(item.file);
        if (cached?.base64) {
          finishedKeysRef.current.add(cacheKey);
          toHydrateSync[item.relativePath] = {
            url: `data:${cached.mimeType};base64,${cached.base64}`,
            source: cached.previewSource,
            isRealPreview: Boolean(cached.previewSource),
          };
          continue;
        }
      }

      toDecode.push(item);
    }

    if (Object.keys(toHydrateSync).length > 0) {
      setExtractedThumbs((prev) => ({ ...prev, ...toHydrateSync }));
    }

    if (toDecode.length === 0) return;

    for (const item of toDecode) {
      if (item.file) {
        inFlightKeysRef.current.add(
          `${item.relativePath}::${item.file.size}::${item.file.lastModified}`
        );
      }
    }
    setDecodingPendingCount(inFlightKeysRef.current.size);

    let cursor = 0;
    const workerCount = Math.min(mode === 'image' ? 4 : 2, toDecode.length);

    const runWorker = async () => {
      while (isMountedRef.current) {
        const idx = cursor++;
        if (idx >= toDecode.length) break;
        const item = toDecode[idx];
        const file = item.file;
        if (!file) continue;
        const cacheKey = `${item.relativePath}::${file.size}::${file.lastModified}`;

        try {
          if (mode === 'image') {
            const decoded = await compressImageForAI(file);
            if (isMountedRef.current && decoded?.base64) {
              setExtractedThumbs((prev) => ({
                ...prev,
                [item.relativePath]: {
                  url: `data:${decoded.mimeType};base64,${decoded.base64}`,
                  source: decoded.previewSource,
                  isRealPreview: Boolean(decoded.previewSource),
                },
              }));
            }
          } else {
            const thumbDataUrl = await extractQuickVideoThumb(file);
            if (isMountedRef.current && thumbDataUrl) {
              setExtractedThumbs((prev) => ({
                ...prev,
                [item.relativePath]: {
                  url: thumbDataUrl,
                  source: 'video-frame',
                  isRealPreview: true,
                },
              }));
            }
          }
        } catch {
          // keep clean format badge fallback
        } finally {
          inFlightKeysRef.current.delete(cacheKey);
          finishedKeysRef.current.add(cacheKey);
          if (isMountedRef.current) {
            setDecodingPendingCount(inFlightKeysRef.current.size);
          }
        }
      }
    };

    for (let i = 0; i < workerCount; i++) {
      void runWorker();
    }
  }, [displayedFiles, mode]);

  const totalBytes = useMemo(
    () => files.reduce((sum, item) => sum + getDetectedFileSize(item), 0),
    [files]
  );

  const lightboxIndex = useMemo(
    () => (lightboxPath ? files.findIndex((f) => f.relativePath === lightboxPath) : -1),
    [files, lightboxPath]
  );
  const lightboxItem = lightboxIndex >= 0 ? files[lightboxIndex] : null;

  // Lightbox keyboard navigation
  useEffect(() => {
    if (!lightboxPath) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxPath(null);
      } else if (e.key === 'ArrowRight' && lightboxIndex >= 0 && lightboxIndex < files.length - 1) {
        setLightboxPath(files[lightboxIndex + 1].relativePath);
      } else if (e.key === 'ArrowLeft' && lightboxIndex > 0) {
        setLightboxPath(files[lightboxIndex - 1].relativePath);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxPath, lightboxIndex, files]);

  if (files.length === 0) return null;

  const isUploadingNow = Boolean(uploadProgress && uploadProgress.done < uploadProgress.total);

  const getThumbInfo = (item: DetectedImageFile) => {
    const native = nativeUrls.get(item.relativePath);
    if (native) {
      return { url: native, source: 'native' as const, isRealPreview: true };
    }
    return extractedThumbs[item.relativePath] || null;
  };

  const lightboxThumb = lightboxItem ? getThumbInfo(lightboxItem) : null;
  const lightboxName = lightboxItem ? getDetectedFileName(lightboxItem) : '';
  const lightboxExt = (getExt(lightboxName) || 'FILE').toUpperCase().slice(0, 6);

  return (
    <div className="lg:col-span-12 surface-3d rounded-xl p-3.5 sm:p-4 flex flex-col gap-3">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs sm:text-sm font-bold text-white truncate max-w-[260px] sm:max-w-[380px]">
              Selected Files Preview
            </h3>
            <span className="px-2 py-0.5 rounded-md bg-red-600/20 border border-red-500/40 text-red-300 font-mono text-[11px] font-semibold tabular-nums">
              {files.length} {files.length === 1 ? 'file' : 'files'}
            </span>
            {totalBytes > 0 && (
              <span className="text-[11px] text-zinc-500 font-mono tabular-nums">
                {formatBytes(totalBytes)}
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400 truncate mt-0.5">
            {folderName}
            {decodingPendingCount > 0 && (
              <span className="inline-flex items-center gap-1 ml-2 text-amber-300 font-mono">
                <Loader2 className="w-3 h-3 animate-spin" />
                Rendering {decodingPendingCount} preview{decodingPendingCount === 1 ? '' : 's'}...
              </span>
            )}
            {isUploadingNow && (
              <span className="inline-flex items-center gap-1 ml-2 text-red-400 font-mono">
                <Loader2 className="w-3 h-3 animate-spin" />
                Saving {uploadProgress!.done}/{uploadProgress!.total}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isProcessing}
            onClick={onAddFiles}
            className="btn-3d-red px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add More Files</span>
          </button>

          <button
            type="button"
            disabled={isProcessing}
            onClick={onAddFolder}
            className="btn-3d-dark px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5 text-red-400" />
            <span>Add Folder</span>
          </button>

          <button
            type="button"
            disabled={isProcessing}
            onClick={onChangeFolder}
            title="Replace entire selection with another folder"
            className="btn-3d-dark px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-zinc-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 whitespace-nowrap"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Replace</span>
          </button>

          <div className="inline-flex rounded-lg overflow-hidden border border-zinc-800">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              title="Thumbnail Grid View"
              className={`p-1.5 cursor-pointer ${
                viewMode === 'grid'
                  ? 'bg-red-600 text-white'
                  : 'bg-zinc-900 text-zinc-400 hover:text-white'
              }`}
            >
              <Grid2x2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              title="List View"
              className={`p-1.5 cursor-pointer ${
                viewMode === 'list'
                  ? 'bg-red-600 text-white'
                  : 'bg-zinc-900 text-zinc-400 hover:text-white'
              }`}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>

          {!isProcessing && (
            <button
              type="button"
              onClick={onClearAll}
              title="Remove all selected files"
              className="btn-3d-dark p-1.5 rounded-lg text-zinc-400 hover:text-red-400 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Live Upload Progress Bar */}
      {isUploadingNow && uploadProgress && (
        <div className="h-1.5 rounded-full bg-black/60 overflow-hidden border border-white/5">
          <div
            className="h-full rounded-full bg-gradient-to-r from-red-700 via-red-500 to-rose-400 transition-all duration-200"
            style={{
              width: `${Math.min(
                100,
                Math.round((uploadProgress.done / Math.max(1, uploadProgress.total)) * 100)
              )}%`,
            }}
          />
        </div>
      )}

      {/* Grid or List Preview Gallery */}
      {viewMode === 'grid' ? (
        <div className="max-h-[420px] overflow-y-auto pr-1 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
          {displayedFiles.map((item, idx) => {
            const name = getDetectedFileName(item);
            const ext = (getExt(name) || 'FILE').toUpperCase().slice(0, 5);
            const thumb = getThumbInfo(item);
            const isNative = mode === 'image' && isBrowserPreviewableImage(name);
            const isWaitingDecode = !thumb && !isNative && Boolean(item.file) && decodingPendingCount > 0;
            const isSaved = Boolean(item.uploaded || (uploadProgress && idx < uploadProgress.done));

            return (
              <div
                key={item.relativePath}
                className="group relative rounded-xl overflow-hidden bg-zinc-950 border border-white/8 hover:border-red-500/50 transition-all flex flex-col"
              >
                {/* Remove Button */}
                {!isProcessing && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveFile(item.relativePath);
                    }}
                    title={`Remove ${name}`}
                    aria-label={`Remove ${name}`}
                    className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/80 border border-white/15 text-zinc-300 hover:bg-red-600 hover:border-red-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}

                {/* Thumbnail Canvas (click to inspect large preview) */}
                <button
                  type="button"
                  onClick={() => setLightboxPath(item.relativePath)}
                  title="Click to inspect larger preview"
                  className="relative aspect-[4/3] w-full flex items-center justify-center overflow-hidden cursor-pointer bg-[radial-gradient(#27272a_1px,transparent_1px)] [background-size:10px_10px] bg-zinc-950"
                >
                  {thumb?.url ? (
                    <img
                      src={thumb.url}
                      alt={name}
                      loading="lazy"
                      className={
                        thumb.isRealPreview
                          ? 'w-full h-full object-contain p-0.5 transition-transform duration-200 group-hover:scale-[1.03]'
                          : 'w-full h-full object-cover opacity-90'
                      }
                    />
                  ) : isWaitingDecode ? (
                    <div className="flex flex-col items-center gap-1.5 text-zinc-400">
                      <Loader2 className="w-5 h-5 text-red-400 animate-spin" />
                      <span className="font-mono text-[10px] font-semibold text-red-300">{ext}</span>
                    </div>
                  ) : (
                    <span className="px-2.5 py-1 rounded-md border border-red-500/35 bg-red-950/45 text-red-300 font-mono text-xs font-bold">
                      {ext}
                    </span>
                  )}

                  {/* Format Badge */}
                  <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 border border-white/10 text-[9px] font-mono font-bold text-zinc-200 uppercase">
                    {ext}
                  </span>

                  {/* Saved to R2 Badge */}
                  {isSaved && (
                    <span
                      title="Saved to cloud"
                      className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-emerald-950/90 border border-emerald-500/50 flex items-center justify-center"
                    >
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                    </span>
                  )}
                </button>

                {/* File Name & Size */}
                <div className="px-2 py-1.5 border-t border-white/6 bg-[#0b0c10]">
                  <p className="font-mono text-[11px] text-zinc-100 truncate" title={name}>
                    {name}
                  </p>
                  <div className="flex items-center justify-between gap-1 text-[10px] text-zinc-500 font-mono mt-0.5">
                    <span className="truncate">
                      {thumb?.source && thumb.source !== 'native'
                        ? thumb.source === 'video-frame'
                          ? 'Frame'
                          : thumb.isRealPreview
                            ? 'Preview'
                            : 'Info'
                        : formatBytes(getDetectedFileSize(item))}
                    </span>
                    <span className="tabular-nums shrink-0">
                      {thumb?.source && thumb.source !== 'native'
                        ? formatBytes(getDetectedFileSize(item))
                        : ''}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="max-h-[380px] overflow-y-auto rounded-xl border border-white/8 divide-y divide-white/6 bg-black/40">
          {displayedFiles.map((item, idx) => {
            const name = getDetectedFileName(item);
            const ext = (getExt(name) || 'FILE').toUpperCase().slice(0, 5);
            const thumb = getThumbInfo(item);
            const isNative = mode === 'image' && isBrowserPreviewableImage(name);
            const isWaitingDecode = !thumb && !isNative && Boolean(item.file) && decodingPendingCount > 0;
            const isSaved = Boolean(item.uploaded || (uploadProgress && idx < uploadProgress.done));

            return (
              <div
                key={item.relativePath}
                className="flex items-center justify-between gap-3 px-2.5 py-1.5 hover:bg-white/[0.03] transition-colors"
              >
                <button
                  type="button"
                  onClick={() => setLightboxPath(item.relativePath)}
                  className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                >
                  {thumb?.url ? (
                    <img
                      src={thumb.url}
                      alt={name}
                      loading="lazy"
                      className="w-10 h-10 rounded-md object-contain border border-white/10 shrink-0 bg-zinc-950"
                    />
                  ) : isWaitingDecode ? (
                    <span className="w-10 h-10 rounded-md border border-red-500/25 bg-zinc-950 flex items-center justify-center shrink-0">
                      <Loader2 className="w-4 h-4 text-red-400 animate-spin" />
                    </span>
                  ) : (
                    <span className="w-10 h-10 rounded-md border border-red-500/25 bg-red-950/30 text-red-300 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                      {ext}
                    </span>
                  )}

                  <div className="min-w-0">
                    <p className="font-mono text-xs text-zinc-100 truncate" title={name}>
                      {name}
                    </p>
                    <p className="font-mono text-[10px] text-zinc-500 truncate">
                      {ext} · {formatBytes(getDetectedFileSize(item))}
                      {thumb?.source && thumb.source !== 'native'
                        ? ` · ${SOURCE_LABELS[thumb.source] || thumb.source}`
                        : ''}
                    </p>
                  </div>
                </button>

                <div className="flex items-center gap-2 shrink-0">
                  {isSaved && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                  {!isProcessing && (
                    <button
                      type="button"
                      onClick={() => onRemoveFile(item.relativePath)}
                      title={`Remove ${name}`}
                      aria-label={`Remove ${name}`}
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-red-950/30 transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination Controls */}
      {files.length > displayedFiles.length && (
        <div className="flex items-center justify-center gap-3 pt-1 text-xs font-mono">
          <span className="text-zinc-500">
            Showing {displayedFiles.length} of {files.length}
          </span>
          <button
            type="button"
            onClick={() => setPreviewLimit((n) => n + 120)}
            className="btn-3d-dark px-3 py-1 rounded-lg text-zinc-200 cursor-pointer"
          >
            Show 120 More
          </button>
          <button
            type="button"
            onClick={() => setPreviewLimit(files.length)}
            className="text-red-400 hover:text-red-300 cursor-pointer"
          >
            Show All ({files.length})
          </button>
        </div>
      )}

      {/* Lightweight Image Preview Lightbox */}
      {lightboxItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview of ${lightboxName}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxPath(null);
          }}
        >
          <div className="surface-3d rounded-2xl w-full max-w-3xl overflow-hidden border border-white/12 shadow-2xl">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/8 bg-[#0b0c10]">
              <div className="min-w-0">
                <p className="font-mono text-xs sm:text-sm font-bold text-white truncate" title={lightboxName}>
                  {lightboxName}
                </p>
                <p className="font-mono text-[11px] text-zinc-400">
                  {lightboxExt} · {formatBytes(getDetectedFileSize(lightboxItem))}
                  {lightboxThumb?.source
                    ? ` · ${SOURCE_LABELS[lightboxThumb.source] || lightboxThumb.source}`
                    : ' · No embedded preview'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isProcessing && (
                  <button
                    type="button"
                    onClick={() => {
                      onRemoveFile(lightboxItem.relativePath);
                    }}
                    className="btn-3d-dark px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-red-400 hover:text-red-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLightboxPath(null)}
                  aria-label="Close preview"
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="relative flex items-center justify-center min-h-[280px] max-h-[65vh] p-4 bg-[radial-gradient(#27272a_1px,transparent_1px)] [background-size:14px_14px] bg-zinc-950">
              {lightboxThumb?.url ? (
                <img
                  src={lightboxThumb.url}
                  alt={lightboxName}
                  className="max-h-[58vh] max-w-full object-contain rounded-lg"
                />
              ) : (
                <span className="px-4 py-2 rounded-xl border border-red-500/35 bg-red-950/40 text-red-300 font-mono text-sm font-bold">
                  {lightboxExt}
                </span>
              )}

              {lightboxIndex > 0 && (
                <button
                  type="button"
                  onClick={() => setLightboxPath(files[lightboxIndex - 1].relativePath)}
                  aria-label="Previous file"
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/75 border border-white/15 text-white hover:bg-red-600 flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}

              {lightboxIndex >= 0 && lightboxIndex < files.length - 1 && (
                <button
                  type="button"
                  onClick={() => setLightboxPath(files[lightboxIndex + 1].relativePath)}
                  aria-label="Next file"
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/75 border border-white/15 text-white hover:bg-red-600 flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
