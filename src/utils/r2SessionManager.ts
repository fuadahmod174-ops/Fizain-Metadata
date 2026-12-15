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

export const R2_RETENTION_MS = 60 * 60 * 1000; // 1 hour retention after processing finishes
export const R2_RETENTION_SECONDS = 60 * 60; // 3600 seconds
const MANIFEST_DOC_ID = '__manifest.json';
const SESSION_POINTER_PREFIX = 'fizain_r2_session_ptr_v1_';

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

export function clearSessionPointer(mode: StoredMediaMode): void {
  try {
    localStorage.removeItem(getPointerKey(mode));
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
  if (!ptr?.sessionId) return null;

  // If expired before reload, purge R2 folder immediately
  if (ptr.expiresAt && Date.now() >= ptr.expiresAt) {
    clearSessionPointer(mode);
    void cleanupR2TempSession(ptr.sessionId);
    return null;
  }

  const manifest = await fetchJsonFromR2TempSession<R2PersistedSession>(
    ptr.sessionId,
    MANIFEST_DOC_ID
  );

  if (!manifest || manifest.sessionId !== ptr.sessionId) {
    // Keep pointer only if manifest hasn't arrived yet? No, if absent on R2, session is gone.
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
    if (f.r2Key) {
      hydrateR2ObjectRef(f.storageId, {
        sessionId: manifest.sessionId,
        key: f.r2Key,
        filename: f.name,
        mimeType: f.mimeType || 'application/octet-stream',
      });
    }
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
