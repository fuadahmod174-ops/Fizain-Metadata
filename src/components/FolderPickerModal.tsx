import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  FolderOpen,
  Grid2x2,
  Images,
  List,
  Loader2,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import {
  compressImageForAI,
  getDetectedFileName,
  getDetectedFileSize,
  inspectFolderFiles,
  isBrowserPreviewableImage,
  isCsvFile,
  isDirectSelectedFolderFile,
  pickFolderWithWebUiFallback,
  readDroppedFolderDetailed,
  type DetectedImageFile,
} from '../utils/imageProcessor';

type ModalMode = 'image' | 'video';
type ViewMode = 'grid' | 'list';
type SortMode = 'name' | 'size' | 'type';

interface FolderPickerModalProps {
  open: boolean;
  mode: ModalMode;
  initialFiles: DetectedImageFile[];
  initialFolderName: string;
  uploadProgress?: { done: number; total: number } | null;
  onClose: () => void;
  onConfirm: (selected: DetectedImageFile[], folderName: string) => void;
}

const VECTOR_EXTS = new Set(['eps', 'ai', 'svg']);
const DESIGN_EXTS = new Set(['psd', 'psb', 'pdf', 'tif', 'tiff', 'indd', 'cdr']);
const RASTER_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'ico', 'heic', 'heif']);
const VIDEO_COMMON_EXTS = new Set(['mp4', 'mov', 'm4v']);
const VIDEO_ALT_EXTS = new Set(['webm', 'mkv', 'avi', 'wmv', 'flv', 'mpeg', 'mpg']);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getExt(name: string): string {
  return (name.split('.').pop() || '').toLowerCase();
}

function getFilterCategory(name: string, mode: ModalMode): string {
  const ext = getExt(name);
  if (mode === 'video') {
    if (VIDEO_COMMON_EXTS.has(ext)) return 'mp4_mov';
    if (VIDEO_ALT_EXTS.has(ext)) return 'other_vid';
    return 'other';
  }
  if (RASTER_EXTS.has(ext)) return 'images';
  if (VECTOR_EXTS.has(ext)) return 'vectors';
  if (DESIGN_EXTS.has(ext)) return 'design';
  return 'other';
}

