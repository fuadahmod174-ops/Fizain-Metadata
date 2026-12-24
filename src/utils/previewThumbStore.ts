import { getDetectedFileName, getDetectedFileSize, type DetectedImageFile } from './imageProcessor';

export interface PersistedThumbRecord {
  key: string;
  mode: 'image' | 'video';
  url: string;
  source?: string;
  isRealPreview: boolean;
  updatedAt: number;
}

const DB_NAME = 'fizain_preview_thumbs_v1';
const STORE_NAME = 'thumbs';
const MAX_RECORDS = 800;
const MAX_DATA_URL_CHARS = 320_000;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openThumbDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('mode', 'mode', { unique: false });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

export function getThumbStorageKey(item: DetectedImageFile, mode: 'image' | 'video'): string {
  if (item.storageId) return `${mode}:sid:${item.storageId}`;
  const name = getDetectedFileName(item);
  const size = getDetectedFileSize(item);
  return `${mode}:meta:${item.relativePath || name}::${size}`;
}

export function getThumbFallbackKey(item: DetectedImageFile, mode: 'image' | 'video'): string {
  const name = getDetectedFileName(item);
  const size = getDetectedFileSize(item);
  return `${mode}:meta:${item.relativePath || name}::${size}`;
}

export async function getPersistedThumbsBatch(
  items: DetectedImageFile[],
  mode: 'image' | 'video'
): Promise<Record<string, Omit<PersistedThumbRecord, 'key' | 'mode' | 'updatedAt'>>> {
  const result: Record<string, Omit<PersistedThumbRecord, 'key' | 'mode' | 'updatedAt'>> = {};
  if (items.length === 0) return result;

  const db = await openThumbDb();
  if (!db) return result;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      let pending = 0;
      let done = false;

      const finishIfReady = () => {
        if (done) return;
        if (pending === 0) {
          done = true;
          resolve(result);
        }
      };

      for (const item of items) {
        const primaryKey = getThumbStorageKey(item, mode);
        const fallbackKey = getThumbFallbackKey(item, mode);
        pending += 1;

        const req = store.get(primaryKey);
        req.onsuccess = () => {
          const rec = req.result as PersistedThumbRecord | undefined;
          if (rec?.url) {
            result[item.relativePath] = {
              url: rec.url,
              source: rec.source,
              isRealPreview: rec.isRealPreview,
            };
            pending -= 1;
            finishIfReady();
            return;
          }
          if (fallbackKey !== primaryKey) {
            const req2 = store.get(fallbackKey);
            req2.onsuccess = () => {
              const rec2 = req2.result as PersistedThumbRecord | undefined;
              if (rec2?.url) {
                result[item.relativePath] = {
                  url: rec2.url,
                  source: rec2.source,
                  isRealPreview: rec2.isRealPreview,
                };
              }
              pending -= 1;
              finishIfReady();
            };
            req2.onerror = () => {
              pending -= 1;
              finishIfReady();
            };
            return;
          }
          pending -= 1;
          finishIfReady();
        };
        req.onerror = () => {
          pending -= 1;
          finishIfReady();
        };
      }

      finishIfReady();
    } catch {
      resolve(result);
    }
  });
}

let writesSincePrune = 0;

async function pruneOldRecords(db: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const total = countReq.result || 0;
        if (total <= MAX_RECORDS) {
          resolve();
          return;
        }
        const toDelete = total - MAX_RECORDS;
        let deleted = 0;
        const idx = store.index('updatedAt');
        const cursorReq = idx.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || deleted >= toDelete) {
            resolve();
            return;
          }
          cursor.delete();
          deleted += 1;
          cursor.continue();
        };
        cursorReq.onerror = () => resolve();
      };
      countReq.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function savePersistedThumb(
  item: DetectedImageFile,
  mode: 'image' | 'video',
  entry: { url: string; source?: string; isRealPreview: boolean }
): Promise<void> {
  if (!entry.url || entry.url.startsWith('blob:') || entry.url.length > MAX_DATA_URL_CHARS) {
    return;
  }

  const db = await openThumbDb();
  if (!db) return;

  const now = Date.now();
  const primaryKey = getThumbStorageKey(item, mode);
  const fallbackKey = getThumbFallbackKey(item, mode);

  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put({
      key: primaryKey,
      mode,
      url: entry.url,
      source: entry.source,
      isRealPreview: entry.isRealPreview,
      updatedAt: now,
    } satisfies PersistedThumbRecord);
    if (fallbackKey !== primaryKey) {
      store.put({
        key: fallbackKey,
        mode,
        url: entry.url,
        source: entry.source,
        isRealPreview: entry.isRealPreview,
        updatedAt: now,
      } satisfies PersistedThumbRecord);
    }
  } catch {
    // ignore storage quota errors cleanly
  }

  writesSincePrune += 1;
  if (writesSincePrune >= 60) {
    writesSincePrune = 0;
    void pruneOldRecords(db);
  }
}

export async function deletePersistedThumb(
  item: DetectedImageFile | undefined,
  mode: 'image' | 'video'
): Promise<void> {
  if (!item) return;
  const db = await openThumbDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(getThumbStorageKey(item, mode));
    store.delete(getThumbFallbackKey(item, mode));
  } catch {
    // ignore
  }
}

export async function clearPersistedThumbsForMode(mode: 'image' | 'video'): Promise<void> {
  const db = await openThumbDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index('mode');
      const req = idx.openKeyCursor(IDBKeyRange.only(mode));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        store.delete(cursor.primaryKey);
        cursor.continue();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
