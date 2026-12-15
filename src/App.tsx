import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LogIn,
  LogOut,
  CheckCircle2,
  Images,
  Film,
  WifiOff,
  RefreshCw,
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
  type User,
  type BatchRecord,
  type TargetFormat,
  type VideoTargetFormat,
} from './lib/firebase';
import { FREE_PROVIDER_IDS, type ConnectedKey, type ProviderId } from './data/models';
import {
  downloadSelectedPlatformCsvs,
  saveExportDirectlyToFolder,
  makeSeoFilenameFromTitle,
  type ExtractedMetadataItem,
  type StockPlatformId,
} from './utils/csvExporter';
import {
  clearModeMediaFromStorage,
  cleanupR2SessionForMode,
  deleteMediaFilesFromStorage,
  startR2SessionForMode,
} from './utils/mediaStorage';
import type { DetectedImageFile } from './utils/imageProcessor';
import type { DetectedVideoFile } from './utils/videoProcessor';
import { runHighSpeedBatch, type FailedBatchFile, type LogEntry } from './utils/batchRunner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginGate } from './components/LoginGate';
import { ModelPoolSection } from './components/ModelPoolSection';
import { R2StorageBar } from './components/R2StorageBar';
import { FolderExportSection } from './components/FolderExportSection';
import { VideoExportSection, VIDEO_FORMAT_OPTIONS } from './components/VideoExportSection';
import { DashboardSection } from './components/DashboardSection';

const KEYS_STORAGE_PREFIX = 'fizainmetadata_keys_v1_';
const LEGACY_KEYS_STORAGE_PREFIX = 'crimsonstock_keys_v1_';
const AUTO_CLEAR_SECONDS = 60;

type WorkspaceMode = 'image' | 'video';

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
  'freepik',
  'vecteezy',
  'dreamstime',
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

