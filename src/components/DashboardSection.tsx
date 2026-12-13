import { useMemo, useState } from 'react';
import {
  Download,
  Search,
  Trash2,
  Terminal,
  FileSpreadsheet,
  History,
  Shield,
  RotateCcw,
  AlertTriangle,
  Sparkles,
} from 'lucide-react';
import {
  resolveCsvFilename,
  type ExtractedMetadataItem,
  type StockPlatformId,
} from '../utils/csvExporter';
import type { LogEntry } from '../utils/batchRunner';
import type { BatchRecord, TargetFormat } from '../lib/firebase';

interface DashboardSectionProps {
  totalFiles: number;
  processedCount: number;
  retriesCount: number;
  failedCount: number;
  activeModelsCount: number;
  elapsedSeconds: number;
  isProcessing: boolean;
  autoCleanSeconds: number | null;
  logs: LogEntry[];
  results: ExtractedMetadataItem[];
  targetFormat: TargetFormat;
  isGenerativeAi: boolean;
  selectedPlatforms: StockPlatformId[];
  recentBatches: BatchRecord[];
  onTargetFormatChange: (fmt: TargetFormat) => void;
  onUpdateItemFilename: (id: string, newFilename: string) => void;
  onUpdateItemTitle: (id: string, newTitle: string) => void;
  onUpdateItemPrompt: (id: string, newPrompt: string) => void;
  onRemoveResultItem: (id: string) => void;
  onDownloadCsvs: () => void;
  onRetryFailed: () => void;
  onClearSessionNow: () => void;
  onDeleteBatch: (batchId: string) => void;
  onClearLogs: () => void;
}

