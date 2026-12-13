import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Images, Play, Square, Check, Trash2, Sparkles } from 'lucide-react';
import {
  AI_GENERATOR_MODELS,
  STOCK_PLATFORMS,
  type StockPlatformId,
} from '../utils/csvExporter';
import {
  extractFolderName,
  normalizeSelectedFiles,
  readDroppedItems,
  type DetectedImageFile,
} from '../utils/imageProcessor';
import type { TargetFormat } from '../lib/firebase';

interface FolderExportSectionProps {
  isSignedIn: boolean;
  files: DetectedImageFile[];
  folderName: string;
  selectedPlatforms: StockPlatformId[];
  targetFormat: TargetFormat;
  isGenerativeAi: boolean;
  aiGeneratorModel: string;
  isProcessing: boolean;
  canStart: boolean;
  onRequireAuth: () => void;
  onFilesSelected: (files: DetectedImageFile[], folderName: string) => void;
  onClearFiles: () => void;
  onTogglePlatform: (id: StockPlatformId) => void;
  onSelectAllPlatforms: () => void;
  onTargetFormatChange: (fmt: TargetFormat) => void;
  onGenerativeAiChange: (enabled: boolean) => void;
  onAiGeneratorModelChange: (model: string) => void;
  onStartBatch: () => void;
  onStopBatch: () => void;
}

