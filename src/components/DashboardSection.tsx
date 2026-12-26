import { useMemo, useState } from 'react';
import {
  Download,
  Search,
  Trash2,
  Terminal,
  FileSpreadsheet,
  History,
  RotateCcw,
  AlertTriangle,
  Sparkles,
  Archive,
  Clock,
  ArrowUpRight,
  ShieldCheck,
} from 'lucide-react';
import { WaterLoadingOverlay } from './WaterLoadingOverlay';
import {
  convertFilenameExtension,
  resolveCsvFilename,
  type ExtractedMetadataItem,
  type StockPlatformId,
} from '../utils/csvExporter';
import type { LogEntry } from '../utils/batchRunner';
import type { BatchRecord, TargetFormat } from '../lib/firebase';
import type { SavedR2ZipArchive } from '../utils/r2SessionManager';
import type { DailyExtensionQuota, SavedGeneratedExport } from '../utils/r2SavedFiles';

function formatZipBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

interface DashboardSectionProps {
  mediaMode?: 'image' | 'video';
  totalFiles: number;
  processedCount: number;
  retriesCount: number;
  failedCount: number;
  activeModelsCount: number;
  elapsedSeconds: number;
  isProcessing: boolean;
  autoCleanSeconds: number | null;
  isExporting: boolean;
  exportProgress: { done: number; total: number; currentFilename: string } | null;
  logs: LogEntry[];
  results: ExtractedMetadataItem[];
  savedZips: SavedR2ZipArchive[];
  savedExports: SavedGeneratedExport[];
  dailyQuota: DailyExtensionQuota | null;
  nowMs: number;
  targetFormats: TargetFormat[];
  selectedPlatforms: StockPlatformId[];
  includeCsv: boolean;
  includeExif: boolean;
  onToggleIncludeCsv: () => void;
  onToggleIncludeExif: () => void;
  recentBatches: BatchRecord[];
  onRenameAllFromTitles: () => void;
  onResetFilenamesToOriginal: () => void;
  onResetToOriginalFormat: () => void;
  onUpdateItemFilename: (id: string, newFilename: string) => void;
  onUpdateItemTitle: (id: string, newTitle: string) => void;
  onRemoveResultItem: (id: string) => void;
  onDownloadCsvs: () => void;
  onDownloadSavedZip: (zip: SavedR2ZipArchive) => void;
  onDownloadAllSavedZips: () => void;
  onDownloadAllSavedExportZips: (entry: SavedGeneratedExport) => void;
  onDownloadCsvsForExport: (entry: SavedGeneratedExport) => void;
  onRequestExtend24h: (entry: SavedGeneratedExport) => void;
  onRequestDeleteExport: (entry: SavedGeneratedExport) => void;
  onOpenSavedFiles: () => void;
  onRetryFailed: () => void;
  onClearSessionNow: () => void;
  onDeleteBatch: (batchId: string) => void;
  onClearLogs: () => void;
}

function formatRemainingTime(expiresAt: number, nowMs: number): string {
  const sec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return mins > 0 ? `${mins}m ${String(rem).padStart(2, '0')}s` : `${rem}s`;
}