function WorkspaceApp() {
  const [user, setUser] = useState<User | null>(null);
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('image');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [offlineDismissed, setOfflineDismissed] = useState(false);

  const [hasServerGeminiKey, setHasServerGeminiKey] = useState(false);
  const [useServerFallback, setUseServerFallback] = useState(true);
  const [connectedKeys, setConnectedKeys] = useState<ConnectedKey[]>([]);

  // Image CSV workspace state
  const [files, setFiles] = useState<DetectedImageFile[]>([]);
  const [folderName, setFolderName] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<StockPlatformId[]>([
    'adobe_stock',
    'shutterstock',
    'istock',
    'freepik',
  ]);
  const [targetFormats, setTargetFormats] = useState<TargetFormat[]>(['original']);
  const [batchTotalFiles, setBatchTotalFiles] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [retriesCount, setRetriesCount] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [autoCleanSeconds, setAutoCleanSeconds] = useState<number | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [results, setResults] = useState<ExtractedMetadataItem[]>([]);
  const [failedFiles, setFailedFiles] = useState<FailedBatchFile[]>([]);

  // Video CSV workspace state
  const [videoFiles, setVideoFiles] = useState<DetectedVideoFile[]>([]);
  const [videoFolderName, setVideoFolderName] = useState('');
  const [videoSelectedPlatforms, setVideoSelectedPlatforms] = useState<StockPlatformId[]>([
    'adobe_stock',
    'shutterstock',
    'istock',
    'freepik',
  ]);
  const [videoTargetFormats, setVideoTargetFormats] = useState<VideoTargetFormat[]>(['original']);
  const [videoBatchTotalFiles, setVideoBatchTotalFiles] = useState(0);
  const [videoProcessedCount, setVideoProcessedCount] = useState(0);
  const [videoRetriesCount, setVideoRetriesCount] = useState(0);
  const [videoElapsedSeconds, setVideoElapsedSeconds] = useState(0);
  const [videoAutoCleanSeconds, setVideoAutoCleanSeconds] = useState<number | null>(null);
  const [videoLogs, setVideoLogs] = useState<LogEntry[]>([]);
  const [videoResults, setVideoResults] = useState<ExtractedMetadataItem[]>([]);
  const [videoFailedFiles, setVideoFailedFiles] = useState<FailedBatchFile[]>([]);

  const [activeJobMode, setActiveJobMode] = useState<WorkspaceMode | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<{
    done: number;
    total: number;
    currentFilename: string;
  } | null>(null);
  const [recentBatches, setRecentBatches] = useState<BatchRecord[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const autoCleanTimersRef = useRef<Record<WorkspaceMode, number | null>>({
    image: null,
    video: null,
  });

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setOfflineDismissed(false);
      fetch('/api/server-capabilities')
        .then((r) => r.json())
        .then((data: { hasServerGeminiKey?: boolean }) => {
          setHasServerGeminiKey(Boolean(data.hasServerGeminiKey));
        })
        .catch(() => {});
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
      setUser(currentUser);
      if (currentUser) {
        setShowLoginModal(false);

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
          const [cloudRecords, history] = await Promise.all([
            fetchUserApiKeys(currentUser.uid),
            fetchRecentBatches(currentUser.uid),
          ]);
          setRecentBatches(history);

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

          setConnectedKeys(cloudKeys);
          persistLocalKeys(currentUser.uid, cloudKeys);
        } catch (err) {
          console.error(err);
        }
      } else {
        setConnectedKeys([]);
        setRecentBatches([]);
      }
    });
    return unsub;
  }, [persistLocalKeys]);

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

  const clearExportSessionData = useCallback(
    (mode: WorkspaceMode, reason?: string) => {
      cancelAutoClean(mode);
      void clearModeMediaFromStorage(mode);
      if (mode === 'video') {
        setVideoFiles([]);
        setVideoFolderName('');
        setVideoResults([]);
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
        setFailedFiles([]);
        setBatchTotalFiles(0);
        setLogs([]);
        setProcessedCount(0);
        setRetriesCount(0);
        setElapsedSeconds(0);
      }
      if (reason) {
        showToast(reason);
      }
    },
    [cancelAutoClean, showToast]
  );

  const startAutoCleanCountdown = useCallback(
    (mode: WorkspaceMode) => {
      cancelAutoClean(mode);
      const setCountdown = mode === 'video' ? setVideoAutoCleanSeconds : setAutoCleanSeconds;
      const label = mode === 'video' ? 'videos' : 'images';
      setCountdown(AUTO_CLEAR_SECONDS);
      autoCleanTimersRef.current[mode] = window.setInterval(() => {
        setCountdown((prev) => {
          if (prev === null) return null;
          if (prev <= 1) {
            const activeTimer = autoCleanTimersRef.current[mode];
            if (activeTimer !== null) clearInterval(activeTimer);
            autoCleanTimersRef.current[mode] = null;
            clearExportSessionData(
              mode,
              `Cleaned exported ${label} & session data after 1 minute for safety.`
            );
            return null;
          }
          return prev - 1;
        });
      }, 1000);
    },
    [cancelAutoClean, clearExportSessionData]
  );

  useEffect(() => {
    const onPageHide = () => {
      void cleanupR2SessionForMode('image');
      void cleanupR2SessionForMode('video');
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      if (autoCleanTimersRef.current.image !== null) clearInterval(autoCleanTimersRef.current.image);
      if (autoCleanTimersRef.current.video !== null) clearInterval(autoCleanTimersRef.current.video);
      if (timerRef.current !== null) clearInterval(timerRef.current);
    };
  }, []);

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

  const handleFilesSelected = (picked: DetectedImageFile[], name: string) => {
    cancelAutoClean('image');
    void clearModeMediaFromStorage('image');
    setFiles(picked);
    setFolderName(name);
    setBatchTotalFiles(picked.length);
    setProcessedCount(0);
    setRetriesCount(0);
    setElapsedSeconds(0);
    setResults([]);
    setFailedFiles([]);
  };

  const handleVideoFilesSelected = (picked: DetectedVideoFile[], name: string) => {
    cancelAutoClean('video');
    void clearModeMediaFromStorage('video');
    setVideoFiles(picked);
    setVideoFolderName(name);
    setVideoBatchTotalFiles(picked.length);
    setVideoProcessedCount(0);
    setVideoRetriesCount(0);
    setVideoElapsedSeconds(0);
    setVideoResults([]);
    setVideoFailedFiles([]);
  };

  const handleTogglePlatform = (id: StockPlatformId) => {
    setSelectedPlatforms((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const handleToggleVideoPlatform = (id: StockPlatformId) => {
    setVideoSelectedPlatforms((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const handleSelectAllPlatforms = () => setSelectedPlatforms(ALL_PLATFORMS);
  const handleSelectAllVideoPlatforms = () => setVideoSelectedPlatforms(ALL_PLATFORMS);

  const handleToggleFormat = (fmt: TargetFormat) => {
    setTargetFormats((prev) => {
      if (prev.includes(fmt)) {
        return prev.length > 1 ? prev.filter((f) => f !== fmt) : prev;
      }
      return [...prev, fmt];
    });
  };

  const handleSelectAllFormats = () => {
    setTargetFormats((prev) =>
      prev.length === ALL_IMAGE_TARGET_FORMATS.length ? ['original'] : ALL_IMAGE_TARGET_FORMATS
    );
  };

  const handleToggleVideoFormat = (fmt: VideoTargetFormat) => {
    setVideoTargetFormats((prev) => {
      if (prev.includes(fmt)) {
        return prev.length > 1 ? prev.filter((f) => f !== fmt) : prev;
      }
      return [...prev, fmt];
    });
  };

  const handleSelectAllVideoFormats = () => {
    setVideoTargetFormats((prev) =>
      prev.length === ALL_VIDEO_TARGET_FORMATS.length ? ['original'] : ALL_VIDEO_TARGET_FORMATS
    );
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
    const r2Cleaned = await cleanupR2SessionForMode(mode);
    const r2Suffix =
      r2Cleaned.deletedFiles > 0
        ? ` · Deleted ${r2Cleaned.deletedFiles} temp R2 files.`
        : '';

    showToast(`${summaryToast}${r2Suffix}`);
    startAutoCleanCountdown(mode);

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

  const handleDownloadCsvsForMode = async (
    mode: WorkspaceMode,
    itemsToExport?: ExtractedMetadataItem[],
    durationOverride?: number
  ) => {
    const isVideo = mode === 'video';
    const exportItems = itemsToExport ?? (isVideo ? videoResults : results);
    const platforms = isVideo ? videoSelectedPlatforms : selectedPlatforms;
    const formats = isVideo ? videoTargetFormats : targetFormats;
    const folder = isVideo ? videoFolderName : folderName;
    const totalCount = isVideo ? videoFiles.length : files.length;
    const durationSec = durationOverride ?? (isVideo ? videoElapsedSeconds : elapsedSeconds);

    if (exportItems.length === 0 || platforms.length === 0 || formats.length === 0 || isExporting) {
      return;
    }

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
          includeEmbeddedMedia: true,
          onProgress: (done, total, currentFilename) => {
            setExportProgress({ done, total, currentFilename });
          },
        }
      );

      const embeddedNote =
        outcome.embeddedMediaCount > 0
          ? ` + ${outcome.embeddedMediaCount} embedded ${isVideo ? 'videos' : 'images'}`
          : '';

      const summaryToast =
        outcome.mode === 'folder'
          ? `Downloaded ${outcome.fileCount} CSVs${embeddedNote} in ${outcome.downloadName}.`
          : `Downloaded ${outcome.downloadName} to Downloads.`;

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

  const handleSaveToDiskFolderForMode = async (mode: WorkspaceMode) => {
    const isVideo = mode === 'video';
    const exportItems = isVideo ? videoResults : results;
    const platforms = isVideo ? videoSelectedPlatforms : selectedPlatforms;
    const formats = isVideo ? videoTargetFormats : targetFormats;
    const folder = isVideo ? videoFolderName : folderName;
    const totalCount = isVideo ? videoFiles.length : files.length;
    const durationSec = isVideo ? videoElapsedSeconds : elapsedSeconds;

    if (exportItems.length === 0 || platforms.length === 0 || formats.length === 0 || isExporting) {
      return;
    }

    setIsExporting(true);
    setExportProgress(null);

    try {
      const outcome = await saveExportDirectlyToFolder(
        platforms,
        exportItems,
        formats,
        folder,
        mode,
        {
          includeEmbeddedMedia: true,
          onProgress: (done, total, currentFilename) => {
            setExportProgress({ done, total, currentFilename });
          },
        }
      );

      const summaryToast = `Saved ${outcome.fileCount} CSVs + ${outcome.embeddedMediaCount} ${
        isVideo ? 'videos' : 'images'
      } directly to ${outcome.downloadName}`;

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
      if ((err as { name?: string })?.name === 'AbortError') {
        showToast('Folder selection cancelled.');
      } else {
        const msg = err instanceof Error ? err.message : 'Direct folder save failed.';
        showToast(msg);
      }
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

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
      setVideoResults(updater);
    } else {
      setResults(updater);
    }
    showToast('Replaced CSV & embedded filenames using AI titles.');
  };

  const handleResetFilenamesToOriginal = (mode: WorkspaceMode) => {
    const updater = (prev: ExtractedMetadataItem[]) =>
      prev.map((item) => ({ ...item, customFilename: undefined }));
    if (mode === 'video') {
      setVideoResults(updater);
    } else {
      setResults(updater);
    }
    showToast('Restored original filenames.');
  };

  const runBatchForMode = async (
    mode: WorkspaceMode,
    targetFiles: File[],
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
      await clearModeMediaFromStorage(mode);
      const r2Session = startR2SessionForMode(mode);
      setTotal(targetFiles.length);
      setDone(0);
      setRetries(0);
      setElapsed(0);
      setModeResults([]);
      setModeLogs(
        r2Session
          ? [
              {
                id: `r2-${Date.now()}`,
                timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
                level: 'info',
                message: `Cloudflare R2 temp session temp/${r2Session}/ active on fizainmetadata (auto-deletes after download).`,
              },
            ]
          : []
      );
    }
    setModeFailed([]);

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
            setModeLogs((prev) => [...prev.slice(-149), entry]);
          },
          onItemsBatch: (batch) => {
            setModeResults((prev) => [...prev, ...batch]);
          },
          onProgress: (done, _total, retries) => {
            setDone(baseProcessed + done);
            setRetries(baseRetries + retries);
          },
          onKeyStatusChange: (keyId, patch) => {
            setConnectedKeys((prev) =>
              prev.map((k) => (k.id === keyId ? { ...k, ...patch } : k))
            );
          },
        },
      });

      setElapsed(outcome.durationSeconds);
      setModeFailed(outcome.failedFiles);

      const finalResults = appendToExisting
        ? [...existingResults, ...outcome.results]
        : outcome.results;
      setModeResults(finalResults);

      if (outcome.fatalError) {
        showToast(outcome.fatalError);
      }

      if (!controller.signal.aborted && finalResults.length > 0) {
        await handleDownloadCsvsForMode(mode, finalResults, outcome.durationSeconds);
      }

      if (!controller.signal.aborted) {
        if (outcome.failedFiles.length === 0) {
          if (isVideo) setVideoFiles([]);
          else setFiles([]);
        } else {
          const remainingSet = new Set(outcome.failedFiles.map((f) => f.file));
          if (isVideo) {
            setVideoFiles((prev) => prev.filter((item) => remainingSet.has(item.file)));
          } else {
            setFiles((prev) => prev.filter((item) => remainingSet.has(item.file)));
          }
        }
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
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setActiveJobMode(null);
      abortRef.current = null;
    }
  };

  const handleStopBatch = () => {
    const runningMode = activeJobMode;
    abortRef.current?.abort();
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setActiveJobMode(null);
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

      {/* Compact Top Bar */}
      <header className="sticky top-0 z-30 backdrop-blur-md bg-[#08080a]/85 border-b border-white/8">
        <div className="max-w-5xl mx-auto px-4 py-2.5 flex items-center justify-between gap-6">
          <a
            href="#models"
            className="flex items-center gap-2.5 text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            <img
              src="https://pub-0aeedf74b11f495ebe9f5f3387ba9fea.r2.dev/Fezain%20Metadata%20%20Logo-01.svg"
              alt="Fizain Metadata"
              className="w-8 h-8 rounded-lg object-contain shrink-0"
            />
            <span>Fizain Metadata</span>
          </a>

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
                onClick={() => signOutUser()}
                className="btn-3d-dark px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3 h-3 text-red-400" />
                <span>Sign Out</span>
              </button>
            </div>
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
          !user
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
        <h1 className="sr-only">
          Fizain Metadata — Free AI Image and Video Metadata Extractor and Stock CSV Generator
        </h1>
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

        <ModelPoolSection
          isSignedIn={Boolean(user)}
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

        <R2StorageBar />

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
            isSignedIn={Boolean(user)}
            files={files}
            folderName={folderName}
            selectedPlatforms={selectedPlatforms}
            targetFormats={targetFormats}
            isProcessing={activeJobMode === 'image'}
            canStart={canStartImage}
            onRequireAuth={() => void handleDirectGoogleLogin()}
            onFilesSelected={handleFilesSelected}
            onClearFiles={() => {
              setFiles([]);
              setFolderName('');
            }}
            onTogglePlatform={handleTogglePlatform}
            onSelectAllPlatforms={handleSelectAllPlatforms}
            onToggleFormat={handleToggleFormat}
            onSelectAllFormats={handleSelectAllFormats}
            onStartBatch={() =>
              void runBatchForMode(
                'image',
                files.map((f) => f.file),
                false
              )
            }
            onStopBatch={handleStopBatch}
          />
        ) : (
          <VideoExportSection
            isSignedIn={Boolean(user)}
            files={videoFiles}
            folderName={videoFolderName}
            selectedPlatforms={videoSelectedPlatforms}
            targetFormats={videoTargetFormats}
            isProcessing={activeJobMode === 'video'}
            canStart={canStartVideo}
            onRequireAuth={() => void handleDirectGoogleLogin()}
            onFilesSelected={handleVideoFilesSelected}
            onClearFiles={() => {
              setVideoFiles([]);
              setVideoFolderName('');
            }}
            onTogglePlatform={handleToggleVideoPlatform}
            onSelectAllPlatforms={handleSelectAllVideoPlatforms}
            onToggleFormat={handleToggleVideoFormat}
            onSelectAllFormats={handleSelectAllVideoFormats}
            onStartBatch={() =>
              void runBatchForMode(
                'video',
                videoFiles.map((f) => f.file),
                false
              )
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
          targetFormats={isVideoView ? videoTargetFormats : targetFormats}
          selectedPlatforms={isVideoView ? videoSelectedPlatforms : selectedPlatforms}
          recentBatches={recentBatches}
          onRenameAllFromTitles={() => handleRenameAllFromTitles(workspaceMode)}
          onResetFilenamesToOriginal={() => handleResetFilenamesToOriginal(workspaceMode)}
          onResetToOriginalFormat={() =>
            isVideoView ? setVideoTargetFormats(['original']) : setTargetFormats(['original'])
          }
          onUpdateItemFilename={(id, newFilename) => {
            const updater = (prev: ExtractedMetadataItem[]) =>
              prev.map((r) => (r.id === id ? { ...r, customFilename: newFilename } : r));
            if (isVideoView) setVideoResults(updater);
            else setResults(updater);
          }}
          onUpdateItemTitle={(id, newTitle) => {
            const updater = (prev: ExtractedMetadataItem[]) =>
              prev.map((r) => (r.id === id ? { ...r, title: newTitle } : r));
            if (isVideoView) setVideoResults(updater);
            else setResults(updater);
          }}
          onRemoveResultItem={(id) => {
            const targetList = isVideoView ? videoResults : results;
            const targetItem = targetList.find((r) => r.id === id);
            if (targetItem?.mediaStorageId) {
              void deleteMediaFilesFromStorage([targetItem.mediaStorageId]);
            }
            const updater = (prev: ExtractedMetadataItem[]) => prev.filter((r) => r.id !== id);
            if (isVideoView) setVideoResults(updater);
            else setResults(updater);
          }}
          onDownloadCsvs={() => void handleDownloadCsvsForMode(workspaceMode)}
          onSaveToFolder={() => void handleSaveToDiskFolderForMode(workspaceMode)}
          onRetryFailed={() =>
            void runBatchForMode(
              workspaceMode,
              activeFailed.map((f) => f.file),
              true
            )
          }
          onClearSessionNow={() =>
            clearExportSessionData(
              workspaceMode,
              `Exported ${isVideoView ? 'videos' : 'images'} & browser storage cleared.`
            )
          }
          onDeleteBatch={handleDeleteBatch}
          onClearLogs={() => (isVideoView ? setVideoLogs([]) : setLogs([]))}
        />
      </main>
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
