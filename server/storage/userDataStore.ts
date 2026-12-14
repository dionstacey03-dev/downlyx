import type { HistoryItem, UserPreferences } from '../../src/types/media.ts';
import { DEFAULT_PREFERENCES } from '../../src/utils/platformDetector.ts';
import {
  FIRESTORE_CLIENT_DATABASE_ID,
  getFirebaseAdminFirestore,
} from '../security/firebaseAdmin.ts';
import {
  deletePostgresUserData,
  getPostgresUserHistory,
  getPostgresUserPreferences,
  setPostgresUserPreferences,
  updatePostgresUserHistory,
} from './postgresUserDataStore.ts';

interface StoredUserData {
  history?: HistoryItem[];
  preferences?: UserPreferences;
}

// Test-only adapter keeps auth-emulator integration tests hermetic. Production
// always uses Firestore; no in-memory fallback is permitted in deployed mode.
const testData = new Map<string, StoredUserData>();

function usePostgresDataStore(): boolean {
  return process.env.DOWNLYX_DATA_STORE?.trim().toLowerCase() === 'postgres';
}

function userDocument(uid: string) {
  if (!uid || uid.length > 256) throw new Error('Invalid user identifier.');
  const documentId = Buffer.from(uid, 'utf8').toString('base64url');
  return getFirebaseAdminFirestore()
    .collection('downlyxUserData')
    .doc(documentId);
}

function withoutUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readHistory(data?: StoredUserData): HistoryItem[] {
  return Array.isArray(data?.history) ? data.history.slice(0, 100) : [];
}

function readPreferences(data?: StoredUserData): UserPreferences {
  return {
    ...DEFAULT_PREFERENCES,
    ...(data?.preferences ?? {}),
  };
}

export async function getUserHistory(uid: string): Promise<HistoryItem[]> {
  if (process.env.NODE_ENV === 'test') return readHistory(testData.get(uid));
  if (usePostgresDataStore()) return getPostgresUserHistory(uid);
  const snapshot = await userDocument(uid).get();
  return readHistory(snapshot.data() as StoredUserData | undefined);
}

export async function updateUserHistory<T>(
  uid: string,
  updater: (history: HistoryItem[]) => { history: HistoryItem[]; result: T }
): Promise<T> {
  if (process.env.NODE_ENV === 'test') {
    const current = testData.get(uid) ?? {};
    const updated = updater(readHistory(current));
    testData.set(uid, { ...current, history: updated.history.slice(0, 100) });
    return updated.result;
  }
  if (usePostgresDataStore()) return updatePostgresUserHistory(uid, updater);
  const ref = userDocument(uid);
  return getFirebaseAdminFirestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const data = snapshot.data() as StoredUserData | undefined;
    const updated = updater(readHistory(data));
    transaction.set(
      ref,
      { history: withoutUndefined(updated.history.slice(0, 100)) },
      { merge: true }
    );
    return updated.result;
  });
}

export async function getUserPreferences(uid: string): Promise<UserPreferences> {
  if (process.env.NODE_ENV === 'test') return readPreferences(testData.get(uid));
  if (usePostgresDataStore()) return getPostgresUserPreferences(uid);
  const snapshot = await userDocument(uid).get();
  return readPreferences(snapshot.data() as StoredUserData | undefined);
}

export async function setUserPreferences(
  uid: string,
  preferences: UserPreferences
): Promise<void> {
  if (process.env.NODE_ENV === 'test') {
    const current = testData.get(uid) ?? {};
    testData.set(uid, { ...current, preferences });
    return;
  }
  if (usePostgresDataStore()) return setPostgresUserPreferences(uid, preferences);
  await userDocument(uid).set(
    { preferences: withoutUndefined(preferences) },
    { merge: true }
  );
}

async function deleteFirestoreUserData(uid: string): Promise<void> {
  const backendFirestore = getFirebaseAdminFirestore();
  const clientFirestore = getFirebaseAdminFirestore(FIRESTORE_CLIENT_DATABASE_ID);
  await Promise.all([
    userDocument(uid).delete(),
    // Deleting a Firestore parent document does not remove its subcollections.
    // The API history store uses the default database, while the browser SDK
    // uses the named database from firebase-applet-config.json.
    backendFirestore.recursiveDelete(backendFirestore.collection('users').doc(uid)),
    clientFirestore.recursiveDelete(clientFirestore.collection('users').doc(uid)),
  ]);
}

export async function deleteUserData(uid: string): Promise<void> {
  if (process.env.NODE_ENV === 'test') {
    testData.delete(uid);
    return;
  }
  if (usePostgresDataStore()) {
    await deletePostgresUserData(uid);
    // Keep deletion idempotent across both stores during the migration window.
    await deleteFirestoreUserData(uid);
    return;
  }
  await deleteFirestoreUserData(uid);
}
