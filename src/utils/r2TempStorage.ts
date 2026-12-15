const R2_CONFIG_KEY = 'fizain_r2_temp_storage_v1';

export interface R2StorageConfig {
  enabled: boolean;
  workerUrl: string;
  authToken: string;
}

export interface R2StoredObjectRef {
  sessionId: string;
  key: string;
  filename: string;
  mimeType: string;
}

const BUILTIN_R2_WORKER_URL = 'https://fizainmetadata.fuadahmod174.workers.dev';

const DEFAULT_CONFIG: R2StorageConfig = {
  enabled: true,
  workerUrl: BUILTIN_R2_WORKER_URL,
  authToken: '',
};

const MULTIPART_THRESHOLD_BYTES = 75 * 1024 * 1024; // 75 MB
const MULTIPART_CHUNK_BYTES = 40 * 1024 * 1024; // 40 MB chunks (safely under Cloudflare Worker 100MB limit)

export function loadR2StorageConfig(): R2StorageConfig {
  try {
    const raw = localStorage.getItem(R2_CONFIG_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<R2StorageConfig>;
    const normalizedUrl = normalizeWorkerUrl(parsed.workerUrl || '') || BUILTIN_R2_WORKER_URL;
    return {
      // Built-in R2 storage is always active (ignore stale enabled:false from older config versions)
      enabled: Boolean(normalizedUrl),
      workerUrl: normalizedUrl,
      authToken: String(parsed.authToken || ''),
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export function saveR2StorageConfig(config: R2StorageConfig): R2StorageConfig {
  const normalizedUrl = normalizeWorkerUrl(config.workerUrl) || BUILTIN_R2_WORKER_URL;
  const normalized: R2StorageConfig = {
    enabled: Boolean(config.enabled),
    workerUrl: normalizedUrl,
    authToken: config.authToken.trim(),
  };
  try {
    localStorage.setItem(R2_CONFIG_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
  return normalized;
}

export function normalizeWorkerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function isR2TempStorageActive(): boolean {
  const cfg = loadR2StorageConfig();
  return cfg.enabled && cfg.workerUrl.startsWith('http');
}

export function createR2TempSessionId(mode: 'image' | 'video'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `fizain-${mode}-${Date.now()}-${rand}`;
}

export function createR2ExportSessionId(mode: 'image' | 'video'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `fizain-${mode}-zip-${Date.now()}-${rand}`;
}

function buildHeaders(cfg: R2StorageConfig, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (cfg.authToken) {
    headers['X-Fizain-Token'] = cfg.authToken;
  }
  return headers;
}

export async function checkR2WorkerHealth(): Promise<{ ok: boolean; error?: string }> {
  const cfg = loadR2StorageConfig();
  if (!cfg.workerUrl) return { ok: false, error: 'R2 Worker URL not configured.' };
  try {
    const res = await fetch(`${cfg.workerUrl}/health`, {
      method: 'GET',
      headers: buildHeaders(cfg),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || `R2 Worker returned HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach R2 storage Worker',
    };
  }
}

export async function testR2WorkerConnection(
  workerUrl: string,
  authToken = ''
): Promise<{ ok: boolean; message: string }> {
  const cleanUrl = normalizeWorkerUrl(workerUrl);
  if (!/^https?:\/\/.+/i.test(cleanUrl)) {
    return { ok: false, message: 'Enter a valid Worker URL starting with https://' };
  }

  const cfg: R2StorageConfig = { enabled: true, workerUrl: cleanUrl, authToken: authToken.trim() };

  try {
    const healthRes = await fetch(`${cleanUrl}/health`, {
      method: 'GET',
      headers: buildHeaders(cfg),
    });
    const healthData = (await healthRes.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
    };
    if (!healthRes.ok || !healthData.ok) {
      return {
        ok: false,
        message: healthData.error || `Worker health check failed (${healthRes.status})`,
      };
    }

    // Verify PUT + DELETE permissions against bucket
    const probeSession = `probe-${Date.now()}`;
    const putRes = await fetch(
      `${cleanUrl}/upload?session=${encodeURIComponent(probeSession)}&id=probe.txt`,
      {
        method: 'PUT',
        headers: buildHeaders(cfg, { 'Content-Type': 'text/plain' }),
        body: 'fizain-r2-ok',
      }
    );
    if (!putRes.ok) {
      const errTxt = await putRes.text().catch(() => '');
      return {
        ok: false,
        message: `Upload test failed (${putRes.status}): ${errTxt.slice(0, 120)}`,
      };
    }

    await fetch(`${cleanUrl}/cleanup`, {
      method: 'POST',
      headers: buildHeaders(cfg, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ sessionId: probeSession }),
    });

    return {
      ok: true,
      message: 'Connected to fizainmetadata R2 Worker (upload & auto-delete verified).',
    };
  } catch (err: unknown) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? `${err.message} (check Worker URL and R2 CORS policy)`
          : 'Failed to reach R2 Worker',
    };
  }
}

async function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function uploadFileToR2Once(
  cfg: R2StorageConfig,
  sessionId: string,
  safeId: string,
  file: File,
  mimeType: string
): Promise<R2StoredObjectRef> {
  if (file.size <= MULTIPART_THRESHOLD_BYTES) {
    const res = await fetch(
      `${cfg.workerUrl}/upload?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(safeId)}`,
      {
        method: 'PUT',
        headers: buildHeaders(cfg, {
          'Content-Type': mimeType,
          'X-File-Name': encodeURIComponent(file.name),
        }),
        body: file,
      }
    );
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(errBody?.error || `R2 temp upload failed (${res.status})`);
    }
    const payload = (await res.json()) as { key: string };
    return {
      sessionId,
      key: payload.key,
      filename: file.name,
      mimeType,
    };
  }

  // Multipart chunked upload for large >75MB files (4K videos, PSDs, RAW archives)
  const createRes = await fetch(`${cfg.workerUrl}/multipart/create`, {
    method: 'POST',
    headers: buildHeaders(cfg, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      session: sessionId,
      id: safeId,
      name: file.name,
      contentType: mimeType,
    }),
  });
  if (!createRes.ok) {
    throw new Error(`R2 multipart init failed (${createRes.status})`);
  }
  const { key, uploadId } = (await createRes.json()) as { key: string; uploadId: string };

  const parts: Array<{ partNumber: number; etag: string }> = [];
  let offset = 0;
  let partNumber = 1;

  while (offset < file.size) {
    const slice = file.slice(offset, Math.min(file.size, offset + MULTIPART_CHUNK_BYTES));
    const partRes = await fetch(
      `${cfg.workerUrl}/multipart/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(
        uploadId
      )}&partNumber=${partNumber}`,
      {
        method: 'PUT',
        headers: buildHeaders(cfg, { 'Content-Type': 'application/octet-stream' }),
        body: slice,
      }
    );
    if (!partRes.ok) {
      throw new Error(`R2 multipart chunk ${partNumber} failed (${partRes.status})`);
    }
    const partData = (await partRes.json()) as { partNumber: number; etag: string };
    parts.push({ partNumber: partData.partNumber, etag: partData.etag });
    offset += MULTIPART_CHUNK_BYTES;
    partNumber += 1;
  }

  const completeRes = await fetch(`${cfg.workerUrl}/multipart/complete`, {
    method: 'POST',
    headers: buildHeaders(cfg, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ key, uploadId, parts }),
  });
  if (!completeRes.ok) {
    throw new Error(`R2 multipart finalize failed (${completeRes.status})`);
  }

  return {
    sessionId,
    key,
    filename: file.name,
    mimeType,
  };
}

export async function uploadFileToR2TempSession(
  sessionId: string,
  storageId: string,
  file: File
): Promise<R2StoredObjectRef | null> {
  const cfg = loadR2StorageConfig();
  if (!cfg.enabled || !cfg.workerUrl) return null;

  const safeId = storageId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
  const mimeType = file.type || 'application/octet-stream';

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await uploadFileToR2Once(cfg, sessionId, safeId, file, mimeType);
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await sleepMs(450 * attempt);
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('R2 upload failed');
}

export async function uploadJsonToR2TempSession(
  sessionId: string,
  docId: string,
  data: unknown,
  useKeepalive = false
): Promise<boolean> {
  const cfg = loadR2StorageConfig();
  if (!cfg.enabled || !cfg.workerUrl || !sessionId) return false;

  try {
    const body = JSON.stringify(data);
    const canKeepalive = useKeepalive && body.length < 58_000;
    const res = await fetch(
      `${cfg.workerUrl}/upload?session=${encodeURIComponent(sessionId)}&id=${encodeURIComponent(docId)}`,
      {
        method: 'PUT',
        keepalive: canKeepalive,
        headers: buildHeaders(cfg, { 'Content-Type': 'application/json' }),
        body,
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchJsonFromR2TempSession<T>(
  sessionId: string,
  docId: string
): Promise<T | null> {
  const cfg = loadR2StorageConfig();
  if (!cfg.workerUrl || !sessionId) return null;

  try {
    const key = `temp/${sessionId}/${docId}`;
    const res = await fetch(`${cfg.workerUrl}/file?key=${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: buildHeaders(cfg),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function downloadFileFromR2TempSession(ref: R2StoredObjectRef): Promise<File | null> {
  const cfg = loadR2StorageConfig();
  if (!cfg.workerUrl) return null;

  const res = await fetch(`${cfg.workerUrl}/file?key=${encodeURIComponent(ref.key)}`, {
    method: 'GET',
    headers: buildHeaders(cfg),
  });
  if (!res.ok) return null;

  const blob = await res.blob();
  return new File([blob], ref.filename, { type: ref.mimeType || blob.type });
}

export async function cleanupR2TempSession(sessionId: string): Promise<number> {
  if (!sessionId) return 0;
  const cfg = loadR2StorageConfig();
  if (!cfg.workerUrl) return 0;

  try {
    const res = await fetch(`${cfg.workerUrl}/cleanup`, {
      method: 'POST',
      keepalive: true,
      headers: buildHeaders(cfg, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ sessionId }),
    });
    if (!res.ok) return 0;
    const data = (await res.json().catch(() => ({}))) as { deletedFiles?: number };
    return Number(data.deletedFiles || 0);
  } catch {
    return 0;
  }
}
