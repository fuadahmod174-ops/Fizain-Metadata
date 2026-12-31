import { useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Film,
  Play,
  Square,
  Check,
  Trash2,
  Plus,
  Eye,
  CheckCircle2,
  Loader2,
  X,
} from 'lucide-react';
import { WaterLoadingOverlay } from './WaterLoadingOverlay';
import {
  SelectedFilesPreviewModal,
  useInstantFilePreviews,
} from './SelectedFilesPreview';
import {
  STOCK_VIDEO_PLATFORMS,
  type StockPlatformId,
} from '../utils/csvExporter';
import {
  extractVideoFolderName,
  normalizeSelectedVideoFiles,
  readDroppedVideoItems,
  type DetectedVideoFile,
} from '../utils/videoProcessor';
import { getDetectedFileName, getDetectedFileSize } from '../utils/imageProcessor';
import type { VideoTargetFormat } from '../lib/firebase';

interface VideoExportSectionProps {
  isSignedIn: boolean;
  files: DetectedVideoFile[];
  folderName: string;
  selectedPlatforms: StockPlatformId[];
  targetFormats: VideoTargetFormat[];
  includeCsv: boolean;
  includeExif: boolean;
  isProcessing: boolean;
  processedCount?: number;
  totalFiles?: number;
  canStart: boolean;
  uploadProgress?: { done: number; total: number } | null;
  onRequireAuth: () => void;
  onFilesSelected: (files: DetectedVideoFile[], folderName: string) => void;
  onAddFiles: (files: DetectedVideoFile[], label?: string) => void;
  onRemoveFile: (relativePath: string) => void;
  onClearFiles: () => void;
  onTogglePlatform: (id: StockPlatformId) => void;
  onSelectAllPlatforms: () => void;
  onToggleFormat: (fmt: VideoTargetFormat) => void;
  onSelectAllFormats: () => void;
  onToggleIncludeCsv: () => void;
  onToggleIncludeExif: () => void;
  onStartBatch: () => void;
  onStopBatch: () => void;
}

