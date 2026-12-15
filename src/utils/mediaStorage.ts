import {
  cleanupR2TempSession,
  createR2TempSessionId,
  downloadFileFromR2TempSession,
  isR2TempStorageActive,
  uploadFileToR2TempSession,
  type R2StoredObjectRef,
} from './r2TempStorage';

// Hybrid storage for uploaded image & video Files:
// 1. In-session zero-RAM disk File pointer registry (handles 10,000+ files without copying bytes into RAM)
// 2. Optional Cloudflare R2 temporary session folder (for large 4K files/batches; auto-deleted after export finishes)
// 3. IndexedDB fallback for small/medium files (<= 40 MB) when R2 is not enabled

const DB_NAME = 'fizain_media_store_v1';
const DB_VERSION = 1;
const STORE_NAME = 'media_files';
const MAX_IDB_FILE_BYTES = 40 * 1024 * 1024; // 40 MB cap per file in IndexedDB to prevent browser quota crashes

export type StoredMediaMode = 'image' | 'video';

interface StoredMediaRecord {
  id: string;
  mode: StoredMediaMode;
  file: File;
  size: number;
  updatedAt: number;
}

const sessionFileRegistry = new Map<string, StoredMediaRecord>();
const r2ObjectRegistry = new Map<string, R2StoredObjectRef>();
const activeR2Sessions: Record<StoredMediaMode, string> = {
  image: '',
  video: '',
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('mode', 'mode', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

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

export function getActiveR2SessionForMode(mode: StoredMediaMode): string {
  return activeR2Sessions[mode];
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
): Promise<{ savedToR2: boolean; r2Error?: string }> {
  const record: StoredMediaRecord = {
    id,
    mode,
    file,
    size: file.size,
    updatedAt: Date.now(),
  };

  // Always retain the lightweight disk File pointer in memory for 100% zero-skip retrieval during export
  sessionFileRegistry.set(id, record);

  let savedToR2 = false;
  let r2Error: string | undefined;

  if (isR2TempStorageActive()) {
    let sessionId = activeR2Sessions[mode];
    if (!sessionId) {
      sessionId = createR2TempSessionId(mode);
      activeR2Sessions[mode] = sessionId;
    }
    try {
      const ref = await uploadFileToR2TempSession(sessionId, id, file);
      if (ref) {
        r2ObjectRegistry.set(id, ref);
        savedToR2 = true;
      }
    } catch (err: unknown) {
      r2Error = err instanceof Error ? err.message : 'R2 upload error';
    }
  }

  // Skip writing huge files or R2-backed files to IndexedDB to avoid browser storage eviction
  if (savedToR2 || file.size > MAX_IDB_FILE_BYTES) {
    return { savedToR2, r2Error };
  }

  const db = await openMediaDb();
  if (!db) {
    return { savedToR2, r2Error };
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });

  return { savedToR2, r2Error };
}

export async function getMediaFileFromStorage(id: string): Promise<File | null> {
  const inSession = sessionFileRegistry.get(id);
  if (inSession) return inSession.file;

  const db = await openMediaDb();
  if (db) {
    const idbFile = await new Promise<File | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);
        req.onsuccess = () => {
          const rec = req.result as StoredMediaRecord | undefined;
          resolve(rec?.file ?? null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (idbFile) return idbFile;
  }

  const r2Ref = r2ObjectRegistry.get(id);
  if (r2Ref) {
    try {
      return await downloadFileFromR2TempSession(r2Ref);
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

  const db = await openMediaDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearModeMediaFromStorage(
  mode: StoredMediaMode
): Promise<{ r2DeletedFiles: number }> {
  for (const [k, rec] of sessionFileRegistry.entries()) {
    if (rec.mode === mode) sessionFileRegistry.delete(k);
  }

  const { deletedFiles } = await cleanupR2SessionForMode(mode);

  const db = await openMediaDb();
  if (!db) return { r2DeletedFiles: deletedFiles };

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('mode');
      const req = index.openCursor(IDBKeyRange.only(mode));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });

  return { r2DeletedFiles: deletedFiles };
}
