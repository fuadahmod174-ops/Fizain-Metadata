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

export interface ExtractedThumbEntry {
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
      const scale = Math.min(320 / vw, 240 / vh, 1);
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
        finish(canvas.toDataURL('image/jpeg', 0.7));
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

/**
 * Shared hook that immediately creates native object URLs and asynchronously decodes
 * real EPS/AI/PSD/PDF/TIFF/RAW/HEIC/ZIP artwork previews (or video frame thumbnails)
 * straight into the bounded browser-memory cache so both small row icons and the
 * Preview UI modal show previews instantaneously with zero duplicate decoding.
 */
export function useInstantFilePreviews(
  files: DetectedImageFile[],
  mode: 'image' | 'video',
  limit: number
) {
  const [extractedThumbs, setExtractedThumbs] = useState<Record<string, ExtractedThumbEntry>>({});
  const [decodingPendingCount, setDecodingPendingCount] = useState(0);
  const finishedKeysRef = useRef<Set<string>>(new Set());
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const visibleSlice = useMemo(() => files.slice(0, limit), [files, limit]);

  const nativeUrls = useMemo(() => {
    const map = new Map<string, string>();
    if (mode !== 'image') return map;
    for (const item of visibleSlice) {
      const name = getDetectedFileName(item);
      if (item.file && isBrowserPreviewableImage(name)) {
        map.set(item.relativePath, URL.createObjectURL(item.file));
      }
    }
    return map;
  }, [mode, visibleSlice]);

  useEffect(() => {
    return () => {
      nativeUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [nativeUrls]);

  useEffect(() => {
    if (files.length === 0) {
      finishedKeysRef.current.clear();
      inFlightKeysRef.current.clear();
      setExtractedThumbs({});
      setDecodingPendingCount(0);
    }
  }, [files.length]);

  useEffect(() => {
    const toHydrateSync: Record<string, ExtractedThumbEntry> = {};
    const toDecode: DetectedImageFile[] = [];

    for (const item of visibleSlice) {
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
  }, [visibleSlice, mode]);

  const getThumbInfo = (item: DetectedImageFile): ExtractedThumbEntry | null => {
    const native = nativeUrls.get(item.relativePath);
    if (native) {
      return { url: native, source: 'native', isRealPreview: true };
    }
    return extractedThumbs[item.relativePath] || null;
  };

  return {
    getThumbInfo,
    decodingPendingCount,
  };
}

interface SelectedFilesPreviewModalProps {
  open: boolean;
  mode: 'image' | 'video';
  files: DetectedImageFile[];
  folderName: string;
  isProcessing: boolean;
  uploadProgress?: { done: number; total: number } | null;
  initialFocusPath?: string | null;
  getThumbInfo: (item: DetectedImageFile) => ExtractedThumbEntry | null;
  decodingPendingCount: number;
  onClose: () => void;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onRemoveFile: (relativePath: string) => void;
  onClearAll: () => void;
}

export function SelectedFilesPreviewModal({
  open,
  mode,
  files,
  folderName,
  isProcessing,
  uploadProgress,
  initialFocusPath,
  getThumbInfo,
  decodingPendingCount,
  onClose,
  onAddFiles,
  onAddFolder,
  onRemoveFile,
  onClearAll,
}: SelectedFilesPreviewModalProps) {
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [previewLimit, setPreviewLimit] = useState(180);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setFocusedPath(initialFocusPath || null);
      setPreviewLimit(180);
    }
  }, [open, initialFocusPath]);

  useEffect(() => {
    if (focusedPath && !files.some((f) => f.relativePath === focusedPath)) {
      setFocusedPath(null);
    }
    if (open && files.length === 0) {
      onClose();
    }
  }, [files, focusedPath, open, onClose]);

  const focusedIndex = useMemo(
    () => (focusedPath ? files.findIndex((f) => f.relativePath === focusedPath) : -1),
    [files, focusedPath]
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (focusedPath) setFocusedPath(null);
        else onClose();
      } else if (focusedPath && e.key === 'ArrowRight' && focusedIndex < files.length - 1) {
        setFocusedPath(files[focusedIndex + 1].relativePath);
      } else if (focusedPath && e.key === 'ArrowLeft' && focusedIndex > 0) {
        setFocusedPath(files[focusedIndex - 1].relativePath);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, focusedPath, focusedIndex, files, onClose]);

  if (!open) return null;

  const displayedFiles = files.slice(0, previewLimit);
  const totalBytes = files.reduce((sum, item) => sum + getDetectedFileSize(item), 0);
  const isUploadingNow = Boolean(uploadProgress && uploadProgress.done < uploadProgress.total);

