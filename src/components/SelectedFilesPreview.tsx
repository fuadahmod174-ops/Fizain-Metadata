import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  Grid2x2,
  List,
  Loader2,
  Play,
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
import {
  getActiveR2SessionForMode,
  getMediaFileFromStorage,
  getR2ObjectRef,
} from '../utils/mediaStorage';
import { downloadFileFromR2TempSession } from '../utils/r2TempStorage';
import {
  getPersistedThumbsBatch,
  savePersistedThumb,
} from '../utils/previewThumbStore';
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

async function resolvePlayableOrDecodableFile(
  item: DetectedImageFile,
  mode: 'image' | 'video'
): Promise<File | null> {
  if (item.file && item.file.size > 0) return item.file;

  if (item.storageId) {
    const fromStorage = await getMediaFileFromStorage(item.storageId);
    if (fromStorage) return fromStorage;
  }

  if (item.r2Key) {
    const existingRef = item.storageId ? getR2ObjectRef(item.storageId) : undefined;
    const ref = existingRef ?? {
      sessionId: getActiveR2SessionForMode(mode) || '',
      key: item.r2Key,
      filename: getDetectedFileName(item),
      mimeType: item.mimeType || (mode === 'video' ? 'video/mp4' : 'application/octet-stream'),
    };
    try {
      const downloaded = await downloadFileFromR2TempSession(ref);
      if (downloaded) return downloaded;
    } catch {
      return null;
    }
  }

  return null;
}

function createCompactNativeThumbDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (!w || !h) {
          resolve(null);
          return;
        }
        const scale = Math.min(260 / w, 260 / h, 1);
        const cw = Math.max(24, Math.round(w * scale));
        const ch = Math.max(24, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, cw, ch);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        canvas.width = 0;
        canvas.height = 0;
        resolve(dataUrl);
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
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
        finish(canvas.toDataURL('image/jpeg', 0.74));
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

function makeItemWorkKey(item: DetectedImageFile): string {
  const name = getDetectedFileName(item);
  const size = item.file?.size ?? getDetectedFileSize(item);
  const lm = item.file?.lastModified ?? 0;
  return `${item.relativePath}::${item.storageId || ''}::${name}::${size}::${lm}`;
}