export function DashboardSection({
  mediaMode = 'image',
  totalFiles,
  processedCount,
  retriesCount,
  failedCount,
  activeModelsCount,
  elapsedSeconds,
  isProcessing,
  autoCleanSeconds,
  isExporting,
  exportProgress,
  logs,
  results,
  savedZips,
  savedExports,
  dailyQuota,
  nowMs,
  targetFormats,
  selectedPlatforms,
  includeCsv,
  includeExif,
  onToggleIncludeCsv,
  onToggleIncludeExif,
  recentBatches,
  onRenameAllFromTitles,
  onResetFilenamesToOriginal,
  onResetToOriginalFormat,
  onUpdateItemFilename,
  onUpdateItemTitle,
  onRemoveResultItem,
  onDownloadCsvs,
  onDownloadSavedZip,
  onDownloadAllSavedZips,
  onDownloadAllSavedExportZips,
  onDownloadCsvsForExport,
  onRequestExtend24h,
  onRequestDeleteExport,
  onOpenSavedFiles,
  onRetryFailed,
  onClearSessionNow,
  onDeleteBatch,
  onClearLogs,
}: DashboardSectionProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(150);

  const pct = totalFiles > 0 ? Math.min(100, Math.round((processedCount / totalFiles) * 100)) : 0;
  const speedPerMin =
    elapsedSeconds > 0.5 && processedCount > 0
      ? Math.round((processedCount / elapsedSeconds) * 60)
      : 0;

  const primaryFormat: TargetFormat = targetFormats[0] ?? 'original';
  const hasStoredMedia = useMemo(
    () => results.some((r) => Boolean(r.mediaStorageId)),
    [results]
  );
  const totalSavedZipBytes = useMemo(
    () => savedZips.reduce((sum, z) => sum + (z.size || 0), 0),
    [savedZips]
  );
  const hasCustomFilenames = useMemo(
    () => results.some((r) => Boolean(r.customFilename && r.customFilename.trim().length > 0)),
    [results]
  );

  const usesEmbeddedFilenames = includeExif && (hasStoredMedia || results.length === 0);

  const filteredResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return results;
    return results.filter((r) => {
      const csvName = (
        usesEmbeddedFilenames
          ? resolveCsvFilename(r, primaryFormat)
          : convertFilenameExtension(r.originalFilename, primaryFormat)
      ).toLowerCase();
      return (
        csvName.includes(q) ||
        r.originalFilename.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.tags.some((t) => t.includes(q))
      );
    });
  }, [results, searchQuery, primaryFormat, usesEmbeddedFilenames]);

  return (
    <section id="dashboard" className="space-y-4">
      {/* Compact Progress, Metrics & Single Folder Download Bar */}
      <div className="surface-3d rounded-xl p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-mono tabular-nums">
            <div>
              <span className="text-zinc-500">Processed: </span>
              <span className="text-white font-semibold">
                {processedCount}/{totalFiles}
              </span>
            </div>
            <div>
              <span className="text-zinc-500">Speed: </span>
              <span className="text-red-400 font-semibold">
                {speedPerMin} {mediaMode === 'video' ? 'vid/min' : 'img/min'}
              </span>
            </div>
            <div>
              <span className="text-zinc-500">Retries: </span>
              <span className="text-white font-semibold">{retriesCount}</span>
            </div>
            <div>
              <span className="text-zinc-500">Routes: </span>
              <span className="text-white font-semibold">{activeModelsCount}</span>
            </div>
            <div>
              <span className="text-zinc-500">Time: </span>
              <span className="text-zinc-300">{elapsedSeconds.toFixed(1)}s</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {failedCount > 0 && !isProcessing && (
              <button
                type="button"
                onClick={onRetryFailed}
                className="btn-3d-dark py-2 px-2.5 rounded-lg text-[11px] font-medium text-amber-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Retry {failedCount} Failed</span>
              </button>
            )}

            {autoCleanSeconds !== null && (results.length > 0 || savedZips.length > 0) && (
              <button
                type="button"
                onClick={onClearSessionNow}
                title="Generated ZIP stays saved for 2 hours — click to delete saved ZIP now"
                className="btn-3d-dark py-2 px-2.5 rounded-lg text-[11px] font-mono tabular-nums text-zinc-300 hover:text-red-300 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3 text-red-400" />
                <span>
                  Saved{' '}
                  {autoCleanSeconds >= 60
                    ? `${Math.floor(autoCleanSeconds / 60)}m ${String(autoCleanSeconds % 60).padStart(2, '0')}s`
                    : `${autoCleanSeconds}s`}{' '}
                  · Delete
                </span>
              </button>
            )}

            {!hasStoredMedia && savedZips.length > 0 && (
              <button
                type="button"
                disabled={
                  isExporting ||
                  results.length === 0 ||
                  selectedPlatforms.length === 0 ||
                  targetFormats.length === 0
                }
                onClick={onDownloadCsvs}
                title="Export updated CSVs only (original media files were deleted after ZIP generation)"
                className="btn-3d-dark py-2 px-3 rounded-lg text-xs font-semibold text-zinc-200 hover:text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-red-400" />
                <span>
                  Export CSV{targetFormats.length * selectedPlatforms.length > 1 ? 's' : ''}
                </span>
              </button>
            )}

            <div className="flex items-center gap-1.5 mr-1">
              <label
                title={
                  includeExif
                    ? 'Click to switch to CSV files only (skips EXIF / embedded media)'
                    : 'CSV files only mode active (no EXIF / embedded media)'
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.04] border border-white/10 text-[11px] text-zinc-200 cursor-pointer select-none"
              >
                <input
                  type="checkbox"
                  checked={includeCsv}
                  onChange={onToggleIncludeCsv}
                  className="accent-red-500 w-3 h-3 cursor-pointer"
                />
                <span>CSV</span>
              </label>
              <label
                title="Include EXIF / embedded media files alongside CSVs"
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/[0.04] border border-white/10 text-[11px] text-zinc-200 cursor-pointer select-none"
              >
                <input
                  type="checkbox"
                  checked={includeExif}
                  onChange={onToggleIncludeExif}
                  className="accent-red-500 w-3 h-3 cursor-pointer"
                />
                <span>EXIF</span>
              </label>
            </div>

            <button
              type="button"
              disabled={
                isExporting ||
                ((!hasStoredMedia && savedZips.length > 0)
                  ? false
                  : results.length === 0 ||
                    selectedPlatforms.length === 0 ||
                    targetFormats.length === 0)
              }
              onClick={!hasStoredMedia && savedZips.length > 0 ? onDownloadAllSavedZips : onDownloadCsvs}
              className={`${
                isExporting ? 'btn-water-active' : 'btn-3d-red disabled:opacity-40'
              } py-2 px-4 rounded-lg text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0`}
            >
              {isExporting && (
                <WaterLoadingOverlay
                  progressPct={
                    exportProgress && exportProgress.total > 0
                      ? Math.round((exportProgress.done / exportProgress.total) * 100)
                      : null
                  }
                />
              )}
              <Download className="w-3.5 h-3.5 relative z-10 drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]" />
              <span className="relative z-10 drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]">
                {isExporting
                  ? exportProgress
                    ? exportProgress.total > 0
                      ? `Preparing ${exportProgress.done}/${exportProgress.total}...`
                      : exportProgress.currentFilename || 'Saving ZIP...'
                    : 'Packaging Folder...'
                  : !hasStoredMedia && savedZips.length > 0
                    ? savedZips.length > 1
                      ? `Download Saved ZIPs (${savedZips.length} parts · ${formatZipBytes(totalSavedZipBytes)})`
                      : `Download Saved ZIP (${formatZipBytes(totalSavedZipBytes)})`
                    : includeExif && (hasStoredMedia || results.length === 0)
                      ? `Download ZIP (${results.length} files + ${targetFormats.length * selectedPlatforms.length} CSV${
                          targetFormats.length * selectedPlatforms.length > 1 ? 's' : ''
                        })`
                      : targetFormats.length * selectedPlatforms.length > 1
                        ? `Download CSVs (${targetFormats.length * selectedPlatforms.length} files)`
                        : `Export CSV (${results.length} rows)`}
              </span>
            </button>
          </div>
        </div>

        <div className="well-3d h-2.5 rounded-full overflow-hidden p-0.5">
          <div
            className="h-full rounded-full bg-gradient-to-r from-red-700 via-red-500 to-rose-400 transition-all duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>

        {(isProcessing || logs.length > 0) && (
          <div className="mt-3">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-400">
                <Terminal className="w-3.5 h-3.5 text-red-400" />
                <span>Logs</span>
              </div>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={onClearLogs}
                  className="text-[11px] text-zinc-500 hover:text-zinc-200 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="well-3d rounded-lg p-2.5 h-28 overflow-y-auto font-mono text-[11px] space-y-1">
              {logs.map((entry) => (
                <div key={entry.id} className="flex items-start gap-2 leading-snug">
                  <span className="text-zinc-600 shrink-0 tabular-nums">{entry.timestamp}</span>
                  <span
                    className={
                      entry.level === 'success'
                        ? 'text-emerald-400'
                        : entry.level === 'warn'
                          ? 'text-amber-300'
                          : entry.level === 'error'
                            ? 'text-red-400'
                            : 'text-zinc-300'
                    }
                  >
                    {entry.message}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Results: Recent Generated ZIP Files + Live Extracted Metadata Table */}
      {(results.length > 0 || savedExports.length > 0) && (
        <div className="surface-3d rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-red-400" />
              <h3 className="text-sm font-bold text-white">
                Results {results.length > 0 ? `(${results.length})` : `(${savedExports.length})`}
              </h3>
              {results.length > 0 && usesEmbeddedFilenames && (
                <>
                  <button
                    type="button"
                    onClick={onRenameAllFromTitles}
                    title="Replace original filenames with SEO filenames from each item's AI Title in both the CSV and embedded media files"
                    className="btn-3d-dark px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Sparkles className="w-3 h-3 text-red-400" />
                    <span>Rename Files from Titles</span>
                  </button>
                  {hasCustomFilenames && (
                    <button
                      type="button"
                      onClick={onResetFilenamesToOriginal}
                      className="text-[11px] text-zinc-400 hover:text-zinc-200 underline cursor-pointer"
                    >
                      Reset Original
                    </button>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              {savedExports.length > 0 && (
                <button
                  type="button"
                  onClick={onOpenSavedFiles}
                  className="btn-3d-dark px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Archive className="w-3 h-3 text-red-400" />
                  <span>Saved Files ({savedExports.length})</span>
                  <ArrowUpRight className="w-3 h-3 text-zinc-400" />
                </button>
              )}

              {results.length > 0 && (
                <div className="relative w-full sm:w-60">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter results..."
                    className="w-full well-3d rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
                  />
                </div>
              )}
            </div>
          </div>

          {savedExports.length > 0 && (
            <div className="well-3d rounded-lg divide-y divide-white/6">
              {savedExports.slice(0, 5).map((entry) => {
                const isExtended = Boolean(entry.extended24h);
                const quotaBlocked = Boolean(dailyQuota) && !isExtended;
                return (
                  <div
                    key={entry.id}
                    className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-white truncate">
                          {entry.zips.map((z) => z.filename).join(', ')}
                        </span>
                        <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-white/5 text-zinc-400 font-mono">
                          {entry.mode}
                        </span>
                        {isExtended && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300">
                            <ShieldCheck className="w-2.5 h-2.5" />
                            <span>24h</span>
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-400 font-mono tabular-nums">
                        <span>{entry.itemCount} files</span>
                        <span>{formatZipBytes(entry.totalSize)}</span>
                        <span className="inline-flex items-center gap-1 text-emerald-300">
                          <Clock className="w-3 h-3" />
                          <span>{formatRemainingTime(entry.expiresAt, nowMs)}</span>
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {!isExtended && (
                        <button
                          type="button"
                          disabled={isExporting || quotaBlocked}
                          onClick={() => onRequestExtend24h(entry)}
                          title={
                            quotaBlocked
                              ? `Daily 24h extension already used today (${dailyQuota?.extendedFilename})`
                              : 'Extend deletion time to 24 hours (1 file per day)'
                          }
                          className="btn-3d-dark px-2 py-1 rounded text-[11px] font-medium text-amber-300 hover:text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <Clock className="w-3 h-3" />
                          <span>{quotaBlocked ? '24h Used' : 'Extend 24h'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => onDownloadCsvsForExport(entry)}
                        className="btn-3d-dark px-2.5 py-1 rounded text-[11px] font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <FileSpreadsheet className="w-3 h-3 text-red-400" />
                        <span>CSVs</span>
                      </button>

                      {entry.zips.length === 1 ? (
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={() => onDownloadSavedZip(entry.zips[0])}
                          className="btn-3d-red px-2.5 py-1 rounded text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <Download className="w-3 h-3" />
                          <span>{entry.zips[0].filename}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isExporting}
                          onClick={() => onDownloadAllSavedExportZips(entry)}
                          className="btn-3d-red px-2.5 py-1 rounded text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <Download className="w-3 h-3" />
                          <span>Download {entry.zips.length} ZIPs</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => onRequestDeleteExport(entry)}
                        title="Delete saved ZIP from R2 now"
                        className="p-1.5 rounded text-zinc-500 hover:text-red-400 cursor-pointer disabled:opacity-40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {results.length > 0 && (
            <>

          {hasStoredMedia ? (
            <div className="mb-3 rounded-lg px-3 py-2 bg-emerald-950/25 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-200">
              <span>
                <strong className="font-semibold">Cloud Storage Ready:</strong> Files will package into one single ZIP folder with 5-star EXIF &amp; platform-safe metadata. Uploaded source files are deleted immediately after your ZIP is generated, while the ZIP stays saved for 2 hours.
              </span>
            </div>
          ) : savedZips.length > 0 ? (
            <div className="mb-3 rounded-lg px-3 py-2.5 bg-emerald-950/25 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-emerald-200">
              <span>
                <strong className="font-semibold">Saved ZIP Ready (2h):</strong>{' '}
                {savedZips.length === 1 ? savedZips[0].filename : `${savedZips.length} ZIP parts`} (
                {formatZipBytes(totalSavedZipBytes)}) stays saved on the web for 2 hours even if you refresh. Uploaded source files were deleted.
              </span>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {savedZips.map((zip) => (
                  <button
                    key={zip.id}
                    type="button"
                    disabled={isExporting}
                    onClick={() => onDownloadSavedZip(zip)}
                    className="btn-3d-dark px-2.5 py-1 rounded text-[11px] font-mono text-white hover:text-emerald-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  >
                    <Download className="w-3 h-3 text-emerald-400" />
                    <span>
                      {zip.filename} ({formatZipBytes(zip.size)})
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {targetFormats.length === 1 && primaryFormat !== 'original' && (
            <div className="mb-3 rounded-lg px-3 py-2 bg-amber-950/35 border border-amber-600/35 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  CSV filenames are set to <strong className="font-mono">.{primaryFormat}</strong>. If you uploaded{' '}
                  <strong className="font-mono">
                    {mediaMode === 'video' ? '.mp4/.mov' : '.jpg/.png'}
                  </strong>{' '}
                  files on Adobe Stock/portals, switch back to Original before exporting.
                </span>
              </div>
              <button
                type="button"
                onClick={onResetToOriginalFormat}
                className="btn-3d-dark px-2.5 py-1 rounded text-[11px] font-semibold text-white cursor-pointer shrink-0"
              >
                Use Original Filenames
              </button>
            </div>
          )}

          {targetFormats.length > 1 && (
            <div className="mb-3 rounded-lg px-3 py-2 bg-emerald-950/30 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-200">
              <span>
                Exporting <strong className="font-semibold">{targetFormats.length} formats</strong> together in one download folder:{' '}
                <span className="font-mono">
                  {targetFormats
                    .map((f) => (f === 'original' ? (mediaMode === 'image' ? 'Jpg/Jpeg' : 'Original') : `.${f}`))
                    .join(' · ')}
                </span>
              </span>
              <span className="text-zinc-400">
                Table previewing:{' '}
                <strong className="font-mono text-zinc-200">
                  {primaryFormat === 'original'
                    ? mediaMode === 'image'
                      ? 'Jpg/Jpeg'
                      : 'Original'
                    : `.${primaryFormat}`}
                </strong>
              </span>
            </div>
          )}

          <div className="overflow-x-auto well-3d rounded-lg max-h-72 overflow-y-auto">
            <table className="w-full text-left border-collapse min-w-[720px]">
              <thead className="sticky top-0 bg-[#070709]">
                <tr className="border-b border-white/8 text-[11px] text-zinc-400">
                  <th className="py-2 px-3 font-medium">CSV Filename (Editable)</th>
                  <th className="py-2 px-3 font-medium">Title (Editable)</th>
                  <th className="py-2 px-3 font-medium">Type</th>
                  <th className="py-2 px-3 font-medium text-right">Tags</th>
                  <th className="py-2 px-3 font-medium">Model</th>
                  <th className="py-2 px-2 font-medium w-8 text-right"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-xs">
                {filteredResults.slice(0, visibleLimit).map((row) => {
                  const csvFilename = usesEmbeddedFilenames
                    ? resolveCsvFilename(row, primaryFormat)
                    : convertFilenameExtension(row.originalFilename, primaryFormat);
                  return (
                    <tr key={row.id} className="hover:bg-white/[0.02]">
                      <td className="py-1 px-2 min-w-[200px] max-w-[260px]">
                        {usesEmbeddedFilenames ? (
                          <>
                            <input
                              type="text"
                              value={csvFilename}
                              onChange={(e) => onUpdateItemFilename(row.id, e.target.value)}
                              title={`Original: ${row.originalFilename}`}
                              className="w-full bg-transparent border border-transparent hover:border-white/10 focus:border-red-500/60 focus:bg-black/50 rounded px-1.5 py-0.5 font-mono text-zinc-200 focus:outline-none"
                            />
                            {csvFilename.toLowerCase() !== row.originalFilename.toLowerCase() && (
                              <div
                                className="px-1.5 text-[10px] font-mono text-zinc-500 truncate"
                                title={`Original: ${row.originalFilename}`}
                              >
                                orig: {row.originalFilename}
                              </div>
                            )}
                          </>
                        ) : (
                          <div
                            title="CSV-only mode uses your original uploaded filenames"
                            className="px-1.5 py-0.5 font-mono text-zinc-200 truncate"
                          >
                            {csvFilename}
                          </div>
                        )}
                      </td>
                      <td className="py-1 px-3 min-w-[240px]">
                        <input
                          type="text"
                          value={row.title}
                          onChange={(e) => onUpdateItemTitle(row.id, e.target.value)}
                          className="w-full bg-transparent border border-transparent hover:border-white/10 focus:border-red-500/60 focus:bg-black/50 rounded px-1.5 py-0.5 text-zinc-100 focus:outline-none"
                        />
                      </td>
                      <td className="py-1.5 px-3 text-zinc-300 whitespace-nowrap">
                        {mediaMode === 'image' &&
                        ['eps', 'ai', 'svg', 'pdf'].includes(primaryFormat) &&
                        row.contentType === 'Photo'
                          ? 'Vector'
                          : row.contentType}
                      </td>
                      <td
                        title={row.tags.join(', ')}
                        className="py-1.5 px-3 text-right font-mono tabular-nums text-zinc-300 cursor-help"
                      >
                        {row.tags.length}
                      </td>
                      <td className="py-1.5 px-3 font-mono text-zinc-400 max-w-[120px] truncate">
                        {row.modelUsed}
                      </td>
                      <td className="py-1 px-2 text-right">
                        <button
                          type="button"
                          onClick={() => onRemoveResultItem(row.id)}
                          title="Remove from CSV export"
                          className="p-1 rounded text-zinc-500 hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
              {filteredResults.length > visibleLimit && (
                <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-400">
                  <span>
                    Showing {visibleLimit} of {filteredResults.length} rows (all {results.length} included in CSV)
                  </span>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((v) => v + 250)}
                    className="text-red-400 hover:text-red-300 font-medium cursor-pointer"
                  >
                    Show More
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Compact Recent Exports */}
      {recentBatches.length > 0 && (
        <div className="surface-3d rounded-xl p-4">
          <div className="flex items-center gap-1.5 mb-2">
            <History className="w-3.5 h-3.5 text-red-400" />
            <h3 className="text-xs font-bold text-white">Recent Exports</h3>
          </div>
          <div className="divide-y divide-white/6">
            {recentBatches.slice(0, 5).map((b) => (
              <div
                key={b.id}
                className="py-1.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex flex-wrap items-center gap-2">
                  <span className="font-medium text-zinc-200 truncate max-w-[180px]">{b.folderName}</span>
                  <span className="text-zinc-500 font-mono tabular-nums text-[11px]">
                    {b.successCount} imgs · .{b.targetFormat === 'original' ? 'orig' : b.targetFormat} · {b.durationSeconds}s
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteBatch(b.id)}
                  title="Remove"
                  className="p-1 rounded text-zinc-500 hover:text-red-400 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
