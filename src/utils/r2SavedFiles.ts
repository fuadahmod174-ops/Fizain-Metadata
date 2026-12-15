import type { TargetFormat } from '../lib/firebase';
import type { ExtractedMetadataItem, StockPlatformId } from './csvExporter';
import type { SavedR2ZipArchive } from './r2SessionManager';
import {
  cleanupR2TempSession,
  fetchJsonFromR2TempSession,
  uploadJsonToR2TempSession,
} from './r2TempStorage';

const SAVED_EXPORTS_CACHE_PREFIX = 'fizain_r2_saved_exports_v1_';
const SAVED_EXT_QUOTA_PREFIX = 'fizain_r2_ext_quota_v1_';
const SAVED_DEVICE_ID_KEY = 'fizain_saved_device_id_v1';
const SAVED_INDEX_DOC_ID = '__saved_index.json';
const EXT_QUOTA_DOC_ID = '__extension_quota.json';
const EXPORT_RESULTS_DOC_ID = '__results.json';

export const R2_EXTENDED_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface SavedGeneratedExport {
  id: string;
  exportSessionId: string;
  mode: 'image' | 'video';
  folderName: string;
  itemCount: number;
  platforms: StockPlatformId[];
  targetFormats: TargetFormat[];
  zips: SavedR2ZipArchive[];
  totalSize: number;
  csvCount: number;
  durationSeconds: number;
  createdAt: number;
  expiresAt: number;
  extended24h?: boolean;
  extendedAt?: number;
}

export interface DailyExtensionQuota {
  dateKey: string;
  extendedExportId: string;
  extendedFilename: string;
  extendedAt: number;
}

