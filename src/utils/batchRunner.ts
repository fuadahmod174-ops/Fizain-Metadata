import type { ConnectedKey } from '../data/models';
import type { TargetFormat } from '../lib/firebase';
import { makeSeoFilenameFromTitle, type ExtractedMetadataItem } from './csvExporter';
import { compressImageForAI, renderFallbackDescriptorJpeg } from './imageProcessor';
import { extractVideoStoryboardForAI } from './videoProcessor';
import {
  getMediaFileFromStorage,
  makeMediaStorageId,
  registerSessionFilePointer,
  setBackgroundUploadsPaused,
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
    if (providerId === 'gemini') return 32;
    if (
      providerId === 'groq' ||
      providerId === 'openrouter' ||
      providerId === 'nvidia' ||
      providerId === 'fireworks' ||
      providerId === 'together' ||
      providerId === 'sambanova'
    ) {
      return 20;
    }
    return 14;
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
      maxInFlight: 32,
      lastCooldownSetAt: 0,
    });
  }

  if (pool.length === 0) {
    throw new Error('No active AI API keys configured. Add a Gemini or free model API key first.');
  }

  const concurrency = Math.min(
    160,
    Math.max(1, pool.reduce((sum, k) => sum + k.maxInFlight, 0))
  );
  const hasGeminiRoute = pool.some((k) => k.providerId === 'gemini');
  const getTargetBatchSize = (queueLen: number): number => {
    if (hasGeminiRoute) {
      if (queueLen >= 40) return 20;
      if (queueLen >= 10) return 10;
      return Math.min(5, queueLen);
    }
    if (queueLen >= 24) return 12;
    if (queueLen >= 6) return 6;
    return Math.min(3, queueLen);
  };
  const noBatchKeyIds = new Set<string>(
    pool.filter((k) => String(k.providerId) === 'custom').map((k) => k.id)
  );
  const canUseBatchForAnyReadyKey = (): boolean => {
    const now = Date.now();
    return pool.some(
      (k) =>
        !noBatchKeyIds.has(k.id) &&
        k.status !== 'exhausted' &&
        (!k.cooldownUntil || k.cooldownUntil <= now)
    );
  };

  let lastExhaustedReason = '';
  let lastCooldownLogAt = 0;
  let lastOfflineLogAt = 0;
  const initialBatchSize = !isVideo && canUseBatchForAnyReadyKey() ? getTargetBatchSize(files.length) : 1;
  const batchModeLabel =
    initialBatchSize > 1 ? ` · parallel super-batches of ${initialBatchSize}` : '';
  callbacks.onLog(
    makeLog(
      'info',
      `Batch started: ${files.length} ${itemNoun} · ${pool.length} active route(s) · ${concurrency} workers${batchModeLabel}`
    )
  );

  let completed = 0;
  let totalRetries = 0;
  let fatalAuthStop = false;
  const indexedResults: Array<{ idx: number; item: ExtractedMetadataItem }> = [];
  const failedFiles: FailedBatchFile[] = [];
  const completedFileIndices = new Set<number>();
  const permanentDecodeFailedIndices = new Set<number>();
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
    hasTransparency?: boolean;
  };

  type PreparedGroupItem = {
    fileIdx: number;
    entry: BatchInputFile;
    entryName: string;
    mediaStorageId: string;
    compressed: PreparedVisualPayload;
  };

  type ExtractedMetaFields = Omit<
    ExtractedMetadataItem,
    'id' | 'originalFilename' | 'modelUsed' | 'attempts'
  >;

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
  const prefetchAhead = Math.min(200, Math.max(40, concurrency * 4));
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
  const flushTimer = window.setInterval(flushPendingItems, 120);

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
      return { key: null, waitMs: 50, busyWait: true };
    }

    const cooling = pool
      .filter((k) => k.status !== 'exhausted')
      .sort((a, b) => (a.cooldownUntil || 0) - (b.cooldownUntil || 0));

    if (cooling.length === 0) {
      return { key: null, waitMs: 0 };
    }

    const soonest = cooling[0];
    // Cap wait window to 8s so workers wake up quickly and retry instead of appearing frozen for 60s
    const waitMs = Math.max(250, Math.min(8000, (soonest.cooldownUntil || now) - now));
    return { key: soonest, waitMs };
  };

  const recordCompletedItem = (
    pItem: PreparedGroupItem,
    metadata: ExtractedMetaFields,
    modelUsed: string,
    elapsedMs: number,
    slowSwitches: number,
    suppressLog = false
  ): void => {
    if (completedFileIndices.has(pItem.fileIdx)) return;
    const totalTries =
      errorAttemptsByIdx[pItem.fileIdx] +
      rateLimitWaitsByIdx[pItem.fileIdx] +
      slowSwitches +
      1;
    const generatedFilename = allocateUniqueGeneratedFilename(
      metadata.title,
      pItem.entryName
    );
    const item: ExtractedMetadataItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      originalFilename: pItem.entryName,
      customFilename: generatedFilename,
      mediaStorageId: pItem.mediaStorageId,
      title: metadata.title,
      description: metadata.description,
      tags: metadata.tags,
      contentType: metadata.contentType,
      category: metadata.category,
      category2: metadata.category2,
      modelUsed,
      attempts: totalTries,
      ...(typeof pItem.compressed.hasTransparency === 'boolean'
        ? { hasTransparency: pItem.compressed.hasTransparency }
        : {}),
    };

    completedFileIndices.add(pItem.fileIdx);
    indexedResults.push({ idx: pItem.fileIdx, item });
    pendingItems.push(item);
    completed++;
    if (!suppressLog) {
      callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
      const previewNote =
        pItem.compressed.previewSource && pItem.compressed.previewSource !== 'native'
          ? ` · ${pItem.compressed.previewSource} preview`
          : '';
      callbacks.onLog(
        makeLog(
          'success',
          `[${completed}/${files.length}] ${pItem.entryName}${previewNote} via ${item.modelUsed} (${(
            elapsedMs / 1000
          ).toFixed(1)}s)${totalTries > 1 ? ` · recovered` : ''}`
        )
      );
    }
  };

  const handleKeySuccess = (
    activeKey: InternalKeyState,
    elapsedMs: number,
    countIncrement: number
  ): void => {
    activeKey.consecutive429s = 0;
    activeKey.requestsSucceeded += countIncrement;
    const targetMax = getDefaultConcurrency(activeKey.providerId);
    if (activeKey.maxInFlight < targetMax) {
      activeKey.maxInFlight = Math.min(targetMax, activeKey.maxInFlight + 2);
    }
    const perItemLatency = Math.round(elapsedMs / Math.max(1, countIncrement));
    activeKey.avgLatencyMs =
      activeKey.avgLatencyMs === undefined
        ? perItemLatency
        : Math.round(activeKey.avgLatencyMs * 0.65 + perItemLatency * 0.35);

    const fastestPeer = getFastestReadyLatency(activeKey.id);
    if (fastestPeer !== null && fastestPeer < 3500 && perItemLatency > 7000) {
      activeKey.slowStrikes += 1;
      if (activeKey.slowStrikes >= 2) {
        activeKey.status = 'cooldown';
        activeKey.cooldownUntil = Date.now() + 12000;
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
            `${activeKey.label} is slow (${(perItemLatency / 1000).toFixed(
              1
            )}s/img) — shifting traffic to faster models`
          )
        );
        return;
      }
    } else {
      activeKey.slowStrikes = 0;
    }
    callbacks.onKeyStatusChange(activeKey.id, {
      status: 'ready',
      cooldownUntil: 0,
      avgLatencyMs: activeKey.avgLatencyMs,
      requestsSucceeded: activeKey.requestsSucceeded,
      lastError: undefined,
    });
  };

  type KeyErrorAction = 'continue' | 'backoff_or_requeue';
  const handleKeyHttpError = (
    activeKey: InternalKeyState,
    status: number,
    payload: {
      error?: string;
      rateLimited?: boolean;
      quotaExhausted?: boolean;
      authError?: boolean;
      retryAfterMs?: number;
    },
    rawText: string,
    elapsedMs: number,
    targetItems: PreparedGroupItem[],
    label: string
  ): { action: KeyErrorAction; errMsg: string } => {
    totalRetries++;
    const errMsg = payload.error || rawText.slice(0, 180) || `HTTP ${status}`;
    for (const it of targetItems) {
      lastErrorByIdx[it.fileIdx] = errMsg;
    }

    if (payload.authError || status === 401) {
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
          `Key "${activeKey.label}" failed auth (${status}): ${errMsg.slice(0, 120)}`
        )
      );
      callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
      return { action: 'continue', errMsg };
    }

    if (payload.quotaExhausted || status === 402) {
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
      return { action: 'continue', errMsg };
    }

    if (payload.rateLimited || status === 429) {
      for (const it of targetItems) {
        rateLimitWaitsByIdx[it.fileIdx] += 1;
      }
      const now = Date.now();
      // Avoid triple-escalating consecutive429s when multiple in-flight requests from the same burst fail together
      if (now - activeKey.lastCooldownSetAt > 2500) {
        activeKey.consecutive429s = Math.min(4, activeKey.consecutive429s + 1);
        activeKey.lastCooldownSetAt = now;
      }
      // Smoothly scale down concurrency on rate limit without permanently crippling throughput
      activeKey.maxInFlight =
        activeKey.consecutive429s >= 3
          ? Math.min(2, Math.max(1, getDefaultConcurrency(activeKey.providerId)))
          : Math.max(2, Math.floor(activeKey.maxInFlight * 0.6));
      const computedCooldown = payload.retryAfterMs
        ? Math.min(15000, Math.max(2500, payload.retryAfterMs))
        : Math.min(12000, 3000 * Math.pow(1.5, Math.max(0, activeKey.consecutive429s - 1)));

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
            `${activeKey.label} rate-limited on ${label} — switching to faster available model`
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
      return { action: 'continue', errMsg };
    }

    for (const it of targetItems) {
      errorAttemptsByIdx[it.fileIdx] += 1;
    }
    // Penalize latency if error took a long time so faster routes take priority
    activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, elapsedMs + 4000);
    return { action: 'backoff_or_requeue', errMsg };
  };

  const TINY_FALLBACK_JPEG_B64 =
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

  const makeFallbackDescriptorPayload = (
    entry: BatchInputFile,
    entryName: string
  ): PreparedVisualPayload => {
    const localFile = entry instanceof File ? entry : entry.file;
    const fallbackSource =
      localFile ??
      new File([], entryName, {
        type:
          !(entry instanceof File)
            ? entry.mimeType || 'application/octet-stream'
            : 'application/octet-stream',
      });
    const fallbackB64 =
      renderFallbackDescriptorJpeg(fallbackSource, isVideo ? 'STOCK VIDEO' : 'STOCK ASSET') ||
      TINY_FALLBACK_JPEG_B64;
    return { base64: fallbackB64, mimeType: 'image/jpeg', previewSource: 'descriptor', hasTransparency: false };
  };

  const prepareGroupItem = async (fileIdx: number): Promise<PreparedGroupItem | null> => {
    if (completedFileIndices.has(fileIdx) || permanentDecodeFailedIndices.has(fileIdx)) {
      return null;
    }
    const entry = files[fileIdx];
    const entryName = getEntryName(entry);
    const mediaStorageId = getEntryStorageId(entry, fileIdx);
    const localFile = entry instanceof File ? entry : entry.file;

    // Register local File handle synchronously (0 network bytes) — background R2 uploads resume after AI batch finishes
    if (localFile) {
      registerSessionFilePointer(mediaStorageId, mediaType, localFile);
    }

    let compressed: PreparedVisualPayload | null = null;
    try {
      const pendingCompression =
        compressedCache.get(fileIdx) ?? prepareMediaPayload(entry, mediaStorageId);
      compressedCache.delete(fileIdx);
      compressed = await Promise.race([
        pendingCompression,
        new Promise<never>((_, reject) =>
          window.setTimeout(() => reject(new Error('Decode timeout')), 12000)
        ),
      ]);
    } catch {
      compressedCache.delete(fileIdx);
      await sleep(250, signal);
      if (signal.aborted) return null;
      try {
        compressed = await Promise.race([
          prepareMediaPayload(entry, mediaStorageId),
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error('Decode retry timeout')), 8000)
          ),
        ]);
      } catch {
        // Never skip a file due to decode failure — always fall back to a valid descriptor JPEG
        compressed = makeFallbackDescriptorPayload(entry, entryName);
      }
    }

    if (!compressed?.base64) {
      compressed = makeFallbackDescriptorPayload(entry, entryName);
    }

    return { fileIdx, entry, entryName, mediaStorageId, compressed };
  };

  let pendingQueue: number[] = Array.from({ length: files.length }, (_, idx) => idx);
  let retryQueue: number[] = [];
  let retryPass = 0;

  const processSinglePrepared = async (pItem: PreparedGroupItem): Promise<void> => {
    if (completedFileIndices.has(pItem.fileIdx) || permanentDecodeFailedIndices.has(pItem.fileIdx)) {
      return;
    }

    let passLocalErrors = 0;
    let slowSwitches = 0;
    const maxQuickRetriesPerPass = 2;
    const maxSlowSwitchesPerPass = 4;

    while (!signal.aborted && !fatalAuthStop && !completedFileIndices.has(pItem.fileIdx)) {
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
        lastErrorByIdx[pItem.fileIdx] =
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

      const fastestOther = getFastestReadyLatency(activeKey.id);
      const canPreemptSlow =
        fastestOther !== null && fastestOther < 4500 && slowSwitches < maxSlowSwitchesPerPass;
      const timeoutMs = canPreemptSlow
        ? Math.max(7000, Math.min(10000, fastestOther * 4))
        : 22000;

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
            imageBase64: pItem.compressed.base64,
            mimeType: pItem.compressed.mimeType,
            filename: pItem.entryName,
            targetFormat,
            mediaType,
            ...(isVideo && pItem.compressed.durationSec
              ? { videoDurationSec: pItem.compressed.durationSec }
              : {}),
            ...(isVideo && pItem.compressed.width && pItem.compressed.height
              ? { videoDimensions: `${pItem.compressed.width}x${pItem.compressed.height}` }
              : {}),
          }),
          signal: reqController.signal,
        });

        const elapsedMs = Math.round(performance.now() - reqStartMs);
        const rawText = await response.text().catch(() => '');
        let payload: {
          metadata?: ExtractedMetaFields;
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
          // Non-JSON gateway errors handled below
        }

        if (!response.ok || !payload.metadata) {
          const outcome = handleKeyHttpError(
            activeKey,
            response.status,
            payload,
            rawText,
            elapsedMs,
            [pItem],
            pItem.entryName
          );
          if (outcome.action === 'continue') continue;

          passLocalErrors += 1;
          const attemptCount = errorAttemptsByIdx[pItem.fileIdx];
          if (attemptCount >= 2 && pItem.compressed.previewSource !== 'descriptor') {
            // Swap corrupted or safety-blocked preview to a filename descriptor card so the file is never skipped
            pItem.compressed = makeFallbackDescriptorPayload(pItem.entry, pItem.entryName);
          }
          const backoff = Math.min(6000, 500 * passLocalErrors + Math.random() * 250);
          callbacks.onLog(
            makeLog(
              'warn',
              `Auto-retry #${attemptCount} for ${pItem.entryName} (${outcome.errMsg.slice(0, 100)})`
            )
          );
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);

          if (passLocalErrors > maxQuickRetriesPerPass) {
            retryQueue.push(pItem.fileIdx);
            return;
          }

          await sleep(backoff, signal);
          continue;
        }

        handleKeySuccess(activeKey, elapsedMs, 1);
        recordCompletedItem(
          pItem,
          payload.metadata,
          payload.modelUsed || activeKey.modelId,
          elapsedMs,
          slowSwitches
        );
        return;
      } catch (err: unknown) {
        if (signal.aborted) return;
        totalRetries++;

        if (timedOutAsSlow) {
          slowSwitches++;
          activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, timeoutMs + 5000);
          if (hasFasterReadyRoute(activeKey.id, 12000)) {
            activeKey.status = 'cooldown';
            activeKey.cooldownUntil = Date.now() + 12000;
          }
          callbacks.onKeyStatusChange(activeKey.id, {
            status: activeKey.status,
            cooldownUntil: activeKey.cooldownUntil,
            avgLatencyMs: activeKey.avgLatencyMs,
            lastError: 'Slow response — moved to faster model',
          });
          callbacks.onLog(
            makeLog(
              'warn',
              `${activeKey.label} took >${(timeoutMs / 1000).toFixed(
                0
              )}s on ${pItem.entryName} — moving to faster model`
            )
          );
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
          continue;
        }

        errorAttemptsByIdx[pItem.fileIdx] += 1;
        passLocalErrors += 1;
        const msg =
          err instanceof Error && err.name === 'AbortError'
            ? `Request timeout (${Math.round(timeoutMs / 1000)}s)`
            : err instanceof Error
              ? err.message
              : String(err);
        lastErrorByIdx[pItem.fileIdx] = msg;
        activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, 12000);

        const isNetworkFailure =
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          /failed to fetch|networkerror|load failed|err_network|network request failed/i.test(msg);
        const backoff = isNetworkFailure
          ? Math.min(8000, 2000 + passLocalErrors * 1200)
          : Math.min(6000, 600 * passLocalErrors + Math.random() * 300);

        callbacks.onLog(
          makeLog(
            'warn',
            `Auto-retry #${errorAttemptsByIdx[pItem.fileIdx]} for ${pItem.entryName}: ${msg.slice(0, 70)}`
          )
        );
        callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);

        if (passLocalErrors > maxQuickRetriesPerPass) {
          retryQueue.push(pItem.fileIdx);
          return;
        }

        await sleep(backoff, signal);
      } finally {
        activeKey.inFlight = Math.max(0, activeKey.inFlight - 1);
        window.clearTimeout(reqTimeout);
        signal.removeEventListener('abort', onParentAbort);
      }
    }
  };

  const processPreparedGroup = async (initialItems: PreparedGroupItem[]): Promise<void> => {
    let remaining = initialItems.filter((item) => !completedFileIndices.has(item.fileIdx));

    if (remaining.length === 0) return;
    if (isVideo || remaining.length === 1) {
      await Promise.all(remaining.map((item) => processSinglePrepared(item)));
      return;
    }

    let passLocalErrors = 0;
    let slowSwitches = 0;
    const maxQuickRetriesPerPass = 1;
    const maxSlowSwitchesPerPass = 3;

    while (!signal.aborted && !fatalAuthStop && remaining.length > 0) {
      remaining = remaining.filter((it) => !completedFileIndices.has(it.fileIdx));
      if (remaining.length === 0) return;
      if (remaining.length === 1) {
        await processSinglePrepared(remaining[0]);
        return;
      }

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
        for (const it of remaining) {
          lastErrorByIdx[it.fileIdx] =
            lastExhaustedReason ||
            'All connected API keys failed authentication or ran out of quota/credits.';
        }
        break;
      }

      if (picked.waitMs > 0) {
        await sleep(picked.waitMs + Math.random() * 250, signal);
        if (signal.aborted || fatalAuthStop) break;
        continue;
      }

      // If this key does not support multi-image batching, fall back immediately in parallel per item
      if (noBatchKeyIds.has(activeKey.id)) {
        await Promise.all(remaining.map((item) => processSinglePrepared(item)));
        return;
      }

      const reqController = new AbortController();
      const onParentAbort = () => reqController.abort();
      signal.addEventListener('abort', onParentAbort, { once: true });

      const fastestOther = getFastestReadyLatency(activeKey.id);
      const canPreemptSlow =
        fastestOther !== null && fastestOther < 4500 && slowSwitches < maxSlowSwitchesPerPass;
      const timeoutMs = canPreemptSlow
        ? Math.max(10000, Math.min(16000, fastestOther * 5))
        : 26000;

      let timedOutAsSlow = false;
      const reqTimeout = window.setTimeout(() => {
        timedOutAsSlow = canPreemptSlow;
        reqController.abort();
      }, timeoutMs);

      const batchLabel = `batch of ${remaining.length} images`;
      activeKey.inFlight += 1;
      let slotReleased = false;
      const releaseSlot = () => {
        if (!slotReleased) {
          slotReleased = true;
          activeKey.inFlight = Math.max(0, activeKey.inFlight - 1);
          window.clearTimeout(reqTimeout);
          signal.removeEventListener('abort', onParentAbort);
        }
      };
      const reqStartMs = performance.now();

      try {
        const response = await fetch('/api/extract-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            providerId: activeKey.providerId,
            modelId: activeKey.modelId,
            apiKey: activeKey.apiKey,
            customBaseUrl: activeKey.customBaseUrl,
            customModelName: activeKey.customModelName,
            targetFormat,
            items: remaining.map((it) => ({
              index: it.fileIdx,
              imageBase64: it.compressed.base64,
              mimeType: it.compressed.mimeType,
              filename: it.entryName,
            })),
          }),
          signal: reqController.signal,
        });

        const elapsedMs = Math.round(performance.now() - reqStartMs);
        const rawText = await response.text().catch(() => '');
        let payload: {
          results?: Array<{ index: number; metadata: ExtractedMetaFields }>;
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
          // Non-JSON error handled below
        }

        if (!response.ok || !Array.isArray(payload.results) || payload.results.length === 0) {
          // If the provider rejects multi-image requests, disable batching for this key & fall back per-item
          const isMultiImageUnsupported =
            activeKey.providerId !== 'gemini' &&
            (response.status === 400 ||
              response.status === 404 ||
              response.status === 405 ||
              /batch mode unsupported/i.test(payload.error || rawText));

          if (
            isMultiImageUnsupported &&
            !payload.authError &&
            !payload.quotaExhausted &&
            !payload.rateLimited &&
            response.status !== 401 &&
            response.status !== 402 &&
            response.status !== 429
          ) {
            noBatchKeyIds.add(activeKey.id);
            callbacks.onLog(
              makeLog(
                'info',
                `${activeKey.label} prefers single-image mode — switching this route automatically`
              )
            );
            releaseSlot();
            await Promise.all(remaining.map((item) => processSinglePrepared(item)));
            return;
          }

          const outcome = handleKeyHttpError(
            activeKey,
            response.status,
            payload,
            rawText,
            elapsedMs,
            remaining,
            batchLabel
          );
          if (outcome.action === 'continue') continue;

          passLocalErrors += 1;
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);

          if (passLocalErrors >= maxQuickRetriesPerPass) {
            releaseSlot();
            for (const it of remaining) {
              retryQueue.push(it.fileIdx);
            }
            return;
          }

          await sleep(600 + Math.random() * 300, signal);
          continue;
        }

        // Record every returned item immediately with a single aggregated log line per batch
        const itemByIdx = new Map<number, PreparedGroupItem>(
          remaining.map((it) => [it.fileIdx, it])
        );
        const modelUsed = payload.modelUsed || activeKey.modelId;
        let matchedCount = 0;
        for (const r of payload.results) {
          const numericIdx = typeof r.index === 'number' ? r.index : Number(r.index);
          const target = Number.isFinite(numericIdx) ? itemByIdx.get(numericIdx) : undefined;
          if (target && r.metadata) {
            recordCompletedItem(target, r.metadata, modelUsed, elapsedMs, slowSwitches, true);
            matchedCount++;
          }
        }

        if (matchedCount > 0) {
          handleKeySuccess(activeKey, elapsedMs, matchedCount);
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
          callbacks.onLog(
            makeLog(
              'success',
              `[${completed}/${files.length}] Batch of ${matchedCount} images via ${modelUsed} (${(
                elapsedMs / 1000
              ).toFixed(1)}s)`
            )
          );
        }

        remaining = remaining.filter((it) => !completedFileIndices.has(it.fileIdx));
        if (remaining.length > 0) {
          totalRetries += remaining.length;
          if (remaining.length === 1) {
            releaseSlot();
            await processSinglePrepared(remaining[0]);
          } else {
            // Re-try remaining items together as a compact batch (avoids 10-20x single-request RPM spikes on low API keys)
            callbacks.onLog(
              makeLog(
                'info',
                `Retrying ${remaining.length} remaining image${remaining.length > 1 ? 's' : ''} as a compact batch`
              )
            );
            releaseSlot();
            if (remaining.length <= 10) {
              passLocalErrors += 1;
              if (passLocalErrors <= 2) {
                await sleep(350, signal);
                continue;
              }
            }
            for (const it of remaining) {
              retryQueue.push(it.fileIdx);
            }
          }
        }
        return;
      } catch (err: unknown) {
        if (signal.aborted) return;
        totalRetries++;

        if (timedOutAsSlow) {
          slowSwitches++;
          activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, timeoutMs + 5000);
          if (hasFasterReadyRoute(activeKey.id, 12000)) {
            activeKey.status = 'cooldown';
            activeKey.cooldownUntil = Date.now() + 12000;
          }
          callbacks.onKeyStatusChange(activeKey.id, {
            status: activeKey.status,
            cooldownUntil: activeKey.cooldownUntil,
            avgLatencyMs: activeKey.avgLatencyMs,
            lastError: 'Slow response — moved to faster model',
          });
          callbacks.onLog(
            makeLog(
              'warn',
              `${activeKey.label} took >${(timeoutMs / 1000).toFixed(
                0
              )}s on ${batchLabel} — moving to faster model`
            )
          );
          callbacks.onProgress(completed, files.length, totalRetries, failedFiles.length);
          continue;
        }

        const msg =
          err instanceof Error && err.name === 'AbortError'
            ? `Batch timeout (${Math.round(timeoutMs / 1000)}s)`
            : err instanceof Error
              ? err.message
              : String(err);
        for (const it of remaining) {
          lastErrorByIdx[it.fileIdx] = msg;
        }
        activeKey.avgLatencyMs = Math.max(activeKey.avgLatencyMs ?? 1600, 12000);
        callbacks.onLog(
          makeLog(
            'warn',
            `Batch interrupted (${msg.slice(0, 70)}) — retrying ${remaining.length} images safely in batch queue`
          )
        );
        releaseSlot();
        for (const it of remaining) {
          retryQueue.push(it.fileIdx);
        }
        return;
      } finally {
        releaseSlot();
      }
    }
  };

  let stalledPasses = 0;
  // Pause background R2 uploads while AI batch runs so extraction gets 100% of upload bandwidth & HTTP sockets
  setBackgroundUploadsPaused(true);
  try {
    while (!signal.aborted && !fatalAuthStop && pendingQueue.length > 0) {
      const currentPassQueue = Array.from(
        new Set(pendingQueue.filter((idx) => !completedFileIndices.has(idx) && !permanentDecodeFailedIndices.has(idx)))
      );
      if (currentPassQueue.length === 0) break;
      const completedAtPassStart = completedFileIndices.size;
      pendingQueue = [];
      retryQueue = [];

      // Non-blocking ready-queue pipeline: decode files in parallel and fire super-batches immediately.
      // Progressively shrink batch size on retry passes so oversized/TPM-hitting batches never loop forever.
      const baseGroupSize =
        !isVideo && canUseBatchForAnyReadyKey()
          ? currentPassQueue.length > 1
            ? getTargetBatchSize(currentPassQueue.length)
            : 1
          : 1;
      const maxRetryGroupCap =
        retryPass === 0 ? baseGroupSize : retryPass === 1 ? 6 : retryPass === 2 ? 3 : 1;
      const groupSize = Math.max(1, Math.min(baseGroupSize, maxRetryGroupCap));

      for (let i = 0; i < Math.min(prefetchAhead, currentPassQueue.length); i++) {
        ensurePrefetched(currentPassQueue[i]);
      }

      const readyQueue: PreparedGroupItem[] = [];
      let decodeDone = false;
      let decodeCursor = 0;
      const decodeWorkerCount = Math.min(isVideo ? 6 : 16, currentPassQueue.length);

      const decodeWorkers = Array.from({ length: decodeWorkerCount }, async () => {
        while (!signal.aborted && !fatalAuthStop) {
          const cursor = decodeCursor++;
          if (cursor >= currentPassQueue.length) break;
          const fileIdx = currentPassQueue[cursor];
          const lookAheadIdx = currentPassQueue[cursor + prefetchAhead];
          if (lookAheadIdx !== undefined) ensurePrefetched(lookAheadIdx);
          const prepared = await prepareGroupItem(fileIdx);
          if (prepared && !completedFileIndices.has(prepared.fileIdx)) {
            readyQueue.push(prepared);
          }
        }
      });

      const decodersPromise = Promise.all(decodeWorkers).finally(() => {
        decodeDone = true;
      });

      const apiWorkerCount =
        groupSize > 1
          ? Math.min(concurrency, Math.max(6, Math.ceil(currentPassQueue.length / groupSize)))
          : Math.min(concurrency, currentPassQueue.length);

      const apiWorkers = Array.from({ length: apiWorkerCount }, async () => {
        while (!signal.aborted && !fatalAuthStop) {
          if (readyQueue.length >= groupSize || (decodeDone && readyQueue.length > 0)) {
            const batch = readyQueue.splice(0, groupSize);
            await processPreparedGroup(batch);
            continue;
          }
          if (decodeDone && readyQueue.length === 0) break;

          // Wait up to 120ms for more decoded images to fill a super-batch, then flush immediately
          await sleep(120, signal);
          if (!signal.aborted && !fatalAuthStop && readyQueue.length > 0) {
            const batch = readyQueue.splice(0, groupSize);
            await processPreparedGroup(batch);
          }
        }
      });

      await Promise.all([decodersPromise, ...apiWorkers]);

      if (signal.aborted || fatalAuthStop) {
        break;
      }

      const uniqueRetry = Array.from(
        new Set(retryQueue.filter((idx) => !completedFileIndices.has(idx) && !permanentDecodeFailedIndices.has(idx)))
      );
      if (uniqueRetry.length > 0) {
        const madeProgress = completedFileIndices.size > completedAtPassStart;
        stalledPasses = madeProgress ? 0 : stalledPasses + 1;

        // Automatically clear transient key cooldowns/strikes on stalled retry passes
        // and keep retrying every remaining file (never skip images or videos)
        if (stalledPasses >= 1) {
          for (const k of pool) {
            if (k.status === 'cooldown') {
              k.status = 'ready';
              k.cooldownUntil = 0;
              k.consecutive429s = 0;
              k.slowStrikes = 0;
              k.maxInFlight = Math.min(getDefaultConcurrency(k.providerId), Math.max(4, k.maxInFlight));
              callbacks.onKeyStatusChange(k.id, { status: 'ready', cooldownUntil: 0 });
            }
          }
        }

        retryPass += 1;
        pendingQueue = uniqueRetry;
        retryQueue = [];
        const passPauseMs = Math.min(8000, 900 * Math.min(stalledPasses + 1, 8));
        const nextGroupSize = Math.max(
          1,
          Math.min(groupSize, retryPass === 1 ? 6 : retryPass === 2 ? 3 : 1)
        );
        callbacks.onLog(
          makeLog(
            'warn',
            `Auto-retry pass #${retryPass}: ${pendingQueue.length} remaining ${itemNoun} queued (batch size ${nextGroupSize}, resuming in ${(
              passPauseMs / 1000
            ).toFixed(1)}s)...`
          )
        );
        await waitWhileOffline();
        await sleep(passPauseMs, signal);
      }
    }
  } finally {
    setBackgroundUploadsPaused(false);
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
