import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LogIn,
  LogOut,
  CheckCircle2,
  Images,
  Film,
  WifiOff,
  RefreshCw,
  AlertTriangle,
  Archive,
  Layers,
  Clock,
  ShieldCheck,
  Trash2,
  X,
  Cloud,
} from 'lucide-react';
import {
  auth,
  onAuthStateChanged,
  signInWithGoogle,
  signInWithGoogleForDesktop,
  signInWithGoogleCredentialTokens,
  signOutUser,
  syncUserProfile,
  recordExportBatch,
  fetchRecentBatches,
  deleteBatchRecord,
  fetchUserApiKeys,
  saveUserApiKey,
  updateUserApiKey,
  deleteUserApiKey,
  fetchUserSettings,
  saveUserSettings,
  type User,
  type BatchRecord,
  type TargetFormat,
  type VideoTargetFormat,
} from './lib/firebase';
import { FREE_PROVIDER_IDS, type ConnectedKey, type ProviderId } from './data/models';
import {
  downloadSelectedPlatformCsvs,
  makeSeoFilenameFromTitle,
  triggerBlobDownload,
  type ExtractedMetadataItem,
  type StockPlatformId,
} from './utils/csvExporter';
import {
  clearInMemoryMediaForMode,
  clearModeMediaFromStorage,
  deleteMediaFilesFromStorage,
  makeMediaStorageId,
  registerSessionFilePointer,
  setActiveR2SessionForMode,
  startR2SessionForMode,
  uploadFolderFilesToR2InBackground,
  waitForSessionUploads,
} from './utils/mediaStorage';
import {
  checkR2WorkerHealth,
  cleanupR2TempSession,
  createR2ExportSessionId,
  createR2TempSessionId,
  downloadFileFromR2TempSession,
  uploadFileToR2TempSession,
} from './utils/r2TempStorage';
import {
  clearSessionPointer,
  deleteR2PersistedSession,
  R2_RETENTION_MS,
  R2_RETENTION_SECONDS,
  restoreR2SessionForMode,
  syncSessionManifestToR2,
  type R2PersistedSession,
  type R2SessionFileMeta,
  type SavedR2ZipArchive,
} from './utils/r2SessionManager';
import {
  clearAllSavedExportsFromR2,
  deleteSavedExportFromR2,
  extendSavedExportTo24h,
  fetchSavedExportResultsFromR2,
  loadDailyQuotaFromR2,
  loadLocalDailyQuota,
  loadLocalSavedExports,
  loadSavedExportsFromR2,
  saveGeneratedExportToR2Index,
  type DailyExtensionQuota,
  type SavedGeneratedExport,
} from './utils/r2SavedFiles';
import {
  clearImagePreviewCache,
  getDetectedFileName,
  getDetectedFileSize,
  prewarmImagePreviewsInBrowserMemory,
  type DetectedImageFile,
} from './utils/imageProcessor';
import {
  clearPersistedThumbsForMode,
  deletePersistedThumb,
} from './utils/previewThumbStore';
import type { DetectedVideoFile } from './utils/videoProcessor';
import {
  runHighSpeedBatch,
  type BatchInputFile,
  type FailedBatchFile,
  type LogEntry,
} from './utils/batchRunner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginGate } from './components/LoginGate';
import { ModelPoolSection } from './components/ModelPoolSection';
import { FolderExportSection } from './components/FolderExportSection';
import { VideoExportSection, VIDEO_FORMAT_OPTIONS } from './components/VideoExportSection';
import { DashboardSection } from './components/DashboardSection';
import { SavedFilesSection } from './components/SavedFilesSection';
import { PrivacyPolicyPage, TermsOfServicePage } from './components/LegalPages';

const KEYS_STORAGE_PREFIX = 'fizainmetadata_keys_v1_';
const LEGACY_KEYS_STORAGE_PREFIX = 'crimsonstock_keys_v1_';

type WorkspaceMode = 'image' | 'video';

function toBatchInputs(items: Array<DetectedImageFile | DetectedVideoFile>): BatchInputFile[] {
  return items.map((item) => ({
    file: item.file,
    storageId: item.storageId,
    name: getDetectedFileName(item),
    size: getDetectedFileSize(item),
    mimeType: item.file?.type || item.mimeType || 'application/octet-stream',
  }));
}

function metaToDetectedFiles(
  sessionId: string,
  metaFiles: R2SessionFileMeta[]
): Array<DetectedImageFile & DetectedVideoFile> {
  return metaFiles.map((f) => ({
    relativePath: f.relativePath || f.name,
    storageId: f.storageId,
    name: f.name,
    size: f.size,
    mimeType: f.mimeType,
    r2Key: f.r2Key || `temp/${sessionId}/${f.storageId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100)}`,
    uploaded: f.uploaded,
  }));
}

const ALL_IMAGE_TARGET_FORMATS: TargetFormat[] = [
  'original',
  'eps',
  'ai',
  'svg',
  'pdf',
  'psd',
  'png',
  'jpg',
  'tiff',
  'zip',
];

const ALL_VIDEO_TARGET_FORMATS: VideoTargetFormat[] = VIDEO_FORMAT_OPTIONS.map((o) => o.id);

const ALL_PLATFORMS: StockPlatformId[] = [
  'adobe_stock',
  'shutterstock',
  'istock',
  'getty_images',
  'freepik',
  'vecteezy',
  'dreamstime',
  'miricanvas',
  'canva',
  'rf123',
  'depositphotos',
  'alamy',
  'pngtree',
  'pikbest',
  'pond5',
  'envato',
  'bigstock',
  'others',
];

declare global {
  interface Window {
    fizainDesktop?: {
      isDesktop: boolean;
      startGoogleLogin: () => Promise<{ ok?: boolean; error?: string }>;
      retryConnection?: () => Promise<void>;
    };
    __fizainReceiveDesktopGoogleAuth?: (payload: {
      idToken?: string;
      accessToken?: string;
    }) => Promise<boolean>;
  }
}

function getValidatedDesktopAuthPort(): number | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('desktop_auth_port') || '';
    if (!/^\d{4,5}$/.test(raw)) return null;
    const port = Number(raw);
    return port >= 1024 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