export function getTodayDateKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getOrCreateDeviceScopeId(): string {
  try {
    const existing = localStorage.getItem(SAVED_DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const created = `guest_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    localStorage.setItem(SAVED_DEVICE_ID_KEY, created);
    return created;
  } catch {
    return 'guest_default';
  }
}

function resolveScope(uid?: string): string {
  if (uid && uid.trim()) {
    return uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  }
  return getOrCreateDeviceScopeId();
}

function getIndexSessionId(scope: string): string {
  return `fizain-saved-idx-${scope}`;
}

function getCacheKey(scope: string): string {
  return `${SAVED_EXPORTS_CACHE_PREFIX}${scope}`;
}

function getQuotaCacheKey(scope: string): string {
  return `${SAVED_EXT_QUOTA_PREFIX}${scope}`;
}

function readLocalSavedCache(scope: string): SavedGeneratedExport[] {
  try {
    const raw = localStorage.getItem(getCacheKey(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedGeneratedExport[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalSavedCache(scope: string, list: SavedGeneratedExport[]): void {
  try {
    localStorage.setItem(getCacheKey(scope), JSON.stringify(list));
  } catch {
    // ignore storage quota
  }
}

function readLocalQuotaCache(scope: string): DailyExtensionQuota | null {
  try {
    const raw = localStorage.getItem(getQuotaCacheKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DailyExtensionQuota;
    if (!parsed?.dateKey || parsed.dateKey !== getTodayDateKey()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalQuotaCache(scope: string, quota: DailyExtensionQuota | null): void {
  try {
    if (!quota) {
      localStorage.removeItem(getQuotaCacheKey(scope));
    } else {
      localStorage.setItem(getQuotaCacheKey(scope), JSON.stringify(quota));
    }
  } catch {
    // ignore storage quota
  }
}

function normalizeSavedList(list: SavedGeneratedExport[]): {
  active: SavedGeneratedExport[];
  expired: SavedGeneratedExport[];
} {
  const now = Date.now();
  const byId = new Map<string, SavedGeneratedExport>();
  for (const item of list) {
    if (!item || !item.id || !item.exportSessionId || !Array.isArray(item.zips) || item.zips.length === 0) {
      continue;
    }
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
    } else if (item.expiresAt > existing.expiresAt || item.createdAt > existing.createdAt) {
      byId.set(item.id, item);
    }
  }

  const active: SavedGeneratedExport[] = [];
  const expired: SavedGeneratedExport[] = [];
  for (const item of byId.values()) {
    if (item.expiresAt <= now) {
      expired.push(item);
    } else {
      active.push(item);
    }
  }

  active.sort((a, b) => b.createdAt - a.createdAt);
  return { active, expired };
}

async function syncIndexToR2(scope: string, list: SavedGeneratedExport[]): Promise<boolean> {
  writeLocalSavedCache(scope, list);
  return uploadJsonToR2TempSession(getIndexSessionId(scope), SAVED_INDEX_DOC_ID, list, false);
}

export function loadLocalSavedExports(uid?: string): SavedGeneratedExport[] {
  const scope = resolveScope(uid);
  const { active } = normalizeSavedList(readLocalSavedCache(scope));
  return active;
}

export function loadLocalDailyQuota(uid?: string): DailyExtensionQuota | null {
  const scope = resolveScope(uid);
  return readLocalQuotaCache(scope);
}

export async function loadDailyQuotaFromR2(uid?: string): Promise<DailyExtensionQuota | null> {
  const scope = resolveScope(uid);
  const today = getTodayDateKey();
  const local = readLocalQuotaCache(scope);
  const remote = await fetchJsonFromR2TempSession<DailyExtensionQuota>(
    getIndexSessionId(scope),
    EXT_QUOTA_DOC_ID
  );
  const validRemote = remote && remote.dateKey === today ? remote : null;
  const validLocal = local && local.dateKey === today ? local : null;
  const chosen = validRemote || validLocal || null;
  writeLocalQuotaCache(scope, chosen);
  return chosen;
}

export async function loadSavedExportsFromR2(uid?: string): Promise<SavedGeneratedExport[]> {
  const scope = resolveScope(uid);
  const local = readLocalSavedCache(scope);
  const guestScope = uid ? getOrCreateDeviceScopeId() : null;
  const guestLocal = guestScope && guestScope !== scope ? readLocalSavedCache(guestScope) : [];

  const remote = await fetchJsonFromR2TempSession<SavedGeneratedExport[]>(
    getIndexSessionId(scope),
    SAVED_INDEX_DOC_ID
  );

  const combined = [...(Array.isArray(remote) ? remote : []), ...local, ...guestLocal];
  const { active, expired } = normalizeSavedList(combined);

  if (expired.length > 0) {
    for (const exp of expired) {
      void cleanupR2TempSession(exp.exportSessionId);
    }
  }

  if (guestLocal.length > 0 && guestScope && guestScope !== scope) {
    writeLocalSavedCache(guestScope, []);
  }

  const remoteCount = Array.isArray(remote) ? remote.length : -1;
  if (expired.length > 0 || active.length !== remoteCount || guestLocal.length > 0) {
    void syncIndexToR2(scope, active);
  } else {
    writeLocalSavedCache(scope, active);
  }

  return active;
}

export async function saveGeneratedExportToR2Index(
  entry: SavedGeneratedExport,
  results: ExtractedMetadataItem[],
  uid?: string
): Promise<SavedGeneratedExport[]> {
  const scope = resolveScope(uid);

  const cleanedResults = results.map((r) => ({
    ...r,
    mediaStorageId: undefined,
  }));

  await uploadJsonToR2TempSession(
    entry.exportSessionId,
    EXPORT_RESULTS_DOC_ID,
    cleanedResults,
    false
  );

  const existingRemote = await fetchJsonFromR2TempSession<SavedGeneratedExport[]>(
    getIndexSessionId(scope),
    SAVED_INDEX_DOC_ID
  );
  const existingLocal = readLocalSavedCache(scope);

  const { active, expired } = normalizeSavedList([
    entry,
    ...(Array.isArray(existingRemote) ? existingRemote : []),
    ...existingLocal,
  ]);

  if (expired.length > 0) {
    for (const exp of expired) {
      void cleanupR2TempSession(exp.exportSessionId);
    }
  }

  await syncIndexToR2(scope, active);
  return active;
}

export async function extendSavedExportTo24h(
  entry: SavedGeneratedExport,
  uid?: string
): Promise<{ exports: SavedGeneratedExport[]; quota: DailyExtensionQuota }> {
  const scope = resolveScope(uid);
  const today = getTodayDateKey();
  const currentQuota = await loadDailyQuotaFromR2(uid);

  if (currentQuota && currentQuota.dateKey === today) {
    throw new Error(
      `Daily 24-hour limit already used today for "${currentQuota.extendedFilename}". Only one file per day can be extended.`
    );
  }

  const now = Date.now();
  const newExpiresAt = now + R2_EXTENDED_RETENTION_MS;

  const existingLocal = readLocalSavedCache(scope);
  const existingRemote = await fetchJsonFromR2TempSession<SavedGeneratedExport[]>(
    getIndexSessionId(scope),
    SAVED_INDEX_DOC_ID
  );
  const merged = [...(Array.isArray(existingRemote) ? existingRemote : []), ...existingLocal];
  const { active } = normalizeSavedList(merged);

  const updated = active.map((item) =>
    item.id === entry.id
      ? {
          ...item,
          expiresAt: newExpiresAt,
          extended24h: true,
          extendedAt: now,
        }
      : item
  );

  const quota: DailyExtensionQuota = {
    dateKey: today,
    extendedExportId: entry.id,
    extendedFilename: entry.zips[0]?.filename || entry.folderName,
    extendedAt: now,
  };

  writeLocalQuotaCache(scope, quota);
  await Promise.all([
    syncIndexToR2(scope, updated),
    uploadJsonToR2TempSession(getIndexSessionId(scope), EXT_QUOTA_DOC_ID, quota, false),
  ]);

  return { exports: updated, quota };
}

export async function deleteSavedExportFromR2(
  entry: SavedGeneratedExport,
  uid?: string
): Promise<SavedGeneratedExport[]> {
  const scope = resolveScope(uid);
  await cleanupR2TempSession(entry.exportSessionId);

  const existingLocal = readLocalSavedCache(scope);
  const existingRemote = await fetchJsonFromR2TempSession<SavedGeneratedExport[]>(
    getIndexSessionId(scope),
    SAVED_INDEX_DOC_ID
  );
  const merged = [...(Array.isArray(existingRemote) ? existingRemote : []), ...existingLocal].filter(
    (item) => item.id !== entry.id
  );
  const { active } = normalizeSavedList(merged);
  await syncIndexToR2(scope, active);
  return active;
}

export async function clearAllSavedExportsFromR2(
  entries: SavedGeneratedExport[],
  uid?: string
): Promise<void> {
  const scope = resolveScope(uid);
  await Promise.all(entries.map((entry) => cleanupR2TempSession(entry.exportSessionId)));
  await syncIndexToR2(scope, []);
}

export async function fetchSavedExportResultsFromR2(
  exportSessionId: string
): Promise<ExtractedMetadataItem[] | null> {
  return fetchJsonFromR2TempSession<ExtractedMetadataItem[]>(
    exportSessionId,
    EXPORT_RESULTS_DOC_ID
  );
}
