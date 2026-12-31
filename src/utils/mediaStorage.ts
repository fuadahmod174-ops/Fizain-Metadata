import {
  cleanupR2TempSession,
  createR2TempSessionId,
  downloadFileFromR2TempSession,
  isR2TempStorageActive,
  uploadFileToR2TempSession,
  type R2StoredObjectRef,
} from './r2TempStorage';

// Cloud-first R2 storage with lightweight in-session File pointer cache.
// Never stores file blobs in browser IndexedDB/localStorage so multi-GB folders work smoothly
// and persist cleanly in Cloudflare R2 across page refreshes.

export type StoredMediaMode = 'image' | 'video';

interface StoredMediaRecord {
  id: string;
  mode: StoredMediaMode;
  file: File;
  size: number;
  updatedAt: number;
  sessionId?: string;
}

const sessionFileRegistry = new Map<string, StoredMediaRecord>();
const r2ObjectRegistry = new Map<string, R2StoredObjectRef>();
const inFlightUploadsById = new Map<string, Promise<R2StoredObjectRef | null>>();
const pendingModeUploadPromises: Record<StoredMediaMode, Promise<void>> = {
  image: Promise.resolve(),
  video: Promise.resolve(),
};

const activeR2Sessions: Record<StoredMediaMode, string> = {
  image: '',
  video: '',
};

export function makeMediaStorageId(mode: StoredMediaMode, index: number, filename: string): string {
  const random = Math.random().toString(36).slice(2, 8);
  const safeTail = filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-24);
  return `${mode}:${Date.now()}:${index}:${random}:${safeTail}`;
}

export function startR2SessionForMode(mode: StoredMediaMode): string | null {
  if (!isR2TempStorageActive()) {
    activeR2Sessions[mode] = '';
    return null;
  }
  const sessionId = createR2TempSessionId(mode);
  activeR2Sessions[mode] = sessionId;
  return sessionId;
}

export function setActiveR2SessionForMode(mode: StoredMediaMode, sessionId: string): void {
  activeR2Sessions[mode] = sessionId;
}

export function getActiveR2SessionForMode(mode: StoredMediaMode): string {
  return activeR2Sessions[mode];
}

export function hydrateR2ObjectRef(id: string, ref: R2StoredObjectRef): void {
  r2ObjectRegistry.set(id, ref);
}

export function getR2ObjectRef(id: string): R2StoredObjectRef | undefined {
  return r2ObjectRegistry.get(id);
}

export function registerSessionFilePointer(
  id: string,
  mode: StoredMediaMode,
  file: File,
  sessionId?: string
): void {
  const existing = sessionFileRegistry.get(id);
  sessionFileRegistry.set(id, {
    id,
    mode,
    file,
    size: file.size,
    updatedAt: Date.now(),
    sessionId: sessionId || existing?.sessionId || activeR2Sessions[mode] || undefined,
  });
}

export async function waitForSessionUploads(mode: StoredMediaMode): Promise<void> {
  await pendingModeUploadPromises[mode].catch(() => undefined);
}

export async function cleanupR2SessionForMode(
  mode: StoredMediaMode
): Promise<{ sessionId: string; deletedFiles: number }> {
  const sessionId = activeR2Sessions[mode];
  if (!sessionId) {
    return { sessionId: '', deletedFiles: 0 };
  }

  activeR2Sessions[mode] = '';
  for (const [id, ref] of r2ObjectRegistry.entries()) {
    if (ref.sessionId === sessionId) {
      r2ObjectRegistry.delete(id);
    }
  }

  const deletedFiles = await cleanupR2TempSession(sessionId);
  return { sessionId, deletedFiles };
}

export async function saveMediaFileToStorage(
  id: string,
  mode: StoredMediaMode,
  file: File
): Promise<{ savedToR2: boolean; ref?: R2StoredObjectRef; r2Error?: string }> {
  registerSessionFilePointer(id, mode, file);

  const existingRef = r2ObjectRegistry.get(id);
  if (existingRef) {
    return { savedToR2: true, ref: existingRef };
  }

  if (!isR2TempStorageActive()) {
    return { savedToR2: false };
  }

  const inFlight = inFlightUploadsById.get(id);
  if (inFlight) {
    try {
      const ref = await inFlight;
      return ref ? { savedToR2: true, ref } : { savedToR2: false };
    } catch (err: unknown) {
      return {
        savedToR2: false,
        r2Error: err instanceof Error ? err.message : 'R2 upload error',
      };
    }
  }

  let sessionId = activeR2Sessions[mode];
  if (!sessionId) {
    sessionId = createR2TempSessionId(mode);
    activeR2Sessions[mode] = sessionId;
  }

  const uploadPromise = uploadFileToR2TempSession(sessionId, id, file)
    .then((ref) => {
      if (ref) {
        r2ObjectRegistry.set(id, ref);
      }
      return ref;
    })
    .finally(() => {
      inFlightUploadsById.delete(id);
    });

  inFlightUploadsById.set(id, uploadPromise);

  try {
    const ref = await uploadPromise;
    return ref ? { savedToR2: true, ref } : { savedToR2: false };
  } catch (err: unknown) {
    return {
      savedToR2: false,
      r2Error: err instanceof Error ? err.message : 'R2 upload error',
    };
  }
}