export function DashboardSection({
  totalFiles,
  processedCount,
  retriesCount,
  failedCount,
  activeModelsCount,
  elapsedSeconds,
  isProcessing,
  autoCleanSeconds,
  logs,
  results,
  targetFormat,
  isGenerativeAi,
  selectedPlatforms,
  recentBatches,
  onTargetFormatChange,
  onUpdateItemFilename,
  onUpdateItemTitle,
  onUpdateItemPrompt,
  onRemoveResultItem,
  onDownloadCsvs,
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

  const filteredResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return results;
    return results.filter((r) => {
      const csvName = resolveCsvFilename(r, targetFormat).toLowerCase();
      return (
        csvName.includes(q) ||
        r.originalFilename.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.tags.some((t) => t.includes(q))
      );
    });
  }, [results, searchQuery, targetFormat]);

  return (
    <section id="dashboard" className="space-y-4">
      {/* Compact Progress, Metrics & Single CSV Export Bar */}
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
              <span className="text-red-400 font-semibold">{speedPerMin} img/min</span>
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

            {autoCleanSeconds !== null && results.length > 0 && (
              <button
                type="button"
                onClick={onClearSessionNow}
                title="Clear exported items from browser memory now"
                className="btn-3d-dark py-2 px-2.5 rounded-lg text-[11px] font-mono tabular-nums text-zinc-300 hover:text-red-300 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Shield className="w-3 h-3 text-red-400" />
                <span>Auto-clear {autoCleanSeconds}s</span>
              </button>
            )}

            <button
              type="button"
              disabled={results.length === 0 || selectedPlatforms.length === 0}
              onClick={onDownloadCsvs}
              className="btn-3d-red py-2 px-4 rounded-lg text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {selectedPlatforms.length > 1
                  ? `Download Folder (${selectedPlatforms.length} CSVs)`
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

      {/* Extracted Metadata Table (shown when results exist) */}
      {results.length > 0 && (
        <div className="surface-3d rounded-xl p-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2 flex-wrap">
              <FileSpreadsheet className="w-4 h-4 text-red-400" />
              <h3 className="text-sm font-bold text-white">Results ({results.length})</h3>
              {isGenerativeAi && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-600/20 border border-red-500/40 text-[10px] font-semibold text-red-200">
                  <Sparkles className="w-2.5 h-2.5 text-red-400" />
                  Generative AI
                </span>
              )}
            </div>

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
          </div>

          {isGenerativeAi && (
            <div className="mb-3 rounded-lg px-3 py-2 bg-red-950/30 border border-red-500/30 flex items-center gap-2 text-[11px] text-zinc-200">
              <Sparkles className="w-3.5 h-3.5 text-red-400 shrink-0" />
              <span>
                Generative AI included in CSV (<code className="font-mono text-red-300">_ai_generated</code> + Prompt + Model for Freepik, Generative AI category for Dreamstime, Illustration for Shutterstock).
                {selectedPlatforms.includes('adobe_stock') && (
                  <>
                    {' '}
                    Adobe Stock&apos;s official CSV spec has no AI column — also check{' '}
                    <strong className="text-white">&ldquo;Created using generative AI tools&rdquo;</strong> inside Adobe Stock after importing.
                  </>
                )}
              </span>
            </div>
          )}

          {targetFormat !== 'original' && (
            <div className="mb-3 rounded-lg px-3 py-2 bg-amber-950/35 border border-amber-600/35 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  CSV filenames are set to <strong className="font-mono">.{targetFormat}</strong>. If you uploaded{' '}
                  <strong className="font-mono">.jpg/.png</strong> files on Adobe Stock, switch back to Original before exporting.
                </span>
              </div>
              <button
                type="button"
                onClick={() => onTargetFormatChange('original')}
                className="btn-3d-dark px-2.5 py-1 rounded text-[11px] font-semibold text-white cursor-pointer shrink-0"
              >
                Use Original Filenames
              </button>
            </div>
          )}

          <div className="overflow-x-auto well-3d rounded-lg max-h-72 overflow-y-auto">
            <table className="w-full text-left border-collapse min-w-[760px]">
              <thead className="sticky top-0 bg-[#070709]">
                <tr className="border-b border-white/8 text-[11px] text-zinc-400">
                  <th className="py-2 px-3 font-medium">CSV Filename (Editable)</th>
                  <th className="py-2 px-3 font-medium">Title (Editable)</th>
                  {isGenerativeAi && (
                    <th className="py-2 px-3 font-medium">AI Prompt (Editable)</th>
                  )}
                  <th className="py-2 px-3 font-medium">Type</th>
                  <th className="py-2 px-3 font-medium text-right">Tags</th>
                  <th className="py-2 px-3 font-medium">Model</th>
                  <th className="py-2 px-2 font-medium w-8 text-right"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-xs">
                {filteredResults.slice(0, visibleLimit).map((row) => {
                  const csvFilename =
                    row.customFilename !== undefined
                      ? row.customFilename
                      : resolveCsvFilename(row, targetFormat);
                  return (
                    <tr key={row.id} className="hover:bg-white/[0.02]">
                      <td className="py-1 px-2 min-w-[200px] max-w-[260px]">
                        <input
                          type="text"
                          value={csvFilename}
                          onChange={(e) => onUpdateItemFilename(row.id, e.target.value)}
                          title={`Original: ${row.originalFilename}`}
                          className="w-full bg-transparent border border-transparent hover:border-white/10 focus:border-red-500/60 focus:bg-black/50 rounded px-1.5 py-0.5 font-mono text-zinc-200 focus:outline-none"
                        />
                      </td>
                      <td className="py-1 px-3 min-w-[220px]">
                        <input
                          type="text"
                          value={row.title}
                          onChange={(e) => onUpdateItemTitle(row.id, e.target.value)}
                          className="w-full bg-transparent border border-transparent hover:border-white/10 focus:border-red-500/60 focus:bg-black/50 rounded px-1.5 py-0.5 text-zinc-100 focus:outline-none"
                        />
                      </td>
                      {isGenerativeAi && (
                        <td className="py-1 px-3 min-w-[220px]">
                          <input
                            type="text"
                            value={row.prompt ?? row.description ?? row.title}
                            onChange={(e) => onUpdateItemPrompt(row.id, e.target.value)}
                            className="w-full bg-transparent border border-transparent hover:border-white/10 focus:border-red-500/60 focus:bg-black/50 rounded px-1.5 py-0.5 text-zinc-200 focus:outline-none"
                          />
                        </td>
                      )}
                      <td className="py-1.5 px-3 text-zinc-300 whitespace-nowrap">
                        {['eps', 'ai', 'svg', 'pdf'].includes(targetFormat) && row.contentType === 'Photo'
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
