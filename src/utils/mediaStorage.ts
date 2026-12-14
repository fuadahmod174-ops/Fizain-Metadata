// IndexedDB-backed browser storage for uploaded image & video Files.
// Keeps large 4K videos and high-res image batches out of JS heap memory until EXIF/CSV export completes.

const DB_NAME = 'fizain_media_store_v1';
const DB_VERSION = 1;
const STORE_NAME = 'media_files';

export type StoredMediaMode = 'image' | 'video';

interface StoredMediaRecord {
  id: string;
  mode: StoredMediaMode;
  file: File;
  size: number;
  updatedAt: number;
}

const memoryFallback = new Map<string, StoredMediaRecord>();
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

export async function saveMediaFileToStorage(
  id: string,
  mode: StoredMediaMode,
  file: File
): Promise<void> {
  const record: StoredMediaRecord = {
    id,
    mode,
    file,
    size: file.size,
    updatedAt: Date.now(),
  };

  const db = await openMediaDb();
  if (!db) {
    memoryFallback.set(id, record);
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        memoryFallback.set(id, record);
        resolve();
      };
      tx.onabort = () => {
        memoryFallback.set(id, record);
        resolve();
      };
    } catch {
      memoryFallback.set(id, record);
      resolve();
    }
  });
}

export async function saveMediaFilesBatchToStorage(
  entries: Array<{ id: string; mode: StoredMediaMode; file: File }>
): Promise<void> {
  if (entries.length === 0) return;
  const db = await openMediaDb();
  const now = Date.now();

  if (!db) {
    for (const e of entries) {
      memoryFallback.set(e.id, {
        id: e.id,
        mode: e.mode,
        file: e.file,
        size: e.file.size,
        updatedAt: now,
      });
    }
    return;
  }

  // Write in small transactions so large batches don't block IndexedDB event loop
  const CHUNK_SIZE = 25;
  for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
    const slice = entries.slice(i, i + CHUNK_SIZE);
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const e of slice) {
          store.put({
            id: e.id,
            mode: e.mode,
            file: e.file,
            size: e.file.size,
            updatedAt: now,
          } satisfies StoredMediaRecord);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => {
          for (const e of slice) {
            memoryFallback.set(e.id, {
              id: e.id,
              mode: e.mode,
              file: e.file,
              size: e.file.size,
              updatedAt: now,
            });
          }
          resolve();
        };
      } catch {
        for (const e of slice) {
          memoryFallback.set(e.id, {
            id: e.id,
            mode: e.mode,
            file: e.file,
            size: e.file.size,
            updatedAt: now,
          });
        }
        resolve();
      }
    });
  }
}

export async function getMediaFileFromStorage(id: string): Promise<File | null> {
  const mem = memoryFallback.get(id);
  if (mem) return mem.file;

  const db = await openMediaDb();
  if (!db) return null;

  return new Promise<File | null>((resolve) => {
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
}

export async function deleteMediaFilesFromStorage(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  for (const id of ids) {
    memoryFallback.delete(id);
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

export async function clearModeMediaFromStorage(mode: StoredMediaMode): Promise<void> {
  for (const [k, rec] of memoryFallback.entries()) {
    if (rec.mode === mode) memoryFallback.delete(k);
  }

  const db = await openMediaDb();
  if (!db) return;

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
}