let backgroundUploadsPaused = false;
const uploadResumeWaiters = new Set<() => void>();

export function setBackgroundUploadsPaused(paused: boolean): void {
  backgroundUploadsPaused = paused;
  if (!paused && uploadResumeWaiters.size > 0) {
    const waiters = Array.from(uploadResumeWaiters);
    uploadResumeWaiters.clear();
    for (const resolve of waiters) {
      resolve();
    }
  }
}

function waitWhileUploadsPaused(shouldAbort?: () => boolean): Promise<void> {
  if (!backgroundUploadsPaused || shouldAbort?.()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      uploadResumeWaiters.delete(done);
      resolve();
    };
    uploadResumeWaiters.add(done);
  });
}

export function uploadFolderFilesToR2InBackground(params: {
  sessionId: string;
  mode: StoredMediaMode;
  items: Array<{ storageId: string; file: File; index: number }>;
  concurrency?: number;
  shouldAbort?: () => boolean;
  onFileUploaded?: (info: {
    index: number;
    storageId: string;
    ref: R2StoredObjectRef | null;
    doneCount: number;
    totalCount: number;
    error?: string;
  }) => void;
  onUploadError?: (error: string) => void;
}): Promise<void> {
  const {
    sessionId,
    mode,
    items,
    concurrency = mode === 'video' ? 8 : 16,
    shouldAbort,
    onFileUploaded,
    onUploadError,
  } = params;

  activeR2Sessions[mode] = sessionId;
  for (const item of items) {
    registerSessionFilePointer(item.storageId, mode, item.file, sessionId);
  }

  let cursor = 0;
  let doneCount = 0;
  let reportedFirstError = false;

  const runner = async () => {
    const worker = async () => {
      while (!shouldAbort?.()) {
        if (backgroundUploadsPaused) {
          await waitWhileUploadsPaused(shouldAbort);
          if (shouldAbort?.()) break;
        }
        const idx = cursor++;
        if (idx >= items.length) break;
        const item = items[idx];

        let ref: R2StoredObjectRef | null = r2ObjectRegistry.get(item.storageId) ?? null;
        let errorMsg: string | undefined;
        if (!ref) {
          const res = await saveMediaFileToStorage(item.storageId, mode, item.file);
          ref = res.ref ?? null;
          errorMsg = res.r2Error;
          if (errorMsg && !reportedFirstError) {
            reportedFirstError = true;
            onUploadError?.(errorMsg);
          }
        }
        doneCount += 1;
        onFileUploaded?.({
          index: item.index,
          storageId: item.storageId,
          ref,
          doneCount,
          totalCount: items.length,
          error: errorMsg,
        });
      }
    };

    if (items.length > 0) {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
      );
    }
  };

  const tracked = runner();
  pendingModeUploadPromises[mode] = tracked;
  return tracked;
}

export async function getMediaFileFromStorage(id: string): Promise<File | null> {
  const inSession = sessionFileRegistry.get(id);
  if (inSession) return inSession.file;

  const r2Ref = r2ObjectRegistry.get(id);
  if (r2Ref) {
    try {
      const downloaded = await downloadFileFromR2TempSession(r2Ref);
      if (downloaded) {
        sessionFileRegistry.set(id, {
          id,
          mode: r2Ref.key.includes('video:') ? 'video' : 'image',
          file: downloaded,
          size: downloaded.size,
          updatedAt: Date.now(),
        });
      }
      return downloaded;
    } catch {
      return null;
    }
  }

  return null;
}

export async function deleteMediaFilesFromStorage(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  for (const id of ids) {
    sessionFileRegistry.delete(id);
    r2ObjectRegistry.delete(id);
  }
}

export function clearInMemoryMediaForMode(mode: StoredMediaMode, rawSessionId?: string): void {
  for (const [k, rec] of sessionFileRegistry.entries()) {
    if (rec.mode !== mode) continue;
    if (!rawSessionId || !rec.sessionId || rec.sessionId === rawSessionId) {
      sessionFileRegistry.delete(k);
    }
  }
  if (rawSessionId) {
    for (const [id, ref] of r2ObjectRegistry.entries()) {
      if (ref.sessionId === rawSessionId) {
        r2ObjectRegistry.delete(id);
      }
    }
    if (activeR2Sessions[mode] === rawSessionId) {
      activeR2Sessions[mode] = '';
    }
  }
}

export async function clearModeMediaFromStorage(
  mode: StoredMediaMode
): Promise<{ r2DeletedFiles: number }> {
  for (const [k, rec] of sessionFileRegistry.entries()) {
    if (rec.mode === mode) sessionFileRegistry.delete(k);
  }

  const { deletedFiles } = await cleanupR2SessionForMode(mode);
  return { r2DeletedFiles: deletedFiles };
}