  const focusedItem = focusedIndex >= 0 ? files[focusedIndex] : null;
  const focusedThumb = focusedItem ? getThumbInfo(focusedItem) : null;
  const focusedName = focusedItem ? getDetectedFileName(focusedItem) : '';
  const focusedExt = (getExt(focusedName) || 'FILE').toUpperCase().slice(0, 6);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Selected Files Preview"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          if (focusedPath) setFocusedPath(null);
          else onClose();
        }
      }}
    >
      <div className="surface-3d rounded-2xl w-full max-w-5xl max-h-[88vh] flex flex-col border border-white/12 shadow-2xl shadow-black/80 overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b border-white/8 bg-[#0b0c10]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {focusedItem && (
                <button
                  type="button"
                  onClick={() => setFocusedPath(null)}
                  className="btn-3d-dark px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>All</span>
                </button>
              )}
              <h2 className="text-sm font-bold text-white truncate">
                {focusedItem ? focusedName : folderName || 'Selected Files Preview'}
              </h2>
              {!focusedItem && (
                <span className="px-2 py-0.5 rounded-md bg-red-600/20 border border-red-500/40 text-red-300 font-mono text-[11px] font-semibold tabular-nums shrink-0">
                  {files.length}
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-400 font-mono mt-0.5 truncate">
              {focusedItem
                ? `${focusedExt} · ${formatBytes(getDetectedFileSize(focusedItem))}${
                    focusedThumb?.source
                      ? ` · ${SOURCE_LABELS[focusedThumb.source] || focusedThumb.source}`
                      : ' · No embedded preview'
                  }`
                : `${files.length} ${files.length === 1 ? 'file' : 'files'} · ${formatBytes(totalBytes)}${
                    decodingPendingCount > 0 ? ` · Loading ${decodingPendingCount} preview(s)...` : ''
                  }${
                    isUploadingNow
                      ? ` · Saving ${uploadProgress!.done}/${uploadProgress!.total}`
                      : ''
                  }`}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {focusedItem ? (
              !isProcessing && (
                <button
                  type="button"
                  onClick={() => onRemoveFile(focusedItem.relativePath)}
                  className="btn-3d-dark px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-red-400 hover:text-red-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              )
            ) : (
              <>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={onAddFiles}
                  className="btn-3d-red px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Files</span>
                </button>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={onAddFolder}
                  className="btn-3d-dark px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 whitespace-nowrap"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-red-400" />
                  <span className="hidden sm:inline">Add Folder</span>
                </button>
                <div className="inline-flex rounded-lg overflow-hidden border border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    title="Grid View"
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
                    title="Clear all files"
                    className="btn-3d-dark p-1.5 rounded-lg text-zinc-400 hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close previews"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: either Full Focus Viewer OR Grid/List Gallery */}
        {focusedItem ? (
          <div className="relative flex-1 min-h-[300px] flex items-center justify-center p-4 bg-[radial-gradient(#27272a_1px,transparent_1px)] [background-size:14px_14px] bg-zinc-950 overflow-hidden">
            {focusedThumb?.url ? (
              <img
                src={focusedThumb.url}
                alt={focusedName}
                className="max-h-[68vh] max-w-full object-contain rounded-lg"
              />
            ) : (
              <span className="px-4 py-2 rounded-xl border border-red-500/35 bg-red-950/40 text-red-300 font-mono text-sm font-bold">
                {focusedExt}
              </span>
            )}

            {focusedIndex > 0 && (
              <button
                type="button"
                onClick={() => setFocusedPath(files[focusedIndex - 1].relativePath)}
                aria-label="Previous file"
                className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/75 border border-white/15 text-white hover:bg-red-600 flex items-center justify-center cursor-pointer"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}

            {focusedIndex >= 0 && focusedIndex < files.length - 1 && (
              <button
                type="button"
                onClick={() => setFocusedPath(files[focusedIndex + 1].relativePath)}
                aria-label="Next file"
                className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/75 border border-white/15 text-white hover:bg-red-600 flex items-center justify-center cursor-pointer"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 bg-[#07080a]">
            {viewMode === 'grid' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
                {displayedFiles.map((item, idx) => {
                  const name = getDetectedFileName(item);
                  const ext = (getExt(name) || 'FILE').toUpperCase().slice(0, 5);
                  const thumb = getThumbInfo(item);
                  const isNative = mode === 'image' && isBrowserPreviewableImage(name);
                  const isWaiting = !thumb && !isNative && Boolean(item.file) && decodingPendingCount > 0;
                  const isSaved = Boolean(item.uploaded || (uploadProgress && idx < uploadProgress.done));

                  return (
                    <div
                      key={item.relativePath}
                      className="group relative rounded-xl overflow-hidden bg-zinc-950 border border-white/8 hover:border-red-500/50 transition-all flex flex-col"
                    >
                      {!isProcessing && (
                        <button
                          type="button"
                          onClick={() => onRemoveFile(item.relativePath)}
                          title={`Remove ${name}`}
                          aria-label={`Remove ${name}`}
                          className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/80 border border-white/15 text-zinc-300 hover:bg-red-600 hover:border-red-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setFocusedPath(item.relativePath)}
                        className="relative aspect-[4/3] w-full flex items-center justify-center overflow-hidden cursor-pointer bg-[radial-gradient(#27272a_1px,transparent_1px)] [background-size:10px_10px] bg-zinc-950"
                      >
                        {thumb?.url ? (
                          <img
                            src={thumb.url}
                            alt={name}
                            loading="lazy"
                            className={
                              thumb.isRealPreview
                                ? 'w-full h-full object-contain p-0.5'
                                : 'w-full h-full object-cover opacity-90'
                            }
                          />
                        ) : isWaiting ? (
                          <Loader2 className="w-5 h-5 text-red-400 animate-spin" />
                        ) : (
                          <span className="px-2.5 py-1 rounded-md border border-red-500/35 bg-red-950/45 text-red-300 font-mono text-xs font-bold">
                            {ext}
                          </span>
                        )}

                        <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 border border-white/10 text-[9px] font-mono font-bold text-zinc-200 uppercase">
                          {ext}
                        </span>

                        {isSaved && (
                          <span
                            title="Saved to cloud"
                            className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-emerald-950/90 border border-emerald-500/50 flex items-center justify-center"
                          >
                            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                          </span>
                        )}
                      </button>

                      <div className="px-2 py-1.5 border-t border-white/6 bg-[#0b0c10]">
                        <p className="font-mono text-[11px] text-zinc-100 truncate" title={name}>
                          {name}
                        </p>
                        <p className="text-[10px] text-zinc-500 font-mono tabular-nums mt-0.5">
                          {formatBytes(getDetectedFileSize(item))}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-white/8 divide-y divide-white/6 bg-zinc-950/70">
                {displayedFiles.map((item, idx) => {
                  const name = getDetectedFileName(item);
                  const ext = (getExt(name) || 'FILE').toUpperCase().slice(0, 5);
                  const thumb = getThumbInfo(item);
                  const isNative = mode === 'image' && isBrowserPreviewableImage(name);
                  const isWaiting = !thumb && !isNative && Boolean(item.file) && decodingPendingCount > 0;
                  const isSaved = Boolean(item.uploaded || (uploadProgress && idx < uploadProgress.done));

                  return (
                    <div
                      key={item.relativePath}
                      className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-white/[0.03]"
                    >
                      <button
                        type="button"
                        onClick={() => setFocusedPath(item.relativePath)}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {thumb?.url ? (
                          <img
                            src={thumb.url}
                            alt={name}
                            loading="lazy"
                            className="w-9 h-9 rounded-md object-contain border border-white/10 shrink-0 bg-zinc-950"
                          />
                        ) : isWaiting ? (
                          <span className="w-9 h-9 rounded-md border border-red-500/25 bg-zinc-950 flex items-center justify-center shrink-0">
                            <Loader2 className="w-4 h-4 text-red-400 animate-spin" />
                          </span>
                        ) : (
                          <span className="w-9 h-9 rounded-md border border-red-500/25 bg-red-950/30 text-red-300 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                            {ext}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="font-mono text-xs text-zinc-100 truncate">{name}</p>
                          <p className="font-mono text-[10px] text-zinc-500 truncate">
                            {ext} · {formatBytes(getDetectedFileSize(item))}
                          </p>
                        </div>
                      </button>

                      <div className="flex items-center gap-2 shrink-0">
                        {isSaved && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                        {!isProcessing && (
                          <button
                            type="button"
                            onClick={() => onRemoveFile(item.relativePath)}
                            aria-label={`Remove ${name}`}
                            className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-red-950/30 cursor-pointer"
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

            {files.length > displayedFiles.length && (
              <div className="flex items-center justify-center gap-3 pt-4 text-xs font-mono">
                <button
                  type="button"
                  onClick={() => setPreviewLimit((n) => n + 180)}
                  className="btn-3d-dark px-3.5 py-1.5 rounded-lg text-zinc-200 cursor-pointer"
                >
                  Show 180 More ({files.length - displayedFiles.length} hidden)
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
          </div>
        )}

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-white/8 bg-[#0b0c10] flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono text-zinc-500">
            Click any artwork to zoom · Remove unwanted files anytime
          </span>
          <button
            type="button"
            onClick={onClose}
            className="btn-3d-red px-4 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
