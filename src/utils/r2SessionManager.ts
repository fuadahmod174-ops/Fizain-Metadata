import type { TargetFormat } from '../lib/firebase';
import type { ExtractedMetadataItem, StockPlatformId } from './csvExporter';
import {
  cleanupR2TempSession,
  fetchJsonFromR2TempSession,
  uploadJsonToR2TempSession,
} from './r2TempStorage';
import {
  hydrateR2ObjectRef,
  setActiveR2SessionForMode,
  type StoredMediaMode,
} from './mediaStorage';

export const R2_RETENTION_MS = 2 * 60 * 60 * 1000; // 2 hours retention after processing finishes
export const R2_RETENTION_SECONDS = 2 * 60 * 60; // 7200 seconds
const MANIFEST_DOC_ID = '__manifest.json';
const SESSION_POINTER_PREFIX = 'fizain_r2_session_ptr_v1_';
const SESSION_MIRROR_PREFIX = 'fizain_r2_session_meta_v1_';

export interface R2SessionFileMeta {
  index: number;
  storageId: string;
  name: string;
  size: number;
  mimeType: string;
  relativePath: string;
  r2Key?: string;
  uploaded: boolean;
}

export interface SavedR2ZipArchive {
  id: string;
  filename: string;
  size: number;
  sessionId: string;
  r2Key: string;
  createdAt: number;
}

export interface R2PersistedSession {
  version: 1;
  sessionId: string;
  rawSessionId?: string;
  mode: StoredMediaMode;
  folderName: string;
  status: 'idle' | 'running' | 'completed';
  selectedPlatforms: StockPlatformId[];
  targetFormats: TargetFormat[];
  files: R2SessionFileMeta[];
  results: ExtractedMetadataItem[];
  savedZips?: SavedR2ZipArchive[];
  retriesCount: number;
  elapsedSeconds: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  expiresAt?: number;
}

interface SessionPointer {
  sessionId: string;
  rawSessionId?: string;
  mode: StoredMediaMode;
  status: R2PersistedSession['status'];
  expiresAt?: number;
  updatedAt: number;
}

function getPointerKey(mode: StoredMediaMode): string {
  return `${SESSION_POINTER_PREFIX}${mode}`;
}

export function saveSessionPointer(
  session: Pick<
    R2PersistedSession,
    'sessionId' | 'rawSessionId' | 'mode' | 'status' | 'expiresAt' | 'updatedAt'
  >
): void {
  try {
    const ptr: SessionPointer = {
      sessionId: session.sessionId,
      rawSessionId: session.rawSessionId,
      mode: session.mode,
      status: session.status,
      expiresAt: session.expiresAt,
      updatedAt: session.updatedAt,
    };
    localStorage.setItem(getPointerKey(session.mode), JSON.stringify(ptr));
  } catch {
    // ignore quota errors
  }
}