export const VIDEO_FORMAT_OPTIONS: Array<{ id: VideoTargetFormat; label: string }> = [
  { id: 'original', label: 'Original' },
  { id: 'mp4', label: '.mp4' },
  { id: 'mov', label: '.mov' },
  { id: 'webm', label: '.webm' },
  { id: 'm4v', label: '.m4v' },
  { id: 'avi', label: '.avi' },
  { id: 'mkv', label: '.mkv' },
  { id: 'zip', label: '.zip' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function VideoExportSection({
  isSignedIn,
  files,
  folderName,
  selectedPlatforms,
  targetFormats,
  includeCsv,
  includeExif,
  isProcessing,
  processedCount = 0,
  totalFiles = 0,
  canStart,
  uploadProgress,
  onRequireAuth,
  onFilesSelected,
  onAddFiles,
  onRemoveFile,
  onClearFiles,
  onTogglePlatform,
  onSelectAllPlatforms,
  onToggleFormat,
  onSelectAllFormats,
  onToggleIncludeCsv,
  onToggleIncludeExif,
  onStartBatch,
  onStopBatch,
}: VideoExportSectionProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const addFolderInputRef = useRef<HTMLInputElement>(null);
  const addFilesInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [previewLimit, setPreviewLimit] = useState(250);
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false);
  const [previewFocusPath, setPreviewFocusPath] = useState<string | null>(null);

  const { getThumbInfo, decodingPendingCount } = useInstantFilePreviews(
    files,
    'video',
    isPreviewModalOpen ? files.length : previewLimit
  );

  const listItems = useMemo(
    () => files.slice(0, previewLimit),
    [files, previewLimit]
  );

  const handleFolderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = normalizeSelectedVideoFiles(Array.from(e.target.files || []));
    if (picked.length > 0) {
      onFilesSelected(picked, extractVideoFolderName(picked));
    }
    e.target.value = '';
  };

  const handleFilesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = normalizeSelectedVideoFiles(Array.from(e.target.files || []));
    if (picked.length > 0) {
      onFilesSelected(picked, `Selected (${picked.length} videos)`);
    }
    e.target.value = '';
  };

  const handleAddFolderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = normalizeSelectedVideoFiles(Array.from(e.target.files || []));
    if (picked.length > 0) {
      onAddFiles(picked, extractVideoFolderName(picked));
    }
    e.target.value = '';
  };

  const handleAddFilesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = normalizeSelectedVideoFiles(Array.from(e.target.files || []));
    if (picked.length > 0) {
      onAddFiles(picked);
    }
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (isProcessing) return;
    if (!isSignedIn) {
      onRequireAuth();
      return;
    }
    const { files: dropped, folderName: name } = await readDroppedVideoItems(e.dataTransfer);
    if (dropped.length > 0) {
      if (files.length > 0) {
        onAddFiles(dropped, name);
      } else {
        onFilesSelected(dropped, name);
      }
    }
  };

  const handleOpenFolder = () => {
    if (!isSignedIn) {
      onRequireAuth();
      return;
    }
    folderInputRef.current?.click();
  };

  const handleOpenFiles = () => {
    if (!isSignedIn) {
      onRequireAuth();
      return;
    }
    filesInputRef.current?.click();
  };

  const handleTriggerAddFolder = () => {
    if (!isSignedIn) {
      onRequireAuth();
      return;
    }
    addFolderInputRef.current?.click();
  };

  const handleTriggerAddFiles = () => {
    if (!isSignedIn) {
      onRequireAuth();
      return;
    }
    addFilesInputRef.current?.click();
  };

  const formatSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of files) {
      const ext = (getDetectedFileName(item).split('.').pop() || '').toUpperCase();
      if (ext) counts.set(ext, (counts.get(ext) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([ext, count]) => `${count} ${ext}`)
      .join(' · ');
  }, [files]);

  return (
    <section id="video-workspace" className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
      {/* Left: Video Folder & Any-Format Video Dropzone */}
      <div className="lg:col-span-5 surface-3d rounded-xl p-4 flex flex-col justify-between gap-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-white tracking-tight">2. Video Folder</h2>
          <span className="text-[11px] text-zinc-500">
            {uploadProgress && uploadProgress.done < uploadProgress.total
              ? `Saving ${uploadProgress.done}/${uploadProgress.total}...`
              : files.length > 0
                ? 'ZIP saved 2h after finish'
                : 'ZIP kept 2h after finish'}
          </span>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!isProcessing) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`well-3d rounded-xl p-3 flex-1 flex flex-col justify-between border border-dashed transition-colors ${
            isDragging
              ? 'border-red-500 bg-red-950/20'
              : 'border-zinc-800 hover:border-red-600/40'
          }`}
        >
          {files.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-3">
              <p className="text-xs font-medium text-zinc-300 mb-1">
                Drop video folder or select MP4, MOV, WebM, MKV, AVI
              </p>
              <p className="text-[11px] text-zinc-500 mb-2.5">
                Extracts motion keyframes automatically for all connected AI models
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleOpenFolder}
                  className="btn-3d-red px-3 py-1.5 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Select Folder</span>
                </button>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={handleOpenFiles}
                  className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Film className="w-3.5 h-3.5" />
                  <span>Videos</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white truncate">{folderName}</p>
                  <p className="text-[11px] text-red-400 font-mono tabular-nums">
                    {files.length} total {formatSummary ? `· ${formatSummary}` : ''}
                    {decodingPendingCount > 0 ? ` · Previewing...` : ''}
                    {uploadProgress && uploadProgress.total > 0
                      ? uploadProgress.done < uploadProgress.total
                        ? ` · Saving ${uploadProgress.done}/${uploadProgress.total}`
                        : ` · All saved`
                      : ''}
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewFocusPath(null);
                      setIsPreviewModalOpen(true);
                    }}
                    title="Open full preview gallery"
                    className="btn-3d-red px-2 py-1 rounded-lg text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Eye className="w-3 h-3" />
                    <span>Preview</span>
                  </button>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleTriggerAddFiles}
                    title="Add more videos"
                    className="btn-3d-dark p-1.5 rounded-lg text-zinc-200 hover:text-white cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleOpenFolder}
                    className="btn-3d-dark px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-200 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    Change
                  </button>
                  {!isProcessing && (
                    <button
                      type="button"
                      onClick={onClearFiles}
                      title="Clear selection"
                      className="btn-3d-dark p-1.5 rounded-lg text-zinc-400 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              {uploadProgress && uploadProgress.total > 0 && uploadProgress.done < uploadProgress.total && (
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

              {/* Compact scrollable video list with immediate thumbnail frames in row icons */}
              <div className="bg-black/45 border border-white/6 rounded-lg max-h-48 overflow-y-auto divide-y divide-white/5">
                {listItems.map((item, idx) => {
                  const slashIdx = item.relativePath.lastIndexOf('/');
                  const folderPart = slashIdx > 0 ? item.relativePath.slice(0, slashIdx) : '';
                  const name = getDetectedFileName(item);
                  const ext = (name.split('.').pop() || 'VID').toUpperCase().slice(0, 5);
                  const size = formatBytes(getDetectedFileSize(item));
                  const thumb = getThumbInfo(item);
                  const isDecodingIcon =
                    !thumb &&
                    Boolean(item.file || item.storageId || item.r2Key) &&
                    decodingPendingCount > 0;
                  const isSaved = Boolean(item.uploaded || (uploadProgress && idx < uploadProgress.done));
                  const isSaving = Boolean(
                    uploadProgress &&
                      uploadProgress.done < uploadProgress.total &&
                      idx >= uploadProgress.done &&
                      idx < uploadProgress.done + 6
                  );

                  return (
                    <div
                      key={item.relativePath}
                      className="flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] hover:bg-white/[0.03] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewFocusPath(item.relativePath);
                          setIsPreviewModalOpen(true);
                        }}
                        title="Click to inspect preview"
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {thumb?.url ? (
                          <img
                            src={thumb.url}
                            alt={name}
                            loading="lazy"
                            className="w-8 h-7 rounded object-cover border border-white/10 shrink-0 bg-zinc-950"
                          />
                        ) : isDecodingIcon ? (
                          <span className="w-8 h-7 rounded border border-red-500/25 bg-zinc-950 flex items-center justify-center shrink-0">
                            <Loader2 className="w-3.5 h-3.5 text-red-400 animate-spin" />
                          </span>
                        ) : (
                          <span className="w-8 h-7 rounded border border-red-500/25 bg-red-950/30 text-red-300 font-mono text-[9px] font-bold flex items-center justify-center shrink-0">
                            {ext}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="font-mono text-zinc-100 truncate" title={name}>
                            {name}
                          </p>
                          {folderPart && (
                            <p
                              className="font-mono text-[10px] text-zinc-500 truncate"
                              title={item.relativePath}
                            >
                              {folderPart}
                            </p>
                          )}
                        </div>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isSaved ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : isSaving ? (
                          <Loader2 className="w-3.5 h-3.5 text-red-400 animate-spin" />
                        ) : null}
                        <span className="text-zinc-500 font-mono tabular-nums">
                          {size}
                        </span>
                        {!isProcessing && (
                          <button
                            type="button"
                            onClick={() => onRemoveFile(item.relativePath)}
                            title={`Remove ${name}`}
                            aria-label={`Remove ${name}`}
                            className="p-0.5 rounded text-zinc-500 hover:text-red-400 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {files.length > listItems.length && (
                  <div className="px-2 py-1.5 text-[11px] text-zinc-400 flex items-center justify-between gap-2 font-mono">
                    <span>+{files.length - listItems.length} more videos queued</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setPreviewLimit((n) => n + 250)}
                        className="text-zinc-300 hover:text-white cursor-pointer"
                      >
                        +250
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewLimit(files.length)}
                        className="text-red-400 hover:text-red-300 cursor-pointer"
                      >
                        Show All ({files.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <input
            ref={folderInputRef}
            type="file"
            multiple
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={handleFolderChange}
            className="hidden"
          />
          <input
            ref={filesInputRef}
            type="file"
            multiple
            onChange={handleFilesChange}
            className="hidden"
          />
          <input
            ref={addFolderInputRef}
            type="file"
            multiple
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={handleAddFolderChange}
            className="hidden"
          />
          <input
            ref={addFilesInputRef}
            type="file"
            multiple
            onChange={handleAddFilesChange}
            className="hidden"
          />
        </div>
      </div>

      {/* Right: Video Stock Platforms, Video Filename Formats & Start */}
      <div className="lg:col-span-7 surface-3d rounded-xl p-4 flex flex-col justify-between gap-3.5">
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="text-sm font-bold text-white tracking-tight">
              3. Video Platforms &amp; Formats
            </h2>
            <button
              type="button"
              onClick={onSelectAllPlatforms}
              className="text-[11px] font-medium text-red-400 hover:text-red-300 cursor-pointer whitespace-nowrap"
            >
              Select All
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-1.5">
            {STOCK_VIDEO_PLATFORMS.map((platform) => {
              const active = selectedPlatforms.includes(platform.id);
              return (
                <button
                  key={platform.id}
                  type="button"
                  title={`${platform.name} — ${platform.columnsSummary}`}
                  onClick={() => onTogglePlatform(platform.id)}
                  className={`px-2 py-1.5 rounded-lg text-[11px] font-medium text-left flex items-center justify-between gap-1 transition-all cursor-pointer ${
                    active
                      ? 'bg-red-600/20 border border-red-500/60 text-white'
                      : 'well-3d text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span className="truncate">{platform.name}</span>
                  {active && <Check className="w-3 h-3 text-red-400 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="space-y-1.5 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-400">
                  Video Filename Formats{' '}
                  <span className="text-zinc-500">
                    ({targetFormats.length} selected{targetFormats.length > 1 ? ' · 1 folder' : ''})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={onSelectAllFormats}
                  className="text-[11px] font-medium text-red-400 hover:text-red-300 cursor-pointer whitespace-nowrap"
                >
                  {targetFormats.length === VIDEO_FORMAT_OPTIONS.length ? 'Original Only' : 'Select All'}
                </button>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {VIDEO_FORMAT_OPTIONS.map((opt) => {
                  const active = targetFormats.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onToggleFormat(opt.id)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1 transition-all cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-red-600 text-white border border-red-400/40'
                          : 'well-3d text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {active && targetFormats.length > 1 && <Check className="w-3 h-3 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {!isProcessing ? (
              <button
                type="button"
                disabled={!canStart}
                onClick={onStartBatch}
                className="btn-3d-red py-2.5 px-5 rounded-xl text-xs sm:text-sm font-bold text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Start Video CSV ({files.length})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onStopBatch}
                title="Click to stop processing"
                className="btn-water-active py-2.5 px-5 rounded-xl text-xs sm:text-sm font-bold text-white inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 min-w-[168px]"
              >
                <WaterLoadingOverlay
                  progressPct={
                    totalFiles > 0 ? Math.round((processedCount / totalFiles) * 100) : null
                  }
                />
                <Square className="w-3.5 h-3.5 fill-current relative z-10 drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]" />
                <span className="relative z-10 drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)] tabular-nums">
                  {totalFiles > 0
                    ? `Reading ${processedCount}/${totalFiles} · Stop`
                    : 'Processing · Stop'}
                </span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/[0.06]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-medium text-zinc-400">Output:</span>
              <label
                title={
                  includeExif
                    ? 'Click to switch to CSV Files only (skips EXIF / embedded videos)'
                    : 'CSV Files only mode active (uses original uploaded filenames, no EXIF/videos)'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer select-none ${
                  includeCsv
                    ? 'bg-red-600/20 border-red-500/50 text-white'
                    : 'well-3d border-zinc-800 text-zinc-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={includeCsv}
                  onChange={onToggleIncludeCsv}
                  className="accent-red-500 w-3.5 h-3.5 cursor-pointer"
                />
                <span>CSV Files</span>
              </label>

              <label
                title="Selecting EXIF also selects CSV automatically because embedded videos are renamed to match SEO titles"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer select-none ${
                  includeExif
                    ? 'bg-red-600/20 border-red-500/50 text-white'
                    : 'well-3d border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <input
                  type="checkbox"
                  checked={includeExif}
                  onChange={onToggleIncludeExif}
                  className="accent-red-500 w-3.5 h-3.5 cursor-pointer"
                />
                <span>EXIF / Embedded Videos</span>
              </label>
            </div>
            <span className="text-[10px] text-zinc-500">
              {includeExif
                ? '1 ZIP (Embedded Csv & Media + Original Csv + Read me)'
                : 'Original-name CSVs only (no embedded CSV or videos)'}
            </span>
          </div>

          <p
            className={`text-[11px] ${
              targetFormats.length > 1
                ? 'text-emerald-300/90'
                : targetFormats[0] === 'original'
                  ? 'text-zinc-500'
                  : 'text-amber-300/90'
            }`}
          >
            {!includeExif
              ? 'CSV-only mode: creates only original-filename CSVs inside short platform folders (e.g. Adobe Stock/, Shutterstock/) — no separate embedded-file CSV, Original Csv folder, or EXIF videos.'
              : targetFormats.length > 1
                ? `Multi-format video export (${targetFormats.length} formats): puts embedded videos & platform CSVs in "Embedded Csv & Media/", all original-name platform CSVs in "Original Csv/", plus "Read me.txt" (${targetFormats
                    .map((f) => (f === 'original' ? 'original' : f))
                    .join(', ')}).`
                : targetFormats[0] === 'original'
                  ? 'Creates "Embedded Csv & Media/" (platform CSV folders + embedded videos), "Original Csv/" (all original-name platform folders), and "Read me.txt" inside one ZIP.'
                  : `Rewrites CSV and bundled video filenames to .${targetFormats[0]} in "Embedded Csv & Media/", keeps original-name platform CSVs in "Original Csv/", plus "Read me.txt".`}
          </p>
        </div>
      </div>

      {/* Separate New Preview UI Modal (opened via Preview button or clicking any video icon) */}
      <SelectedFilesPreviewModal
        open={isPreviewModalOpen}
        mode="video"
        files={files}
        folderName={folderName}
        isProcessing={isProcessing}
        uploadProgress={uploadProgress}
        initialFocusPath={previewFocusPath}
        getThumbInfo={getThumbInfo}
        decodingPendingCount={decodingPendingCount}
        onClose={() => {
          setIsPreviewModalOpen(false);
          setPreviewFocusPath(null);
        }}
        onAddFiles={handleTriggerAddFiles}
        onAddFolder={handleTriggerAddFolder}
        onRemoveFile={onRemoveFile}
        onClearAll={onClearFiles}
      />
    </section>
  );
}