const FORMAT_OPTIONS: Array<{ id: TargetFormat; label: string }> = [
  { id: 'original', label: 'Original' },
  { id: 'eps', label: '.eps' },
  { id: 'ai', label: '.ai' },
  { id: 'svg', label: '.svg' },
  { id: 'pdf', label: '.pdf' },
  { id: 'psd', label: '.psd' },
  { id: 'png', label: '.png' },
  { id: 'jpg', label: '.jpg' },
  { id: 'tiff', label: '.tiff' },
  { id: 'zip', label: '.zip' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FolderExportSection({
  isSignedIn,
  files,
  folderName,
  selectedPlatforms,
  targetFormat,
  isGenerativeAi,
  aiGeneratorModel,
  isProcessing,
  canStart,
  onRequireAuth,
  onFilesSelected,
  onClearFiles,
  onTogglePlatform,
  onSelectAllPlatforms,
  onTargetFormatChange,
  onGenerativeAiChange,
  onAiGeneratorModelChange,
  onStartBatch,
  onStopBatch,
}: FolderExportSectionProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [previewLimit, setPreviewLimit] = useState(120);

  // Create lightweight preview URLs for detected files and revoke them automatically when files clear or unmount
  const previews = useMemo(() => {
    return files.slice(0, previewLimit).map((item) => {
      const slashIdx = item.relativePath.lastIndexOf('/');
      const folderPart = slashIdx > 0 ? item.relativePath.slice(0, slashIdx) : '';
      return {
        relativePath: item.relativePath,
        folderPart,
        name: item.file.name,
        size: formatBytes(item.file.size),
        url: URL.createObjectURL(item.file),
      };
    });
  }, [files, previewLimit]);

  useEffect(() => {
    return () => {
      previews.forEach((p) => URL.revokeObjectURL(p.url));
    };
  }, [previews]);

  const handleFolderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = normalizeSelectedFiles(Array.from(e.target.files || []));
    if (picked.length > 0) {
      onFilesSelected(picked, extractFolderName(picked));
    }
    e.target.value = '';
  };

  const handleFilesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = normalizeSelectedFiles(Array.from(e.target.files || []));
    if (picked.length > 0) {
      onFilesSelected(picked, `Selected (${picked.length} images)`);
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
    const { files: dropped, folderName: name } = await readDroppedItems(e.dataTransfer);
    if (dropped.length > 0) {
      onFilesSelected(dropped, name);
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

  const jpgCount = useMemo(
    () => files.filter((f) => /\.(jpe?g)$/i.test(f.file.name)).length,
    [files]
  );

  return (
    <section id="workspace" className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
      {/* Left: Folder Picker + Detected JPG Files List */}
      <div className="lg:col-span-5 surface-3d rounded-xl p-4 flex flex-col justify-between gap-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-white tracking-tight">2. Image Folder</h2>
          <span className="text-[11px] text-zinc-500">Auto-deleted after CSV</span>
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
              <p className="text-xs font-medium text-zinc-300 mb-2.5">
                Drop folder here or select JPG / image files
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
                  <Images className="w-3.5 h-3.5" />
                  <span>Files</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white truncate">{folderName}</p>
                  <p className="text-[11px] text-red-400 font-mono tabular-nums">
                    {files.length} total {jpgCount > 0 ? `· ${jpgCount} JPG` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleOpenFolder}
                    className="btn-3d-dark px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-200 cursor-pointer disabled:opacity-50 whitespace-nowrap"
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
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Scrollable preview of JPG & image files inside selected folder */}
              <div className="bg-black/45 border border-white/6 rounded-lg max-h-36 overflow-y-auto divide-y divide-white/5">
                {previews.map((item) => (
                  <div
                    key={item.relativePath}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <img
                        src={item.url}
                        alt={item.name}
                        loading="lazy"
                        className="w-7 h-7 rounded object-cover border border-white/10 shrink-0 bg-zinc-900"
                      />
                      <div className="min-w-0">
                        <p className="font-mono text-zinc-100 truncate" title={item.name}>
                          {item.name}
                        </p>
                        {item.folderPart && (
                          <p className="font-mono text-[10px] text-zinc-500 truncate" title={item.relativePath}>
                            {item.folderPart}
                          </p>
                        )}
                      </div>
                    </div>
                    <span className="text-zinc-500 font-mono tabular-nums shrink-0">
                      {item.size}
                    </span>
                  </div>
                ))}
                {files.length > previews.length && (
                  <div className="px-2 py-1.5 text-[11px] text-zinc-400 flex items-center justify-between font-mono">
                    <span>+{files.length - previews.length} more images queued</span>
                    <button
                      type="button"
                      onClick={() => setPreviewLimit((n) => n + 200)}
                      className="text-red-400 hover:text-red-300 cursor-pointer"
                    >
                      Show more
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          <input
            ref={folderInputRef}
            type="file"
            multiple
            accept="image/*"
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={handleFolderChange}
            className="hidden"
          />
          <input
            ref={filesInputRef}
            type="file"
            multiple
            accept="image/*"
            onChange={handleFilesChange}
            className="hidden"
          />
        </div>
      </div>

      {/* Right: Compact Platforms, Vector Format & Start */}
      <div className="lg:col-span-7 surface-3d rounded-xl p-4 flex flex-col justify-between gap-3.5">
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <h2 className="text-sm font-bold text-white tracking-tight">3. Platforms &amp; Format</h2>
            <button
              type="button"
              onClick={onSelectAllPlatforms}
              className="text-[11px] font-medium text-red-400 hover:text-red-300 cursor-pointer whitespace-nowrap"
            >
              Select All
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {STOCK_PLATFORMS.map((platform) => {
              const active = selectedPlatforms.includes(platform.id);
              return (
                <button
                  key={platform.id}
                  type="button"
                  onClick={() => onTogglePlatform(platform.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium text-left flex items-center justify-between gap-1.5 transition-all cursor-pointer ${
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
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-zinc-400 mr-1">CSV Filename Format:</span>
              {FORMAT_OPTIONS.map((opt) => {
                const active = targetFormat === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onTargetFormatChange(opt.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-red-600 text-white border border-red-400/40'
                        : 'well-3d text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {!isProcessing ? (
              <button
                type="button"
                disabled={!canStart}
                onClick={onStartBatch}
                className="btn-3d-red py-2.5 px-5 rounded-xl text-xs sm:text-sm font-bold text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Start Extraction ({files.length})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onStopBatch}
                className="btn-3d-dark py-2.5 px-5 rounded-xl text-xs sm:text-sm font-bold text-red-300 border-red-600/50 inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Stop</span>
              </button>
            )}
          </div>

          <div className="pt-1 border-t border-white/8 flex flex-wrap items-center justify-between gap-2.5">
            <label
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer select-none transition-all ${
                isGenerativeAi
                  ? 'bg-red-600/20 border border-red-500/60 text-white'
                  : 'well-3d text-zinc-300 hover:text-white'
              }`}
            >
              <input
                type="checkbox"
                checked={isGenerativeAi}
                onChange={(e) => onGenerativeAiChange(e.target.checked)}
                className="accent-red-600 w-3.5 h-3.5 rounded cursor-pointer"
              />
              <Sparkles className={`w-3.5 h-3.5 ${isGenerativeAi ? 'text-red-400' : 'text-zinc-400'}`} />
              <span>Generative AI Content</span>
            </label>

            {isGenerativeAi && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-zinc-400 whitespace-nowrap">AI Model (Freepik):</span>
                <select
                  value={aiGeneratorModel}
                  onChange={(e) => onAiGeneratorModelChange(e.target.value)}
                  aria-label="Generative AI Model"
                  className="well-3d rounded-lg px-2.5 py-1 text-xs text-zinc-100 focus:outline-none focus:border-red-500/70"
                >
                  {AI_GENERATOR_MODELS.map((m) => (
                    <option key={m} value={m} className="bg-zinc-950 text-zinc-100">
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <p
            className={`text-[11px] ${
              targetFormat === 'original' ? 'text-zinc-500' : 'text-amber-300/90'
            }`}
          >
            {targetFormat === 'original'
              ? isGenerativeAi
                ? 'CSV auto-marks Generative AI where supported (Freepik _ai_generated + Prompt + Model, Dreamstime Generative AI category, Shutterstock Illustration). Adobe Stock & Vecteezy CSV formats have no AI column — check their portal AI box after import.'
                : 'Keeps your exact uploaded filenames in the CSV. Upload the same files to Adobe Stock/portals before submitting the CSV.'
              : `Rewrites CSV filenames to .${targetFormat} — only use this if the assets uploaded to Adobe Stock/portals end in .${targetFormat} (otherwise switch to Original).`}
          </p>
        </div>
      </div>
    </section>
  );
}
