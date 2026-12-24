import type { ConnectedKey } from '../data/models';
import type { TargetFormat } from '../lib/firebase';
import { makeSeoFilenameFromTitle, type ExtractedMetadataItem } from './csvExporter';
import { compressImageForAI, renderFallbackDescriptorJpeg } from './imageProcessor';
import { extractVideoStoryboardForAI } from './videoProcessor';
import {
  getMediaFileFromStorage,
  getR2ObjectRef,
  makeMediaStorageId,
  saveMediaFileToStorage,
} from './mediaStorage';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  message: string;
}

export type BatchInputFile =
  | File
  | {
      file?: File;
      storageId?: string;
      name: string;
      size?: number;
      mimeType?: string;
    };

export interface FailedBatchFile {
  file: File;
  storageId?: string;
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
  slowStrikes: number;
  inFlight: number;
  maxInFlight: number;
  lastCooldownSetAt: number;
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
  files: BatchInputFile[];
  keys: ConnectedKey[];
  useServerGeminiFallback: boolean;
  targetFormat: TargetFormat;
  mediaType?: 'image' | 'video';
  existingFilenames?: string[];
  signal: AbortSignal;
  callbacks: BatchCallbacks;
}): Promise<{
  results: ExtractedMetadataItem[];
  failedFiles: FailedBatchFile[];
  retries: number;
  durationSeconds: number;
  fatalError?: string;
}> {
  const {
    files,
    keys,
    useServerGeminiFallback,
    targetFormat,
    mediaType = 'image',
    existingFilenames = [],
    signal,
    callbacks,
  } = params;
  const startTime = performance.now();
  const isVideo = mediaType === 'video';
  const itemNoun = isVideo ? 'videos' : 'images';

  const getDefaultConcurrency = (providerId: string): number => {
    if (providerId === 'gemini') return 16;
    if (
      providerId === 'groq' ||
      providerId === 'openrouter' ||
      providerId === 'nvidia' ||
      providerId === 'fireworks' ||
      providerId === 'together' ||
      providerId === 'sambanova'
    ) {
      return 10;
    }
    return 8;
  };

  const pool: InternalKeyState[] = keys
    .filter((k) => k.enabled && k.apiKey.trim().length > 0)
    .map((k) => ({
      ...k,
      status: 'ready',
      cooldownUntil: 0,
      consecutive429s: 0,
      slowStrikes: 0,
      inFlight: 0,
      maxInFlight: getDefaultConcurrency(k.providerId),
      lastCooldownSetAt: 0,
    }));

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
      slowStrikes: 0,
      inFlight: 0,
      maxInFlight: 16,
      lastCooldownSetAt: 0,
    });
  }

  if (pool.length === 0) {
    throw new Error('No active AI API keys configured. Add a Gemini or free model API key first.');
  }

  const concurrency = Math.min(
    80,
    Math.max(1, pool.reduce((sum, k) => sum + k.maxInFlight, 0))
  );
  let lastExhaustedReason = '';
  let lastCooldownLogAt = 0;
  let lastOfflineLogAt = 0;
  callbacks.onLog(
    makeLog(
      'info',
      `Batch started: ${files.length} ${itemNoun} · ${pool.length} active route(s) · ${concurrency} worker${concurrency > 1 ? 's' : ''} (auto-retry enabled until all files finish)`
    )
  );

  let completed = 0;
  let totalRetries = 0;
  let fatalAuthStop = false;
  const indexedResults: Array<{ idx: number; item: ExtractedMetadataItem }> = [];
  const failedFiles: FailedBatchFile[] = [];
  const completedFileIndices = new Set<number>();
  const permanentDecodeFailedIndices = new Set<number>();
  const savedStorageIndices = new Set<number>();
  const errorAttemptsByIdx = new Array<number>(files.length).fill(0);
  const rateLimitWaitsByIdx = new Array<number>(files.length).fill(0);
  const lastErrorByIdx = new Array<string>(files.length).fill('Extraction failed');

  const usedGeneratedFilenames = new Set<string>(
    existingFilenames.map((name) => name.toLowerCase())
  );

  const allocateUniqueGeneratedFilename = (title: string, originalName: string): string => {
    const baseCandidate = makeSeoFilenameFromTitle(title, originalName);
    let candidate = baseCandidate;
    if (usedGeneratedFilenames.has(candidate.toLowerCase())) {
      const dotIdx = baseCandidate.lastIndexOf('.');
      const stem = dotIdx > 0 ? baseCandidate.slice(0, dotIdx) : baseCandidate;
      const ext = dotIdx > 0 ? baseCandidate.slice(dotIdx) : '';
      let counter = 2;
      while (usedGeneratedFilenames.has(`${stem} ${counter}${ext}`.toLowerCase())) {
        counter++;
      }
      candidate = `${stem} ${counter}${ext}`;
    }
    usedGeneratedFilenames.add(candidate.toLowerCase());
    return candidate;
  };

  type PreparedVisualPayload = {
    base64: string;
    mimeType: string;
    previewSource?: string;
    durationSec?: number;
    width?: number;
    height?: number;
  };

  const getEntryName = (entry: BatchInputFile): string =>
    entry instanceof File ? entry.name : entry.name;

  const getEntryStorageId = (entry: BatchInputFile, fileIdx: number): string => {
    if (!(entry instanceof File) && entry.storageId) return entry.storageId;
    return makeMediaStorageId(mediaType, fileIdx, getEntryName(entry));
  };

  const resolveEntryFile = async (entry: BatchInputFile, storageId: string): Promise<File> => {
    if (entry instanceof File) return entry;
    if (entry.file) return entry.file;
    const fromStorage = await getMediaFileFromStorage(storageId);
    if (fromStorage) return fromStorage;
    return new File([], entry.name, { type: entry.mimeType || 'application/octet-stream' });
  };

  const prepareMediaPayload = async (
    entry: BatchInputFile,
    storageId: string
  ): Promise<PreparedVisualPayload> => {
    const resolvedFile = await resolveEntryFile(entry, storageId);
    return isVideo
      ? extractVideoStoryboardForAI(resolvedFile)
      : compressImageForAI(resolvedFile);
  };

  // Aggressive look-ahead preview cache so API workers pull decoded previews straight from browser RAM
  const compressedCache = new Map<number, Promise<PreparedVisualPayload>>();
  const prefetchAhead = Math.min(48, Math.max(16, concurrency * 2));
  const ensurePrefetched = (idx: number) => {
    if (idx < 0 || idx >= files.length || signal.aborted || fatalAuthStop) return;
    if (!compressedCache.has(idx)) {
      const storageId = getEntryStorageId(files[idx], idx);
      const p = prepareMediaPayload(files[idx], storageId);
      p.catch(() => {});
      compressedCache.set(idx, p);
    }
  };

  let pendingItems: ExtractedMetadataItem[] = [];
  const flushPendingItems = () => {
    if (pendingItems.length > 0) {
      const batch = pendingItems;
      pendingItems = [];
      callbacks.onItemsBatch(batch);
    }
  };
  const flushTimer = window.setInterval(flushPendingItems, 80);

  const hasFasterReadyRoute = (excludeKeyId: string, thresholdMs = 4500): boolean => {
    const now = Date.now();
    return pool.some(
      (k) =>
        k.id !== excludeKeyId &&
        k.status !== 'exhausted' &&
        (!k.cooldownUntil || k.cooldownUntil <= now) &&
        (k.avgLatencyMs ?? 1600) < thresholdMs
    );
  };

  const getFastestReadyLatency = (excludeKeyId: string): number | null => {
    const now = Date.now();
    const ready = pool.filter(
      (k) =>
        k.id !== excludeKeyId &&
        k.status !== 'exhausted' &&
        (!k.cooldownUntil || k.cooldownUntil <= now)
    );
    if (ready.length === 0) return null;
    return Math.min(...ready.map((k) => k.avgLatencyMs ?? 1600));
  };

  const waitWhileOffline = async (): Promise<void> => {
    while (
      !signal.aborted &&
      !fatalAuthStop &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    ) {
      const now = Date.now();
      if (now - lastOfflineLogAt > 5000) {
        lastOfflineLogAt = now;
        callbacks.onLog(
          makeLog('warn', 'Network connection paused — waiting to come back online before retrying...')
        );
      }
      await sleep(2500, signal);
    }
  };

  const pickAvailableKey = (): { key: InternalKeyState | null; waitMs: number; busyWait?: boolean } => {
    const now = Date.now();
    const ready: InternalKeyState[] = [];
    let hasReadyAtCapacity = false;

    for (const candidate of pool) {
      if (candidate.status === 'exhausted') continue;
      if (candidate.cooldownUntil && candidate.cooldownUntil > now) continue;
      if (
        candidate.status === 'cooldown' &&
        (!candidate.cooldownUntil || candidate.cooldownUntil <= now)
      ) {
        candidate.status = 'ready';
        callbacks.onKeyStatusChange(candidate.id, { status: 'ready', cooldownUntil: 0 });
      }
      if (candidate.inFlight < candidate.maxInFlight) {
        ready.push(candidate);
      } else {
        hasReadyAtCapacity = true;
      }
    }

    if (ready.length > 0) {
      // Smart latency-aware selection: prefer fastest measured models while balancing in-flight load
      ready.sort((a, b) => {
        const scoreA = (a.avgLatencyMs ?? 1600) * (1 + 0.35 * a.inFlight);
        const scoreB = (b.avgLatencyMs ?? 1600) * (1 + 0.35 * b.inFlight);
        return scoreA - scoreB;
      });
      return { key: ready[0], waitMs: 0 };
    }

    if (hasReadyAtCapacity) {
      return { key: null, waitMs: 60, busyWait: true };
    }

    const cooling = pool
      .filter((k) => k.status !== 'exhausted')
      .sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0));

    if (cooling.length === 0) {
      return { key: null, waitMs: 0 };
    }

    const soonest = cooling[0];
    const waitMs = Math.max(250, Math.min(65000, (soonest.cooldownUntil || now) - now));
    return { key: soonest, waitMs };
  };

  let pendingQueue: number[] = Array.from({ length: files.length }, (_, idx) => idx);
  let retryQueue: number[] = [];
  let retryPass = 0;

  const processSingleFile = async (
    entry: BatchInputFile,
    fileIdx: number,
    nextPrefetchIdx: number | undefined
  ): Promise<void> => {
    if (completedFileIndices.has(fileIdx) || permanentDecodeFailedIndices.has(fileIdx)) {
      return;
    }

    if (nextPrefetchIdx !== undefined) {
      ensurePrefetched(nextPrefetchIdx);
    }

    const entryName = getEntryName(entry);
    const mediaStorageId = getEntryStorageId(entry, fileIdx);
    const localFile = entry instanceof File ? entry : entry.file;

    const storageWritePromise =
      savedStorageIndices.has(fileIdx) || getR2ObjectRef(mediaStorageId) || !localFile
        ? Promise.resolve()
        : saveMediaFileToStorage(mediaStorageId, mediaType, localFile)
            .then(() => {
              savedStorageIndices.add(fileIdx);
            })
            .catch(() => undefined);

    let compressed: PreparedVisualPayload | null = null;
    try {
      const pendingCompression =
        compressedCache.get(fileIdx) ?? prepareMediaPayload(entry, mediaStorageId);
      compressedCache.delete(fileIdx);
      compressed = await pendingCompression;
    } catch {
      compressedCache.delete(fileIdx);
      await sleep(300, signal);
      if (signal.aborted) return;
      try {
        compressed = await prepareMediaPayload(entry, mediaStorageId);
      } catch {
        const fallbackSource =
          localFile ??
          new File([], entryName, {
            type: !(entry instanceof File) ? entry.mimeType || 'application/octet-stream' : 'application/octet-stream',
          });
        const fallbackB64 = renderFallbackDescriptorJpeg(
          fallbackSource,
          isVideo ? 'STOCK VIDEO' : 'STOCK ASSET'
        );
        if (fallbackB64) {
          compressed = { base64: fallbackB64, mimeType: 'image/jpeg' };
        } else {
          permanentDecodeFailedIndices.add(fileIdx);
          lastErrorByIdx[fileIdx] = `Failed to prepare ${entryName}`;
          failedFiles.push({ file: fallbackSource, storageId: mediaStorageId, reason: lastErrorByIdx[fileIdx] });
          completed++;
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
          return;
        }
      }
    }

    let passLocalErrors = 0;
    let slowSwitches = 0;
    const maxQuickRetriesPerPass = 2;
    const maxSlowSwitchesPerPass = 4;

    try {
      while (!signal.aborted && !fatalAuthStop) {
        await waitWhileOffline();
        if (signal.aborted || fatalAuthStop) break;

        const picked = pickAvailableKey();
        if (picked.busyWait) {
          await sleep(picked.waitMs, signal);
          continue;
        }
        const activeKey = picked.key;

        if (!activeKey) {
          fatalAuthStop = true;
          lastErrorByIdx[fileIdx] =
            lastExhaustedReason ||
            'All connected API keys failed authentication or ran out of quota/credits.';
          break;
        }

        if (picked.waitMs > 0) {
          await sleep(picked.waitMs + Math.random() * 250, signal);
          if (signal.aborted || fatalAuthStop) break;
          continue;
        }

        const reqController = new AbortController();
        const onParentAbort = () => reqController.abort();
        signal.addEventListener('abort', onParentAbort, { once: true });

        // If a faster model is ready, cut off stalled requests after ~12-18s and switch to the faster model
        const fastestOther = getFastestReadyLatency(activeKey.id);
        const canPreemptSlow =
          fastestOther !== null && fastestOther < 4500 && slowSwitches < maxSlowSwitchesPerPass;
        const timeoutMs = canPreemptSlow ? Math.max(12000, Math.min(18000, fastestOther * 5)) : 35000;

        let timedOutAsSlow = false;
        const reqTimeout = window.setTimeout(() => {
          timedOutAsSlow = canPreemptSlow;
          reqController.abort();
        }, timeoutMs);

        activeKey.inFlight += 1;
        const reqStartMs = performance.now();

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
              filename: entryName,
              targetFormat,
              mediaType,
              ...(isVideo && compressed.durationSec
                ? { videoDurationSec: compressed.durationSec }
                : {}),
              ...(isVideo && compressed.width && compressed.height
                ? { videoDimensions: `${compressed.width}x${compressed.height}` }
                : {}),
            }),
            signal: reqController.signal,
          });

          const elapsedMs = Math.round(performance.now() - reqStartMs);
          const rawText = await response.text().catch(() => '');
          let payload: {
            metadata?: Omit<
              ExtractedMetadataItem,
              'id' | 'originalFilename' | 'modelUsed' | 'attempts'
            >;
            modelUsed?: string;
            error?: string;
            rateLimited?: boolean;
            quotaExhausted?: boolean;
            authError?: boolean;
            retryAfterMs?: number;
          } = {};

          try {
            payload = JSON.parse(rawText);
          } catch {
            // Non-JSON gateway errors (e.g. 502/504/524) handled below
          }

          if (!response.ok || !payload.metadata) {
            totalRetries++;
            const errMsg = payload.error || rawText.slice(0, 180) || `HTTP ${response.status}`;
            lastErrorByIdx[fileIdx] = errMsg;

            if (payload.authError || response.status === 401) {
              activeKey.status = 'exhausted';
              activeKey.lastError = errMsg;
              lastExhaustedReason = `${activeKey.label}: ${errMsg}`;
              callbacks.onKeyStatusChange(activeKey.id, {
                status: 'exhausted',
                lastError: errMsg,
              });
              callbacks.onLog(
                makeLog(
                  'warn',
                  `Key "${activeKey.label}" failed auth (${response.status}): ${errMsg.slice(0, 120)}`
                )
              );
              callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
              continue;
            } else if (payload.quotaExhausted || response.status === 402) {
              activeKey.status = 'exhausted';
              activeKey.lastError = errMsg;
              lastExhaustedReason = `${activeKey.label}: ${errMsg}`;
              callbacks.onKeyStatusChange(activeKey.id, {
                status: 'exhausted',
                lastError: errMsg,
              });
              callbacks.onLog(
                makeLog(
                  'error',
                  `${activeKey.label} has no quota/credits: ${errMsg.slice(0, 140)}`
                )
              );
              callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
              continue;
            } else if (payload.rateLimited || response.status === 429) {
              rateLimitWaitsByIdx[fileIdx] += 1;
              const now = Date.now();
              // Avoid triple-escalating consecutive429s when multiple in-flight requests from the same burst fail together
              if (now - activeKey.lastCooldownSetAt > 2500) {
                activeKey.consecutive429s = Math.min(4, activeKey.consecutive429s + 1);
                activeKey.lastCooldownSetAt = now;
              }
              // Smoothly scale down concurrency on rate limit without permanently crippling throughput
              activeKey.maxInFlight =
                activeKey.consecutive429s >= 3
                  ? 1
                  : Math.max(2, Math.floor(activeKey.maxInFlight * 0.6));
              const computedCooldown =
                payload.retryAfterMs ||
                Math.min(60000, 6000 * Math.pow(1.75, Math.max(0, activeKey.consecutive429s - 1)));

              activeKey.status = 'cooldown';
              activeKey.cooldownUntil = Math.max(activeKey.cooldownUntil || 0, now + computedCooldown);
              callbacks.onKeyStatusChange(activeKey.id, {
                status: 'cooldown',
                cooldownUntil: activeKey.cooldownUntil,
                lastError: errMsg,
              });

              if (hasFasterReadyRoute(activeKey.id, 60000)) {
                callbacks.onLog(
                  makeLog(
                    'warn',
                    `${activeKey.label} rate-limited on ${entryName} — switching to faster available model`
                  )
                );
              } else if (now - lastCooldownLogAt > 2000) {
                lastCooldownLogAt = now;
                callbacks.onLog(
                  makeLog(
                    'warn',
                    `${activeKey.label} rate-limited (${errMsg.slice(0, 90)}) — pausing ${Math.round(
                      computedCooldown / 1000
                    )}s before auto-retry`
                  )
                );
              }

              callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
              continue;
            } else {
              errorAttemptsByIdx[fileIdx] += 1;
              passLocalErrors += 1;
              // Penalize latency if error took a long time so faster routes take priority
              activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, elapsedMs + 4000);
              const attemptCount = errorAttemptsByIdx[fileIdx];
              const backoff = Math.min(8000, 650 * passLocalErrors + Math.random() * 350);
              callbacks.onLog(
                makeLog(
                  'warn',
                  `Auto-retry #${attemptCount} for ${entryName} (${errMsg.slice(0, 100)})`
                )
              );
              callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);

              if (passLocalErrors > maxQuickRetriesPerPass) {
                retryQueue.push(fileIdx);
                return;
              }

              await sleep(backoff, signal);
              continue;
            }
          }

          // Success: update EMA latency & demote persistently slow models if faster ones exist
          activeKey.consecutive429s = 0;
          activeKey.requestsSucceeded += 1;
          const targetMax = getDefaultConcurrency(activeKey.providerId);
          if (activeKey.requestsSucceeded % 10 === 0 && activeKey.maxInFlight < targetMax) {
            activeKey.maxInFlight += 1;
          }
          activeKey.avgLatencyMs =
            activeKey.avgLatencyMs === undefined
              ? elapsedMs
              : Math.round(activeKey.avgLatencyMs * 0.65 + elapsedMs * 0.35);

          const fastestPeer = getFastestReadyLatency(activeKey.id);
          if (fastestPeer !== null && fastestPeer < 3500 && elapsedMs > 8500) {
            activeKey.slowStrikes += 1;
            if (activeKey.slowStrikes >= 2) {
              activeKey.status = 'cooldown';
              activeKey.cooldownUntil = Date.now() + 45000;
              callbacks.onKeyStatusChange(activeKey.id, {
                status: 'cooldown',
                cooldownUntil: activeKey.cooldownUntil,
                avgLatencyMs: activeKey.avgLatencyMs,
                requestsSucceeded: activeKey.requestsSucceeded,
                lastError: 'Slow model — shifted to faster route',
              });
              callbacks.onLog(
                makeLog(
                  'warn',
                  `${activeKey.label} is slow (${(elapsedMs / 1000).toFixed(
                    1
                  )}s) — shifting traffic to faster models`
                )
              );
            } else {
              callbacks.onKeyStatusChange(activeKey.id, {
                status: 'ready',
                cooldownUntil: 0,
                avgLatencyMs: activeKey.avgLatencyMs,
                requestsSucceeded: activeKey.requestsSucceeded,
                lastError: undefined,
              });
            }
          } else {
            activeKey.slowStrikes = 0;
            callbacks.onKeyStatusChange(activeKey.id, {
              status: 'ready',
              cooldownUntil: 0,
              avgLatencyMs: activeKey.avgLatencyMs,
              requestsSucceeded: activeKey.requestsSucceeded,
              lastError: undefined,
            });
          }

          // Keep R2 upload running in parallel without blocking AI extraction speed
          void storageWritePromise;
          if (completedFileIndices.has(fileIdx)) {
            return;
          }
          const totalTries =
            errorAttemptsByIdx[fileIdx] + rateLimitWaitsByIdx[fileIdx] + slowSwitches + 1;
          const generatedFilename = allocateUniqueGeneratedFilename(
            payload.metadata.title,
            entryName
          );
          const item: ExtractedMetadataItem = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            originalFilename: entryName,
            customFilename: generatedFilename,
            mediaStorageId,
            title: payload.metadata.title,
            description: payload.metadata.description,
            tags: payload.metadata.tags,
            contentType: payload.metadata.contentType,
            category: payload.metadata.category,
            category2: payload.metadata.category2,
            modelUsed: payload.modelUsed || activeKey.modelId,
            attempts: totalTries,
          };

          completedFileIndices.add(fileIdx);
          indexedResults.push({ idx: fileIdx, item });
          pendingItems.push(item);
          completed++;
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
          const previewNote =
            compressed.previewSource && compressed.previewSource !== 'native'
              ? ` · ${compressed.previewSource} preview`
              : '';
          callbacks.onLog(
            makeLog(
              'success',
              `[${completed}/${files.length}] ${entryName}${previewNote} via ${item.modelUsed} (${(
                elapsedMs / 1000
              ).toFixed(1)}s)${totalTries > 1 ? ` · recovered` : ''}`
            )
          );
          return;
        } catch (err: unknown) {
          if (signal.aborted) return;
          totalRetries++;

          if (timedOutAsSlow) {
            slowSwitches++;
            activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, timeoutMs + 5000);
            activeKey.status = 'cooldown';
            activeKey.cooldownUntil = Date.now() + 60000;
            callbacks.onKeyStatusChange(activeKey.id, {
              status: 'cooldown',
              cooldownUntil: activeKey.cooldownUntil,
              avgLatencyMs: activeKey.avgLatencyMs,
              lastError: 'Slow response — moved to faster model',
            });
            callbacks.onLog(
              makeLog(
                'warn',
                `${activeKey.label} took >${(timeoutMs / 1000).toFixed(
                  0
                )}s on ${entryName} — moving to faster model`
              )
            );
            callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
            continue;
          }

          errorAttemptsByIdx[fileIdx] += 1;
          passLocalErrors += 1;
          const msg =
            err instanceof Error && err.name === 'AbortError'
              ? 'Request timeout (35s)'
              : err instanceof Error
                ? err.message
                : String(err);
          lastErrorByIdx[fileIdx] = msg;
          activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, 12000);

          const isNetworkFailure =
            (typeof navigator !== 'undefined' && navigator.onLine === false) ||
            /failed to fetch|networkerror|load failed|err_network|network request failed/i.test(msg);
          const backoff = isNetworkFailure
            ? Math.min(10000, 2500 + passLocalErrors * 1500)
            : Math.min(8000, 750 * passLocalErrors + Math.random() * 400);

          callbacks.onLog(
            makeLog(
              'warn',
              `Auto-retry #${errorAttemptsByIdx[fileIdx]} for ${entryName}: ${msg.slice(0, 70)}`
            )
          );
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);

          if (passLocalErrors > maxQuickRetriesPerPass) {
            retryQueue.push(fileIdx);
            return;
          }

          await sleep(backoff, signal);
        } finally {
          activeKey.inFlight = Math.max(0, activeKey.inFlight - 1);
          window.clearTimeout(reqTimeout);
          signal.removeEventListener('abort', onParentAbort);
        }
      }
    } finally {
      compressed = null;
    }
  };

  try {
    while (!signal.aborted && !fatalAuthStop && pendingQueue.length > 0) {
      const currentPassQueue = pendingQueue;
      pendingQueue = [];
      retryQueue = [];

      for (let i = 0; i < Math.min(prefetchAhead, currentPassQueue.length); i++) {
        ensurePrefetched(currentPassQueue[i]);
      }

      let queueCursor = 0;
      const workerCount = Math.min(concurrency, currentPassQueue.length);
      const workers = Array.from({ length: workerCount }, async (_unused, workerIdx) => {
        if (workerIdx > 0) {
          await sleep(workerIdx * 2, signal);
        }
        while (!signal.aborted && !fatalAuthStop) {
          const cursor = queueCursor++;
          if (cursor >= currentPassQueue.length) break;
          const fileIdx = currentPassQueue[cursor];
          const lookAheadIdx = currentPassQueue[cursor + prefetchAhead];
          await processSingleFile(files[fileIdx], fileIdx, lookAheadIdx);
        }
      });

      await Promise.all(workers);

      if (signal.aborted || fatalAuthStop) {
        break;
      }

      if (retryQueue.length > 0) {
        retryPass += 1;
        pendingQueue = retryQueue;
        retryQueue = [];
        const passPauseMs = Math.min(12000, 1200 * retryPass);
        callbacks.onLog(
          makeLog(
            'warn',
            `Auto-retry pass #${retryPass}: ${pendingQueue.length} remaining ${itemNoun} queued until all files complete (resuming in ${(
              passPauseMs / 1000
            ).toFixed(1)}s)...`
          )
        );
        await waitWhileOffline();
        await sleep(passPauseMs, signal);
      }
    }
  } finally {
    compressedCache.clear();
    window.clearInterval(flushTimer);
    flushPendingItems();
  }

  if (fatalAuthStop && !signal.aborted) {
    for (let idx = 0; idx < files.length; idx++) {
      if (!completedFileIndices.has(idx) && !permanentDecodeFailedIndices.has(idx)) {
        const entry = files[idx];
        const fallbackFile =
          entry instanceof File
            ? entry
            : entry.file ?? new File([], entry.name, { type: entry.mimeType || 'application/octet-stream' });
        failedFiles.push({
          file: fallbackFile,
          storageId: !(entry instanceof File) ? entry.storageId : undefined,
          reason:
            lastErrorByIdx[idx] ||
            lastExhaustedReason ||
            'All connected API keys failed authentication or ran out of quota/credits.',
        });
      }
    }
  }

  const results = indexedResults
    .sort((a, b) => a.idx - b.idx)
    .map((entry) => entry.item);

  const durationSeconds = (performance.now() - startTime) / 1000;
  if (!signal.aborted) {
    callbacks.onLog(
      makeLog(
        failedFiles.length > 0 ? 'warn' : 'info',
        `Completed ${results.length}/${files.length} ${itemNoun} in ${durationSeconds.toFixed(
          1
        )}s (${totalRetries} retries${failedFiles.length > 0 ? `, ${failedFiles.length} stopped` : ''}).`
      )
    );
  }

  return {
    results,
    failedFiles,
    retries: totalRetries,
    durationSeconds,
    fatalError: fatalAuthStop
      ? lastExhaustedReason ||
        'All connected API keys failed authentication or ran out of quota/credits.'
      : undefined,
  };
}