export function FolderPickerModal({
  open,
  mode,
  initialFiles,
  initialFolderName,
  uploadProgress,
  onClose,
  onConfirm,
}: FolderPickerModalProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const attemptedThumbsRef = useRef<Set<string>>(new Set());

  const [sourceItems, setSourceItems] = useState<DetectedImageFile[]>([]);
  const [folderName, setFolderName] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [skipCsv, setSkipCsv] = useState(true);
  const [rootOnly, setRootOnly] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [filterCat, setFilterCat] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(240);
  const [extractedThumbs, setExtractedThumbs] = useState<Record<string, string>>({});
  const [isScanning, setIsScanning] = useState(false);

  // Sync incoming files when modal opens
  useEffect(() => {
    if (!open) {
      attemptedThumbsRef.current.clear();
      return;
    }
    attemptedThumbsRef.current.clear();
    setSourceItems(initialFiles);
    setFolderName(initialFolderName);
    setSelectedPaths(new Set(initialFiles.map((f) => f.relativePath)));
    setFilterCat('all');
    setSearchQuery('');
    setVisibleLimit(240);
  }, [open, initialFiles, initialFolderName]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const applyNewFiles = (incoming: DetectedImageFile[], nextFolderName: string, append = false) => {
    setFolderName(nextFolderName || folderName || 'Selected Folder');
    const merged = append ? [...sourceItems] : [];
    const seen = new Set(merged.map((i) => i.relativePath));
    for (const item of incoming) {
      if (!seen.has(item.relativePath)) {
        seen.add(item.relativePath);
        merged.push(item);
      }
    }
    merged.sort((a, b) =>
      a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true })
    );

    const nextSelected = append ? new Set(selectedPaths) : new Set<string>();
    for (const item of incoming) {
      const file = item.file;
      const isCsv = file ? isCsvFile(file) : getExt(getDetectedFileName(item)) === 'csv';
      const isDirect = isDirectSelectedFolderFile(item.relativePath);
      if ((!skipCsv || !isCsv) && (!rootOnly || isDirect)) {
        nextSelected.add(item.relativePath);
      }
    }

    if (!append) {
      attemptedThumbsRef.current.clear();
      setExtractedThumbs({});
    }
    setSourceItems(merged);
    setSelectedPaths(nextSelected);
    setVisibleLimit(240);
  };

  // Compute filtered list + live skipped counts according to web UI folder settings
  const { eligibleItems, skippedCsvCount, skippedSubfolderCount } = useMemo(() => {
    const eligible: DetectedImageFile[] = [];
    let csvCount = 0;
    let subCount = 0;

    for (const item of sourceItems) {
      const name = getDetectedFileName(item);
      const isDirect = isDirectSelectedFolderFile(item.relativePath);
      const isCsv = item.file ? isCsvFile(item.file) : getExt(name) === 'csv';
      if (rootOnly && !isDirect) {
        subCount += 1;
        continue;
      }
      if (skipCsv && isCsv) {
        csvCount += 1;
        continue;
      }
      eligible.push(item);
    }

    return {
      eligibleItems: eligible,
      skippedCsvCount: csvCount,
      skippedSubfolderCount: subCount,
    };
  }, [sourceItems, skipCsv, rootOnly]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = eligibleItems.filter((item) => {
      const name = getDetectedFileName(item);
      if (filterCat !== 'all' && getFilterCategory(name, mode) !== filterCat) {
        return false;
      }
      if (q && !name.toLowerCase().includes(q) && !item.relativePath.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortMode === 'size') {
      sorted.sort((a, b) => getDetectedFileSize(b) - getDetectedFileSize(a));
    } else if (sortMode === 'type') {
      sorted.sort((a, b) => {
        const extA = getExt(getDetectedFileName(a));
        const extB = getExt(getDetectedFileName(b));
        return extA.localeCompare(extB) || a.relativePath.localeCompare(b.relativePath);
      });
    } else {
      sorted.sort((a, b) =>
        a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true })
      );
    }
    return sorted;
  }, [eligibleItems, filterCat, mode, searchQuery, sortMode]);

  const displayedItems = useMemo(
    () => filteredItems.slice(0, visibleLimit),
    [filteredItems, visibleLimit]
  );

  // Create object URLs for browser-renderable local images
  const nativePreviewUrls = useMemo(() => {
    const map = new Map<string, string>();
    if (!open || mode !== 'image') return map;
    for (const item of displayedItems) {
      const name = getDetectedFileName(item);
      if (item.file && isBrowserPreviewableImage(name)) {
        map.set(item.relativePath, URL.createObjectURL(item.file));
      }
    }
    return map;
  }, [open, mode, displayedItems]);

  useEffect(() => {
    return () => {
      nativePreviewUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [nativePreviewUrls]);

  // Lazily extract real visual thumbnails for visible EPS/AI/PSD/PDF/TIFF files using browser-memory cache
  useEffect(() => {
    if (!open || mode !== 'image' || viewMode !== 'grid') return;
    let cancelled = false;
    const candidates = displayedItems
      .filter((item) => {
        if (!item.file) return false;
        if (attemptedThumbsRef.current.has(item.relativePath)) return false;
        const name = getDetectedFileName(item);
        const ext = getExt(name);
        return (
          !isBrowserPreviewableImage(name) &&
          (VECTOR_EXTS.has(ext) || DESIGN_EXTS.has(ext))
        );
      })
      .slice(0, 48);

    if (candidates.length === 0) return;

    for (const item of candidates) {
      attemptedThumbsRef.current.add(item.relativePath);
    }

    let cursor = 0;
    const runWorker = async () => {
      while (!cancelled) {
        const idx = cursor++;
        if (idx >= candidates.length) break;
        const item = candidates[idx];
        if (!item.file) continue;
        try {
          const decoded = await compressImageForAI(item.file);
          if (!cancelled && decoded?.base64 && decoded.previewSource) {
            setExtractedThumbs((prev) => ({
              ...prev,
              [item.relativePath]: `data:${decoded.mimeType};base64,${decoded.base64}`,
            }));
          }
        } catch {
          // keep format badge fallback
        }
      }
    };

    void runWorker();
    void runWorker();
    return () => {
      cancelled = true;
    };
  }, [open, mode, viewMode, displayedItems]);

  if (!open) return null;

  const selectedEligible = eligibleItems.filter((item) => selectedPaths.has(item.relativePath));
  const selectedTotalBytes = selectedEligible.reduce((s, i) => s + getDetectedFileSize(i), 0);

  const handleOpenFolder = async () => {
    setIsScanning(true);
    try {
      const result = await pickFolderWithWebUiFallback();
      if (result.cancelled) return;
      if (result.unsupported) {
        folderInputRef.current?.click();
        return;
      }
      if (result.files.length > 0) {
        const inspected = inspectFolderFiles(result.files, {
          skipCsv: false,
          rootOnly: false,
          fallbackNoun: mode === 'video' ? 'videos' : 'files',
        });
        applyNewFiles(inspected.files, result.folderName || inspected.folderName, false);
      } else {
        setSourceItems([]);
        setFolderName(result.folderName || 'Empty Folder');
        setSelectedPaths(new Set());
      }
    } finally {
      setIsScanning(false);
    }
  };

  const handleOpenFiles = () => {
    filesInputRef.current?.click();
  };

  const handleFolderInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = Array.from(e.target.files || []);
    if (raw.length > 0) {
      const inspected = inspectFolderFiles(raw, {
        skipCsv: false,
        rootOnly: false,
        fallbackNoun: mode === 'video' ? 'videos' : 'files',
      });
      applyNewFiles(inspected.files, inspected.folderName, false);
    }
    e.target.value = '';
  };

  const handleFilesInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = Array.from(e.target.files || []);
    if (raw.length > 0) {
      const inspected = inspectFolderFiles(raw, {
        skipCsv: false,
        rootOnly: false,
        fallbackNoun: mode === 'video' ? 'videos' : 'files',
      });
      const label =
        sourceItems.length > 0
          ? folderName || inspected.folderName
          : `Selected (${inspected.files.length} ${mode === 'video' ? 'videos' : 'files'})`;
      applyNewFiles(inspected.files, label, sourceItems.length > 0);
    }
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    setIsScanning(true);
    try {
      const detailed = await readDroppedFolderDetailed(e.dataTransfer, {
        skipCsv: false,
        rootOnly: false,
        fallbackNoun: mode === 'video' ? 'videos' : 'files',
      });
      if (detailed.files.length > 0) {
        applyNewFiles(detailed.files, detailed.folderName, false);
      }
    } finally {
      setIsScanning(false);
    }
  };

  const toggleItemSelection = (relPath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    const allSelected =
      filteredItems.length > 0 && filteredItems.every((i) => selectedPaths.has(i.relativePath));
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const i of filteredItems) next.delete(i.relativePath);
      } else {
        for (const i of filteredItems) next.add(i.relativePath);
      }
      return next;
    });
  };

  const filterOptions =
    mode === 'video'
      ? [
          { id: 'all', label: 'All' },
          { id: 'mp4_mov', label: 'MP4 / MOV' },
          { id: 'other_vid', label: 'WebM / MKV / AVI' },
          { id: 'other', label: 'Other' },
        ]
      : [
          { id: 'all', label: 'All' },
          { id: 'images', label: 'Images' },
          { id: 'vectors', label: 'EPS / AI / SVG' },
          { id: 'design', label: 'PSD / PDF / TIFF' },
          { id: 'other', label: 'Other' },
        ];

  const isUploadingNow = Boolean(uploadProgress && uploadProgress.done < uploadProgress.total);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'video' ? 'Video Folder Browser & Settings' : 'Folder Browser & Settings'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="surface-3d rounded-2xl w-full max-w-5xl max-h-[88vh] flex flex-col border border-white/12 shadow-2xl shadow-black/80 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/8 bg-[#0b0c10]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-red-600/20 border border-red-500/40 flex items-center justify-center shrink-0">
              <FolderOpen className="w-4 h-4 text-red-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-white truncate">
                {folderName
                  ? folderName
                  : mode === 'video'
                    ? 'Video Folder & Files Settings'
                    : 'Folder & Files Settings'}
              </h2>
              <p className="text-[11px] text-zinc-400 font-mono tabular-nums">
                {eligibleItems.length} files shown
                {skippedCsvCount > 0 ? ` · ${skippedCsvCount} .csv skipped` : ''}
                {skippedSubfolderCount > 0 ? ` · ${skippedSubfolderCount} subfolder excluded` : ''}
                {isUploadingNow
                  ? ` · Saving ${uploadProgress!.done}/${uploadProgress!.total}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleOpenFolder}
              className="btn-3d-red px-3 py-1.5 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Open Folder</span>
            </button>
            <button
              type="button"
              onClick={handleOpenFiles}
              className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Images className="w-3.5 h-3.5 text-red-400" />
              <span>Select Files</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close folder settings"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Custom Web Folder Settings Toolbar */}
        <div className="px-4 py-2.5 border-b border-white/8 bg-[#0e0f14] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-400 mr-1">
              <SlidersHorizontal className="w-3 h-3 text-red-400" />
              <span>Settings:</span>
            </span>

            <label
              title="Automatically ignore any .csv files found inside the folder"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer select-none ${
                skipCsv
                  ? 'bg-red-600/20 border-red-500/45 text-white'
                  : 'well-3d border-zinc-800 text-zinc-400'
              }`}
            >
              <input
                type="checkbox"
                checked={skipCsv}
                onChange={(e) => setSkipCsv(e.target.checked)}
                className="accent-red-500 w-3.5 h-3.5 cursor-pointer"
              />
              <span>Skip .csv</span>
            </label>

            <label
              title="Only include files directly inside the selected folder and skip nested subfolders"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer select-none ${
                rootOnly
                  ? 'bg-red-600/20 border-red-500/45 text-white'
                  : 'well-3d border-zinc-800 text-zinc-400'
              }`}
            >
              <input
                type="checkbox"
                checked={rootOnly}
                onChange={(e) => setRootOnly(e.target.checked)}
                className="accent-red-500 w-3.5 h-3.5 cursor-pointer"
              />
              <span>Root folder only</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter files..."
                className="well-3d pl-8 pr-2.5 py-1 rounded-lg text-[11px] text-white placeholder-zinc-500 border border-zinc-800 focus:border-red-500/60 focus:outline-none w-36 sm:w-44"
              />
            </div>

            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              aria-label="Sort files"
              className="well-3d px-2 py-1 rounded-lg text-[11px] text-zinc-200 border border-zinc-800 focus:border-red-500/60 focus:outline-none cursor-pointer"
            >
              <option value="name">Sort: Name</option>
              <option value="size">Sort: Size</option>
              <option value="type">Sort: Type</option>
            </select>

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
                title="File List View"
                className={`p-1.5 cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-red-600 text-white'
                    : 'bg-zinc-900 text-zinc-400 hover:text-white'
                }`}
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Category Filter Strip */}
        {eligibleItems.length > 0 && (
          <div className="px-4 py-2 border-b border-white/6 bg-[#0a0b0e] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {filterOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFilterCat(opt.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                    filterCat === opt.id
                      ? 'bg-red-600 text-white'
                      : 'bg-white/[0.04] text-zinc-400 hover:text-white border border-white/6'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleSelectAllFiltered}
              className="text-[11px] font-medium text-red-400 hover:text-red-300 cursor-pointer"
            >
              {filteredItems.length > 0 &&
              filteredItems.every((i) => selectedPaths.has(i.relativePath))
                ? 'Deselect Shown'
                : 'Select All Shown'}
            </button>
          </div>
        )}

        {/* Main Scrollable File Browser */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`flex-1 overflow-y-auto p-4 min-h-[260px] transition-colors ${
            isDragging ? 'bg-red-950/20' : 'bg-[#07080a]'
          }`}
        >
          {isScanning ? (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center gap-2 text-zinc-300">
              <Loader2 className="w-6 h-6 text-red-400 animate-spin" />
              <p className="text-xs font-medium">Reading folder files...</p>
            </div>
          ) : eligibleItems.length === 0 ? (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center gap-3 border border-dashed border-zinc-800 rounded-xl p-6">
              <div className="w-12 h-12 rounded-2xl bg-red-600/15 border border-red-500/30 flex items-center justify-center">
                <Upload className="w-6 h-6 text-red-400" />
              </div>
              <div className="space-y-1 max-w-md">
                <p className="text-sm font-bold text-white">
                  {sourceItems.length > 0
                    ? 'All files in this folder were filtered out'
                    : 'Drop your folder or choose files to preview'}
                </p>
                <p className="text-xs text-zinc-400">
                  {sourceItems.length > 0
                    ? `Skipped ${skippedCsvCount} .csv file(s) and ${skippedSubfolderCount} subfolder file(s). Adjust settings above to inspect.`
                    : 'See every image, EPS, AI, PSD, PDF, TIFF, or video inside our own web UI with live previews before uploading.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleOpenFolder}
                  className="btn-3d-red px-4 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Open Folder</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenFiles}
                  className="btn-3d-dark px-4 py-2 rounded-xl text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Images className="w-3.5 h-3.5 text-red-400" />
                  <span>Select Files (See All)</span>
                </button>
              </div>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
              {displayedItems.map((item, idx) => {
                const name = getDetectedFileName(item);
                const ext = (getExt(name) || 'FILE').toUpperCase().slice(0, 5);
                const checked = selectedPaths.has(item.relativePath);
                const thumbUrl =
                  nativePreviewUrls.get(item.relativePath) ||
                  extractedThumbs[item.relativePath] ||
                  '';
                const uploaded = Boolean(uploadProgress && idx < uploadProgress.done);

                return (
                  <button
                    key={item.relativePath}
                    type="button"
                    onClick={() => toggleItemSelection(item.relativePath)}
                    className={`group relative rounded-xl overflow-hidden text-left border transition-all cursor-pointer flex flex-col ${
                      checked
                        ? 'bg-red-950/20 border-red-500/60 shadow-md shadow-red-950/30'
                        : 'bg-zinc-950 border-white/8 opacity-65 hover:opacity-100'
                    }`}
                  >
                    <div className="relative aspect-[4/3] w-full bg-zinc-900 flex items-center justify-center overflow-hidden">
                      {thumbUrl ? (
                        <img
                          src={thumbUrl}
                          alt={name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="px-2.5 py-1 rounded-md border border-red-500/35 bg-red-950/40 text-red-300 font-mono text-xs font-bold">
                          {ext}
                        </span>
                      )}

                      <span
                        className={`absolute top-1.5 left-1.5 w-5 h-5 rounded-md flex items-center justify-center border ${
                          checked
                            ? 'bg-red-600 border-red-300 text-white'
                            : 'bg-black/70 border-white/25 text-transparent'
                        }`}
                      >
                        <Check className="w-3 h-3" />
                      </span>

                      {uploaded && (
                        <span
                          title="Saved to cloud"
                          className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-emerald-950/90 border border-emerald-500/50 flex items-center justify-center"
                        >
                          <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                        </span>
                      )}
                    </div>

                    <div className="p-2 min-w-0">
                      <p className="font-mono text-[11px] text-zinc-100 truncate" title={name}>
                        {name}
                      </p>
                      <div className="flex items-center justify-between gap-1 text-[10px] text-zinc-500 font-mono mt-0.5">
                        <span>{ext}</span>
                        <span>{formatBytes(getDetectedFileSize(item))}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-white/8 divide-y divide-white/6 bg-zinc-950/70">
              {displayedItems.map((item, idx) => {
                const name = getDetectedFileName(item);
                const ext = (getExt(name) || 'FILE').toUpperCase().slice(0, 5);
                const checked = selectedPaths.has(item.relativePath);
                const thumbUrl =
                  nativePreviewUrls.get(item.relativePath) ||
                  extractedThumbs[item.relativePath] ||
                  '';
                const uploaded = Boolean(uploadProgress && idx < uploadProgress.done);

                return (
                  <button
                    key={item.relativePath}
                    type="button"
                    onClick={() => toggleItemSelection(item.relativePath)}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left transition-colors cursor-pointer ${
                      checked ? 'bg-red-950/15 hover:bg-red-950/25' : 'opacity-60 hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                          checked
                            ? 'bg-red-600 border-red-400 text-white'
                            : 'bg-zinc-900 border-zinc-600 text-transparent'
                        }`}
                      >
                        <Check className="w-3 h-3" />
                      </span>
                      {thumbUrl ? (
                        <img
                          src={thumbUrl}
                          alt={name}
                          loading="lazy"
                          className="w-8 h-8 rounded object-cover border border-white/10 shrink-0 bg-zinc-900"
                        />
                      ) : (
                        <span className="w-8 h-8 rounded border border-red-500/25 bg-red-950/30 text-red-300 font-mono text-[9px] font-bold flex items-center justify-center shrink-0">
                          {ext}
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="font-mono text-xs text-zinc-100 truncate" title={name}>
                          {name}
                        </p>
                        <p
                          className="font-mono text-[10px] text-zinc-500 truncate"
                          title={item.relativePath}
                        >
                          {item.relativePath}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 font-mono text-[11px]">
                      {uploaded && (
                        <span className="text-emerald-400 text-[10px] hidden sm:inline">Saved</span>
                      )}
                      <span className="text-zinc-500 tabular-nums">
                        {formatBytes(getDetectedFileSize(item))}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {filteredItems.length > displayedItems.length && (
            <div className="flex items-center justify-center gap-3 pt-4">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 240)}
                className="btn-3d-dark px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-200 cursor-pointer"
              >
                Show 240 More ({filteredItems.length - displayedItems.length} hidden)
              </button>
              <button
                type="button"
                onClick={() => setVisibleLimit(filteredItems.length)}
                className="text-xs font-medium text-red-400 hover:text-red-300 cursor-pointer"
              >
                Show All ({filteredItems.length})
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-white/8 bg-[#0b0c10] flex flex-wrap items-center justify-between gap-2.5">
          <p className="text-xs font-mono text-zinc-300 tabular-nums">
            <strong className="text-white">{selectedEligible.length}</strong> of{' '}
            {eligibleItems.length} files selected
            {selectedTotalBytes > 0 ? ` · ${formatBytes(selectedTotalBytes)}` : ''}
          </p>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-3d-dark px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedEligible.length === 0}
              onClick={() => {
                onConfirm(selectedEligible, folderName || 'Selected Folder');
                onClose();
              }}
              className="btn-3d-red px-4 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Use {selectedEligible.length} Selected Files</span>
            </button>
          </div>
        </div>

        <input
          ref={folderInputRef}
          type="file"
          multiple
          {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
          onChange={handleFolderInputChange}
          className="hidden"
        />
        <input
          ref={filesInputRef}
          type="file"
          multiple
          onChange={handleFilesInputChange}
          className="hidden"
        />
      </div>
    </div>
  );
}