export function loadSessionPointer(mode: StoredMediaMode): SessionPointer | null {
  try {
    const raw = localStorage.getItem(getPointerKey(mode));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionPointer;
    if (!parsed?.sessionId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getMirrorKey(mode: StoredMediaMode): string {
  return `${SESSION_MIRROR_PREFIX}${mode}`;
}

function saveSessionMirror(session: R2PersistedSession): void {
  try {
    const serialized = JSON.stringify(session);
    // Keep mirror safely under ~3.5 MB so localStorage quota isn't exceeded on huge batches
    if (serialized.length <= 3_500_000) {
      localStorage.setItem(getMirrorKey(session.mode), serialized);
    }
  } catch {
    // ignore quota errors
  }
}

function loadSessionMirror(mode: StoredMediaMode): R2PersistedSession | null {
  try {
    const raw = localStorage.getItem(getMirrorKey(mode));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as R2PersistedSession;
    return parsed?.sessionId ? parsed : null;
  } catch {
    return null;
  }
}

export function clearSessionPointer(mode: StoredMediaMode): void {
  try {
    localStorage.removeItem(getPointerKey(mode));
    localStorage.removeItem(getMirrorKey(mode));
  } catch {
    // ignore
  }
}

const syncQueues: Record<StoredMediaMode, Promise<boolean>> = {
  image: Promise.resolve(true),
  video: Promise.resolve(true),
};

export function syncSessionManifestToR2(
  session: R2PersistedSession,
  useKeepalive = false
): Promise<boolean> {
  saveSessionPointer(session);
  saveSessionMirror(session);
  const nextTask = syncQueues[session.mode]
    .catch(() => false)
    .then(() =>
      uploadJsonToR2TempSession(session.sessionId, MANIFEST_DOC_ID, session, useKeepalive)
    );
  syncQueues[session.mode] = nextTask;
  return nextTask;
}

export async function restoreR2SessionForMode(mode: StoredMediaMode): Promise<{
  session: R2PersistedSession;
  remainingSeconds: number | null;
} | null> {
  const ptr = loadSessionPointer(mode);
  const mirror = loadSessionMirror(mode);
  const targetSessionId = ptr?.sessionId || mirror?.sessionId;
  if (!targetSessionId) return null;

  const knownExpiry = ptr?.expiresAt ?? mirror?.expiresAt;
  // If expired before reload, purge R2 folder immediately
  if (knownExpiry && Date.now() >= knownExpiry) {
    clearSessionPointer(mode);
    void cleanupR2TempSession(targetSessionId);
    return null;
  }

  const r2Manifest = await fetchJsonFromR2TempSession<R2PersistedSession>(
    targetSessionId,
    MANIFEST_DOC_ID
  );

  // Pick the newest manifest between R2 and local metadata mirror so zero progress is lost on rapid refresh
  const manifest =
    r2Manifest && mirror && mirror.sessionId === targetSessionId
      ? mirror.updatedAt > r2Manifest.updatedAt
        ? mirror
        : r2Manifest
      : r2Manifest || (mirror?.sessionId === targetSessionId ? mirror : null);

  if (!manifest || manifest.sessionId !== targetSessionId) {
    clearSessionPointer(mode);
    return null;
  }

  if (manifest.expiresAt && Date.now() >= manifest.expiresAt) {
    clearSessionPointer(mode);
    void cleanupR2TempSession(manifest.sessionId);
    if (manifest.rawSessionId && manifest.rawSessionId !== manifest.sessionId) {
      void cleanupR2TempSession(manifest.rawSessionId);
    }
    return null;
  }

  setActiveR2SessionForMode(mode, manifest.sessionId);
  for (const f of manifest.files) {
    const safeId = f.storageId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
    const key = f.r2Key || `temp/${manifest.sessionId}/${safeId}`;
    hydrateR2ObjectRef(f.storageId, {
      sessionId: manifest.sessionId,
      key,
      filename: f.name,
      mimeType: f.mimeType || 'application/octet-stream',
    });
  }
  for (const z of manifest.savedZips ?? []) {
    if (z.r2Key) {
      hydrateR2ObjectRef(z.id, {
        sessionId: z.sessionId,
        key: z.r2Key,
        filename: z.filename,
        mimeType: 'application/zip',
      });
    }
  }
  for (const r of manifest.results) {
    if (r.mediaStorageId && !fHasKey(manifest.files, r.mediaStorageId)) {
      const safeId = r.mediaStorageId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100);
      hydrateR2ObjectRef(r.mediaStorageId, {
        sessionId: manifest.sessionId,
        key: `temp/${manifest.sessionId}/${safeId}`,
        filename: r.originalFilename,
        mimeType: 'application/octet-stream',
      });
    }
  }

  const remainingSeconds = manifest.expiresAt
    ? Math.max(1, Math.ceil((manifest.expiresAt - Date.now()) / 1000))
    : null;

  return { session: manifest, remainingSeconds };
}

function fHasKey(files: R2SessionFileMeta[], storageId: string): boolean {
  return files.some((f) => f.storageId === storageId && Boolean(f.r2Key));
}

export async function deleteR2PersistedSession(
  mode: StoredMediaMode,
  sessionId?: string,
  extraRawSessionId?: string
): Promise<void> {
  const ptr = loadSessionPointer(mode);
  const targets = new Set<string>(
    [sessionId, ptr?.sessionId, extraRawSessionId, ptr?.rawSessionId].filter(
      (id): id is string => Boolean(id && id.trim())
    )
  );
  clearSessionPointer(mode);
  await Promise.all(Array.from(targets).map((id) => cleanupR2TempSession(id)));
}
