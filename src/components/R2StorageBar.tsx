import { useState } from 'react';
import { Cloud, CheckCircle2, ChevronDown, ChevronUp, Loader2, Trash2 } from 'lucide-react';
import {
  loadR2StorageConfig,
  saveR2StorageConfig,
  testR2WorkerConnection,
  type R2StorageConfig,
} from '../utils/r2TempStorage';

interface R2StorageBarProps {
  onConfigChanged?: (cfg: R2StorageConfig) => void;
}

export function R2StorageBar({ onConfigChanged }: R2StorageBarProps) {
  const [config, setConfig] = useState<R2StorageConfig>(() => loadR2StorageConfig());
  const [expanded, setExpanded] = useState(false);
  const [workerUrl, setWorkerUrl] = useState(() => loadR2StorageConfig().workerUrl);
  const [authToken, setAuthToken] = useState(() => loadR2StorageConfig().authToken);
  const [testing, setTesting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const handleTestAndSave = async () => {
    setTesting(true);
    setStatusMessage(null);
    const res = await testR2WorkerConnection(workerUrl, authToken);
    setTesting(false);
    setStatusMessage({ ok: res.ok, text: res.message });

    if (res.ok) {
      const saved = saveR2StorageConfig({
        enabled: true,
        workerUrl,
        authToken,
      });
      setConfig(saved);
      setWorkerUrl(saved.workerUrl);
      onConfigChanged?.(saved);
    }
  };

  const handleDisable = () => {
    const saved = saveR2StorageConfig({
      enabled: false,
      workerUrl,
      authToken,
    });
    setConfig(saved);
    setStatusMessage(null);
    onConfigChanged?.(saved);
  };

  return (
    <section className="surface-3d rounded-xl px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs min-w-0">
          <Cloud
            className={`w-4 h-4 shrink-0 ${
              config.enabled ? 'text-emerald-400' : 'text-zinc-400'
            }`}
          />
          <span className="font-semibold text-white whitespace-nowrap">
            Cloudflare R2 Temp Storage
          </span>
          <span className="font-mono text-[11px] text-zinc-400 truncate">
            (fizainmetadata)
          </span>
          {config.enabled && (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300 font-medium">
              <CheckCircle2 className="w-3 h-3 shrink-0" />
              <span>Active · Auto-deletes after download</span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="btn-3d-dark px-2.5 py-1 rounded-lg text-[11px] font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1 cursor-pointer shrink-0"
        >
          <span>{expanded ? 'Hide R2 Setup' : config.enabled ? 'Manage R2' : 'Connect R2 Worker'}</span>
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>
      </div>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-white/8 space-y-2.5 text-xs">
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Uploads large or multi-thousand file batches temporarily to{' '}
            <span className="font-mono text-zinc-200">temp/&lt;session&gt;/</span> in your{' '}
            <span className="font-mono text-zinc-200">fizainmetadata</span> R2 bucket and deletes the
            folder automatically right after export finishes.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="sm:col-span-2">
              <label className="block text-[11px] text-zinc-400 mb-1">
                Cloudflare Worker URL
              </label>
              <input
                type="url"
                value={workerUrl}
                onChange={(e) => setWorkerUrl(e.target.value)}
                placeholder="https://fizain-r2-temp.your-subdomain.workers.dev"
                className="w-full well-3d rounded-lg px-2.5 py-1.5 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
              />
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">
                Worker Auth Token (optional)
              </label>
              <input
                type="password"
                value={authToken}
                onChange={(e) => setAuthToken(e.target.value)}
                placeholder="Leave blank if unset"
                className="w-full well-3d rounded-lg px-2.5 py-1.5 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={testing || !workerUrl.trim()}
              onClick={() => void handleTestAndSave()}
              className="btn-3d-red px-3 py-1.5 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
              <span>{testing ? 'Testing R2 Worker...' : 'Test & Enable R2'}</span>
            </button>

            {config.enabled && (
              <button
                type="button"
                onClick={handleDisable}
                className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-red-300 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Disable R2</span>
              </button>
            )}

            {statusMessage && (
              <span
                className={`text-[11px] ${
                  statusMessage.ok ? 'text-emerald-300' : 'text-red-300'
                }`}
              >
                {statusMessage.text}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
