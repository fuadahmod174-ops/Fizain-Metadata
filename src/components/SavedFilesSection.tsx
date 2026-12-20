import {
  Archive,
  ArrowLeft,
  Clock,
  Download,
  FileSpreadsheet,
  Film,
  Images,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { SavedR2ZipArchive } from '../utils/r2SessionManager';
import type { DailyExtensionQuota, SavedGeneratedExport } from '../utils/r2SavedFiles';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatRemaining(expiresAt: number, nowMs: number): string {
  const sec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m left`;
  }
  return mins > 0 ? `${mins}m ${String(rem).padStart(2, '0')}s left` : `${rem}s left`;
}

interface SavedFilesSectionProps {
  savedExports: SavedGeneratedExport[];
  dailyQuota: DailyExtensionQuota | null;
  nowMs: number;
  isExporting: boolean;
  isRefreshing: boolean;
  exportProgress: { done: number; total: number; currentFilename: string } | null;
  onDownloadZip: (zip: SavedR2ZipArchive) => void;
  onDownloadAllZipsInExport: (entry: SavedGeneratedExport) => void;
  onDownloadCsvsForExport: (entry: SavedGeneratedExport) => void;
  onRequestExtend24h: (entry: SavedGeneratedExport) => void;
  onRequestDeleteExport: (entry: SavedGeneratedExport) => void;
  onRequestClearAllExports: () => void;
  onRefresh: () => void;
  onBackToExtractor: () => void;
}

export function SavedFilesSection({
  savedExports,
  dailyQuota,
  nowMs,
  isExporting,
  isRefreshing,
  exportProgress,
  onDownloadZip,
  onDownloadAllZipsInExport,
  onDownloadCsvsForExport,
  onRequestExtend24h,
  onRequestDeleteExport,
  onRequestClearAllExports,
  onRefresh,
  onBackToExtractor,
}: SavedFilesSectionProps) {
  return (
    <section id="saved-files" className="space-y-4">
      <div className="surface-3d rounded-xl p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-red-400 shrink-0" />
              <h2 className="text-base font-bold text-white tracking-tight">
                Saved Files ({savedExports.length})
              </h2>
            </div>
            <p className="text-xs text-zinc-400">
              Generated ZIP folders stay saved in R2 cloud storage for 2 hours (or 24 hours for 1
              extended file per day) and remain here if you refresh or leave.
            </p>
            <p className="text-[11px] font-mono text-zinc-400">
              {dailyQuota ? (
                <span className="text-amber-300">
                  Daily 24h extension used today ({dailyQuota.extendedFilename}) · resets tomorrow
                </span>
              ) : (
                <span className="text-emerald-300">
                  Daily 24h extension: 1 available today
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onBackToExtractor}
              className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-red-400" />
              <span>Extractor</span>
            </button>

            <button
              type="button"
              disabled={isRefreshing}
              onClick={onRefresh}
              className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-zinc-400 ${isRefreshing ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>

            {savedExports.length > 0 && (
              <button
                type="button"
                disabled={isExporting}
                onClick={onRequestClearAllExports}
                className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-red-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5 text-red-400" />
                <span>Delete All</span>
              </button>
            )}
          </div>
        </div>

        {isExporting && exportProgress && (
          <div className="mt-3 well-3d rounded-lg px-3 py-2 text-xs text-zinc-200 font-mono">
            {exportProgress.currentFilename || 'Downloading from R2 cloud storage...'}
          </div>
        )}
      </div>

      {savedExports.length === 0 ? (
        <div className="surface-3d rounded-xl p-8 text-center space-y-3">
          <div className="w-12 h-12 rounded-xl well-3d flex items-center justify-center mx-auto">
            <Archive className="w-5 h-5 text-zinc-500" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-white">No Saved Generated Files</h3>
            <p className="text-xs text-zinc-400 max-w-md mx-auto">
              After extraction finishes, the generated ZIP folders will appear here with their
              original ZIP filenames for 2 hours.
            </p>
          </div>
          <button
            type="button"
            onClick={onBackToExtractor}
            className="btn-3d-red px-4 py-2 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Extractor</span>
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {savedExports.map((entry) => {
            const primaryZipName =
              entry.zips.length === 1
                ? entry.zips[0].filename
                : `${entry.zips[0].filename} (+${entry.zips.length - 1} more)`;
            const createdLabel = new Date(entry.createdAt).toLocaleTimeString('en-US', {
              hour: '2-digit',
              minute: '2-digit',
            });
            const isExtended = Boolean(entry.extended24h);
            const quotaBlocked = Boolean(dailyQuota) && !isExtended;

            return (
              <div key={entry.id} className="surface-3d rounded-xl p-4 space-y-3">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-950/50 border border-red-500/30 text-[11px] font-semibold text-red-300 shrink-0">
                        {entry.mode === 'video' ? (
                          <Film className="w-3 h-3" />
                        ) : (
                          <Images className="w-3 h-3" />
                        )}
                        <span>{entry.mode === 'video' ? 'Video' : 'Image'}</span>
                      </span>

                      <span className="font-mono text-sm font-bold text-white truncate">
                        {primaryZipName}
                      </span>

                      {isExtended && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300 shrink-0">
                          <ShieldCheck className="w-3 h-3" />
                          <span>24h Extended</span>
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400 font-mono tabular-nums">
                      <span>Folder: {entry.folderName}</span>
                      <span>
                        {entry.itemCount} {entry.mode === 'video' ? 'videos' : 'files'}
                      </span>
                      <span>{entry.csvCount} CSV{entry.csvCount !== 1 ? 's' : ''}</span>
                      <span>{formatBytes(entry.totalSize)}</span>
                      <span>Saved at {createdLabel}</span>
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <Clock className="w-3 h-3" />
                        <span>{formatRemaining(entry.expiresAt, nowMs)}</span>
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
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
                        className="btn-3d-dark px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>{quotaBlocked ? '24h Used Today' : 'Extend 24h'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => onDownloadCsvsForExport(entry)}
                      title="Download CSV files using your original uploaded filenames (for direct uploads without EXIF)"
                      className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-red-400" />
                      <span>Export CSVs</span>
                    </button>

                    {entry.zips.length === 1 ? (
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => onDownloadZip(entry.zips[0])}
                        className="btn-3d-red px-3.5 py-1.5 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download {entry.zips[0].filename}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => onDownloadAllZipsInExport(entry)}
                        className="btn-3d-red px-3.5 py-1.5 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download All ({entry.zips.length} ZIPs)</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => onRequestDeleteExport(entry)}
                      title="Delete saved ZIP from R2 cloud storage"
                      className="btn-3d-dark px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-red-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-red-400" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>

                {entry.zips.length > 1 && (
                  <div className="well-3d rounded-lg p-2.5 flex flex-wrap items-center gap-2">
                    {entry.zips.map((zip) => (
                      <button
                        key={zip.id}
                        type="button"
                        disabled={isExporting}
                        onClick={() => onDownloadZip(zip)}
                        className="btn-3d-dark px-2.5 py-1 rounded text-[11px] font-mono text-zinc-100 hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                      >
                        <Download className="w-3 h-3 text-red-400" />
                        <span>
                          {zip.filename} ({formatBytes(zip.size)})
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
