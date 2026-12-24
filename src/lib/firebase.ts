import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCredential,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  serverTimestamp,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await syncUserProfile(result.user);
  return result.user;
}

export async function signInWithGoogleForDesktop(): Promise<{
  user: User;
  idToken: string;
  accessToken: string;
}> {
  const result = await signInWithPopup(auth, googleProvider);
  await syncUserProfile(result.user);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  return {
    user: result.user,
    idToken: credential?.idToken ?? '',
    accessToken: credential?.accessToken ?? '',
  };
}

export async function signInWithGoogleCredentialTokens(
  idToken?: string | null,
  accessToken?: string | null
): Promise<User> {
  const cred = GoogleAuthProvider.credential(idToken || null, accessToken || null);
  const result = await signInWithCredential(auth, cred);
  await syncUserProfile(result.user);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export { onAuthStateChanged, type User };

const syncedProfileUids = new Set<string>();

export async function syncUserProfile(user: User, force = false): Promise<void> {
  if (!user.uid || !user.email) return;
  if (!force && syncedProfileUids.has(user.uid)) return;

  const userRef = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;

  try {
    const snap = await getDoc(userRef);
    const displayName = (user.displayName || user.email.split('@')[0] || 'Creator').slice(0, 120);
    const email = user.email.slice(0, 254);
    const photoURL = (user.photoURL || '').slice(0, 500);

    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        email,
        displayName,
        ...(photoURL ? { photoURL } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (force) {
      await setDoc(
        userRef,
        {
          email,
          displayName,
          ...(photoURL ? { photoURL } : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
    syncedProfileUids.add(user.uid);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export type ImageTargetFormat =
  | 'original'
  | 'eps'
  | 'ai'
  | 'svg'
  | 'pdf'
  | 'psd'
  | 'png'
  | 'jpg'
  | 'tiff'
  | 'zip';

export type VideoTargetFormat =
  | 'original'
  | 'mp4'
  | 'mov'
  | 'webm'
  | 'm4v'
  | 'avi'
  | 'mkv'
  | 'zip';

export type TargetFormat = ImageTargetFormat | VideoTargetFormat;

const FIRESTORE_ALLOWED_FORMATS = new Set<string>([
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
]);

export interface BatchRecord {
  id: string;
  ownerId: string;
  folderName: string;
  totalImages: number;
  successCount: number;
  targetFormat: TargetFormat;
  platforms: string[];
  durationSeconds: number;
  createdAt?: Timestamp | null;
}

export async function recordExportBatch(params: {
  uid: string;
  folderName: string;
  totalImages: number;
  successCount: number;
  targetFormat: TargetFormat;
  platforms: string[];
  durationSeconds: number;
}): Promise<string> {
  const path = `users/${params.uid}/batches`;
  try {
    if (auth.currentUser && !syncedProfileUids.has(params.uid)) {
      await syncUserProfile(auth.currentUser);
    }
    const firestoreFormat = FIRESTORE_ALLOWED_FORMATS.has(params.targetFormat)
      ? params.targetFormat
      : 'original';
    const docRef = await addDoc(collection(db, path), {
      ownerId: params.uid,
      folderName: (params.folderName || 'Selected Folder').slice(0, 200),
      totalImages: Math.max(1, Math.min(10000, Math.round(params.totalImages))),
      successCount: Math.max(0, Math.min(Math.round(params.totalImages), Math.round(params.successCount))),
      targetFormat: firestoreFormat,
      platforms: params.platforms.slice(0, 10).map((p) => String(p).slice(0, 60)),
      durationSeconds: Math.max(0, Math.min(86400, Number(params.durationSeconds.toFixed(1)))),
      createdAt: serverTimestamp(),
    });
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchRecentBatches(uid: string): Promise<BatchRecord[]> {
  const path = `users/${uid}/batches`;
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(10)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<BatchRecord, 'id'>),
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteBatchRecord(uid: string, batchId: string): Promise<void> {
  const path = `users/${uid}/batches/${batchId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'batches', batchId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface SavedApiKeyRecord {
  id: string;
  ownerId: string;
  providerId: string;
  modelId: string;
  label: string;
  apiKey: string;
  customBaseUrl?: string;
  customModelName?: string;
  enabled: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

function sanitizeKeyDocId(rawId: string): string {
  const clean = rawId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  return clean || `key-${Date.now()}`;
}

export async function fetchUserApiKeys(uid: string): Promise<SavedApiKeyRecord[]> {
  const path = `users/${uid}/apiKeys`;
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({
      ...(d.data() as SavedApiKeyRecord),
      id: d.id,
    }));
    items.sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
    return items;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveUserApiKey(
  uid: string,
  key: {
    id: string;
    providerId: string;
    modelId: string;
    label: string;
    apiKey: string;
    customBaseUrl?: string;
    customModelName?: string;
    enabled: boolean;
  }
): Promise<string> {
  const cleanId = sanitizeKeyDocId(key.id);
  const path = `users/${uid}/apiKeys/${cleanId}`;
  try {
    if (auth.currentUser && !syncedProfileUids.has(uid)) {
      await syncUserProfile(auth.currentUser);
    }
    const payload: Record<string, unknown> = {
      id: cleanId,
      ownerId: uid,
      providerId: key.providerId,
      modelId: key.modelId.slice(0, 160),
      label: key.label.slice(0, 160),
      apiKey: key.apiKey.slice(0, 1000),
      enabled: Boolean(key.enabled),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (key.customBaseUrl && key.customBaseUrl.trim()) {
      payload.customBaseUrl = key.customBaseUrl.trim().slice(0, 500);
    }
    if (key.customModelName && key.customModelName.trim()) {
      payload.customModelName = key.customModelName.trim().slice(0, 200);
    }
    await setDoc(doc(db, 'users', uid, 'apiKeys', cleanId), payload);
    return cleanId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateUserApiKey(
  uid: string,
  keyId: string,
  patch: { enabled?: boolean; apiKey?: string }
): Promise<void> {
  const cleanId = sanitizeKeyDocId(keyId);
  const path = `users/${uid}/apiKeys/${cleanId}`;
  try {
    const updatePayload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (typeof patch.enabled === 'boolean') {
      updatePayload.enabled = patch.enabled;
    }
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      updatePayload.apiKey = patch.apiKey.trim().slice(0, 1000);
    }
    await updateDoc(doc(db, 'users', uid, 'apiKeys', cleanId), updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteUserApiKey(uid: string, keyId: string): Promise<void> {
  const cleanId = sanitizeKeyDocId(keyId);
  const path = `users/${uid}/apiKeys/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'apiKeys', cleanId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export interface UserSettingsRecord {
  ownerId: string;
  workspaceMode: 'image' | 'video';
  selectedPlatforms: string[];
  targetFormats: string[];
  includeExif: boolean;
  videoSelectedPlatforms: string[];
  videoTargetFormats: string[];
  videoIncludeExif: boolean;
  useServerFallback: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

const knownSettingsDocUids = new Set<string>();

export async function fetchUserSettings(uid: string): Promise<UserSettingsRecord | null> {
  const path = `users/${uid}/settings/preferences`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'preferences'));
    if (!snap.exists()) {
      knownSettingsDocUids.delete(uid);
      return null;
    }
    knownSettingsDocUids.add(uid);
    return snap.data() as UserSettingsRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserSettings(
  uid: string,
  settings: Omit<UserSettingsRecord, 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<void> {
  const path = `users/${uid}/settings/preferences`;
  try {
    if (auth.currentUser && !syncedProfileUids.has(uid)) {
      await syncUserProfile(auth.currentUser);
    }

    const cleanArray = (arr: string[], maxLen: number, fallback: string): string[] => {
      const unique = Array.from(
        new Set(
          (Array.isArray(arr) ? arr : [])
            .map((v) => String(v).trim().slice(0, 60))
            .filter(Boolean)
        )
      ).slice(0, maxLen);
      return unique.length > 0 ? unique : [fallback];
    };

    const fields = {
      workspaceMode: settings.workspaceMode === 'video' ? 'video' : 'image',
      selectedPlatforms: cleanArray(settings.selectedPlatforms, 20, 'adobe_stock'),
      targetFormats: cleanArray(settings.targetFormats, 12, 'original'),
      includeExif: Boolean(settings.includeExif),
      videoSelectedPlatforms: cleanArray(settings.videoSelectedPlatforms, 20, 'adobe_stock'),
      videoTargetFormats: cleanArray(settings.videoTargetFormats, 10, 'original'),
      videoIncludeExif: Boolean(settings.videoIncludeExif),
      useServerFallback: Boolean(settings.useServerFallback),
      updatedAt: serverTimestamp(),
    };

    const ref = doc(db, 'users', uid, 'settings', 'preferences');
    if (knownSettingsDocUids.has(uid)) {
      await updateDoc(ref, fields);
    } else {
      await setDoc(ref, {
        ownerId: uid,
        ...fields,
        createdAt: serverTimestamp(),
      });
      knownSettingsDocUids.add(uid);
    }
  } catch (error) {
    // If doc didn't exist yet on update race, fall back once to create
    if (knownSettingsDocUids.has(uid)) {
      knownSettingsDocUids.delete(uid);
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
