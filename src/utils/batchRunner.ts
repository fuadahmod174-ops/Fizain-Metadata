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

export interface FailedBatchFile {
  file: File;
  reason: string;
}

export interface BatchCallbacks {
  onLog: (entry: LogEntry) => void;
  onItemsBatch: (items: ExtractedMetadataItem[]) => void;
  onProgress: (completed: number, total: number, retries: number, failedCount: number) => void;
  onKeyStatusChange: (keyId: string, patch: Partial<ConnectedKey>) => void;
}

interface InternalKeyState extends ConnectedKey {
  consecutive429s: number;
}

function nowTime(): string {
  const d = new Date();
  return d.toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function makeLog(level: LogEntry['level'], message: string): LogEntry {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowTime(),
    level,
    message,
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runHighSpeedBatch(params: {
  files: File[];
  keys: ConnectedKey[];
  useServerGeminiFallback: boolean;
  targetFormat: TargetFormat;
  signal: AbortSignal;
  callbacks: BatchCallbacks;
}): Promise<{
  results: ExtractedMetadataItem[];
  failedFiles: FailedBatchFile[];
  retries: number;
  durationSeconds: number;
  fatalError?: string;
}> {
  const { files, keys, useServerGeminiFallback, targetFormat, signal, callbacks } = params;
  const startTime = performance.now();

  const pool: InternalKeyState[] = keys
    .filter((k) => k.enabled && k.apiKey.trim().length > 0)
    .map((k) => ({ ...k, status: 'ready', cooldownUntil: 0, consecutive429s: 0 }));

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
      consecutive429s: 0,
    });
  }

  if (pool.length === 0) {
    throw new Error('No active AI API keys configured. Add a Gemini or free model API key first.');
  }

  // Adaptive concurrency: balanced per active key so free tiers aren't flooded on image #1,
  // while scaling up cleanly when multiple keys/providers are connected.
  const concurrency = Math.min(10, Math.max(3, pool.length * 3));
  callbacks.onLog(
    makeLog(
      'info',
      `Batch started: ${files.length} images · ${pool.length} active route(s) · ${concurrency} workers`
    )
  );

  let nextFileIdx = 0;
  let rrKeyIdx = 0;
  let completed = 0;
  let totalRetries = 0;
  let fatalAuthStop = false;
  const results: ExtractedMetadataItem[] = [];
  const failedFiles: FailedBatchFile[] = [];

  // Buffered UI flush so 1,000–5,000+ images never lag React rendering
  let pendingItems: ExtractedMetadataItem[] = [];
  const flushPendingItems = () => {
    if (pendingItems.length > 0) {
      const batch = pendingItems;
      pendingItems = [];
      callbacks.onItemsBatch(batch);
    }
  };
  const flushTimer = window.setInterval(flushPendingItems, 250);

  const pickAvailableKey = (): { key: InternalKeyState | null; waitMs: number } => {
    const now = Date.now();
    for (let offset = 0; offset < pool.length; offset++) {
      const idx = (rrKeyIdx + offset) % pool.length;
      const candidate = pool[idx];
      if (candidate.status === 'exhausted') continue;
      if (candidate.cooldownUntil && candidate.cooldownUntil > now) continue;
      if (
        candidate.status === 'cooldown' &&
        (!candidate.cooldownUntil || candidate.cooldownUntil <= now)
      ) {
        candidate.status = 'ready';
        callbacks.onKeyStatusChange(candidate.id, { status: 'ready', cooldownUntil: 0 });
      }
      rrKeyIdx = (idx + 1) % pool.length;
      return { key: candidate, waitMs: 0 };
    }

    const cooling = pool
      .filter((k) => k.status !== 'exhausted')
      .sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0));

    if (cooling.length === 0) {
      return { key: null, waitMs: 0 };
    }

    const soonest = cooling[0];
    const waitMs = Math.max(400, Math.min(65000, (soonest.cooldownUntil || now) - now));
    return { key: soonest, waitMs };
  };

  const processSingleFile = async (file: File): Promise<void> => {
    let compressed: { base64: string; mimeType: string } | null = null;
    try {
      compressed = await compressImageForAI(file);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : 'Failed to decode image';
      failedFiles.push({ file, reason });
      completed++;
      callbacks.onLog(makeLog('error', `Skipped ${file.name}: ${reason}`));
      callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
      return;
    }

    let errorAttempts = 0;
    let rateLimitWaits = 0;
    const maxErrorAttempts = 7;
    const maxRateLimitWaits = 40;
    let lastError = 'Extraction failed';

    try {
      while (
        !signal.aborted &&
        !fatalAuthStop &&
        errorAttempts < maxErrorAttempts &&
        rateLimitWaits < maxRateLimitWaits
      ) {
        const picked = pickAvailableKey();
        const activeKey = picked.key;

        if (!activeKey) {
          fatalAuthStop = true;
          lastError = 'All connected API keys failed authentication (401/403).';
          break;
        }

        if (picked.waitMs > 0) {
          await sleep(picked.waitMs + Math.random() * 250, signal);
          if (signal.aborted || fatalAuthStop) break;
        }

        const reqController = new AbortController();
        const onParentAbort = () => reqController.abort();
        signal.addEventListener('abort', onParentAbort, { once: true });
        const reqTimeout = window.setTimeout(() => reqController.abort(), 45000);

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
            signal: reqController.signal,
          });

          const rawText = await response.text().catch(() => '');
          let payload: {
            metadata?: Omit<
              ExtractedMetadataItem,
              'id' | 'originalFilename' | 'modelUsed' | 'attempts'
            >;
            modelUsed?: string;
            error?: string;
            rateLimited?: boolean;
            authError?: boolean;
            retryAfterMs?: number;
          } = {};

          try {
            payload = JSON.parse(rawText);
          } catch {
            // Handle non-JSON gateway errors (e.g. Cloudflare 502/504/524 HTML) gracefully
          }

          if (!response.ok || !payload.metadata) {
            totalRetries++;
            const errMsg = payload.error || rawText.slice(0, 120) || `HTTP ${response.status}`;
            lastError = errMsg;

            if (payload.authError || response.status === 401) {
              activeKey.status = 'exhausted';
              activeKey.lastError = errMsg;
              callbacks.onKeyStatusChange(activeKey.id, {
                status: 'exhausted',
                lastError: errMsg,
              });
              callbacks.onLog(
                makeLog(
                  'warn',
                  `Key "${activeKey.label}" failed auth (${response.status}) — switching route`
                )
              );
              errorAttempts++;
            } else if (payload.rateLimited || response.status === 429 || response.status === 402) {
              rateLimitWaits++;
              activeKey.consecutive429s = Math.min(4, activeKey.consecutive429s + 1);
              const computedCooldown =
                payload.retryAfterMs ||
                Math.min(60000, 10000 * Math.pow(1.8, activeKey.consecutive429s - 1));

              activeKey.status = 'cooldown';
              activeKey.cooldownUntil = Date.now() + computedCooldown;
              callbacks.onKeyStatusChange(activeKey.id, {
                status: 'cooldown',
                cooldownUntil: activeKey.cooldownUntil,
                lastError: `Rate limit (${Math.round(computedCooldown / 1000)}s cooldown)`,
              });

              const hasReadyBackup = pool.some(
                (k) =>
                  k.id !== activeKey.id &&
                  k.status !== 'exhausted' &&
                  (!k.cooldownUntil || k.cooldownUntil <= Date.now())
              );

              if (hasReadyBackup) {
                callbacks.onLog(
                  makeLog(
                    'warn',
                    `${activeKey.label} rate-limited on ${file.name} — rotating to backup key`
                  )
                );
              } else {
                callbacks.onLog(
                  makeLog(
                    'warn',
                    `Free tier rate limit reached — pausing ${Math.round(
                      computedCooldown / 1000
                    )}s before resuming ${file.name}`
                  )
                );
                await sleep(computedCooldown, signal);
              }
            } else {
              errorAttempts++;
              const backoff = Math.min(8000, 750 * errorAttempts + Math.random() * 450);
              callbacks.onLog(
                makeLog(
                  'warn',
                  `Retry #${errorAttempts} for ${file.name} (${errMsg.slice(0, 80)})`
                )
              );
              await sleep(backoff, signal);
            }

            callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
            continue;
          }

          activeKey.consecutive429s = 0;
          activeKey.requestsSucceeded += 1;
          callbacks.onKeyStatusChange(activeKey.id, {
            status: 'ready',
            cooldownUntil: 0,
            requestsSucceeded: activeKey.requestsSucceeded,
            lastError: undefined,
          });

          const totalTries = errorAttempts + rateLimitWaits + 1;
          const item: ExtractedMetadataItem = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            originalFilename: file.name,
            title: payload.metadata.title,
            description: payload.metadata.description,
            tags: payload.metadata.tags,
            contentType: payload.metadata.contentType,
            category: payload.metadata.category,
            modelUsed: payload.modelUsed || activeKey.modelId,
            attempts: totalTries,
          };

          results.push(item);
          pendingItems.push(item);
          completed++;
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
          callbacks.onLog(
            makeLog(
              'success',
              `[${completed}/${files.length}] ${file.name} via ${item.modelUsed}${
                totalTries > 1 ? ` (recovered after ${totalTries} tries)` : ''
              }`
            )
          );
          return;
        } catch (err: unknown) {
          if (signal.aborted) return;
          errorAttempts++;
          totalRetries++;
          const msg =
            err instanceof Error && err.name === 'AbortError'
              ? 'Request timeout (45s)'
              : err instanceof Error
                ? err.message
                : String(err);
          lastError = msg;
          const backoff = Math.min(6000, 800 * errorAttempts + Math.random() * 400);
          callbacks.onLog(
            makeLog('warn', `Retry #${errorAttempts} for ${file.name}: ${msg.slice(0, 70)}`)
          );
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
          await sleep(backoff, signal);
        } finally {
          window.clearTimeout(reqTimeout);
          signal.removeEventListener('abort', onParentAbort);
        }
      }

      if (!signal.aborted) {
        failedFiles.push({ file, reason: lastError });
        completed++;
        callbacks.onLog(
          makeLog('error', `Could not extract ${file.name}: ${lastError.slice(0, 100)}`)
        );
        callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
      }
    } finally {
      compressed = null;
    }
  };

  try {
    const workerCount = Math.min(concurrency, files.length);
    const workers = Array.from({ length: workerCount }, async (_unused, workerIdx) => {
      if (workerIdx > 0) {
        await sleep(workerIdx * 140, signal);
      }
      while (!signal.aborted && !fatalAuthStop) {
        const idx = nextFileIdx++;
        if (idx >= files.length) break;
        await processSingleFile(files[idx]);
      }
    });

    await Promise.all(workers);
  } finally {
    window.clearInterval(flushTimer);
    flushPendingItems();
  }

  const durationSeconds = (performance.now() - startTime) / 1000;
  if (!signal.aborted) {
    callbacks.onLog(
      makeLog(
        failedFiles.length > 0 ? 'warn' : 'info',
        `Completed ${results.length}/${files.length} images in ${durationSeconds.toFixed(1)}s (${totalRetries} retries${
          failedFiles.length > 0 ? `, ${failedFiles.length} failed` : ''
        }).`
      )
    );
  }

  return {
    results,
    failedFiles,
    retries: totalRetries,
    durationSeconds,
    fatalError: fatalAuthStop
      ? 'All connected API keys failed authentication. Partial results were kept.'
      : undefined,
  };
}
