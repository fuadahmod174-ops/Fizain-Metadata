import type { ConnectedKey } from '../data/models';
import type { TargetFormat } from '../lib/firebase';
import type { ExtractedMetadataItem } from './csvExporter';
import { compressImageForAI } from './imageProcessor';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export interface BatchCallbacks {
  onLog: (entry: LogEntry) => void;
  onItemSuccess: (item: ExtractedMetadataItem) => void;
  onProgress: (completed: number, total: number, retries: number) => void;
  onKeyStatusChange: (keyId: string, patch: Partial<ConnectedKey>) => void;
}

function nowTime(): string {
  const d = new Date();
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function makeLog(level: LogEntry['level'], message: string): LogEntry {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowTime(),
    level,
    message,
  };
}

export async function runHighSpeedBatch(params: {
  files: File[];
  keys: ConnectedKey[];
  useServerGeminiFallback: boolean;
  targetFormat: TargetFormat;
  signal: AbortSignal;
  callbacks: BatchCallbacks;
}): Promise<{ results: ExtractedMetadataItem[]; retries: number; durationSeconds: number }> {
  const { files, keys, useServerGeminiFallback, targetFormat, signal, callbacks } = params;
  const startTime = performance.now();

  // Build mutable pool of active keys
  const pool: ConnectedKey[] = keys
    .filter((k) => k.enabled && k.apiKey.trim().length > 0)
    .map((k) => ({ ...k, status: 'ready', cooldownUntil: 0 }));

  if (pool.length === 0 && useServerGeminiFallback) {
    pool.push({
      id: 'server-gemini-default',
      providerId: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      label: 'Built-in Gemini 3.5 Flash Lite',
      apiKey: '',
      enabled: true,
      status: 'ready',
      requestsSucceeded: 0,
    });
  }

  if (pool.length === 0) {
    throw new Error('No active AI API keys configured. Add a Gemini or free model API key first.');
  }

  // Optimal high-throughput concurrency to process 100+ images under 60 seconds
  const concurrency = Math.min(14, Math.max(8, pool.length * 6));
  callbacks.onLog(
    makeLog(
      'info',
      `Batch started: ${files.length} images · ${pool.length} active API route(s) · ${concurrency} parallel workers`
    )
  );

  let nextFileIdx = 0;
  let rrKeyIdx = 0;
  let completed = 0;
  let totalRetries = 0;
  const results: ExtractedMetadataItem[] = [];

  const pickAvailableKey = (): ConnectedKey | null => {
    const now = Date.now();
    // First pass: find ready key (or cooldown expired)
    for (let offset = 0; offset < pool.length; offset++) {
      const idx = (rrKeyIdx + offset) % pool.length;
      const candidate = pool[idx];
      if (candidate.status === 'exhausted') continue;
      if (candidate.cooldownUntil && candidate.cooldownUntil > now) continue;
      if (candidate.status === 'cooldown' && (!candidate.cooldownUntil || candidate.cooldownUntil <= now)) {
        candidate.status = 'ready';
        callbacks.onKeyStatusChange(candidate.id, { status: 'ready', cooldownUntil: 0 });
      }
      rrKeyIdx = (idx + 1) % pool.length;
      return candidate;
    }

    // Second pass: if all non-exhausted keys are in short cooldown, pick soonest cooldown
    const cooling = pool
      .filter((k) => k.status !== 'exhausted')
      .sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0));
    return cooling[0] || null;
  };

  const processSingleFile = async (file: File): Promise<void> => {
    // Compress in-memory right when worker picks up the file, then discard raw blob refs immediately
    let compressed: { base64: string; mimeType: string } | null = await compressImageForAI(file);
    let attempts = 0;
    const maxAttempts = 12;

    try {
      while (!signal.aborted && attempts < maxAttempts) {
        attempts++;
        let activeKey = pickAvailableKey();

        if (!activeKey) {
          // Every key was marked exhausted; reset non-auth errors or wait briefly so we keep retrying
          const recoverable = pool.filter((k) => !k.lastError?.includes('401') && !k.lastError?.includes('403'));
          if (recoverable.length > 0) {
            recoverable.forEach((k) => {
              k.status = 'ready';
              k.cooldownUntil = 0;
            });
            activeKey = recoverable[0];
          } else {
            throw new Error('All connected API keys failed authentication. Please check your API keys.');
          }
        }

        const now = Date.now();
        if (activeKey.cooldownUntil && activeKey.cooldownUntil > now) {
          const waitMs = Math.min(2500, activeKey.cooldownUntil - now);
          await new Promise((r) => setTimeout(r, waitMs));
        }

        if (signal.aborted) break;

        try {
          const response = await fetch('/api/extract', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              providerId: activeKey.providerId,
              modelId: activeKey.modelId,
              apiKey: activeKey.apiKey,
              customBaseUrl: activeKey.customBaseUrl,
              customModelName: activeKey.customModelName,
              imageBase64: compressed.base64,
              mimeType: compressed.mimeType,
              filename: file.name,
              targetFormat,
            }),
            signal,
          });

          const payload = (await response.json().catch(() => ({}))) as {
            metadata?: Omit<ExtractedMetadataItem, 'id' | 'originalFilename' | 'modelUsed' | 'attempts'>;
            modelUsed?: string;
            error?: string;
            rateLimited?: boolean;
            authError?: boolean;
          };

          if (!response.ok || !payload.metadata) {
            totalRetries++;
            const errMsg = payload.error || `HTTP ${response.status}`;

            if (payload.authError) {
              activeKey.status = 'exhausted';
              activeKey.lastError = errMsg;
              callbacks.onKeyStatusChange(activeKey.id, { status: 'exhausted', lastError: errMsg });
              callbacks.onLog(
                makeLog('warn', `Key "${activeKey.label}" auth failed — switching to next available model`)
              );
            } else if (payload.rateLimited || response.status === 429) {
              const hasBackup = pool.some((k) => k.id !== activeKey!.id && k.status !== 'exhausted');
              if (hasBackup) {
                activeKey.status = 'cooldown';
                activeKey.cooldownUntil = Date.now() + 8000;
                callbacks.onKeyStatusChange(activeKey.id, {
                  status: 'cooldown',
                  cooldownUntil: activeKey.cooldownUntil,
                  lastError: 'Rate limit reached, rotating...',
                });
                callbacks.onLog(
                  makeLog(
                    'warn',
                    `${activeKey.label} hit rate limit on ${file.name} — auto-switching model & retrying`
                  )
                );
              } else {
                const backoff = Math.min(4000, 600 * attempts + Math.random() * 400);
                callbacks.onLog(
                  makeLog('warn', `${activeKey.label} rate limited on ${file.name} — retrying in ${Math.round(backoff)}ms`)
                );
                await new Promise((r) => setTimeout(r, backoff));
              }
            } else {
              const backoff = Math.min(3000, 450 * attempts + Math.random() * 350);
              callbacks.onLog(
                makeLog('warn', `Retry #${attempts} for ${file.name} (${errMsg.slice(0, 80)})`)
              );
              await new Promise((r) => setTimeout(r, backoff));
            }

            callbacks.onProgress(completed, files.length, totalRetries);
            continue;
          }

          activeKey.requestsSucceeded += 1;
          callbacks.onKeyStatusChange(activeKey.id, {
            status: 'ready',
            requestsSucceeded: activeKey.requestsSucceeded,
            lastError: undefined,
          });

          const item: ExtractedMetadataItem = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            originalFilename: file.name,
            title: payload.metadata.title,
            description: payload.metadata.description,
            tags: payload.metadata.tags,
            contentType: payload.metadata.contentType,
            category: payload.metadata.category,
            modelUsed: payload.modelUsed || activeKey.modelId,
            attempts,
          };

          results.push(item);
          completed++;
          callbacks.onItemSuccess(item);
          callbacks.onProgress(completed, files.length, totalRetries);
          callbacks.onLog(
            makeLog(
              'success',
              `[${completed}/${files.length}] ${file.name} extracted via ${item.modelUsed}${
                attempts > 1 ? ` (recovered in ${attempts} tries)` : ''
              }`
            )
          );
          return;
        } catch (err: unknown) {
          if (signal.aborted) return;
          totalRetries++;
          const msg = err instanceof Error ? err.message : String(err);
          const backoff = Math.min(3000, 500 * attempts + Math.random() * 300);
          callbacks.onLog(makeLog('warn', `Network retry #${attempts} for ${file.name}: ${msg.slice(0, 70)}`));
          callbacks.onProgress(completed, files.length, totalRetries);
          await new Promise((r) => setTimeout(r, backoff));
        }
      }

      if (!signal.aborted) {
        // Fallback synthesis only if user aborted? No, we shouldn't mask real auth failures, throw clean message
        throw new Error(`Could not extract ${file.name} after ${maxAttempts} attempts`);
      }
    } finally {
      // Explicitly drop base64 image reference immediately after extraction so no images are retained
      compressed = null;
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    while (!signal.aborted) {
      const idx = nextFileIdx++;
      if (idx >= files.length) break;
      await processSingleFile(files[idx]);
    }
  });

  await Promise.all(workers);

  const durationSeconds = (performance.now() - startTime) / 1000;
  if (!signal.aborted) {
    callbacks.onLog(
      makeLog(
        'info',
        `Completed ${results.length}/${files.length} images in ${durationSeconds.toFixed(1)}s (${totalRetries} auto-retries). Source images discarded from memory.`
      )
    );
  }

  return { results, retries: totalRetries, durationSeconds };
}