function DesktopAuthHandoffScreen({ port }: { port: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleContinue = async () => {
    setBusy(true);
    setError(null);
    try {
      const { idToken, accessToken } = await signInWithGoogleForDesktop();
      const target = `http://127.0.0.1:${port}/auth-callback?idToken=${encodeURIComponent(
        idToken
      )}&accessToken=${encodeURIComponent(accessToken)}`;
      window.location.assign(target);
    } catch (err: unknown) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Google Sign-In cancelled or failed.');
    }
  };

  return (
    <div className="min-h-screen bg-obsidian-grid flex items-center justify-center p-4">
      <div className="surface-3d rounded-2xl max-w-md w-full p-6 text-center space-y-4">
        <img
          src="https://pub-0aeedf74b11f495ebe9f5f3387ba9fea.r2.dev/Fezain%20Metadata%20%20Logo-01.svg"
          alt="Fizain Metadata"
          className="w-12 h-12 rounded-xl object-contain mx-auto"
        />
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold text-white">Sign in to Fizain Metadata Desktop</h1>
          <p className="text-xs text-zinc-400">
            Choose the Google account signed into your browser to log into the desktop app.
          </p>
        </div>
        {error && (
          <div className="rounded-lg bg-red-950/50 border border-red-700/50 px-3 py-2 text-xs text-red-200">
            {error}
          </div>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleContinue()}
          className="btn-3d-red w-full py-2.5 px-4 rounded-xl text-sm font-bold text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
        >
          <LogIn className="w-4 h-4" />
          <span>{busy ? 'Opening Google Sign-In...' : 'Continue with Google'}</span>
        </button>
      </div>
    </div>
  );
}

type ActivePage = 'workspace' | 'saved' | 'privacy' | 'terms';

function resolveActivePageFromHash(): ActivePage {
  if (typeof window === 'undefined') return 'workspace';
  const h = window.location.hash.toLowerCase();
  if (h === '#saved-files') return 'saved';
  if (h === '#privacy-policy' || h === '#privacy') return 'privacy';
  if (h === '#terms-of-service' || h === '#terms') return 'terms';
  return 'workspace';
}

const EXPORT_PREFS_STORAGE_KEY = 'fizainmetadata_export_output_v1';
const ACCOUNT_SETTINGS_PREFIX = 'fizainmetadata_account_settings_v1_';
const LAST_UID_STORAGE_KEY = 'fizainmetadata_last_uid_v1';
const AUTH_HINT_STORAGE_KEY = 'fizainmetadata_was_signed_in_v1';

interface AccountSettings {
  workspaceMode: WorkspaceMode;
  selectedPlatforms: StockPlatformId[];
  targetFormats: TargetFormat[];
  includeExif: boolean;
  videoSelectedPlatforms: StockPlatformId[];
  videoTargetFormats: VideoTargetFormat[];
  videoIncludeExif: boolean;
  useServerFallback: boolean;
}

const DEFAULT_PLATFORMS: StockPlatformId[] = [
  'adobe_stock',
  'shutterstock',
  'istock',
  'freepik',
];

const DEFAULT_ACCOUNT_SETTINGS: AccountSettings = {
  workspaceMode: 'image',
  selectedPlatforms: DEFAULT_PLATFORMS,
  targetFormats: ['original'],
  includeExif: true,
  videoSelectedPlatforms: DEFAULT_PLATFORMS,
  videoTargetFormats: ['original'],
  videoIncludeExif: true,
  useServerFallback: true,
};

const VALID_PLATFORM_SET = new Set<string>(ALL_PLATFORMS);
const VALID_IMAGE_FORMAT_SET = new Set<string>(ALL_IMAGE_TARGET_FORMATS);
const VALID_VIDEO_FORMAT_SET = new Set<string>(ALL_VIDEO_TARGET_FORMATS);

function sanitizeAccountSettings(
  raw: Partial<Record<keyof AccountSettings, unknown>> | null | undefined
): AccountSettings {
  if (!raw || typeof raw !== 'object') return DEFAULT_ACCOUNT_SETTINGS;

  const filterList = <T extends string>(arr: unknown, validSet: Set<string>, fallback: T[]): T[] => {
    if (!Array.isArray(arr)) return fallback;
    const unique = Array.from(
      new Set(arr.filter((v): v is T => typeof v === 'string' && validSet.has(v)))
    );
    return unique.length > 0 ? unique : fallback;
  };

  return {
    workspaceMode: raw.workspaceMode === 'video' ? 'video' : 'image',
    selectedPlatforms: filterList<StockPlatformId>(
      raw.selectedPlatforms,
      VALID_PLATFORM_SET,
      DEFAULT_PLATFORMS
    ),
    targetFormats: filterList<TargetFormat>(
      raw.targetFormats,
      VALID_IMAGE_FORMAT_SET,
      ['original']
    ),
    includeExif: typeof raw.includeExif === 'boolean' ? raw.includeExif : true,
    videoSelectedPlatforms: filterList<StockPlatformId>(
      raw.videoSelectedPlatforms,
      VALID_PLATFORM_SET,
      DEFAULT_PLATFORMS
    ),
    videoTargetFormats: filterList<VideoTargetFormat>(
      raw.videoTargetFormats,
      VALID_VIDEO_FORMAT_SET,
      ['original']
    ),
    videoIncludeExif: typeof raw.videoIncludeExif === 'boolean' ? raw.videoIncludeExif : true,
    useServerFallback: typeof raw.useServerFallback === 'boolean' ? raw.useServerFallback : true,
  };
}

function loadLocalAccountSettings(uid: string): AccountSettings | null {
  try {
    const raw = localStorage.getItem(`${ACCOUNT_SETTINGS_PREFIX}${uid}`);
    if (!raw) return null;
    return sanitizeAccountSettings(JSON.parse(raw) as Partial<AccountSettings>);
  } catch {
    return null;
  }
}

function saveLocalAccountSettings(uid: string, settings: AccountSettings): void {
  try {
    localStorage.setItem(`${ACCOUNT_SETTINGS_PREFIX}${uid}`, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function loadInitialAccountSettings(): AccountSettings {
  try {
    const lastUid = localStorage.getItem(LAST_UID_STORAGE_KEY);
    if (lastUid) {
      const perAccount = loadLocalAccountSettings(lastUid);
      if (perAccount) return perAccount;
    }
    const raw = localStorage.getItem(EXPORT_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { imageExif?: boolean; videoExif?: boolean };
      return {
        ...DEFAULT_ACCOUNT_SETTINGS,
        includeExif: typeof parsed.imageExif === 'boolean' ? parsed.imageExif : true,
        videoIncludeExif: typeof parsed.videoExif === 'boolean' ? parsed.videoExif : true,
      };
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_ACCOUNT_SETTINGS;
}

function WorkspaceApp() {
  const initialSettings = useMemo(() => loadInitialAccountSettings(), []);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [hasCachedAuthHint, setHasCachedAuthHint] = useState<boolean>(() => {
    try {
      return localStorage.getItem(AUTH_HINT_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [activePage, setActivePage] = useState<ActivePage>(resolveActivePageFromHash);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(initialSettings.workspaceMode);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [offlineDismissed, setOfflineDismissed] = useState(false);

  const [hasServerGeminiKey, setHasServerGeminiKey] = useState(false);
  const [useServerFallback, setUseServerFallback] = useState(initialSettings.useServerFallback);
  const [connectedKeys, setConnectedKeys] = useState<ConnectedKey[]>([]);

  // Image CSV workspace state
  const [files, setFiles] = useState<DetectedImageFile[]>([]);
  const [folderName, setFolderName] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<StockPlatformId[]>(
    initialSettings.selectedPlatforms
  );
  const [targetFormats, setTargetFormats] = useState<TargetFormat[]>(initialSettings.targetFormats);
  const [includeCsv, setIncludeCsv] = useState(true);
  const [includeExif, setIncludeExif] = useState<boolean>(initialSettings.includeExif);
  const [batchTotalFiles, setBatchTotalFiles] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [retriesCount, setRetriesCount] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [autoCleanSeconds, setAutoCleanSeconds] = useState<number | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [results, setResults] = useState<ExtractedMetadataItem[]>([]);
  const [savedZips, setSavedZips] = useState<SavedR2ZipArchive[]>([]);
  const [failedFiles, setFailedFiles] = useState<FailedBatchFile[]>([]);

  // Video CSV workspace state
  const [videoFiles, setVideoFiles] = useState<DetectedVideoFile[]>([]);
  const [videoFolderName, setVideoFolderName] = useState('');
  const [videoSelectedPlatforms, setVideoSelectedPlatforms] = useState<StockPlatformId[]>(
    initialSettings.videoSelectedPlatforms
  );
  const [videoTargetFormats, setVideoTargetFormats] = useState<VideoTargetFormat[]>(
    initialSettings.videoTargetFormats
  );
  const [videoIncludeCsv, setVideoIncludeCsv] = useState(true);
  const [videoIncludeExif, setVideoIncludeExif] = useState<boolean>(
    initialSettings.videoIncludeExif
  );
  const [videoBatchTotalFiles, setVideoBatchTotalFiles] = useState(0);
  const [videoProcessedCount, setVideoProcessedCount] = useState(0);
  const [videoRetriesCount, setVideoRetriesCount] = useState(0);
  const [videoElapsedSeconds, setVideoElapsedSeconds] = useState(0);
  const [videoAutoCleanSeconds, setVideoAutoCleanSeconds] = useState<number | null>(null);
  const [videoLogs, setVideoLogs] = useState<LogEntry[]>([]);
  const [videoResults, setVideoResults] = useState<ExtractedMetadataItem[]>([]);
  const [videoSavedZips, setVideoSavedZips] = useState<SavedR2ZipArchive[]>([]);
  const [videoFailedFiles, setVideoFailedFiles] = useState<FailedBatchFile[]>([]);

  const [activeJobMode, setActiveJobMode] = useState<WorkspaceMode | null>(null);
  const [uploadProgressByMode, setUploadProgressByMode] = useState<
    Record<WorkspaceMode, { done: number; total: number } | null>
  >({
    image: null,
    video: null,
  });
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{
    done: number;
    total: number;
    currentFilename: string;
  } | null>(null);
  const [recentBatches, setRecentBatches] = useState<BatchRecord[]>([]);
  const [savedExports, setSavedExports] = useState<SavedGeneratedExport[]>(() =>
    loadLocalSavedExports()
  );
  const [dailyQuota, setDailyQuota] = useState<DailyExtensionQuota | null>(() =>
    loadLocalDailyQuota()
  );
  const [pendingDeleteTarget, setPendingDeleteTarget] = useState<
    SavedGeneratedExport | 'all' | null
  >(null);
  const [pendingExtendTarget, setPendingExtendTarget] = useState<SavedGeneratedExport | null>(
    null
  );
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);
  const [isRefreshingSaved, setIsRefreshingSaved] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [exportCompletePopup, setExportCompletePopup] = useState<{
    filenames: string[];
    savedToCloud: boolean;
    inSavedFiles: boolean;
    cloudError?: string;
    fileCount: number;
    embeddedMediaCount: number;
    isVideo: boolean;
  } | null>(null);
  const [r2HealthError, setR2HealthError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const autoCleanTimersRef = useRef<Record<WorkspaceMode, number | null>>({
    image: null,
    video: null,
  });
  const uploadTokenRef = useRef<Record<WorkspaceMode, number>>({
    image: 0,
    video: 0,
  });
  const r2SessionRef = useRef<Record<WorkspaceMode, R2PersistedSession | null>>({
    image: null,
    video: null,
  });
  const pendingResumeRef = useRef<Record<WorkspaceMode, BatchInputFile[] | null>>({
    image: null,
    video: null,
  });
  const [resumeTick, setResumeTick] = useState(0);
  const lastManifestSyncAtRef = useRef<Record<WorkspaceMode, number>>({
    image: 0,
    video: 0,
  });
  const activeAuthUidRef = useRef<string | null>(null);
  const settingsHydratedUidRef = useRef<string | null>(null);
  const lastSavedSettingsJsonRef = useRef<string>('');
  const settingsSaveTimerRef = useRef<number | null>(null);
  const outputPrefsRef = useRef<Record<WorkspaceMode, { includeCsv: boolean; includeExif: boolean }>>({
    image: { includeCsv, includeExif },
    video: { includeCsv: videoIncludeCsv, includeExif: videoIncludeExif },
  });
  outputPrefsRef.current = {
    image: { includeCsv, includeExif },
    video: { includeCsv: videoIncludeCsv, includeExif: videoIncludeExif },
  };
  const liveFilesRef = useRef<Record<WorkspaceMode, Array<DetectedImageFile | DetectedVideoFile>>>({
    image: files,
    video: videoFiles,
  });
  liveFilesRef.current = {
    image: files,
    video: videoFiles,
  };
  const handleDownloadCsvsForModeRef = useRef<
    | ((
        mode: WorkspaceMode,
        itemsToExport?: ExtractedMetadataItem[],
        durationOverride?: number,
        options?: { keepRawOnFailed?: boolean; sourceFiles?: BatchInputFile[] }
      ) => Promise<void>)
    | null
  >(null);

  const applyAccountSettingsToState = useCallback((settings: AccountSettings) => {
    setWorkspaceMode(settings.workspaceMode);
    setSelectedPlatforms(settings.selectedPlatforms);
    setTargetFormats(settings.targetFormats);
    setIncludeExif(settings.includeExif);
    setIncludeCsv(true);
    setVideoSelectedPlatforms(settings.videoSelectedPlatforms);
    setVideoTargetFormats(settings.videoTargetFormats);
    setVideoIncludeExif(settings.videoIncludeExif);
    setVideoIncludeCsv(true);
    setUseServerFallback(settings.useServerFallback);
  }, []);

  useEffect(() => {
    const probeStorageHealth = () => {
      void checkR2WorkerHealth().then((h) => {
        setR2HealthError(h.ok ? null : h.error || 'Cloud storage Worker unavailable.');
      });
    };

    const onOnline = () => {
      setIsOnline(true);
      setOfflineDismissed(false);
      fetch('/api/server-capabilities')
        .then((r) => r.json())
        .then((data: { hasServerGeminiKey?: boolean }) => {
          setHasServerGeminiKey(Boolean(data.hasServerGeminiKey));
        })
        .catch(() => {});
      probeStorageHealth();
    };
    const onOffline = () => {
      setIsOnline(false);
      setOfflineDismissed(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    window.__fizainReceiveDesktopGoogleAuth = async ({ idToken, accessToken }) => {
      try {
        await signInWithGoogleCredentialTokens(idToken, accessToken);
        return true;
      } catch (err) {
        console.error('Desktop credential sign-in failed:', err);
        return false;
      }
    };

    if (navigator.onLine) {
      fetch('/api/server-capabilities')
        .then((r) => r.json())
        .then((data: { hasServerGeminiKey?: boolean }) => {
          setHasServerGeminiKey(Boolean(data.hasServerGeminiKey));
        })
        .catch(() => setHasServerGeminiKey(false));
      probeStorageHealth();
    }

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      delete window.__fizainReceiveDesktopGoogleAuth;
    };
  }, []);

  const persistLocalKeys = useCallback(
    (uid: string | undefined, next: ConnectedKey[]) => {
      if (!uid) return;
      try {
        localStorage.setItem(`${KEYS_STORAGE_PREFIX}${uid}`, JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
    },
    []
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      if (settingsSaveTimerRef.current !== null) {
        window.clearTimeout(settingsSaveTimerRef.current);
        settingsSaveTimerRef.current = null;
      }
      activeAuthUidRef.current = currentUser?.uid ?? null;
      settingsHydratedUidRef.current = null;

      setUser(currentUser);
      setAuthReady(true);
      if (currentUser) {
        setHasCachedAuthHint(true);
        try {
          localStorage.setItem(AUTH_HINT_STORAGE_KEY, '1');
          localStorage.setItem(LAST_UID_STORAGE_KEY, currentUser.uid);
        } catch {
          // ignore storage errors
        }
        setShowLoginModal(false);

        // Immediately apply this account's cached settings (or clean defaults — never leak previous account)
        const localSettings = loadLocalAccountSettings(currentUser.uid);
        applyAccountSettingsToState(localSettings ?? DEFAULT_ACCOUNT_SETTINGS);
        lastSavedSettingsJsonRef.current = localSettings ? JSON.stringify(localSettings) : '';

        let localCached: ConnectedKey[] = [];
        try {
          const raw =
            localStorage.getItem(`${KEYS_STORAGE_PREFIX}${currentUser.uid}`) ||
            localStorage.getItem(`${LEGACY_KEYS_STORAGE_PREFIX}${currentUser.uid}`);
          if (raw) {
            const parsed = JSON.parse(raw) as ConnectedKey[];
            if (Array.isArray(parsed)) {
              localCached = parsed.filter(
                (k) =>
                  k &&
                  typeof k.apiKey === 'string' &&
                  k.apiKey.trim() &&
                  FREE_PROVIDER_IDS.has(k.providerId)
              );
            }
          }
        } catch {
          localCached = [];
        }

        if (localCached.length > 0) {
          setConnectedKeys(localCached);
        }

        try {
          await syncUserProfile(currentUser);
          const [cloudRecords, history, cloudSettings] = await Promise.all([
            fetchUserApiKeys(currentUser.uid),
            fetchRecentBatches(currentUser.uid),
            fetchUserSettings(currentUser.uid).catch((settingsErr) => {
              console.error('Failed to load saved account settings:', settingsErr);
              return null;
            }),
          ]);
          if (activeAuthUidRef.current !== currentUser.uid) return;

          setRecentBatches(history);

          if (cloudSettings) {
            const sanitized = sanitizeAccountSettings(cloudSettings);
            applyAccountSettingsToState(sanitized);
            saveLocalAccountSettings(currentUser.uid, sanitized);
            lastSavedSettingsJsonRef.current = JSON.stringify(sanitized);
          } else {
            lastSavedSettingsJsonRef.current = '';
          }
          settingsHydratedUidRef.current = currentUser.uid;

          const cloudKeys: ConnectedKey[] = cloudRecords
            .filter((rec) => FREE_PROVIDER_IDS.has(rec.providerId))
            .map((rec) => ({
              id: rec.id,
              providerId: rec.providerId as ProviderId,
              modelId: rec.modelId,
              label: rec.label,
              apiKey: rec.apiKey,
              customBaseUrl: rec.customBaseUrl,
              customModelName: rec.customModelName,
              enabled: rec.enabled,
              status: 'ready',
              requestsSucceeded: 0,
            }));

          const cloudIds = new Set(cloudKeys.map((k) => k.id));
          const cloudFingerprints = new Set(
            cloudKeys.map((k) => `${k.providerId}|${k.modelId}|${k.apiKey}`)
          );

          const localOnly = localCached.filter(
            (lk) =>
              !cloudIds.has(lk.id) &&
              !cloudFingerprints.has(`${lk.providerId}|${lk.modelId}|${lk.apiKey}`)
          );

          if (localOnly.length > 0) {
            const migrated = await Promise.all(
              localOnly.map(async (item) => {
                try {
                  const savedId = await saveUserApiKey(currentUser.uid, item);
                  return {
                    ...item,
                    id: savedId,
                    status: 'ready' as const,
                  };
                } catch (syncErr) {
                  console.error('Failed to migrate local key to Firestore:', syncErr);
                  return null;
                }
              })
            );
            for (const m of migrated) {
              if (m) cloudKeys.push(m);
            }
          }

          if (activeAuthUidRef.current !== currentUser.uid) return;
          setConnectedKeys(cloudKeys);
          persistLocalKeys(currentUser.uid, cloudKeys);
        } catch (err) {
          console.error(err);
          if (activeAuthUidRef.current === currentUser.uid) {
            settingsHydratedUidRef.current = currentUser.uid;
          }
        }
        void Promise.all([
          loadSavedExportsFromR2(currentUser.uid),
          loadDailyQuotaFromR2(currentUser.uid),
        ]).then(([list, quota]) => {
          setSavedExports(list);
          setDailyQuota(quota);
        });
      } else {
        setHasCachedAuthHint(false);
        lastSavedSettingsJsonRef.current = '';
        try {
          localStorage.removeItem(AUTH_HINT_STORAGE_KEY);
          localStorage.removeItem(LAST_UID_STORAGE_KEY);
        } catch {
          // ignore storage errors
        }
        applyAccountSettingsToState(DEFAULT_ACCOUNT_SETTINGS);
        setConnectedKeys([]);
        setRecentBatches([]);
        void Promise.all([loadSavedExportsFromR2(undefined), loadDailyQuotaFromR2(undefined)]).then(
          ([list, quota]) => {
            setSavedExports(list);
            setDailyQuota(quota);
          }
        );
      }
    });
    return unsub;
  }, [applyAccountSettingsToState, persistLocalKeys]);

  const persistKeys = useCallback(
    (next: ConnectedKey[]) => {
      setConnectedKeys(next);
      persistLocalKeys(user?.uid, next);
    },
    [persistLocalKeys, user?.uid]
  );

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(null), 4500);
  }, []);

  const isAuthOpeningRef = useRef(false);
  const handleDirectGoogleLogin = useCallback(async () => {
    if (!isOnline) {
      setOfflineDismissed(false);
      return;
    }
    if (user || isAuthOpeningRef.current) return;
    isAuthOpeningRef.current = true;
    try {
      if (window.fizainDesktop?.startGoogleLogin) {
        const res = await window.fizainDesktop.startGoogleLogin();
        if (res && !res.ok && res.error) {
          showToast(res.error);
        }
        return;
      }
      await signInWithGoogle();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-blocked') {
        setShowLoginModal(true);
      } else if (
        code !== 'auth/popup-closed-by-user' &&
        code !== 'auth/cancelled-popup-request'
      ) {
        const msg = err instanceof Error ? err.message : 'Google Sign-In failed. Please try again.';
        showToast(msg);
      }
    } finally {
      isAuthOpeningRef.current = false;
    }
  }, [isOnline, user, showToast]);

  const cancelAutoClean = useCallback((mode: WorkspaceMode) => {
    const existing = autoCleanTimersRef.current[mode];
    if (existing !== null) {
      clearInterval(existing);
      autoCleanTimersRef.current[mode] = null;
    }
    if (mode === 'video') {
      setVideoAutoCleanSeconds(null);
    } else {
      setAutoCleanSeconds(null);
    }
  }, []);

  const navigateToPage = useCallback((page: ActivePage) => {
    setActivePage(page);
    try {
      const targetHash =
        page === 'saved'
          ? '#saved-files'
          : page === 'privacy'
            ? '#privacy-policy'
            : page === 'terms'
              ? '#terms-of-service'
              : '#workspace';
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      // ignore history errors
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => setActivePage(resolveActivePageFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        EXPORT_PREFS_STORAGE_KEY,
        JSON.stringify({ imageExif: includeExif, videoExif: videoIncludeExif })
      );
    } catch {
      // ignore storage errors
    }

    const uid = user?.uid;
    if (!uid || settingsHydratedUidRef.current !== uid) return;

    const currentSettings = sanitizeAccountSettings({
      workspaceMode,
      selectedPlatforms,
      targetFormats,
      includeExif,
      videoSelectedPlatforms,
      videoTargetFormats,
      videoIncludeExif,
      useServerFallback,
    });
    const serialized = JSON.stringify(currentSettings);
    saveLocalAccountSettings(uid, currentSettings);

    if (serialized === lastSavedSettingsJsonRef.current) return;

    if (settingsSaveTimerRef.current !== null) {
      window.clearTimeout(settingsSaveTimerRef.current);
    }
    settingsSaveTimerRef.current = window.setTimeout(() => {
      settingsSaveTimerRef.current = null;
      if (activeAuthUidRef.current !== uid) return;
      void saveUserSettings(uid, currentSettings)
        .then(() => {
          if (activeAuthUidRef.current === uid) {
            lastSavedSettingsJsonRef.current = serialized;
          }
        })
        .catch((err) => {
          console.error('Failed to persist account settings:', err);
        });
    }, 900);

    return () => {
      if (settingsSaveTimerRef.current !== null) {
        window.clearTimeout(settingsSaveTimerRef.current);
        settingsSaveTimerRef.current = null;
      }
    };
  }, [
    user?.uid,
    workspaceMode,
    selectedPlatforms,
    targetFormats,
    includeExif,
    videoSelectedPlatforms,
    videoTargetFormats,
    videoIncludeExif,
    useServerFallback,
  ]);

  const handleToggleIncludeCsv = useCallback(
    (mode: WorkspaceMode) => {
      const exifOn = mode === 'video' ? videoIncludeExif : includeExif;
      if (exifOn) {
        if (mode === 'video') {
          setVideoIncludeExif(false);
          setVideoIncludeCsv(true);
        } else {
          setIncludeExif(false);
          setIncludeCsv(true);
        }
        showToast('Switched to CSV Files only — EXIF and embedded files will be skipped.');
        return;
      }
      showToast('CSV Files only mode is active (original uploaded filenames, no EXIF/media).');
      if (mode === 'video') setVideoIncludeCsv(true);
      else setIncludeCsv(true);
    },
    [includeExif, showToast, videoIncludeExif]
  );

  const handleToggleIncludeExif = useCallback(
    (mode: WorkspaceMode) => {
      if (mode === 'video') {
        setVideoIncludeExif((prev) => {
          const next = !prev;
          if (next) setVideoIncludeCsv(true);
          return next;
        });
      } else {
        setIncludeExif((prev) => {
          const next = !prev;
          if (next) setIncludeCsv(true);
          return next;
        });
      }
    },
    []
  );

  const refreshSavedExports = useCallback(async () => {
    setIsRefreshingSaved(true);
    try {
      const [list, quota] = await Promise.all([
        loadSavedExportsFromR2(user?.uid),
        loadDailyQuotaFromR2(user?.uid),
      ]);
      setSavedExports(list);
      setDailyQuota(quota);
      setNowMs(Date.now());
    } finally {
      setIsRefreshingSaved(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    if (savedExports.length === 0) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      const expired = savedExports.filter((item) => item.expiresAt <= now);
      if (expired.length > 0) {
        for (const exp of expired) {
          void deleteSavedExportFromR2(exp, user?.uid).then((next) => setSavedExports(next));
        }
      }
    }, 1000);
    return () => clearInterval(id);
  }, [savedExports, user?.uid]);

  const resetModeWorkspaceUI = useCallback(
    (mode: WorkspaceMode) => {
      uploadTokenRef.current[mode] += 1;
      pendingResumeRef.current[mode] = null;
      r2SessionRef.current[mode] = null;
      clearSessionPointer(mode);
      cancelAutoClean(mode);
      setUploadProgressByMode((prev) => ({ ...prev, [mode]: null }));
      if (mode === 'video') {
        setVideoFiles([]);
        setVideoFolderName('');
        setVideoResults([]);
        setVideoSavedZips([]);
        setVideoFailedFiles([]);
        setVideoBatchTotalFiles(0);
        setVideoLogs([]);
        setVideoProcessedCount(0);
        setVideoRetriesCount(0);
        setVideoElapsedSeconds(0);
      } else {
        setFiles([]);
        setFolderName('');
        setResults([]);
        setSavedZips([]);
        setFailedFiles([]);
        setBatchTotalFiles(0);
        setLogs([]);
        setProcessedCount(0);
        setRetriesCount(0);
        setElapsedSeconds(0);
      }
    },
    [cancelAutoClean]
  );

  const clearExportSessionData = useCallback(
    (mode: WorkspaceMode, reason?: string) => {
      const existingSession = r2SessionRef.current[mode];
      resetModeWorkspaceUI(mode);
      void deleteR2PersistedSession(mode, existingSession?.sessionId, existingSession?.rawSessionId);
      void clearModeMediaFromStorage(mode);
      void clearPersistedThumbsForMode(mode);
      if (mode === 'image') {
        clearImagePreviewCache();
      }
      if (reason) {
        showToast(reason);
      }
    },
    [resetModeWorkspaceUI, showToast]
  );

  const startAutoCleanCountdown = useCallback(
    (mode: WorkspaceMode, initialSeconds = R2_RETENTION_SECONDS) => {
      cancelAutoClean(mode);
      const setCountdown = mode === 'video' ? setVideoAutoCleanSeconds : setAutoCleanSeconds;
      const label = mode === 'video' ? 'videos' : 'images';
      const expiresAt = Date.now() + Math.max(1, initialSeconds) * 1000;
      setCountdown(Math.max(1, initialSeconds));

      autoCleanTimersRef.current[mode] = window.setInterval(() => {
        const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
        if (remaining <= 0) {
          const activeTimer = autoCleanTimersRef.current[mode];
          if (activeTimer !== null) clearInterval(activeTimer);
          autoCleanTimersRef.current[mode] = null;
          setCountdown(null);
          clearExportSessionData(
            mode,
            `Removed saved ${label} after 1-hour retention window.`
          );
          return;
        }
        setCountdown(remaining);
      }, 1000);
    },
    [cancelAutoClean, clearExportSessionData]
  );

  const persistSessionUpdate = useCallback(
    (
      mode: WorkspaceMode,
      patch?: Partial<R2PersistedSession>,
      options?: { force?: boolean; keepalive?: boolean }
    ) => {
      const current = r2SessionRef.current[mode];
      if (!current) return;
      const updated: R2PersistedSession = {
        ...current,
        ...patch,
        updatedAt: Date.now(),
      };
      r2SessionRef.current[mode] = updated;
      const now = Date.now();
      const dynamicThrottleMs = Math.max(1200, Math.min(5000, updated.files.length * 2));
      if (options?.force || now - lastManifestSyncAtRef.current[mode] >= dynamicThrottleMs) {
        lastManifestSyncAtRef.current[mode] = now;
        void syncSessionManifestToR2(updated, Boolean(options?.keepalive));
      }
    },
    []
  );

  useEffect(() => {
    const onPageHide = () => {
      const imgSess = r2SessionRef.current.image;
      const vidSess = r2SessionRef.current.video;
      if (imgSess) void syncSessionManifestToR2({ ...imgSess, updatedAt: Date.now() }, true);
      if (vidSess) void syncSessionManifestToR2({ ...vidSess, updatedAt: Date.now() }, true);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      if (autoCleanTimersRef.current.image !== null) clearInterval(autoCleanTimersRef.current.image);
      if (autoCleanTimersRef.current.video !== null) clearInterval(autoCleanTimersRef.current.video);
      if (timerRef.current !== null) clearInterval(timerRef.current);
    };
  }, []);

  const userUidRef = useRef<string | undefined>(user?.uid);
  userUidRef.current = user?.uid;

  // Restore cloud R2 sessions across browser refresh without relying on browser storage
  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      const [imgRestored, vidRestored] = await Promise.all([
        restoreR2SessionForMode('image'),
        restoreR2SessionForMode('video'),
      ]);
      if (cancelled) return;

      let switchModeTo: WorkspaceMode | null = null;
      let shouldResume = false;

      if (imgRestored && uploadTokenRef.current.image === 0) {
        const s = imgRestored.session;
        if (s.status === 'completed') {
          if (s.savedZips && s.savedZips.length > 0) {
            const migratedEntry: SavedGeneratedExport = {
              id: `export_${s.sessionId}`,
              exportSessionId: s.sessionId,
              mode: 'image',
              folderName: s.folderName || 'Batch',
              itemCount: s.results.length,
              platforms: s.selectedPlatforms.length > 0 ? s.selectedPlatforms : ['adobe_stock'],
              targetFormats: s.targetFormats.length > 0 ? s.targetFormats : ['original'],
              zips: s.savedZips,
              totalSize: s.savedZips.reduce((sum, z) => sum + (z.size || 0), 0),
              csvCount: s.selectedPlatforms.length * Math.max(1, s.targetFormats.length),
              durationSeconds: s.elapsedSeconds || 0,
              createdAt: s.completedAt || s.createdAt || Date.now(),
              expiresAt: s.expiresAt || Date.now() + R2_RETENTION_MS,
            };
            void saveGeneratedExportToR2Index(migratedEntry, s.results, userUidRef.current).then(
              (list) => {
                setSavedExports(list);
              }
            );
          }
          resetModeWorkspaceUI('image');
        } else {
          r2SessionRef.current.image = s;
          setFolderName(s.folderName);
          if (s.selectedPlatforms.length > 0) setSelectedPlatforms(s.selectedPlatforms);
          if (s.targetFormats.length > 0) setTargetFormats(s.targetFormats);
          setResults(s.results);
          setSavedZips(s.savedZips ?? []);
          setBatchTotalFiles(s.files.length || s.results.length);
          setProcessedCount(s.results.length);
          setRetriesCount(s.retriesCount || 0);
          setElapsedSeconds(s.elapsedSeconds || 0);

          const detected = metaToDetectedFiles(s.sessionId, s.files);
          setFiles(detected);
          if (s.status === 'running') {
            const doneIds = new Set(s.results.map((r) => r.mediaStorageId).filter(Boolean));
            const remaining = toBatchInputs(
              detected.filter((item) => !item.storageId || !doneIds.has(item.storageId))
            );
            if (remaining.length > 0) {
              pendingResumeRef.current.image = remaining;
              switchModeTo = 'image';
              shouldResume = true;
              setLogs((prev) => [
                ...prev,
                {
                  id: `resume-img-${Date.now()}`,
                  timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
                  level: 'info',
                  message: `Resuming image extraction (${s.results.length}/${s.files.length} completed, ${remaining.length} remaining)...`,
                },
              ]);
            }
          }
        }
      }

      if (vidRestored && uploadTokenRef.current.video === 0) {
        const s = vidRestored.session;
        if (s.status === 'completed') {
          if (s.savedZips && s.savedZips.length > 0) {
            const migratedEntry: SavedGeneratedExport = {
              id: `export_${s.sessionId}`,
              exportSessionId: s.sessionId,
              mode: 'video',
              folderName: s.folderName || 'Batch',
              itemCount: s.results.length,
              platforms: s.selectedPlatforms.length > 0 ? s.selectedPlatforms : ['adobe_stock'],
              targetFormats: s.targetFormats.length > 0 ? s.targetFormats : ['original'],
              zips: s.savedZips,
              totalSize: s.savedZips.reduce((sum, z) => sum + (z.size || 0), 0),
              csvCount: s.selectedPlatforms.length * Math.max(1, s.targetFormats.length),
              durationSeconds: s.elapsedSeconds || 0,
              createdAt: s.completedAt || s.createdAt || Date.now(),
              expiresAt: s.expiresAt || Date.now() + R2_RETENTION_MS,
            };
            void saveGeneratedExportToR2Index(migratedEntry, s.results, userUidRef.current).then(
              (list) => {
                setSavedExports(list);
              }
            );
          }
          resetModeWorkspaceUI('video');
        } else {
          r2SessionRef.current.video = s;
          setVideoFolderName(s.folderName);
          if (s.selectedPlatforms.length > 0) setVideoSelectedPlatforms(s.selectedPlatforms);
          if (s.targetFormats.length > 0) {
            setVideoTargetFormats(s.targetFormats as VideoTargetFormat[]);
          }
          setVideoResults(s.results);
          setVideoSavedZips(s.savedZips ?? []);
          setVideoBatchTotalFiles(s.files.length || s.results.length);
          setVideoProcessedCount(s.results.length);
          setVideoRetriesCount(s.retriesCount || 0);
          setVideoElapsedSeconds(s.elapsedSeconds || 0);

          const detected = metaToDetectedFiles(s.sessionId, s.files);
          setVideoFiles(detected);
          if (s.status === 'running') {
            const doneIds = new Set(s.results.map((r) => r.mediaStorageId).filter(Boolean));
            const remaining = toBatchInputs(
              detected.filter((item) => !item.storageId || !doneIds.has(item.storageId))
            );
            if (remaining.length > 0) {
              pendingResumeRef.current.video = remaining;
              if (!switchModeTo) switchModeTo = 'video';
              shouldResume = true;
              setVideoLogs((prev) => [
                ...prev,
                {
                  id: `resume-vid-${Date.now()}`,
                  timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
                  level: 'info',
                  message: `Resuming video extraction (${s.results.length}/${s.files.length} completed, ${remaining.length} remaining)...`,
                },
              ]);
            }
          }
        }
      }

      if (switchModeTo) {
        setWorkspaceMode(switchModeTo);
      } else if (!imgRestored && vidRestored && vidRestored.session.status !== 'completed') {
        setWorkspaceMode('video');
      }
      if (shouldResume) {
        setResumeTick((t) => t + 1);
      }
    };

    void restore();
    return () => {
      cancelled = true;
    };
  }, [resetModeWorkspaceUI]);

  const handleAddKey = (key: ConnectedKey) => {
    const next = [key, ...connectedKeys];
    persistKeys(next);
    if (user?.uid) {
      saveUserApiKey(user.uid, key).catch((err) => {
        console.error(err);
        showToast('Key added locally, but could not sync to your Google account.');
      });
    }
  };

  const handleRemoveKey = (id: string) => {
    persistKeys(connectedKeys.filter((k) => k.id !== id));
    if (user?.uid) {
      deleteUserApiKey(user.uid, id).catch((err) => console.error(err));
    }
  };

  const handleToggleKey = (id: string) => {
    const target = connectedKeys.find((k) => k.id === id);
    const nextEnabled = target ? !target.enabled : true;
    persistKeys(
      connectedKeys.map((k) => (k.id === id ? { ...k, enabled: nextEnabled, status: 'ready' } : k))
    );
    if (user?.uid) {
      updateUserApiKey(user.uid, id, { enabled: nextEnabled }).catch((err) => console.error(err));
    }
  };

  const handleUpdateKey = (id: string, newApiKey: string) => {
    persistKeys(
      connectedKeys.map((k) =>
        k.id === id
          ? {
              ...k,
              apiKey: newApiKey,
              enabled: true,
              status: 'ready',
              cooldownUntil: 0,
              lastError: undefined,
            }
          : k
      )
    );
    if (user?.uid) {
      updateUserApiKey(user.uid, id, { apiKey: newApiKey, enabled: true }).catch((err) => {
        console.error(err);
        showToast('Updated locally, but could not sync new key to your Google account.');
      });
    }
  };

  const startImmediateR2Upload = useCallback(
    (
      mode: WorkspaceMode,
      picked: Array<DetectedImageFile | DetectedVideoFile>,
      name: string
    ): Array<DetectedImageFile & DetectedVideoFile> => {
      const prevSession = r2SessionRef.current[mode];
      uploadTokenRef.current[mode] += 1;
      const myToken = uploadTokenRef.current[mode];
      pendingResumeRef.current[mode] = null;
      cancelAutoClean(mode);
      if (mode === 'video') setVideoSavedZips([]);
      else setSavedZips([]);
      void deleteR2PersistedSession(mode, prevSession?.sessionId, prevSession?.rawSessionId);
      void clearModeMediaFromStorage(mode);

      const sessionId = startR2SessionForMode(mode) || createR2TempSessionId(mode);
      const enriched: Array<DetectedImageFile & DetectedVideoFile> = [];
      const metaFiles: R2SessionFileMeta[] = [];
      const uploadItems: Array<{ storageId: string; file: File; index: number }> = [];

      picked.forEach((item, idx) => {
        const fileName = getDetectedFileName(item);
        const fileSize = getDetectedFileSize(item);
        const mimeType = item.file?.type || item.mimeType || 'application/octet-stream';
        const storageId = makeMediaStorageId(mode, idx, fileName);

        enriched.push({
          ...item,
          storageId,
          name: fileName,
          size: fileSize,
          mimeType,
          uploaded: false,
        });
        metaFiles.push({
          index: idx,
          storageId,
          name: fileName,
          size: fileSize,
          mimeType,
          relativePath: item.relativePath || fileName,
          uploaded: false,
        });
        if (item.file) {
          uploadItems.push({ storageId, file: item.file, index: idx });
        }
      });

      const session: R2PersistedSession = {
        version: 1,
        sessionId,
        rawSessionId: sessionId,
        mode,
        folderName: name,
        status: 'idle',
        selectedPlatforms: mode === 'video' ? videoSelectedPlatforms : selectedPlatforms,
        targetFormats: mode === 'video' ? videoTargetFormats : targetFormats,
        files: metaFiles,
        results: [],
        savedZips: [],
        retriesCount: 0,
        elapsedSeconds: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      r2SessionRef.current[mode] = session;
      lastManifestSyncAtRef.current[mode] = Date.now();
      void syncSessionManifestToR2(session);

      if (uploadItems.length > 0) {
        setUploadProgressByMode((prev) => ({
          ...prev,
          [mode]: { done: 0, total: uploadItems.length },
        }));

        const syncInterval = Math.max(15, Math.ceil(uploadItems.length / 15));
        void uploadFolderFilesToR2InBackground({
          sessionId,
          mode,
          items: uploadItems,
          shouldAbort: () => uploadTokenRef.current[mode] !== myToken,
          onUploadError: (errMsg) => {
            if (uploadTokenRef.current[mode] !== myToken) return;
            setR2HealthError(errMsg);
          },
          onFileUploaded: ({ index, ref, doneCount, totalCount }) => {
            if (uploadTokenRef.current[mode] !== myToken) return;
            if (ref && doneCount === totalCount) {
              setR2HealthError(null);
            }
            const activeSess = r2SessionRef.current[mode];
            if (activeSess && activeSess.files[index]) {
              activeSess.files[index].uploaded = Boolean(ref);
              if (ref?.key) activeSess.files[index].r2Key = ref.key;
            }
            setUploadProgressByMode((prev) => ({
              ...prev,
              [mode]: doneCount >= totalCount ? null : { done: doneCount, total: totalCount },
            }));
            if (doneCount % syncInterval === 0 || doneCount === totalCount) {
              persistSessionUpdate(mode, undefined, { force: doneCount === totalCount });
            }
          },
        });
      }

      return enriched;
    },
    [
      cancelAutoClean,
      persistSessionUpdate,
      selectedPlatforms,
      targetFormats,
      videoSelectedPlatforms,
      videoTargetFormats,
    ]
  );

  const handleFilesSelected = (picked: DetectedImageFile[], name: string) => {
    const enriched = startImmediateR2Upload('image', picked, name);
    // Start reading & decoding all previews straight into browser RAM immediately while R2 uploads run in parallel
    const prewarmToken = uploadTokenRef.current.image;
    prewarmImagePreviewsInBrowserMemory(enriched, {
      shouldAbort: () => uploadTokenRef.current.image !== prewarmToken,
    });
    setFiles(enriched);
    setFolderName(name);
    setBatchTotalFiles(enriched.length);
    setProcessedCount(0);
    setRetriesCount(0);
    setElapsedSeconds(0);
    setResults([]);
    setFailedFiles([]);
  };

  const handleVideoFilesSelected = (picked: DetectedVideoFile[], name: string) => {
    const enriched = startImmediateR2Upload('video', picked, name);
    setVideoFiles(enriched);
    setVideoFolderName(name);
    setVideoBatchTotalFiles(enriched.length);
    setVideoProcessedCount(0);
    setVideoRetriesCount(0);
    setVideoElapsedSeconds(0);
    setVideoResults([]);
    setVideoFailedFiles([]);
  };

  const appendFilesToMode = useCallback(
    (mode: WorkspaceMode, incoming: Array<DetectedImageFile | DetectedVideoFile>, label?: string) => {
      if (incoming.length === 0) return;

      const currentList = mode === 'video' ? videoFiles : files;
      if (currentList.length === 0) {
        if (mode === 'video') {
          handleVideoFilesSelected(incoming as DetectedVideoFile[], label || `Selected (${incoming.length} videos)`);
        } else {
          handleFilesSelected(incoming as DetectedImageFile[], label || `Selected (${incoming.length} files)`);
        }
        return;
      }

      const existingKeys = new Set(
        currentList.map((item) => {
          const name = getDetectedFileName(item);
          const size = getDetectedFileSize(item);
          const lm = item.file?.lastModified ?? 0;
          return `${item.relativePath}::${name}::${size}::${lm}`;
        })
      );
      const existingPaths = new Set(currentList.map((item) => item.relativePath));

      const uniqueNew: Array<DetectedImageFile | DetectedVideoFile> = [];
      for (const item of incoming) {
        const name = getDetectedFileName(item);
        const size = getDetectedFileSize(item);
        const lm = item.file?.lastModified ?? 0;
        const fullKey = `${item.relativePath}::${name}::${size}::${lm}`;
        if (existingKeys.has(fullKey)) continue;

        let finalPath = item.relativePath || name;
        if (existingPaths.has(finalPath)) {
          const dotIdx = finalPath.lastIndexOf('.');
          let n = 2;
          while (
            existingPaths.has(
              dotIdx > 0
                ? `${finalPath.slice(0, dotIdx)}_${n}${finalPath.slice(dotIdx)}`
                : `${finalPath}_${n}`
            )
          ) {
            n += 1;
          }
          finalPath =
            dotIdx > 0
              ? `${finalPath.slice(0, dotIdx)}_${n}${finalPath.slice(dotIdx)}`
              : `${finalPath}_${n}`;
        }
        existingPaths.add(finalPath);
        existingKeys.add(fullKey);
        uniqueNew.push({ ...item, relativePath: finalPath });
      }

      if (uniqueNew.length === 0) return;

      let activeSess = r2SessionRef.current[mode];
      if (!activeSess) {
        const mergedAll = [...currentList, ...uniqueNew];
        const nextName = mode === 'video' ? videoFolderName : folderName;
        const enrichedAll = startImmediateR2Upload(mode, mergedAll, nextName || `Selected (${mergedAll.length} files)`);
        if (mode === 'video') {
          setVideoFiles(enrichedAll);
          setVideoBatchTotalFiles(enrichedAll.length);
        } else {
          const prewarmToken = uploadTokenRef.current.image;
          prewarmImagePreviewsInBrowserMemory(enrichedAll, {
            shouldAbort: () => uploadTokenRef.current.image !== prewarmToken,
          });
          setFiles(enrichedAll);
          setBatchTotalFiles(enrichedAll.length);
        }
        return;
      }

      const myToken = uploadTokenRef.current[mode];
      const baseIndex = activeSess.files.length;
      const suffix = Date.now().toString(36).slice(-4);
      const enrichedNew: Array<DetectedImageFile & DetectedVideoFile> = [];
      const uploadItems: Array<{ storageId: string; file: File; index: number }> = [];

      uniqueNew.forEach((item, idx) => {
        const fileName = getDetectedFileName(item);
        const fileSize = getDetectedFileSize(item);
        const mimeType = item.file?.type || item.mimeType || 'application/octet-stream';
        const storageId = makeMediaStorageId(mode, baseIndex + idx, `${suffix}_${fileName}`);

        enrichedNew.push({
          ...item,
          storageId,
          name: fileName,
          size: fileSize,
          mimeType,
          uploaded: false,
        });
        activeSess!.files.push({
          index: baseIndex + idx,
          storageId,
          name: fileName,
          size: fileSize,
          mimeType,
          relativePath: item.relativePath || fileName,
          uploaded: false,
        });
        if (item.file) {
          uploadItems.push({ storageId, file: item.file, index: baseIndex + idx });
        }
      });

      const merged = [...currentList, ...enrichedNew];
      if (mode === 'video') {
        setVideoFiles(merged as DetectedVideoFile[]);
        setVideoBatchTotalFiles(merged.length);
        if (!videoFolderName) setVideoFolderName(label || `Selected (${merged.length} videos)`);
      } else {
        prewarmImagePreviewsInBrowserMemory(enrichedNew, {
          shouldAbort: () => uploadTokenRef.current.image !== myToken,
        });
        setFiles(merged as DetectedImageFile[]);
        setBatchTotalFiles(merged.length);
        if (!folderName) setFolderName(label || `Selected (${merged.length} files)`);
      }

      persistSessionUpdate(mode, undefined, { force: true });

      if (uploadItems.length > 0) {
        setUploadProgressByMode((prev) => ({
          ...prev,
          [mode]: { done: 0, total: uploadItems.length },
        }));

        const syncInterval = Math.max(15, Math.ceil(uploadItems.length / 15));
        void uploadFolderFilesToR2InBackground({
          sessionId: activeSess.sessionId,
          mode,
          items: uploadItems,
          shouldAbort: () => uploadTokenRef.current[mode] !== myToken,
          onUploadError: (errMsg) => {
            if (uploadTokenRef.current[mode] !== myToken) return;
            setR2HealthError(errMsg);
          },
          onFileUploaded: ({ storageId, ref, doneCount, totalCount }) => {
            if (uploadTokenRef.current[mode] !== myToken) return;
            if (ref && doneCount === totalCount) {
              setR2HealthError(null);
            }
            const sessNow = r2SessionRef.current[mode];
            if (sessNow) {
              const targetMeta = sessNow.files.find((m) => m.storageId === storageId);
              if (targetMeta) {
                targetMeta.uploaded = Boolean(ref);
                if (ref?.key) targetMeta.r2Key = ref.key;
              }
            }
            if (mode === 'video') {
              setVideoFiles((prev) =>
                prev.map((f) => (f.storageId === storageId ? { ...f, uploaded: Boolean(ref) } : f))
              );
            } else {
              setFiles((prev) =>
                prev.map((f) => (f.storageId === storageId ? { ...f, uploaded: Boolean(ref) } : f))
              );
            }
            setUploadProgressByMode((prev) => ({
              ...prev,
              [mode]: doneCount >= totalCount ? null : { done: doneCount, total: totalCount },
            }));
            if (doneCount % syncInterval === 0 || doneCount === totalCount) {
              persistSessionUpdate(mode, undefined, { force: doneCount === totalCount });
            }
          },
        });
      }
    },
    [files, videoFiles, folderName, videoFolderName, persistSessionUpdate, startImmediateR2Upload]
  );

  const handleRemoveFileFromMode = useCallback(
    (mode: WorkspaceMode, relativePath: string) => {
      const currentList = mode === 'video' ? videoFiles : files;
      const removed = currentList.find((item) => item.relativePath === relativePath);
      const nextList = currentList.filter((item) => item.relativePath !== relativePath);

      if (removed) {
        void deletePersistedThumb(removed, mode);
      }

      if (nextList.length === 0) {
        clearExportSessionData(mode);
        return;
      }

      if (mode === 'video') {
        setVideoFiles(nextList as DetectedVideoFile[]);
        setVideoBatchTotalFiles(nextList.length);
      } else {
        setFiles(nextList as DetectedImageFile[]);
        setBatchTotalFiles(nextList.length);
      }

      const activeSess = r2SessionRef.current[mode];
      if (activeSess) {
        activeSess.files = activeSess.files.filter((m) =>
          removed?.storageId ? m.storageId !== removed.storageId : m.relativePath !== relativePath
        );
        persistSessionUpdate(mode, undefined, { force: true });
      }
    },
    [files, videoFiles, clearExportSessionData, persistSessionUpdate]
  );

  const handleTogglePlatform = (id: StockPlatformId) => {
    setSelectedPlatforms((prev) => {
      const next = prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id];
      persistSessionUpdate('image', { selectedPlatforms: next }, { force: true });
      return next;
    });
  };

  const handleToggleVideoPlatform = (id: StockPlatformId) => {
    setVideoSelectedPlatforms((prev) => {
      const next = prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id];
      persistSessionUpdate('video', { selectedPlatforms: next }, { force: true });
      return next;
    });
  };

  const handleSelectAllPlatforms = () => {
    setSelectedPlatforms(ALL_PLATFORMS);
    persistSessionUpdate('image', { selectedPlatforms: ALL_PLATFORMS }, { force: true });
  };
  const handleSelectAllVideoPlatforms = () => {
    setVideoSelectedPlatforms(ALL_PLATFORMS);
    persistSessionUpdate('video', { selectedPlatforms: ALL_PLATFORMS }, { force: true });
  };

  const handleToggleFormat = (fmt: TargetFormat) => {
    setTargetFormats((prev) => {
      const next = prev.includes(fmt)
        ? prev.length > 1
          ? prev.filter((f) => f !== fmt)
          : prev
        : [...prev, fmt];
      persistSessionUpdate('image', { targetFormats: next }, { force: true });
      return next;
    });
  };

  const handleSelectAllFormats = () => {
    setTargetFormats((prev) => {
      const next: TargetFormat[] =
        prev.length === ALL_IMAGE_TARGET_FORMATS.length ? ['original'] : ALL_IMAGE_TARGET_FORMATS;
      persistSessionUpdate('image', { targetFormats: next }, { force: true });
      return next;
    });
  };

  const handleToggleVideoFormat = (fmt: VideoTargetFormat) => {
    setVideoTargetFormats((prev) => {
      const next = prev.includes(fmt)
        ? prev.length > 1
          ? prev.filter((f) => f !== fmt)
          : prev
        : [...prev, fmt];
      persistSessionUpdate('video', { targetFormats: next }, { force: true });
      return next;
    });
  };

  const handleSelectAllVideoFormats = () => {
    setVideoTargetFormats((prev) => {
      const next: VideoTargetFormat[] =
        prev.length === ALL_VIDEO_TARGET_FORMATS.length ? ['original'] : ALL_VIDEO_TARGET_FORMATS;
      persistSessionUpdate('video', { targetFormats: next }, { force: true });
      return next;
    });
  };

  const activeModelsCount =
    connectedKeys.filter((k) => k.enabled && k.apiKey.trim().length > 0).length +
    (hasServerGeminiKey && useServerFallback ? 1 : 0);

  const isAnyProcessing = activeJobMode !== null;

  const canStartImage =
    !isAnyProcessing &&
    files.length > 0 &&
    selectedPlatforms.length > 0 &&
    targetFormats.length > 0 &&
    activeModelsCount > 0;

  const canStartVideo =
    !isAnyProcessing &&
    videoFiles.length > 0 &&
    videoSelectedPlatforms.length > 0 &&
    videoTargetFormats.length > 0 &&
    activeModelsCount > 0;

  const finalizeExportRecord = async (
    mode: WorkspaceMode,
    exportItems: ExtractedMetadataItem[],
    platforms: StockPlatformId[],
    formats: TargetFormat[],
    folder: string,
    totalCount: number,
    durationSec: number,
    summaryToast: string
  ) => {
    showToast(summaryToast);
    const existingExpiry = r2SessionRef.current[mode]?.expiresAt;
    if (existingExpiry) {
      const remainingSec = Math.max(1, Math.ceil((existingExpiry - Date.now()) / 1000));
      startAutoCleanCountdown(mode, remainingSec);
    }

    if (user?.uid) {
      const uid = user.uid;
      const isVideo = mode === 'video';
      const primaryFmt = formats[0] ?? 'original';
      const batchLabel = isVideo
        ? `Video: ${folder || 'Video Batch'}${primaryFmt !== 'original' ? ` (.${primaryFmt})` : ''}`
        : folder || 'Image Batch';

      const batchPayload = {
        uid,
        folderName: batchLabel,
        totalImages: totalCount || exportItems.length,
        successCount: exportItems.length,
        targetFormat: primaryFmt,
        platforms: [...platforms],
        durationSeconds: durationSec,
      };

      const optimisticId = `local-${Date.now()}`;
      setRecentBatches((prev) => [
        {
          id: optimisticId,
          ownerId: uid,
          folderName: batchPayload.folderName,
          totalImages: batchPayload.totalImages,
          successCount: batchPayload.successCount,
          targetFormat: batchPayload.targetFormat,
          platforms: batchPayload.platforms,
          durationSeconds: Number(durationSec.toFixed(1)),
          createdAt: null,
        },
        ...prev.slice(0, 9),
      ]);

      void recordExportBatch(batchPayload)
        .then((savedId) => {
          setRecentBatches((prev) =>
            prev.map((b) => (b.id === optimisticId ? { ...b, id: savedId } : b))
          );
        })
        .catch((err) => {
          console.error(err);
        });
    }
  };

  const purgeRawUploadedFilesAfterExport = useCallback(
    async (
      mode: WorkspaceMode,
      sessionIdsToDelete: Array<string | undefined> = [],
      protectedExportSessionId?: string
    ) => {
      const purgeToken = uploadTokenRef.current[mode] + 1;
      uploadTokenRef.current[mode] = purgeToken;
      setUploadProgressByMode((prev) => ({ ...prev, [mode]: null }));
      await waitForSessionUploads(mode);

      const uniqueIds = Array.from(
        new Set(
          sessionIdsToDelete.filter(
            (id): id is string =>
              Boolean(id && id.trim() && id !== protectedExportSessionId)
          )
        )
      );

      // Always clean up the finished export's own raw R2 session IDs
      const isStillSameSession = uploadTokenRef.current[mode] === purgeToken;

      for (const id of uniqueIds) {
        clearInMemoryMediaForMode(mode, id);
      }

      if (isStillSameSession) {
        if (uniqueIds.length === 0) {
          clearInMemoryMediaForMode(mode);
        }

        if (mode === 'video') {
          setVideoFiles([]);
          setVideoResults((prev) => prev.map((r) => ({ ...r, mediaStorageId: undefined })));
        } else {
          clearImagePreviewCache();
          setFiles([]);
          setResults((prev) => prev.map((r) => ({ ...r, mediaStorageId: undefined })));
        }
      }

      await Promise.allSettled([
        ...uniqueIds.map((id) => cleanupR2TempSession(id)),
        ...(isStillSameSession
          ? [clearModeMediaFromStorage(mode), clearPersistedThumbsForMode(mode)]
          : []),
      ]);
    },
    []
  );

  const handleDownloadSavedZip = useCallback(
    async (zip: SavedR2ZipArchive) => {
      if (isExporting) return;
      setIsExporting(true);
      setExportProgress({ done: 0, total: 0, currentFilename: `Downloading ${zip.filename}...` });
      try {
        const downloaded = await downloadFileFromR2TempSession({
          sessionId: zip.sessionId,
          key: zip.r2Key,
          filename: zip.filename,
          mimeType: zip.filename.toLowerCase().endsWith('.csv')
            ? 'text/csv;charset=utf-8;'
            : 'application/zip',
        });
        if (!downloaded) {
          throw new Error('Saved file has expired or was removed from cloud storage.');
        }
        triggerBlobDownload(zip.filename, downloaded);
        showToast(`Downloaded ${zip.filename} from cloud storage.`);
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : 'Failed to download saved file.');
      } finally {
        setIsExporting(false);
        setExportProgress(null);
      }
    },
    [isExporting, showToast]
  );

  const handleDownloadAllSavedZips = useCallback(
    async (mode: WorkspaceMode) => {
      const list = mode === 'video' ? videoSavedZips : savedZips;
      if (list.length === 0 || isExporting) return;
      setIsExporting(true);
      try {
        for (let i = 0; i < list.length; i++) {
          const zip = list[i];
          setExportProgress({
            done: i + 1,
            total: list.length,
            currentFilename: `Downloading ${zip.filename}...`,
          });
          const downloaded = await downloadFileFromR2TempSession({
            sessionId: zip.sessionId,
            key: zip.r2Key,
            filename: zip.filename,
            mimeType: zip.filename.toLowerCase().endsWith('.csv')
              ? 'text/csv;charset=utf-8;'
              : 'application/zip',
          });
          if (!downloaded) {
            throw new Error(`Saved file "${zip.filename}" has expired or was deleted.`);
          }
          triggerBlobDownload(zip.filename, downloaded);
          if (i < list.length - 1) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
        showToast(
          list.length > 1
            ? `Downloaded all ${list.length} saved ZIP parts.`
            : `Downloaded ${list[0].filename} from cloud storage.`
        );
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : 'Failed to download saved ZIP.');
      } finally {
        setIsExporting(false);
        setExportProgress(null);
      }
    },
    [isExporting, savedZips, showToast, videoSavedZips]
  );

  const handleDownloadCsvsForMode = async (
    mode: WorkspaceMode,
    itemsToExport?: ExtractedMetadataItem[],
    durationOverride?: number,
    options?: { keepRawOnFailed?: boolean; sourceFiles?: BatchInputFile[] }
  ) => {
    const isVideo = mode === 'video';
    const baseExportItems = itemsToExport ?? (isVideo ? videoResults : results);
    const platforms = isVideo ? videoSelectedPlatforms : selectedPlatforms;
    const formats = isVideo ? videoTargetFormats : targetFormats;
    const folder = isVideo ? videoFolderName : folderName;
    const totalCount = isVideo ? videoFiles.length : files.length;
    const durationSec = durationOverride ?? (isVideo ? videoElapsedSeconds : elapsedSeconds);

    if (baseExportItems.length === 0 || platforms.length === 0 || formats.length === 0 || isExporting) {
      return;
    }

    // Always read the latest checkbox toggles (immune to stale closures inside async batch callbacks)
    const livePrefs = outputPrefsRef.current[mode];
    const wantsCsv = livePrefs.includeCsv;
    const wantsExif = livePrefs.includeExif;
    const currentSess = r2SessionRef.current[mode];
    const rawSessionId = currentSess?.rawSessionId || currentSess?.sessionId;

    // Ensure any live local File objects are registered in session memory before EXIF embedding runs
    let exportItems = baseExportItems;
    if (wantsExif) {
      const filesByStorageId = new Map<string, File>();
      const filesByName = new Map<string, { file: File; storageId?: string }>();

      const registerCandidate = (file: File | undefined, name: string, storageId?: string) => {
        if (!file || file.size === 0) return;
        if (storageId) {
          filesByStorageId.set(storageId, file);
          registerSessionFilePointer(storageId, mode, file, rawSessionId);
        }
        const lowerName = name.toLowerCase();
        if (!filesByName.has(lowerName)) {
          filesByName.set(lowerName, { file, storageId });
        }
      };

      for (const entry of options?.sourceFiles ?? []) {
        if (entry instanceof File) {
          registerCandidate(entry, entry.name);
        } else {
          registerCandidate(entry.file, entry.name, entry.storageId);
        }
      }
      for (const entry of liveFilesRef.current[mode] ?? []) {
        registerCandidate(entry.file, getDetectedFileName(entry), entry.storageId);
      }

      exportItems = baseExportItems.map((item) => {
        const sid = item.mediaStorageId;
        if (sid && filesByStorageId.has(sid)) {
          return item;
        }
        const byName = filesByName.get(item.originalFilename.toLowerCase());
        if (byName) {
          const resolvedSid = sid || byName.storageId || makeMediaStorageId(mode, 0, item.originalFilename);
          registerSessionFilePointer(resolvedSid, mode, byName.file, rawSessionId);
          return sid === resolvedSid ? item : { ...item, mediaStorageId: resolvedSid };
        }
        return item;
      });
    }

    const hasRawMedia = exportItems.some((item) => Boolean(item.mediaStorageId));
    const shouldEmbedMedia = wantsExif && hasRawMedia;
    const shouldSaveZipToR2 = true;
    const exportSessionId = createR2ExportSessionId(mode);
    const uploadedZips: SavedR2ZipArchive[] = [];
    let cloudUploadError: string | undefined;

    setIsExporting(true);
    setExportProgress(null);

    try {
      const outcome = await downloadSelectedPlatformCsvs(
        platforms,
        exportItems,
        formats,
        folder,
        mode,
        {
          includeCsv: wantsCsv,
          includeEmbeddedMedia: shouldEmbedMedia,
          useOriginalFilenames: !shouldEmbedMedia,
          includeOriginalFilenameCsvs: wantsCsv && shouldEmbedMedia,
          onProgress: (done, total, currentFilename) => {
            setExportProgress({ done, total, currentFilename });
          },
          onZipGenerated: shouldSaveZipToR2
            ? async ({ filename, blob, partIndex }) => {
                setExportProgress({
                  done: 0,
                  total: 0,
                  currentFilename: `Saving ${filename} to cloud (2h)...`,
                });
                try {
                  const fileMime = filename.toLowerCase().endsWith('.csv')
                    ? 'text/csv;charset=utf-8;'
                    : 'application/zip';
                  const uploadFile = new File([blob], filename, { type: fileMime });
                  const ref = await uploadFileToR2TempSession(
                    exportSessionId,
                    `zip_${partIndex}_${filename}`,
                    uploadFile
                  );
                  if (ref) {
                    uploadedZips.push({
                      id: `zip_${exportSessionId}_${partIndex}`,
                      filename,
                      size: blob.size,
                      sessionId: exportSessionId,
                      r2Key: ref.key,
                      createdAt: Date.now(),
                    });
                  } else {
                    cloudUploadError = 'Cloud storage (R2) is currently disabled.';
                  }
                } catch (uploadErr) {
                  cloudUploadError =
                    uploadErr instanceof Error
                      ? uploadErr.message
                      : 'Failed to save generated file to R2 storage.';
                  console.error('Auto R2 save failed:', uploadErr);
                }
              }
            : undefined,
        }
      );

      const sessionIdsToPurge = [currentSess?.sessionId, currentSess?.rawSessionId, rawSessionId];

      if (shouldSaveZipToR2 && uploadedZips.length > 0 && !options?.keepRawOnFailed) {
        const completedAt = Date.now();
        const cleanedResults = exportItems.map((r) => ({ ...r, mediaStorageId: undefined }));
        const savedExportEntry: SavedGeneratedExport = {
          id: `export_${exportSessionId}`,
          exportSessionId,
          mode,
          folderName: folder || currentSess?.folderName || 'Batch',
          itemCount: exportItems.length,
          platforms: [...platforms],
          targetFormats: [...formats],
          zips: uploadedZips,
          totalSize: uploadedZips.reduce((sum, z) => sum + z.size, 0),
          csvCount: outcome.fileCount,
          durationSeconds: durationSec,
          createdAt: completedAt,
          expiresAt: completedAt + R2_RETENTION_MS,
        };

        const updatedSaved = await saveGeneratedExportToR2Index(
          savedExportEntry,
          cleanedResults,
          user?.uid
        );
        setSavedExports(updatedSaved);
        setNowMs(Date.now());
        resetModeWorkspaceUI(mode);

        void purgeRawUploadedFilesAfterExport(mode, sessionIdsToPurge, exportSessionId).catch(
          () => {}
        );
      } else if (options?.keepRawOnFailed) {
        const pausedAt = Date.now();
        persistSessionUpdate(
          mode,
          {
            status: 'idle',
            results: exportItems,
            savedZips: uploadedZips.length > 0 ? uploadedZips : currentSess?.savedZips,
            expiresAt: pausedAt + R2_RETENTION_MS,
          },
          { force: true }
        );
      } else {
        resetModeWorkspaceUI(mode);
        void purgeRawUploadedFilesAfterExport(mode, sessionIdsToPurge, exportSessionId).catch(
          () => {}
        );
      }

      const isCsvOnlyExport = outcome.embeddedMediaCount === 0;
      const embeddedNote = isCsvOnlyExport
        ? wantsExif
          ? ' (EXIF source files unavailable — exported CSVs only)'
          : ' (original-name CSVs only — no EXIF / embedded media)'
        : outcome.fileCount === 0
          ? ` (${outcome.embeddedMediaCount} embedded ${isVideo ? 'videos' : 'images'} only)`
          : ` + ${outcome.embeddedMediaCount} embedded ${isVideo ? 'videos' : 'images'}`;

      const cleanupNote = !options?.keepRawOnFailed
        ? ' Uploaded files cleared from web & R2.'
        : '';

      const summaryToast =
        uploadedZips.length > 0 && !options?.keepRawOnFailed
          ? `Saved ${uploadedZips.map((z) => z.filename).join(', ')}${embeddedNote} to Saved Files for 2h.${cleanupNote}`
          : uploadedZips.length > 0
            ? `Downloaded ${outcome.downloadName}${embeddedNote}. Saved on web for 2h.`
            : outcome.mode === 'folder'
              ? `Downloaded ${outcome.fileCount} CSVs${embeddedNote} in ${outcome.downloadName}.${cleanupNote}`
              : `Downloaded ${outcome.downloadName}${embeddedNote} to Downloads.${cleanupNote}`;

      setExportCompletePopup({
        filenames:
          uploadedZips.length > 0
            ? uploadedZips.map((z) => z.filename)
            : [outcome.downloadName],
        savedToCloud: uploadedZips.length > 0,
        inSavedFiles: uploadedZips.length > 0 && !options?.keepRawOnFailed,
        cloudError: uploadedZips.length === 0 ? cloudUploadError : undefined,
        fileCount: outcome.fileCount,
        embeddedMediaCount: outcome.embeddedMediaCount,
        isVideo,
      });

      await finalizeExportRecord(
        mode,
        exportItems,
        platforms,
        formats,
        folder,
        totalCount,
        durationSec,
        summaryToast
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Export failed while packaging files.';
      showToast(msg);
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };
  handleDownloadCsvsForModeRef.current = handleDownloadCsvsForMode;

  const handleDownloadAllZipsInExport = useCallback(
    async (entry: SavedGeneratedExport) => {
      if (entry.zips.length === 0 || isExporting) return;
      setIsExporting(true);
      try {
        for (let i = 0; i < entry.zips.length; i++) {
          const zip = entry.zips[i];
          setExportProgress({
            done: i + 1,
            total: entry.zips.length,
            currentFilename: `Downloading ${zip.filename}...`,
          });
          const downloaded = await downloadFileFromR2TempSession({
            sessionId: zip.sessionId,
            key: zip.r2Key,
            filename: zip.filename,
            mimeType: 'application/zip',
          });
          if (!downloaded) {
            throw new Error(`Saved ZIP "${zip.filename}" has expired or was deleted.`);
          }
          triggerBlobDownload(zip.filename, downloaded);
          if (i < entry.zips.length - 1) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
        showToast(
          entry.zips.length > 1
            ? `Downloaded all ${entry.zips.length} ZIP parts.`
            : `Downloaded ${entry.zips[0].filename} from R2 storage.`
        );
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : 'Failed to download saved ZIP.');
      } finally {
        setIsExporting(false);
        setExportProgress(null);
      }
    },
    [isExporting, showToast]
  );

  const handleDownloadCsvsForSavedExport = useCallback(
    async (entry: SavedGeneratedExport) => {
      if (isExporting) return;
      setIsExporting(true);
      setExportProgress({
        done: 0,
        total: 0,
        currentFilename: `Loading CSVs for ${entry.folderName}...`,
      });
      try {
        const savedRows = await fetchSavedExportResultsFromR2(entry.exportSessionId);
        if (!savedRows || savedRows.length === 0) {
          throw new Error('CSV rows for this export have expired.');
        }
        await downloadSelectedPlatformCsvs(
          entry.platforms,
          savedRows,
          entry.targetFormats,
          entry.folderName,
          entry.mode,
          {
            includeCsv: true,
            includeEmbeddedMedia: false,
            useOriginalFilenames: true,
            includeOriginalFilenameCsvs: false,
          }
        );
        showToast(`Downloaded original-filename CSVs for ${entry.zips[0]?.filename || entry.folderName}.`);
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : 'Failed to export CSVs.');
      } finally {
        setIsExporting(false);
        setExportProgress(null);
      }
    },
    [isExporting, showToast]
  );

  const handleConfirmDeleteTarget = useCallback(async () => {
    if (!pendingDeleteTarget || isConfirmBusy) return;
    setIsConfirmBusy(true);
    try {
      if (pendingDeleteTarget === 'all') {
        await clearAllSavedExportsFromR2(savedExports, user?.uid);
        setSavedExports([]);
        showToast('Deleted all saved generated files from R2 storage.');
      } else {
        const next = await deleteSavedExportFromR2(pendingDeleteTarget, user?.uid);
        setSavedExports(next);
        showToast(
          `Deleted ${pendingDeleteTarget.zips.map((z) => z.filename).join(', ')} from R2 storage.`
        );
      }
      setPendingDeleteTarget(null);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to delete from R2 storage.');
    } finally {
      setIsConfirmBusy(false);
    }
  }, [isConfirmBusy, pendingDeleteTarget, savedExports, showToast, user?.uid]);

  const handleConfirmExtend24h = useCallback(async () => {
    if (!pendingExtendTarget || isConfirmBusy) return;
    setIsConfirmBusy(true);
    try {
      const { exports: updated, quota } = await extendSavedExportTo24h(
        pendingExtendTarget,
        user?.uid
      );
      setSavedExports(updated);
      setDailyQuota(quota);
      setNowMs(Date.now());
      showToast(
        `Extended ${pendingExtendTarget.zips.map((z) => z.filename).join(', ')} to 24 hours on R2.`
      );
      setPendingExtendTarget(null);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Could not extend deletion time.');
    } finally {
      setIsConfirmBusy(false);
    }
  }, [isConfirmBusy, pendingExtendTarget, showToast, user?.uid]);

  const handleRenameAllFromTitles = (mode: WorkspaceMode) => {
    const updater = (prev: ExtractedMetadataItem[]) => {
      const seen = new Set<string>();
      return prev.map((item) => {
        let candidate = makeSeoFilenameFromTitle(item.title, item.originalFilename);
        const lower = candidate.toLowerCase();
        if (seen.has(lower)) {
          const dotIdx = candidate.lastIndexOf('.');
          const stem = dotIdx > 0 ? candidate.slice(0, dotIdx) : candidate;
          const ext = dotIdx > 0 ? candidate.slice(dotIdx) : '';
          let n = 2;
          while (seen.has(`${stem} ${n}${ext}`.toLowerCase())) n++;
          candidate = `${stem} ${n}${ext}`;
        }
        seen.add(candidate.toLowerCase());
        return { ...item, customFilename: candidate };
      });
    };
    if (mode === 'video') {
      setVideoResults((prev) => {
        const next = updater(prev);
        persistSessionUpdate('video', { results: next }, { force: true });
        return next;
      });
    } else {
      setResults((prev) => {
        const next = updater(prev);
        persistSessionUpdate('image', { results: next }, { force: true });
        return next;
      });
    }
    showToast('Replaced CSV & embedded filenames using AI titles.');
  };

  const handleResetFilenamesToOriginal = (mode: WorkspaceMode) => {
    const updater = (prev: ExtractedMetadataItem[]) =>
      prev.map((item) => ({ ...item, customFilename: undefined }));
    if (mode === 'video') {
      setVideoResults((prev) => {
        const next = updater(prev);
        persistSessionUpdate('video', { results: next }, { force: true });
        return next;
      });
    } else {
      setResults((prev) => {
        const next = updater(prev);
        persistSessionUpdate('image', { results: next }, { force: true });
        return next;
      });
    }
    showToast('Restored original filenames.');
  };

  const runBatchForMode = useCallback(
    async (
      mode: WorkspaceMode,
      targetFiles: BatchInputFile[],
      appendToExisting: boolean
    ) => {
      const isVideo = mode === 'video';
      const platforms = isVideo ? videoSelectedPlatforms : selectedPlatforms;
      const formats = isVideo ? videoTargetFormats : targetFormats;
      const existingResults = isVideo ? videoResults : results;
      const existingRetries = isVideo ? videoRetriesCount : retriesCount;

      if (
        targetFiles.length === 0 ||
        platforms.length === 0 ||
        formats.length === 0 ||
        activeModelsCount === 0 ||
        activeJobMode !== null
      ) {
        return;
      }

      const primaryBatchFormat: TargetFormat = isVideo
        ? formats[0] ?? 'original'
        : formats.find((f) => ['eps', 'ai', 'svg', 'pdf'].includes(f)) ?? formats[0] ?? 'original';

      cancelAutoClean(mode);
      const controller = new AbortController();
      abortRef.current = controller;
      setActiveJobMode(mode);
      setConnectedKeys((prev) =>
        prev.map((k) =>
          k.enabled ? { ...k, status: 'ready', cooldownUntil: 0, lastError: undefined } : k
        )
      );

      const setTotal = isVideo ? setVideoBatchTotalFiles : setBatchTotalFiles;
      const setDone = isVideo ? setVideoProcessedCount : setProcessedCount;
      const setRetries = isVideo ? setVideoRetriesCount : setRetriesCount;
      const setElapsed = isVideo ? setVideoElapsedSeconds : setElapsedSeconds;
      const setModeResults = isVideo ? setVideoResults : setResults;
      const setModeLogs = isVideo ? setVideoLogs : setLogs;
      const setModeFailed = isVideo ? setVideoFailedFiles : setFailedFiles;

      const baseProcessed = appendToExisting ? existingResults.length : 0;
      const baseRetries = appendToExisting ? existingRetries : 0;

      if (!appendToExisting) {
        setTotal(targetFiles.length);
        setDone(0);
        setRetries(0);
        setElapsed(0);
        setModeResults([]);
        setModeLogs([]);
      }
      setModeFailed([]);

      if (!r2SessionRef.current[mode]) {
        const sessionId = startR2SessionForMode(mode) || createR2TempSessionId(mode);
        r2SessionRef.current[mode] = {
          version: 1,
          sessionId,
          mode,
          folderName: (isVideo ? videoFolderName : folderName) || 'Batch',
          status: 'running',
          selectedPlatforms: platforms,
          targetFormats: formats,
          files: targetFiles.map((f, idx) => ({
            index: idx,
            storageId:
              !(f instanceof File) && f.storageId
                ? f.storageId
                : makeMediaStorageId(mode, idx, f instanceof File ? f.name : f.name),
            name: f instanceof File ? f.name : f.name,
            size: f instanceof File ? f.size : f.size ?? 0,
            mimeType:
              f instanceof File ? f.type : f.mimeType || 'application/octet-stream',
            relativePath: f instanceof File ? f.name : f.name,
            uploaded: false,
          })),
          results: appendToExisting ? existingResults : [],
          retriesCount: baseRetries,
          elapsedSeconds: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      }

      persistSessionUpdate(
        mode,
        {
          status: 'running',
          selectedPlatforms: platforms,
          targetFormats: formats,
          results: appendToExisting ? existingResults : [],
        },
        { force: true }
      );

      let latestRetries = baseRetries;
      let pendingLogBuffer: LogEntry[] = [];
      const flushLogs = () => {
        if (pendingLogBuffer.length === 0) return;
        const batchLogs = pendingLogBuffer;
        pendingLogBuffer = [];
        setModeLogs((prev) => [...prev, ...batchLogs].slice(-150));
      };
      const logFlushTimer = window.setInterval(flushLogs, 250);
      const startMs = performance.now();
      timerRef.current = window.setInterval(() => {
        setElapsed((performance.now() - startMs) / 1000);
      }, 250);

      try {
        const outcome = await runHighSpeedBatch({
          files: targetFiles,
          keys: connectedKeys,
          useServerGeminiFallback: hasServerGeminiKey && useServerFallback,
          targetFormat: primaryBatchFormat,
          mediaType: mode,
          existingFilenames: appendToExisting
            ? existingResults.map((r) => r.customFilename || r.originalFilename)
            : [],
          signal: controller.signal,
          callbacks: {
            onLog: (entry) => {
              pendingLogBuffer.push(entry);
            },
            onItemsBatch: (batch) => {
              setModeResults((prev) => {
                const updated = [...prev, ...batch];
                persistSessionUpdate(mode, {
                  status: 'running',
                  results: updated,
                  retriesCount: latestRetries,
                  elapsedSeconds: (performance.now() - startMs) / 1000,
                });
                return updated;
              });
            },
            onProgress: (done, _total, retries) => {
              latestRetries = baseRetries + retries;
              setDone(baseProcessed + done);
              setRetries(latestRetries);
            },
            onKeyStatusChange: (keyId, patch) => {
              setConnectedKeys((prev) =>
                prev.map((k) => (k.id === keyId ? { ...k, ...patch } : k))
              );
            },
          },
        });

        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setElapsed(outcome.durationSeconds);
        setModeFailed(outcome.failedFiles);

        const finalResults = appendToExisting
          ? [...existingResults, ...outcome.results]
          : outcome.results;
        setModeResults(finalResults);

        if (outcome.fatalError) {
          showToast(outcome.fatalError);
        }

        if (!controller.signal.aborted) {
          if (outcome.failedFiles.length === 0) {
            if (isVideo) setVideoFiles([]);
            else setFiles([]);
          } else {
            const remainingSet = new Set(outcome.failedFiles.map((f) => f.storageId || f.file.name));
            if (isVideo) {
              setVideoFiles((prev) =>
                prev.filter((item) => remainingSet.has(item.storageId || getDetectedFileName(item)))
              );
            } else {
              setFiles((prev) =>
                prev.filter((item) => remainingSet.has(item.storageId || getDetectedFileName(item)))
              );
            }
          }

          if (finalResults.length > 0) {
            const downloadFn = handleDownloadCsvsForModeRef.current ?? handleDownloadCsvsForMode;
            await downloadFn(mode, finalResults, outcome.durationSeconds, {
              keepRawOnFailed: outcome.failedFiles.length > 0,
              sourceFiles: targetFiles,
            });
          } else {
            const completedAt = Date.now();
            persistSessionUpdate(
              mode,
              {
                status: 'completed',
                results: finalResults,
                retriesCount: baseRetries + outcome.retries,
                elapsedSeconds: outcome.durationSeconds,
                completedAt,
                expiresAt: completedAt + R2_RETENTION_MS,
              },
              { force: true }
            );
            startAutoCleanCountdown(mode, R2_RETENTION_SECONDS);
          }
        } else {
          persistSessionUpdate(
            mode,
            {
              status: 'idle',
              results: finalResults,
            },
            { force: true }
          );
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setModeLogs((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
            level: 'error',
            message: msg,
          },
        ]);
        showToast(msg);
      } finally {
        window.clearInterval(logFlushTimer);
        flushLogs();
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setActiveJobMode(null);
        abortRef.current = null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      activeJobMode,
      activeModelsCount,
      cancelAutoClean,
      connectedKeys,
      elapsedSeconds,
      folderName,
      hasServerGeminiKey,
      includeCsv,
      includeExif,
      persistSessionUpdate,
      results,
      retriesCount,
      selectedPlatforms,
      showToast,
      startAutoCleanCountdown,
      targetFormats,
      useServerFallback,
      videoElapsedSeconds,
      videoFolderName,
      videoIncludeCsv,
      videoIncludeExif,
      videoResults,
      videoRetriesCount,
      videoSelectedPlatforms,
      videoTargetFormats,
    ]
  );

  // Auto-resume interrupted cloud extraction right after page refresh once models/keys are hydrated
  useEffect(() => {
    if (activeModelsCount <= 0 || activeJobMode !== null) return;
    if (pendingResumeRef.current.image && pendingResumeRef.current.image.length > 0) {
      const queued = pendingResumeRef.current.image;
      pendingResumeRef.current.image = null;
      void runBatchForMode('image', queued, true);
      return;
    }
    if (pendingResumeRef.current.video && pendingResumeRef.current.video.length > 0) {
      const queued = pendingResumeRef.current.video;
      pendingResumeRef.current.video = null;
      void runBatchForMode('video', queued, true);
    }
  }, [activeModelsCount, activeJobMode, resumeTick, runBatchForMode]);

  const handleStopBatch = () => {
    const runningMode = activeJobMode;
    abortRef.current?.abort();
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setActiveJobMode(null);
    if (runningMode) {
      pendingResumeRef.current[runningMode] = null;
      persistSessionUpdate(runningMode, { status: 'idle' }, { force: true });
    }
    const stopEntry: LogEntry = {
      id: `stop-${Date.now()}`,
      timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
      level: 'warn',
      message: 'Batch stopped by user.',
    };
    if (runningMode === 'video') {
      setVideoLogs((prev) => [...prev, stopEntry]);
    } else {
      setLogs((prev) => [...prev, stopEntry]);
    }
  };

  const handleDeleteBatch = async (batchId: string) => {
    if (!user?.uid) return;
    await deleteBatchRecord(user.uid, batchId);
    setRecentBatches((prev) => prev.filter((b) => b.id !== batchId));
  };

  const isVideoView = workspaceMode === 'video';
  const activeResults = isVideoView ? videoResults : results;
  const activeFailed = isVideoView ? videoFailedFiles : failedFiles;
  const activeFilesCount = isVideoView ? videoFiles.length : files.length;
  const activeBatchTotal = isVideoView ? videoBatchTotalFiles : batchTotalFiles;

  const hasAnySavedResults = results.length > 0 || videoResults.length > 0;
  const showSignedOutUi = authReady ? !user : !hasCachedAuthHint;
  const showAuthPendingPlaceholder = !authReady && hasCachedAuthHint;

  return (
    <div className="min-h-screen bg-obsidian-grid flex flex-col">
      {!isOnline && !offlineDismissed && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="No Internet Connection"
          className="fixed inset-0 z-50 bg-[#08080a]/95 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div className="surface-3d rounded-2xl max-w-md w-full p-6 text-center space-y-4 border border-red-500/35">
            <div className="w-16 h-16 rounded-2xl bg-red-950/60 border border-red-500/40 flex items-center justify-center mx-auto">
              <WifiOff className="w-8 h-8 text-red-400" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-white">No Internet Connection</h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Wi-Fi or network is disconnected. Connect back to the internet to extract AI
                metadata and sync your account.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  if (navigator.onLine) {
                    setIsOnline(true);
                  } else if (window.fizainDesktop?.retryConnection) {
                    void window.fizainDesktop.retryConnection();
                  }
                }}
                className="btn-3d-red w-full sm:w-auto px-5 py-2 rounded-xl text-xs font-bold text-white inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Connection</span>
              </button>
              {hasAnySavedResults && (
                <button
                  type="button"
                  onClick={() => setOfflineDismissed(true)}
                  className="btn-3d-dark w-full sm:w-auto px-4 py-2 rounded-xl text-xs font-medium text-zinc-200 cursor-pointer"
                >
                  Export Ready CSVs
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {showLoginModal && !user && (
        <LoginGate onClose={() => setShowLoginModal(false)} />
      )}

      {pendingDeleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm R2 Deletion"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="surface-3d rounded-2xl max-w-md w-full p-5 space-y-4 border border-red-500/35">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-950/60 border border-red-500/40 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-red-400" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="text-sm font-bold text-white">
                  {pendingDeleteTarget === 'all'
                    ? `Delete all ${savedExports.length} saved files?`
                    : 'Delete saved file from R2?'}
                </h3>
                <p className="text-xs text-zinc-300 leading-relaxed">
                  {pendingDeleteTarget === 'all' ? (
                    'All saved ZIP folders will be permanently deleted from R2 storage immediately.'
                  ) : (
                    <>
                      <span className="font-mono font-semibold text-white break-all">
                        {pendingDeleteTarget.zips.map((z) => z.filename).join(', ')}
                      </span>{' '}
                      will be deleted immediately from R2 storage. Otherwise it auto-deletes after{' '}
                      {pendingDeleteTarget.extended24h ? '24 hours' : '2 hours'}.
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isConfirmBusy}
                onClick={() => setPendingDeleteTarget(null)}
                className="btn-3d-dark px-3.5 py-2 rounded-lg text-xs font-medium text-zinc-200 hover:text-white cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isConfirmBusy}
                onClick={() => void handleConfirmDeleteTarget()}
                className="btn-3d-red px-4 py-2 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isConfirmBusy ? 'Deleting...' : 'Confirm Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingExtendTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm 24-Hour Extension"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="surface-3d rounded-2xl max-w-md w-full p-5 space-y-4 border border-amber-500/35">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-950/50 border border-amber-500/40 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5 text-amber-300" />
              </div>
              <div className="space-y-1.5 min-w-0">
                <h3 className="text-sm font-bold text-white">
                  Extend Deletion Time to 24 Hours?
                </h3>
                <p className="text-xs text-zinc-300 leading-relaxed">
                  Only <strong className="text-amber-300">one file per day</strong> can be extended
                  for 24 hours.
                </p>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Confirming will keep{' '}
                  <span className="font-mono font-semibold text-white break-all">
                    {pendingExtendTarget.zips.map((z) => z.filename).join(', ')}
                  </span>{' '}
                  in R2 storage for 24 hours instead of auto-deleting after 2 hours. You won&apos;t
                  be able to extend another file until tomorrow.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isConfirmBusy}
                onClick={() => setPendingExtendTarget(null)}
                className="btn-3d-dark px-3.5 py-2 rounded-lg text-xs font-medium text-zinc-200 hover:text-white cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isConfirmBusy}
                onClick={() => void handleConfirmExtend24h()}
                className="btn-3d-red px-4 py-2 rounded-lg text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Clock className="w-3.5 h-3.5" />
                <span>{isConfirmBusy ? 'Extending...' : 'Confirm 24h Extension'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {exportCompletePopup && (
        <div
          role="dialog"
          aria-live="polite"
          aria-label="Files Downloaded and Saved"
          className="fixed bottom-5 right-5 z-50 w-[calc(100%-2.5rem)] max-w-sm"
        >
          <div
            className={`surface-3d rounded-2xl p-4 space-y-3 shadow-2xl shadow-black/80 border ${
              exportCompletePopup.savedToCloud
                ? 'border-emerald-500/45'
                : 'border-amber-500/45'
            }`}
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                    exportCompletePopup.savedToCloud
                      ? 'bg-emerald-950/60 border-emerald-500/40'
                      : 'bg-amber-950/60 border-amber-500/40'
                  }`}
                >
                  {exportCompletePopup.savedToCloud ? (
                    <Cloud className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                  )}
                </div>
                <div className="space-y-1 min-w-0">
                  <h3 className="text-xs sm:text-sm font-bold text-white leading-tight">
                    {exportCompletePopup.savedToCloud
                      ? 'Files Downloaded & Stored'
                      : 'Files Downloaded'}
                  </h3>
                  <p className="text-[11px] font-mono text-zinc-200 break-all">
                    {exportCompletePopup.filenames.join(', ')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close popup"
                onClick={() => setExportCompletePopup(null)}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-zinc-300 leading-relaxed">
              {exportCompletePopup.savedToCloud ? (
                <>
                  Your{' '}
                  <strong className="text-white">
                    {exportCompletePopup.embeddedMediaCount === 0
                      ? 'CSV files only (no EXIF / embedded files)'
                      : `CSVs + ${exportCompletePopup.embeddedMediaCount} embedded ${
                          exportCompletePopup.isVideo ? 'videos' : 'images'
                        }`}
                  </strong>{' '}
                  have been <strong className="text-white">downloaded</strong> and automatically
                  stored in the{' '}
                  <strong className="text-emerald-300">web cloud server (R2)</strong> for 2 hours.
                  {exportCompletePopup.inSavedFiles && (
                    <> You can re-download them anytime from Saved Files.</>
                  )}
                </>
              ) : (
                <>
                  Your{' '}
                  <strong className="text-white">
                    {exportCompletePopup.embeddedMediaCount === 0
                      ? 'CSV files only (no EXIF / embedded files)'
                      : `CSVs + ${exportCompletePopup.embeddedMediaCount} embedded ${
                          exportCompletePopup.isVideo ? 'videos' : 'images'
                        }`}
                  </strong>{' '}
                  have been <strong className="text-white">downloaded</strong>, but saving to the
                  web cloud server failed.
                  {exportCompletePopup.cloudError ? ` (${exportCompletePopup.cloudError})` : ''}
                </>
              )}
            </p>

            <div className="flex items-center justify-end gap-2 pt-0.5">
              {exportCompletePopup.savedToCloud && exportCompletePopup.inSavedFiles && (
                <button
                  type="button"
                  onClick={() => {
                    setExportCompletePopup(null);
                    navigateToPage('saved');
                  }}
                  className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5 text-red-400" />
                  <span>Saved Files</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setExportCompletePopup(null)}
                className="btn-3d-red px-3.5 py-1.5 rounded-lg text-xs font-bold text-white cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Compact Top Bar */}
      <header className="sticky top-0 z-30 backdrop-blur-md bg-[#08080a]/85 border-b border-white/8">
        <div className="max-w-5xl mx-auto px-4 py-2.5 flex items-center justify-between gap-3 sm:gap-6">
          <div className="flex items-center gap-3 sm:gap-5 min-w-0">
            <button
              type="button"
              onClick={() => navigateToPage('workspace')}
              className="flex items-center gap-2.5 text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              <img
                src="https://pub-0aeedf74b11f495ebe9f5f3387ba9fea.r2.dev/Fezain%20Metadata%20%20Logo-01.svg"
                alt="Fizain Metadata"
                className="w-8 h-8 rounded-lg object-contain shrink-0"
              />
              <span className="hidden xs:inline sm:inline">Fizain Metadata</span>
            </button>

            <nav aria-label="Primary Navigation" className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => navigateToPage('workspace')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                  activePage === 'workspace'
                    ? 'btn-3d-red text-white'
                    : 'btn-3d-dark text-zinc-300 hover:text-white'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Extractor</span>
              </button>

              <button
                type="button"
                onClick={() => navigateToPage('saved')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                  activePage === 'saved'
                    ? 'btn-3d-red text-white'
                    : 'btn-3d-dark text-zinc-300 hover:text-white'
                }`}
              >
                <Archive className="w-3.5 h-3.5 text-red-400" />
                <span>Saved Files</span>
                {savedExports.length > 0 && (
                  <span className="font-mono text-[11px] opacity-90">({savedExports.length})</span>
                )}
              </button>
            </nav>
          </div>

          {user ? (
            <div className="flex items-center gap-2.5 shrink-0">
              <div className="hidden sm:flex items-center gap-2 text-xs text-zinc-300">
                {user.photoURL && (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'User avatar'}
                    referrerPolicy="no-referrer"
                    className="w-6 h-6 rounded-full border border-white/15 object-cover"
                  />
                )}
                <span className="truncate max-w-[120px]">{user.displayName || user.email}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setHasCachedAuthHint(false);
                  try {
                    localStorage.removeItem(AUTH_HINT_STORAGE_KEY);
                    localStorage.removeItem(LAST_UID_STORAGE_KEY);
                  } catch {
                    // ignore storage errors
                  }
                  void signOutUser();
                }}
                className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3 h-3 text-red-400" />
                <span>Sign Out</span>
              </button>
            </div>
          ) : showAuthPendingPlaceholder ? (
            <div
              aria-hidden="true"
              className="h-8 w-24 rounded-lg bg-white/[0.06] border border-white/[0.08] animate-pulse shrink-0"
            />
          ) : (
            <button
              type="button"
              onClick={() => void handleDirectGoogleLogin()}
              className="btn-3d-red px-3 py-1.5 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Log In</span>
            </button>
          )}
        </div>
      </header>

      <main
        onClickCapture={
          authReady && !user && activePage !== 'privacy' && activePage !== 'terms'
            ? (e) => {
                if ((e.target as HTMLElement).closest('a')) return;
                e.preventDefault();
                e.stopPropagation();
                void handleDirectGoogleLogin();
              }
            : undefined
        }
        className="flex-1 max-w-5xl w-full mx-auto px-4 py-4 space-y-4"
      >
        {!showSignedOutUi || activePage === 'privacy' || activePage === 'terms' ? (
          <h1 className="sr-only">
            Fizain Metadata — Free Unlimited Metadata &amp; Free File Embed Tool by Fuad Ahmed
            (Suleman Ahmed Fuad)
          </h1>
        ) : null}
        {!isOnline && offlineDismissed && (
          <div className="surface-3d rounded-xl px-3.5 py-2 border-red-500/40 flex items-center justify-between gap-2 text-xs text-red-200">
            <div className="flex items-center gap-2">
              <WifiOff className="w-4 h-4 text-red-400 shrink-0" />
              <span>Wi-Fi disconnected — reconnect to resume AI extraction.</span>
            </div>
            <button
              type="button"
              onClick={() => setOfflineDismissed(false)}
              className="btn-3d-dark px-2.5 py-1 rounded-lg text-[11px] font-medium text-white cursor-pointer shrink-0"
            >
              Retry
            </button>
          </div>
        )}
        {toastMsg && (
          <div className="surface-3d rounded-xl px-3.5 py-2 border-red-500/40 flex items-center gap-2 text-xs text-zinc-100">
            <CheckCircle2 className="w-3.5 h-3.5 text-red-400 shrink-0" />
            <span>{toastMsg}</span>
          </div>
        )}
        {r2HealthError && (
          <div className="surface-3d rounded-xl px-3.5 py-2.5 border border-amber-500/40 bg-amber-950/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-200">
            <div className="flex items-start sm:items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
              <span>
                <strong className="font-semibold">Cloud Storage Issue:</strong> {r2HealthError}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                void checkR2WorkerHealth().then((h) => {
                  setR2HealthError(h.ok ? null : h.error || 'Cloud storage Worker unavailable.');
                  if (h.ok) showToast('Cloud storage connection restored.');
                });
              }}
              className="btn-3d-dark px-2.5 py-1 rounded-lg text-[11px] font-medium text-white cursor-pointer shrink-0 self-start sm:self-auto"
            >
              Recheck Storage
            </button>
          </div>
        )}

        {activePage === 'privacy' ? (
          <PrivacyPolicyPage
            onBack={() => navigateToPage('workspace')}
            onNavigateLegal={(page) => navigateToPage(page)}
          />
        ) : activePage === 'terms' ? (
          <TermsOfServicePage
            onBack={() => navigateToPage('workspace')}
            onNavigateLegal={(page) => navigateToPage(page)}
          />
        ) : activePage === 'saved' ? (
          <SavedFilesSection
            savedExports={savedExports}
            dailyQuota={dailyQuota}
            nowMs={nowMs}
            isExporting={isExporting}
            isRefreshing={isRefreshingSaved}
            exportProgress={exportProgress}
            onDownloadZip={(zip) => void handleDownloadSavedZip(zip)}
            onDownloadAllZipsInExport={(entry) => void handleDownloadAllZipsInExport(entry)}
            onDownloadCsvsForExport={(entry) => void handleDownloadCsvsForSavedExport(entry)}
            onRequestExtend24h={(entry) => setPendingExtendTarget(entry)}
            onRequestDeleteExport={(entry) => setPendingDeleteTarget(entry)}
            onRequestClearAllExports={() => setPendingDeleteTarget('all')}
            onRefresh={() => void refreshSavedExports()}
            onBackToExtractor={() => navigateToPage('workspace')}
          />
        ) : (
          <>
            {showSignedOutUi && (
              <section
                aria-label="About Fizain Metadata"
                className="surface-3d rounded-2xl p-5 sm:p-6 border border-white/[0.08] space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <img
                      src="https://pub-0aeedf74b11f495ebe9f5f3387ba9fea.r2.dev/Fezain%20Metadata%20%20Logo-01.svg"
                      alt="Fizain Metadata"
                      className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl object-contain shrink-0 bg-black/40 border border-white/10 p-1.5"
                    />
                    <div className="space-y-1 min-w-0">
                      <h1 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
                        Fizain Metadata — Free Unlimited Metadata &amp; File Embed Free
                      </h1>
                      <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed max-w-2xl">
                        Generate SEO titles, descriptions, platform-safe keywords, and ready-to-upload
                        CSVs for <strong className="text-white">thousands of images and videos for free</strong>{' '}
                        with no file limits, plus free 5-star EXIF/IPTC/XMP file embedding in one
                        single ZIP folder.
                      </p>
                      <p className="text-[11px] text-zinc-400">
                        Built for Adobe Stock, Shutterstock, iStock, Getty Images, Freepik / Magnific,
                        Vecteezy, Dreamstime, MiriCanvas, Canva, 123RF, Depositphotos, Alamy, Pngtree,
                        Pikbest, Pond5, Envato &amp; Bigstock by{' '}
                        <strong className="text-zinc-200">Fuad Ahmed</strong> (Suleman Ahmed Fuad)
                        at{' '}
                        <a
                          href="https://fizainstudio.pages.dev/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-red-400 hover:text-red-300 underline decoration-red-400/35 underline-offset-2"
                        >
                          Fizain Studio
                        </a>
                        .
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-3 border-t border-white/[0.06] text-[11px]">
                  <div className="rounded-xl bg-black/35 border border-white/[0.06] px-3 py-2.5">
                    <p className="font-semibold text-white">Metadata Unlimited &amp; Free</p>
                    <p className="text-zinc-400 mt-0.5 leading-relaxed">
                      Process thousands of files with multi-model AI failover and no monthly cap.
                    </p>
                  </div>
                  <div className="rounded-xl bg-black/35 border border-white/[0.06] px-3 py-2.5">
                    <p className="font-semibold text-white">File Embed Free (EXIF / CSV)</p>
                    <p className="text-zinc-400 mt-0.5 leading-relaxed">
                      Embed 5-star metadata into media files together with CSVs, or export CSV-only
                      with original filenames.
                    </p>
                  </div>
                  <div className="rounded-xl bg-black/35 border border-white/[0.06] px-3 py-2.5">
                    <p className="font-semibold text-white">Safe Keywords &amp; Single ZIP</p>
                    <p className="text-zinc-400 mt-0.5 leading-relaxed">
                      Prohibited keywords filtered per platform. Saved in 1 ZIP for 2h with instant
                      source cleanup.
                    </p>
                  </div>
                </div>
              </section>
            )}

            <ModelPoolSection
              isSignedIn={Boolean(user) || showAuthPendingPlaceholder}
              connectedKeys={connectedKeys}
              hasServerGeminiKey={hasServerGeminiKey}
              useServerFallback={useServerFallback}
              onRequireAuth={() => void handleDirectGoogleLogin()}
              onToggleServerFallback={setUseServerFallback}
              onAddKey={handleAddKey}
              onRemoveKey={handleRemoveKey}
              onToggleKey={handleToggleKey}
              onUpdateKey={handleUpdateKey}
            />

            {/* Workspace Section Switcher: Image CSV vs Video CSV (uses shared AI Model Pool above) */}
            <div
              role="tablist"
              aria-label="CSV Generator Mode"
              className="surface-3d rounded-xl p-1.5 grid grid-cols-2 gap-1.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={workspaceMode === 'image'}
                onClick={() => setWorkspaceMode('image')}
                className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-all cursor-pointer ${
                  workspaceMode === 'image'
                    ? 'btn-3d-red text-white'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.03]'
                }`}
              >
                <Images className="w-4 h-4 shrink-0" />
                <span>Image CSV</span>
                {(files.length > 0 || results.length > 0) && (
                  <span className="font-mono text-[11px] opacity-85">
                    ({results.length > 0 ? results.length : files.length})
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={workspaceMode === 'video'}
                onClick={() => setWorkspaceMode('video')}
                className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-all cursor-pointer ${
                  workspaceMode === 'video'
                    ? 'btn-3d-red text-white'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.03]'
                }`}
              >
                <Film className="w-4 h-4 shrink-0" />
                <span>Video CSV</span>
                {(videoFiles.length > 0 || videoResults.length > 0) && (
                  <span className="font-mono text-[11px] opacity-85">
                    ({videoResults.length > 0 ? videoResults.length : videoFiles.length})
                  </span>
                )}
              </button>
            </div>

            {workspaceMode === 'image' ? (
              <FolderExportSection
                isSignedIn={Boolean(user) || showAuthPendingPlaceholder}
                files={files}
                folderName={folderName}
                selectedPlatforms={selectedPlatforms}
                targetFormats={targetFormats}
                includeCsv={includeCsv}
                includeExif={includeExif}
                isProcessing={activeJobMode === 'image'}
                processedCount={processedCount}
                totalFiles={files.length || batchTotalFiles || results.length + failedFiles.length}
                canStart={canStartImage}
                uploadProgress={uploadProgressByMode.image}
                onRequireAuth={() => void handleDirectGoogleLogin()}
                onFilesSelected={handleFilesSelected}
                onAddFiles={(incoming, label) => appendFilesToMode('image', incoming, label)}
                onRemoveFile={(relPath) => handleRemoveFileFromMode('image', relPath)}
                onClearFiles={() => clearExportSessionData('image')}
                onTogglePlatform={handleTogglePlatform}
                onSelectAllPlatforms={handleSelectAllPlatforms}
                onToggleFormat={handleToggleFormat}
                onSelectAllFormats={handleSelectAllFormats}
                onToggleIncludeCsv={() => handleToggleIncludeCsv('image')}
                onToggleIncludeExif={() => handleToggleIncludeExif('image')}
                onStartBatch={() => void runBatchForMode('image', toBatchInputs(files), false)}
                onStopBatch={handleStopBatch}
              />
            ) : (
              <VideoExportSection
                isSignedIn={Boolean(user) || showAuthPendingPlaceholder}
                files={videoFiles}
                folderName={videoFolderName}
                selectedPlatforms={videoSelectedPlatforms}
                targetFormats={videoTargetFormats}
                includeCsv={videoIncludeCsv}
                includeExif={videoIncludeExif}
                isProcessing={activeJobMode === 'video'}
                processedCount={videoProcessedCount}
                totalFiles={
                  videoFiles.length || videoBatchTotalFiles || videoResults.length + videoFailedFiles.length
                }
                canStart={canStartVideo}
                uploadProgress={uploadProgressByMode.video}
                onRequireAuth={() => void handleDirectGoogleLogin()}
                onFilesSelected={handleVideoFilesSelected}
                onAddFiles={(incoming, label) => appendFilesToMode('video', incoming, label)}
                onRemoveFile={(relPath) => handleRemoveFileFromMode('video', relPath)}
                onClearFiles={() => clearExportSessionData('video')}
                onTogglePlatform={handleToggleVideoPlatform}
                onSelectAllPlatforms={handleSelectAllVideoPlatforms}
                onToggleFormat={handleToggleVideoFormat}
                onSelectAllFormats={handleSelectAllVideoFormats}
                onToggleIncludeCsv={() => handleToggleIncludeCsv('video')}
                onToggleIncludeExif={() => handleToggleIncludeExif('video')}
                onStartBatch={() =>
                  void runBatchForMode('video', toBatchInputs(videoFiles), false)
                }
                onStopBatch={handleStopBatch}
              />
            )}

            <DashboardSection
              mediaMode={workspaceMode}
              totalFiles={activeFilesCount || activeBatchTotal || activeResults.length + activeFailed.length}
              processedCount={isVideoView ? videoProcessedCount : processedCount}
              retriesCount={isVideoView ? videoRetriesCount : retriesCount}
              failedCount={activeFailed.length}
              activeModelsCount={activeModelsCount}
              elapsedSeconds={isVideoView ? videoElapsedSeconds : elapsedSeconds}
              isProcessing={activeJobMode === workspaceMode}
              autoCleanSeconds={isVideoView ? videoAutoCleanSeconds : autoCleanSeconds}
              isExporting={isExporting}
              exportProgress={exportProgress}
              logs={isVideoView ? videoLogs : logs}
              results={activeResults}
              savedZips={isVideoView ? videoSavedZips : savedZips}
              savedExports={savedExports}
              dailyQuota={dailyQuota}
              nowMs={nowMs}
              targetFormats={isVideoView ? videoTargetFormats : targetFormats}
              selectedPlatforms={isVideoView ? videoSelectedPlatforms : selectedPlatforms}
              includeCsv={isVideoView ? videoIncludeCsv : includeCsv}
              includeExif={isVideoView ? videoIncludeExif : includeExif}
              onToggleIncludeCsv={() => handleToggleIncludeCsv(workspaceMode)}
              onToggleIncludeExif={() => handleToggleIncludeExif(workspaceMode)}
              recentBatches={recentBatches}
              onRenameAllFromTitles={() => handleRenameAllFromTitles(workspaceMode)}
              onResetFilenamesToOriginal={() => handleResetFilenamesToOriginal(workspaceMode)}
              onResetToOriginalFormat={() => {
                if (isVideoView) {
                  setVideoTargetFormats(['original']);
                  persistSessionUpdate('video', { targetFormats: ['original'] }, { force: true });
                } else {
                  setTargetFormats(['original']);
                  persistSessionUpdate('image', { targetFormats: ['original'] }, { force: true });
                }
              }}
              onUpdateItemFilename={(id, newFilename) => {
                const updater = (prev: ExtractedMetadataItem[]) =>
                  prev.map((r) => (r.id === id ? { ...r, customFilename: newFilename } : r));
                if (isVideoView) {
                  setVideoResults((prev) => {
                    const next = updater(prev);
                    persistSessionUpdate('video', { results: next });
                    return next;
                  });
                } else {
                  setResults((prev) => {
                    const next = updater(prev);
                    persistSessionUpdate('image', { results: next });
                    return next;
                  });
                }
              }}
              onUpdateItemTitle={(id, newTitle) => {
                const updater = (prev: ExtractedMetadataItem[]) =>
                  prev.map((r) => (r.id === id ? { ...r, title: newTitle } : r));
                if (isVideoView) {
                  setVideoResults((prev) => {
                    const next = updater(prev);
                    persistSessionUpdate('video', { results: next });
                    return next;
                  });
                } else {
                  setResults((prev) => {
                    const next = updater(prev);
                    persistSessionUpdate('image', { results: next });
                    return next;
                  });
                }
              }}
              onRemoveResultItem={(id) => {
                const targetList = isVideoView ? videoResults : results;
                const targetItem = targetList.find((r) => r.id === id);
                if (targetItem?.mediaStorageId) {
                  void deleteMediaFilesFromStorage([targetItem.mediaStorageId]);
                }
                const updater = (prev: ExtractedMetadataItem[]) => prev.filter((r) => r.id !== id);
                if (isVideoView) {
                  setVideoResults((prev) => {
                    const next = updater(prev);
                    persistSessionUpdate('video', { results: next }, { force: true });
                    return next;
                  });
                } else {
                  setResults((prev) => {
                    const next = updater(prev);
                    persistSessionUpdate('image', { results: next }, { force: true });
                    return next;
                  });
                }
              }}
              onDownloadCsvs={() => void handleDownloadCsvsForMode(workspaceMode)}
              onDownloadSavedZip={(zip) => void handleDownloadSavedZip(zip)}
              onDownloadAllSavedZips={() => void handleDownloadAllSavedZips(workspaceMode)}
              onDownloadAllSavedExportZips={(entry) => void handleDownloadAllZipsInExport(entry)}
              onDownloadCsvsForExport={(entry) => void handleDownloadCsvsForSavedExport(entry)}
              onRequestExtend24h={(entry) => setPendingExtendTarget(entry)}
              onRequestDeleteExport={(entry) => setPendingDeleteTarget(entry)}
              onOpenSavedFiles={() => navigateToPage('saved')}
              onRetryFailed={() =>
                void runBatchForMode(
                  workspaceMode,
                  activeFailed.map((f) => ({
                    file: f.file.size > 0 ? f.file : undefined,
                    storageId: f.storageId,
                    name: f.file.name,
                    size: f.file.size,
                    mimeType: f.file.type,
                  })),
                  true
                )
              }
              onClearSessionNow={() =>
                clearExportSessionData(
                  workspaceMode,
                  `Deleted saved ${isVideoView ? 'video' : 'image'} ZIP and cloud session.`
                )
              }
              onDeleteBatch={handleDeleteBatch}
              onClearLogs={() => (isVideoView ? setVideoLogs([]) : setLogs([]))}
            />
          </>
        )}
      </main>

      <footer className="border-t border-white/[0.08] bg-[#08080a]/90 mt-8">
        <div className="max-w-5xl mx-auto px-4 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-zinc-400">
          <p className="text-center sm:text-left">
            <span className="font-semibold text-zinc-200">Fizain Metadata</span> — made by{' '}
            <a
              href="https://fizainstudio.pages.dev/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-red-400 hover:text-red-300 underline decoration-red-400/35 underline-offset-2"
            >
              Fizain Studio
            </a>
            .
          </p>

          <nav aria-label="Footer Legal Links" className="flex flex-wrap items-center justify-center gap-4">
            <a
              href="#privacy-policy"
              onClick={(e) => {
                e.preventDefault();
                navigateToPage('privacy');
              }}
              className={`hover:text-white transition-colors ${
                activePage === 'privacy' ? 'text-red-400 font-medium' : ''
              }`}
            >
              Privacy Policy
            </a>
            <a
              href="#terms-of-service"
              onClick={(e) => {
                e.preventDefault();
                navigateToPage('terms');
              }}
              className={`hover:text-white transition-colors ${
                activePage === 'terms' ? 'text-red-400 font-medium' : ''
              }`}
            >
              Terms of Service
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  const desktopAuthPort = getValidatedDesktopAuthPort();
  return (
    <ErrorBoundary>
      {desktopAuthPort ? (
        <DesktopAuthHandoffScreen port={desktopAuthPort} />
      ) : (
        <WorkspaceApp />
      )}
    </ErrorBoundary>
  );
}