/**
 * Shared hook that:
 * 1) Hydrates saved thumbnails immediately from IndexedDB so refreshing the page NEVER removes previews.
 * 2) Creates instant native object URLs (and persists compact thumbnails to IndexedDB for reload).
 * 3) Decodes EPS/AI/PSD/PDF/TIFF/RAW/HEIC/ZIP artwork previews & video frames from local File OR temporary R2 fallback.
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
  const persistedNativeKeysRef = useRef<Set<string>>(new Set());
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
      persistedNativeKeysRef.current.clear();
      setExtractedThumbs({});
      setDecodingPendingCount(0);
    }
  }, [files.length]);

  useEffect(() => {
    if (visibleSlice.length === 0) return;
    let cancelled = false;

    const runPipeline = async () => {
      // Step 1: Hydrate persisted thumbnails from IndexedDB first (keeps all previews across refresh!)
      const idbHits = await getPersistedThumbsBatch(visibleSlice, mode);
      if (cancelled || !isMountedRef.current) return;

      const toHydrate: Record<string, ExtractedThumbEntry> = {};
      const toDecode: DetectedImageFile[] = [];
      const toPersistNative: DetectedImageFile[] = [];

      for (const item of visibleSlice) {
        const name = getDetectedFileName(item);
        const workKey = makeItemWorkKey(item);
        const idbEntry = idbHits[item.relativePath];

        if (idbEntry?.url) {
          toHydrate[item.relativePath] = {
            url: idbEntry.url,
            source: idbEntry.source as PreviewSourceKind | 'video-frame' | undefined,
            isRealPreview: idbEntry.isRealPreview,
          };
          finishedKeysRef.current.add(workKey);
          persistedNativeKeysRef.current.add(workKey);
          continue;
        }

        // If native image still has local File, persist compact JPEG thumb to IndexedDB for future refresh
        if (mode === 'image' && isBrowserPreviewableImage(name) && item.file) {
          if (!persistedNativeKeysRef.current.has(workKey)) {
            persistedNativeKeysRef.current.add(workKey);
            toPersistNative.push(item);
          }
          continue;
        }

        if (finishedKeysRef.current.has(workKey) || inFlightKeysRef.current.has(workKey)) {
          continue;
        }

        // Fast sync hit in RAM preview cache (images only)
        if (mode === 'image' && item.file) {
          const cached = getCachedPreview(item.file);
          if (cached?.base64) {
            const entry: ExtractedThumbEntry = {
              url: `data:${cached.mimeType};base64,${cached.base64}`,
              source: cached.previewSource,
              isRealPreview: Boolean(cached.previewSource),
            };
            toHydrate[item.relativePath] = entry;
            finishedKeysRef.current.add(workKey);
            void savePersistedThumb(item, mode, entry);
            continue;
          }
        }

        // Only decode if we have a local File OR a temporary R2 reference to recover it from
        if (item.file || item.storageId || item.r2Key) {
          toDecode.push(item);
        }
      }

      if (Object.keys(toHydrate).length > 0 && isMountedRef.current) {
        setExtractedThumbs((prev) => ({ ...prev, ...toHydrate }));
      }

      // Persist compact native thumbnails quietly in the background (survives refresh!)
      if (toPersistNative.length > 0) {
        void (async () => {
          let pCursor = 0;
          const persistWorker = async () => {
            while (!cancelled && isMountedRef.current) {
              const idx = pCursor++;
              if (idx >= toPersistNative.length) break;
              const item = toPersistNative[idx];
              if (!item.file) continue;
              const dataUrl = await createCompactNativeThumbDataUrl(item.file);
              if (dataUrl) {
                void savePersistedThumb(item, 'image', {
                  url: dataUrl,
                  source: 'native',
                  isRealPreview: true,
                });
              }
            }
          };
          await Promise.all([persistWorker(), persistWorker()]);
        })();
      }

      if (toDecode.length === 0) return;

      for (const item of toDecode) {
        inFlightKeysRef.current.add(makeItemWorkKey(item));
      }
      if (isMountedRef.current) {
        setDecodingPendingCount(inFlightKeysRef.current.size);
      }

      let cursor = 0;
      const workerCount = Math.min(mode === 'image' ? 3 : 2, toDecode.length);

      const runWorker = async () => {
        while (isMountedRef.current) {
          const idx = cursor++;
          if (idx >= toDecode.length) break;
          const item = toDecode[idx];
          const workKey = makeItemWorkKey(item);

          try {
            const file = await resolvePlayableOrDecodableFile(item, mode);
            if (!file) continue;

            if (mode === 'image') {
              if (isBrowserPreviewableImage(getDetectedFileName(item))) {
                const dataUrl = await createCompactNativeThumbDataUrl(file);
                if (dataUrl) {
                  const entry: ExtractedThumbEntry = {
                    url: dataUrl,
                    source: 'native',
                    isRealPreview: true,
                  };
                  void savePersistedThumb(item, 'image', entry);
                  if (isMountedRef.current) {
                    setExtractedThumbs((prev) => ({
                      ...prev,
                      [item.relativePath]: entry,
                    }));
                  }
                }
              } else {
                const decoded = await compressImageForAI(file);
                if (decoded?.base64) {
                  const entry: ExtractedThumbEntry = {
                    url: `data:${decoded.mimeType};base64,${decoded.base64}`,
                    source: decoded.previewSource,
                    isRealPreview: Boolean(decoded.previewSource),
                  };
                  void savePersistedThumb(item, 'image', entry);
                  if (isMountedRef.current) {
                    setExtractedThumbs((prev) => ({
                      ...prev,
                      [item.relativePath]: entry,
                    }));
                  }
                }
              }
            } else {
              const thumbDataUrl = await extractQuickVideoThumb(file);
              if (thumbDataUrl) {
                const entry: ExtractedThumbEntry = {
                  url: thumbDataUrl,
                  source: 'video-frame',
                  isRealPreview: true,
                };
                void savePersistedThumb(item, 'video', entry);
                if (isMountedRef.current) {
                  setExtractedThumbs((prev) => ({
                    ...prev,
                    [item.relativePath]: entry,
                  }));
                }
              }
            }
          } catch {
            // keep clean format badge fallback
          } finally {
            inFlightKeysRef.current.delete(workKey);
            finishedKeysRef.current.add(workKey);
            if (isMountedRef.current) {
              setDecodingPendingCount(inFlightKeysRef.current.size);
            }
          }
        }
      };

      for (let i = 0; i < workerCount; i++) {
        void runWorker();
      }
    };

    void runPipeline();
    return () => {
      cancelled = true;
    };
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

  // Playable video state inside focused Preview viewer
  const [playableVideoUrl, setPlayableVideoUrl] = useState<string | null>(null);
  const [videoOriginLabel, setVideoOriginLabel] = useState<string>('');
  const [isLoadingVideo, setIsLoadingVideo] = useState(false);
  const [videoPlayError, setVideoPlayError] = useState<string | null>(null);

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
  const focusedItem = focusedIndex >= 0 ? files[focusedIndex] : null;

  // Load playable video stream from local File OR temporary R2 storage when user opens a video in Preview
  useEffect(() => {
    let active = true;
    let createdObjectUrl: string | null = null;

    setPlayableVideoUrl(null);
    setVideoPlayError(null);
    setVideoOriginLabel('');

    if (!open || mode !== 'video' || !focusedItem) {
      setIsLoadingVideo(false);
      return;
    }

    const loadVideoSource = async () => {
      // Immediate local playback when File is still in memory
      if (focusedItem.file && focusedItem.file.size > 0) {
        createdObjectUrl = URL.createObjectURL(focusedItem.file);
        if (active) {
          setPlayableVideoUrl(createdObjectUrl);
          setVideoOriginLabel(focusedItem.uploaded ? 'Saved in R2 · Playable' : 'Local preview · Saving to R2');
          setIsLoadingVideo(false);
        }
        return;
      }

      // Otherwise load video from temporary Cloudflare R2 session after refresh
      if (!focusedItem.storageId && !focusedItem.r2Key) {
        if (active) {
          setVideoPlayError('Video file is not available in temporary R2 storage.');
          setIsLoadingVideo(false);
        }
        return;
      }

      setIsLoadingVideo(true);
      try {
        const fetched = await resolvePlayableOrDecodableFile(focusedItem, 'video');
        if (!active) return;
        if (!fetched) {
          setVideoPlayError('Unable to load video from temporary R2 storage.');
          setIsLoadingVideo(false);
          return;
        }
        createdObjectUrl = URL.createObjectURL(fetched);
        setPlayableVideoUrl(createdObjectUrl);
        setVideoOriginLabel('Loaded from Temporary R2');
      } catch {
        if (active) {
          setVideoPlayError('Unable to load video from temporary R2 storage.');
        }
      } finally {
        if (active) setIsLoadingVideo(false);
      }
    };

    void loadVideoSource();

    return () => {
      active = false;
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [open, mode, focusedItem]);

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
                    mode === 'video'
                      ? videoOriginLabel
                        ? ` · ${videoOriginLabel}`
                        : isLoadingVideo
                          ? ' · Loading from R2...'
                          : ''
                      : focusedThumb?.source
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

        {/* Body: either Full Focus Viewer (playable video or zoomed artwork) OR Grid/List Gallery */}
        {focusedItem ? (
          <div className="relative flex-1 min-h-[320px] flex flex-col items-center justify-center p-4 bg-[radial-gradient(#27272a_1px,transparent_1px)] [background-size:14px_14px] bg-zinc-950 overflow-hidden">
            {mode === 'video' ? (
              isLoadingVideo ? (
                <div className="flex flex-col items-center gap-3 text-zinc-300">
                  {focusedThumb?.url && (
                    <img
                      src={focusedThumb.url}
                      alt={focusedName}
                      className="max-h-[40vh] max-w-full rounded-lg opacity-50 object-contain"
                    />
                  )}
                  <div className="flex items-center gap-2 text-xs font-mono">
                    <Loader2 className="w-4 h-4 text-red-400 animate-spin" />
                    <span>Loading playable video from temporary R2...</span>
                  </div>
                </div>
              ) : playableVideoUrl && !videoPlayError ? (
                <video
                  key={playableVideoUrl}
                  src={playableVideoUrl}
                  poster={focusedThumb?.url}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  onError={() =>
                    setVideoPlayError(
                      'This video codec cannot be played directly in the browser, but frame extraction & CSV generation still work.'
                    )
                  }
                  className="max-h-[68vh] max-w-full rounded-xl bg-black border border-white/10 shadow-2xl"
                />
              ) : (
                <div className="flex flex-col items-center gap-3 text-center max-w-md">
                  {focusedThumb?.url ? (
                    <img
                      src={focusedThumb.url}
                      alt={focusedName}
                      className="max-h-[48vh] max-w-full object-contain rounded-lg border border-white/10"
                    />
                  ) : (
                    <span className="px-4 py-2 rounded-xl border border-red-500/35 bg-red-950/40 text-red-300 font-mono text-sm font-bold">
                      {focusedExt}
                    </span>
                  )}
                  <p className="text-xs text-zinc-400">
                    {videoPlayError || 'Video preview unavailable.'}
                  </p>
                </div>
              )
            ) : focusedThumb?.url ? (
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
                  const isWaiting =
                    !thumb && !isNative && Boolean(item.file || item.storageId || item.r2Key) && decodingPendingCount > 0;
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
                        title={mode === 'video' ? 'Click to play video preview' : 'Click to zoom preview'}
                        className="relative aspect-[4/3] w-full flex items-center justify-center overflow-hidden cursor-pointer bg-[radial-gradient(#27272a_1px,transparent_1px)] [background-size:10px_10px] bg-zinc-950"
                      >
                        {thumb?.url ? (
                          <img
                            src={thumb.url}
                            alt={name}
                            loading="lazy"
                            className={
                              mode === 'video'
                                ? 'w-full h-full object-cover'
                                : thumb.isRealPreview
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

                        {mode === 'video' && (
                          <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                            <span className="w-9 h-9 rounded-full bg-black/65 border border-white/30 group-hover:bg-red-600 group-hover:border-red-300 flex items-center justify-center transition-colors shadow-lg">
                              <Play className="w-4 h-4 text-white fill-current ml-0.5" />
                            </span>
                          </span>
                        )}

                        <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/80 border border-white/10 text-[9px] font-mono font-bold text-zinc-200 uppercase">
                          {ext}
                        </span>

                        {isSaved && (
                          <span
                            title="Saved to temporary R2"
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
                  const isWaiting =
                    !thumb && !isNative && Boolean(item.file || item.storageId || item.r2Key) && decodingPendingCount > 0;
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
                        <span className="relative w-9 h-9 shrink-0">
                          {thumb?.url ? (
                            <img
                              src={thumb.url}
                              alt={name}
                              loading="lazy"
                              className={`w-9 h-9 rounded-md border border-white/10 bg-zinc-950 ${
                                mode === 'video' ? 'object-cover' : 'object-contain'
                              }`}
                            />
                          ) : isWaiting ? (
                            <span className="w-9 h-9 rounded-md border border-red-500/25 bg-zinc-950 flex items-center justify-center">
                              <Loader2 className="w-4 h-4 text-red-400 animate-spin" />
                            </span>
                          ) : (
                            <span className="w-9 h-9 rounded-md border border-red-500/25 bg-red-950/30 text-red-300 font-mono text-[10px] font-bold flex items-center justify-center">
                              {ext}
                            </span>
                          )}
                          {mode === 'video' && (
                            <span className="absolute inset-0 flex items-center justify-center">
                              <Play className="w-3.5 h-3.5 text-white fill-current drop-shadow" />
                            </span>
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="font-mono text-xs text-zinc-100 truncate">{name}</p>
                          <p className="font-mono text-[10px] text-zinc-500 truncate">
                            {ext} · {formatBytes(getDetectedFileSize(item))}
                            {mode === 'video' ? ' · Click to play' : ''}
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
            {mode === 'video'
              ? 'Click any video to play (loads from local memory or temporary R2) · Previews survive refresh'
              : 'Click any artwork to zoom · Previews are saved across page refreshes'}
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
