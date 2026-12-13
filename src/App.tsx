import { useCallback, useEffect, useRef, useState } from 'react';
import { Layers, LogIn, LogOut, CheckCircle2 } from 'lucide-react';
import {
  auth,
  onAuthStateChanged,
  signInWithGoogle,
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
} from './lib/firebase';
import { FREE_PROVIDER_IDS, type ConnectedKey, type ProviderId } from './data/models';
import {
  downloadSelectedPlatformCsvs,
  type ExtractedMetadataItem,
  type StockPlatformId,
} from './utils/csvExporter';
import type { DetectedImageFile } from './utils/imageProcessor';
import { runHighSpeedBatch, type FailedBatchFile, type LogEntry } from './utils/batchRunner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginGate } from './components/LoginGate';
import { ModelPoolSection } from './components/ModelPoolSection';
import { FolderExportSection } from './components/FolderExportSection';
import { DashboardSection } from './components/DashboardSection';

const KEYS_STORAGE_PREFIX = 'fizainmetadata_keys_v1_';
const LEGACY_KEYS_STORAGE_PREFIX = 'crimsonstock_keys_v1_';
const AUTO_CLEAR_SECONDS = 60;

function WorkspaceApp() {
  const [user, setUser] = useState<User | null>(null);
  const [showLoginModal, setShowLoginModal] = useState(false);

  const [hasServerGeminiKey, setHasServerGeminiKey] = useState(false);
  const [useServerFallback, setUseServerFallback] = useState(true);
  const [connectedKeys, setConnectedKeys] = useState<ConnectedKey[]>([]);

  const [files, setFiles] = useState<DetectedImageFile[]>([]);
  const [folderName, setFolderName] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<StockPlatformId[]>([
    'adobe_stock',
    'shutterstock',
    'istock',
    'freepik',
  ]);
  const [targetFormats, setTargetFormats] = useState<TargetFormat[]>(['original']);

  const [isProcessing, setIsProcessing] = useState(false);
  const [batchTotalFiles, setBatchTotalFiles] = useState(0);
  const [processedCount, setProcessedCount] = useState(0);
  const [retriesCount, setRetriesCount] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [autoCleanSeconds, setAutoCleanSeconds] = useState<number | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [results, setResults] = useState<ExtractedMetadataItem[]>([]);
  const [failedFiles, setFailedFiles] = useState<FailedBatchFile[]>([]);
  const [recentBatches, setRecentBatches] = useState<BatchRecord[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const autoCleanTimerRef = useRef<number | null>(null);

  useEffect(() => {
    fetch('/api/server-capabilities')
      .then((r) => r.json())
      .then((data: { hasServerGeminiKey?: boolean }) => {
        setHasServerGeminiKey(Boolean(data.hasServerGeminiKey));
      })
      .catch(() => setHasServerGeminiKey(false));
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

        // Load cached keys immediately for fast UI, then sync & restore from Google account Firestore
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

          // Migrate any local-only keys into Firestore so they stay saved on the user's Google account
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
    if (user || isAuthOpeningRef.current) return;
    isAuthOpeningRef.current = true;
    try {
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
  }, [user, showToast]);

  const cancelAutoClean = useCallback(() => {
    if (autoCleanTimerRef.current !== null) {
      clearInterval(autoCleanTimerRef.current);
      autoCleanTimerRef.current = null;
    }
    setAutoCleanSeconds(null);
  }, []);

  const clearExportSessionData = useCallback(
    (reason?: string) => {
      cancelAutoClean();
      setFiles([]);
      setFolderName('');
      setResults([]);
      setFailedFiles([]);
      setBatchTotalFiles(0);
      setLogs([]);
      setProcessedCount(0);
      setRetriesCount(0);
      setElapsedSeconds(0);
      try {
        sessionStorage.clear();
      } catch {
        // ignore
      }
      if (reason) {
        showToast(reason);
      }
    },
    [cancelAutoClean, showToast]
  );

  const startAutoCleanCountdown = useCallback(() => {
    cancelAutoClean();
    setAutoCleanSeconds(AUTO_CLEAR_SECONDS);
    autoCleanTimerRef.current = window.setInterval(() => {
      setAutoCleanSeconds((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          clearInterval(autoCleanTimerRef.current!);
          autoCleanTimerRef.current = null;
          clearExportSessionData('Cleaned exported images & session data after 1 minute for safety.');
          return null;
        }
        return prev - 1;
      });
    }, 1000);
  }, [cancelAutoClean, clearExportSessionData]);

  useEffect(() => {
    return () => {
      if (autoCleanTimerRef.current !== null) clearInterval(autoCleanTimerRef.current);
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
    cancelAutoClean();
    setFiles(picked);
    setFolderName(name);
    setBatchTotalFiles(picked.length);
    setProcessedCount(0);
    setRetriesCount(0);
    setElapsedSeconds(0);
    setResults([]);
    setFailedFiles([]);
  };

  const handleTogglePlatform = (id: StockPlatformId) => {
    setSelectedPlatforms((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const handleSelectAllPlatforms = () => {
    setSelectedPlatforms([
      'adobe_stock',
      'shutterstock',
      'istock',
      'freepik',
      'vecteezy',
      'dreamstime',
      'others',
    ]);
  };

  const ALL_TARGET_FORMATS: TargetFormat[] = [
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
      prev.length === ALL_TARGET_FORMATS.length ? ['original'] : ALL_TARGET_FORMATS
    );
  };

  const primaryBatchFormat: TargetFormat =
    targetFormats.find((f) => ['eps', 'ai', 'svg', 'pdf'].includes(f)) ??
    targetFormats[0] ??
    'original';

  const activeModelsCount =
    connectedKeys.filter((k) => k.enabled && k.apiKey.trim().length > 0).length +
    (hasServerGeminiKey && useServerFallback ? 1 : 0);

  const canStart =
    files.length > 0 &&
    selectedPlatforms.length > 0 &&
    targetFormats.length > 0 &&
    activeModelsCount > 0;

  const handleDownloadCsvs = async (
    itemsToExport: ExtractedMetadataItem[] = results,
    durationSec: number = elapsedSeconds
  ) => {
    if (itemsToExport.length === 0 || selectedPlatforms.length === 0 || targetFormats.length === 0) return;

    const outcome = await downloadSelectedPlatformCsvs(
      selectedPlatforms,
      itemsToExport,
      targetFormats,
      folderName
    );

    showToast(
      outcome.formatCount > 1
        ? `Downloaded ${outcome.formatCount} format folders (${outcome.fileCount} CSVs) in ${outcome.downloadName}.`
        : outcome.mode === 'folder'
          ? `Downloaded ${outcome.fileCount} platform CSVs in folder archive (${outcome.downloadName}).`
          : `Downloaded ${outcome.downloadName} to Downloads.`
    );

    startAutoCleanCountdown();

    if (user?.uid) {
      const uid = user.uid;
      const batchPayload = {
        uid,
        folderName: folderName || 'Image Batch',
        totalImages: files.length || itemsToExport.length,
        successCount: itemsToExport.length,
        targetFormat: targetFormats[0] ?? 'original',
        platforms: [...selectedPlatforms],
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

  const runBatchFiles = async (targetFiles: File[], appendToExisting: boolean) => {
    if (
      targetFiles.length === 0 ||
      selectedPlatforms.length === 0 ||
      targetFormats.length === 0 ||
      activeModelsCount === 0 ||
      isProcessing
    ) {
      return;
    }

    cancelAutoClean();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsProcessing(true);
    setConnectedKeys((prev) =>
      prev.map((k) =>
        k.enabled ? { ...k, status: 'ready', cooldownUntil: 0, lastError: undefined } : k
      )
    );
    const baseProcessed = appendToExisting ? results.length : 0;
    const baseRetries = appendToExisting ? retriesCount : 0;
    if (!appendToExisting) {
      setBatchTotalFiles(targetFiles.length);
      setProcessedCount(0);
      setRetriesCount(0);
      setElapsedSeconds(0);
      setResults([]);
      setLogs([]);
    }
    setFailedFiles([]);

    const startMs = performance.now();
    timerRef.current = window.setInterval(() => {
      setElapsedSeconds((performance.now() - startMs) / 1000);
    }, 250);

    try {
      const outcome = await runHighSpeedBatch({
        files: targetFiles,
        keys: connectedKeys,
        useServerGeminiFallback: hasServerGeminiKey && useServerFallback,
        targetFormat: primaryBatchFormat,
        signal: controller.signal,
        callbacks: {
          onLog: (entry) => {
            setLogs((prev) => [...prev.slice(-149), entry]);
          },
          onItemsBatch: (batch) => {
            setResults((prev) => [...prev, ...batch]);
          },
          onProgress: (done, _total, retries) => {
            setProcessedCount(baseProcessed + done);
            setRetriesCount(baseRetries + retries);
          },
          onKeyStatusChange: (keyId, patch) => {
            setConnectedKeys((prev) =>
              prev.map((k) => (k.id === keyId ? { ...k, ...patch } : k))
            );
          },
        },
      });

      setElapsedSeconds(outcome.durationSeconds);
      setFailedFiles(outcome.failedFiles);

      const finalResults = appendToExisting ? [...results, ...outcome.results] : outcome.results;
      setResults(finalResults);

      if (outcome.fatalError) {
        showToast(outcome.fatalError);
      }

      if (!controller.signal.aborted && finalResults.length > 0) {
        await handleDownloadCsvs(finalResults, outcome.durationSeconds);
      }

      if (!controller.signal.aborted) {
        if (outcome.failedFiles.length === 0) {
          // Only delete images after ALL images completed scanning AND CSV generation finished
          setFiles([]);
        } else {
          const remainingSet = new Set(outcome.failedFiles.map((f) => f.file));
          setFiles((prev) => prev.filter((item) => remainingSet.has(item.file)));
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setLogs((prev) => [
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
      setIsProcessing(false);
      abortRef.current = null;
    }
  };

  const handleStartBatch = async () => {
    if (!canStart || isProcessing) return;
    await runBatchFiles(
      files.map((f) => f.file),
      false
    );
  };

  const handleRetryFailedFiles = async () => {
    if (failedFiles.length === 0 || isProcessing) return;
    await runBatchFiles(
      failedFiles.map((f) => f.file),
      true
    );
  };

  const handleStopBatch = () => {
    abortRef.current?.abort();
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setIsProcessing(false);
    setLogs((prev) => [
      ...prev,
      {
        id: `stop-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
        level: 'warn',
        message: 'Batch stopped by user.',
      },
    ]);
  };

  const handleDeleteBatch = async (batchId: string) => {
    if (!user?.uid) return;
    await deleteBatchRecord(user.uid, batchId);
    setRecentBatches((prev) => prev.filter((b) => b.id !== batchId));
  };

  return (
    <div className="min-h-screen bg-obsidian-grid flex flex-col">
      {showLoginModal && !user && (
        <LoginGate onClose={() => setShowLoginModal(false)} />
      )}

      {/* Compact Top Bar */}
      <header className="sticky top-0 z-30 backdrop-blur-md bg-[#08080a]/85 border-b border-white/8">
        <div className="max-w-5xl mx-auto px-4 py-2.5 flex items-center justify-between gap-6">
          <a
            href="#models"
            className="flex items-center gap-2 text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            <span className="cube-badge-3d w-7 h-7 rounded-lg flex items-center justify-center">
              <Layers className="w-3.5 h-3.5 text-white" />
            </span>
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
          Fizain Metadata — Free AI Metadata Extractor and Stock CSV Generator
        </h1>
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

        <FolderExportSection
          isSignedIn={Boolean(user)}
          files={files}
          folderName={folderName}
          selectedPlatforms={selectedPlatforms}
          targetFormats={targetFormats}
          isProcessing={isProcessing}
          canStart={canStart}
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
          onStartBatch={handleStartBatch}
          onStopBatch={handleStopBatch}
        />

        <DashboardSection
          totalFiles={files.length || batchTotalFiles || results.length + failedFiles.length}
          processedCount={processedCount}
          retriesCount={retriesCount}
          failedCount={failedFiles.length}
          activeModelsCount={activeModelsCount}
          elapsedSeconds={elapsedSeconds}
          isProcessing={isProcessing}
          autoCleanSeconds={autoCleanSeconds}
          logs={logs}
          results={results}
          targetFormats={targetFormats}
          selectedPlatforms={selectedPlatforms}
          recentBatches={recentBatches}
          onResetToOriginalFormat={() => setTargetFormats(['original'])}
          onUpdateItemFilename={(id, newFilename) =>
            setResults((prev) =>
              prev.map((r) => (r.id === id ? { ...r, customFilename: newFilename } : r))
            )
          }
          onUpdateItemTitle={(id, newTitle) =>
            setResults((prev) => prev.map((r) => (r.id === id ? { ...r, title: newTitle } : r)))
          }
          onRemoveResultItem={(id) =>
            setResults((prev) => prev.filter((r) => r.id !== id))
          }
          onDownloadCsvs={() => handleDownloadCsvs()}
          onRetryFailed={handleRetryFailedFiles}
          onClearSessionNow={() =>
            clearExportSessionData('Exported items cleared from browser memory.')
          }
          onDeleteBatch={handleDeleteBatch}
          onClearLogs={() => setLogs([])}
        />
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <WorkspaceApp />
    </ErrorBoundary>
  );
}
