import { useState } from 'react';
import {
  KeyRound,
  ExternalLink,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Clock,
  Power,
  Loader2,
  Pencil,
  Check,
  X,
} from 'lucide-react';
import { AI_MODELS, getModelDef, type ConnectedKey } from '../data/models';

interface ModelPoolSectionProps {
  isSignedIn: boolean;
  connectedKeys: ConnectedKey[];
  hasServerGeminiKey: boolean;
  useServerFallback: boolean;
  onRequireAuth: () => void;
  onToggleServerFallback: (val: boolean) => void;
  onAddKey: (key: ConnectedKey) => void;
  onRemoveKey: (id: string) => void;
  onToggleKey: (id: string) => void;
  onUpdateKey: (id: string, newApiKey: string) => void;
}

export function ModelPoolSection({
  isSignedIn,
  connectedKeys,
  hasServerGeminiKey,
  useServerFallback,
  onRequireAuth,
  onToggleServerFallback,
  onAddKey,
  onRemoveKey,
  onToggleKey,
  onUpdateKey,
}: ModelPoolSectionProps) {
  const [selectedModelId, setSelectedModelId] = useState<string>(AI_MODELS[0].id);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customModelName, setCustomModelName] = useState('');
  const [testing, setTesting] = useState(false);
  const [editingKeyId, setEditingKeyId] = useState<string | null>(null);
  const [editingKeyValue, setEditingKeyValue] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const selectedModel = getModelDef(selectedModelId);

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingKeyId) return;
    const target = connectedKeys.find((k) => k.id === editingKeyId);
    const trimmed = editingKeyValue.trim();
    if (!target || !trimmed) {
      setFeedback({ type: 'err', text: 'Paste a new API key first.' });
      return;
    }

    setSavingEdit(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/test-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: target.providerId,
          modelId: target.modelId,
          apiKey: trimmed,
          customBaseUrl: target.customBaseUrl || '',
          customModelName: target.customModelName || '',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setFeedback({
          type: 'err',
          text: data.error || `Connection failed (${res.status}). Check your new API key.`,
        });
        return;
      }

      onUpdateKey(target.id, trimmed);
      setEditingKeyId(null);
      setEditingKeyValue('');
      setFeedback({ type: 'ok', text: `Updated key for ${target.label}.` });
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Network error testing new key.',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedIn) {
      onRequireAuth();
      return;
    }
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setFeedback({ type: 'err', text: 'Paste an API key first.' });
      return;
    }
    if (selectedModel.providerId === 'custom' && (!customBaseUrl.trim() || !customModelName.trim())) {
      setFeedback({ type: 'err', text: 'Enter Custom Base URL and Model ID.' });
      return;
    }

    setTesting(true);
    setFeedback(null);

    try {
      const res = await fetch('/api/test-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerId: selectedModel.providerId,
          modelId: selectedModel.id,
          apiKey: trimmed,
          customBaseUrl: customBaseUrl.trim(),
          customModelName: customModelName.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };

      if (!res.ok || !data.ok) {
        const fallbackMsg =
          res.status === 404
            ? 'API backend route (/api/test-key) not found. Make sure the functions/ folder is deployed to Cloudflare Pages.'
            : `Connection failed (${res.status}). Check your API key.`;
        setFeedback({
          type: 'err',
          text: data.error || fallbackMsg,
        });
        setTesting(false);
        return;
      }

      const newEntry: ConnectedKey = {
        id: `${selectedModel.providerId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        providerId: selectedModel.providerId,
        modelId: selectedModel.id,
        label:
          selectedModel.providerId === 'custom'
            ? customModelName.trim()
            : `${selectedModel.providerName} · ${selectedModel.modelName}`,
        apiKey: trimmed,
        customBaseUrl: selectedModel.providerId === 'custom' ? customBaseUrl.trim() : undefined,
        customModelName: selectedModel.providerId === 'custom' ? customModelName.trim() : undefined,
        enabled: true,
        status: 'ready',
        requestsSucceeded: 0,
      };

      onAddKey(newEntry);
      setApiKeyInput('');
      setFeedback({ type: 'ok', text: `Connected ${newEntry.label}.` });
    } catch (err: unknown) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Network error testing key.',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section id="models" className="surface-3d rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-bold text-white tracking-tight">
          1. AI Models &amp; API Keys
        </h2>

        {hasServerGeminiKey && (
          <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={useServerFallback}
              onChange={(e) => {
                if (!isSignedIn) {
                  onRequireAuth();
                  return;
                }
                onToggleServerFallback(e.target.checked);
              }}
              className="accent-red-600 w-3.5 h-3.5 rounded cursor-pointer"
            />
            <span>Built-in Gemini Fallback</span>
          </label>
        )}
      </div>

      <form onSubmit={handleConnect} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
        <div className="md:col-span-5 flex items-center gap-2">
          <select
            id="model-select"
            value={selectedModelId}
            onChange={(e) => {
              setSelectedModelId(e.target.value);
              setFeedback(null);
            }}
            aria-label="Select AI Model"
            className="w-full well-3d rounded-lg px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-red-500/70"
          >
            {AI_MODELS.map((m) => (
              <option key={m.id} value={m.id} className="bg-zinc-950 text-zinc-100">
                {m.providerName} — {m.modelName}
              </option>
            ))}
          </select>
          <a
            href={selectedModel.apiKeyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-red-400 hover:text-red-300 transition-colors whitespace-nowrap shrink-0"
          >
            <span>Get Key</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        <div className="md:col-span-5 relative">
          <KeyRound className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="api-key-input"
            type="password"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            placeholder={selectedModel.apiKeyPlaceholder}
            autoComplete="off"
            aria-label="API Key"
            title={selectedModel.keyHint || ''}
            className="w-full well-3d rounded-lg pl-8 pr-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
          />
        </div>

        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={testing}
            className="btn-3d-red w-full py-2 px-3 rounded-lg text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            <span>{testing ? 'Testing' : 'Add Key'}</span>
          </button>
        </div>

        {selectedModel.providerId === 'custom' && (
          <div className="md:col-span-12 grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="url"
              value={customBaseUrl}
              onChange={(e) => setCustomBaseUrl(e.target.value)}
              placeholder="Base URL (e.g. https://api.example.com/v1)"
              className="well-3d rounded-lg px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
            />
            <input
              type="text"
              value={customModelName}
              onChange={(e) => setCustomModelName(e.target.value)}
              placeholder="Model Name"
              className="well-3d rounded-lg px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
            />
          </div>
        )}
      </form>

      {selectedModel.keyHint && (
        <p className="mt-1.5 text-[11px] text-zinc-400">
          {selectedModel.keyHint}
        </p>
      )}

      {feedback && (
        <div
          className={`mt-2.5 rounded-lg px-3 py-1.5 text-xs flex items-center gap-2 ${
            feedback.type === 'ok'
              ? 'bg-emerald-950/40 border border-emerald-700/40 text-emerald-300'
              : 'bg-red-950/50 border border-red-700/50 text-red-200'
          }`}
        >
          {feedback.type === 'ok' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {connectedKeys.length > 0 && (
        <div className="mt-3 pt-3 border-t border-white/8 flex flex-wrap gap-2">
          {connectedKeys.map((k) => (
            <div
              key={k.id}
              className={`well-3d rounded-lg px-2.5 py-1.5 flex items-center gap-2 text-xs ${
                !k.enabled ? 'opacity-45' : ''
              }`}
            >
              <span className="font-medium text-zinc-200 max-w-[190px] truncate">{k.label}</span>
              <span
                title={k.lastError || ''}
                className={`font-mono tabular-nums text-[11px] ${
                  k.status === 'ready'
                    ? 'text-emerald-400'
                    : k.status === 'cooldown'
                      ? 'text-amber-400'
                      : 'text-red-400'
                }`}
              >
                {k.status === 'ready' &&
                  `${k.requestsSucceeded} ok${
                    k.avgLatencyMs ? ` · ${(k.avgLatencyMs / 1000).toFixed(1)}s` : ''
                  }`}
                {k.status === 'cooldown' && (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />{' '}
                    {connectedKeys.filter((x) => x.enabled && x.status !== 'exhausted').length > 1
                      ? 'Swap'
                      : 'Wait'}
                  </span>
                )}
                {k.status === 'exhausted' &&
                  (/quota|credit|billing|402|balance|insufficient_quota|spend/i.test(
                    k.lastError || ''
                  )
                    ? 'No Credits'
                    : 'Auth Err')}
                {k.status === 'error' && 'Retry'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditingKeyId(k.id);
                  setEditingKeyValue('');
                  setFeedback(null);
                }}
                title="Change API key"
                className="p-1 rounded text-zinc-400 hover:text-white cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => onToggleKey(k.id)}
                title={k.enabled ? 'Disable' : 'Enable'}
                className="p-1 rounded text-zinc-400 hover:text-white cursor-pointer"
              >
                <Power className={`w-3 h-3 ${k.enabled ? 'text-emerald-400' : 'text-zinc-600'}`} />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (editingKeyId === k.id) {
                    setEditingKeyId(null);
                    setEditingKeyValue('');
                  }
                  onRemoveKey(k.id);
                }}
                title="Remove"
                className="p-1 rounded text-zinc-400 hover:text-red-400 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {editingKeyId && (
        <form
          onSubmit={handleSaveEdit}
          className="mt-2.5 flex flex-wrap sm:flex-nowrap items-center gap-2 well-3d rounded-lg p-2 border border-red-500/30"
        >
          <span className="text-[11px] text-zinc-300 shrink-0 truncate max-w-[180px]">
            Replace key: {connectedKeys.find((k) => k.id === editingKeyId)?.label}
          </span>
          <input
            type="password"
            value={editingKeyValue}
            onChange={(e) => setEditingKeyValue(e.target.value)}
            placeholder="Paste replacement API key..."
            autoComplete="off"
            className="flex-1 min-w-[180px] bg-black/50 border border-white/10 rounded px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-red-500/70"
          />
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="submit"
              disabled={savingEdit}
              className="btn-3d-red px-2.5 py-1.5 rounded text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
            >
              {savingEdit ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              <span>{savingEdit ? 'Saving' : 'Save'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingKeyId(null);
                setEditingKeyValue('');
              }}
              className="btn-3d-dark p-1.5 rounded text-zinc-400 hover:text-white cursor-pointer"
              title="Cancel"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
