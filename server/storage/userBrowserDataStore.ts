import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import {
  FIRESTORE_CLIENT_DATABASE_ID,
  getFirebaseAdminFirestore,
} from '../security/firebaseAdmin.ts';
import { DEFAULT_PREFERENCES } from '../../src/utils/platformDetector.ts';
import {
  appendPostgresUserActivity,
  deletePostgresUserDownloads,
  getPostgresUserActivity,
  getPostgresUserDownloads,
  getPostgresUserProfile,
  setPostgresUserProfile,
  upsertPostgresUserDownload,
  type UserDataPayload,
} from './postgresUserDataStore.ts';

function assertUid(uid: string): void {
  if (typeof uid !== 'string' || !uid.trim() || uid.length > 256) {
    throw new Error('Invalid user identifier.');
  }
}

function usePostgresDataStore(): boolean {
  return process.env.DOWNLYX_DATA_STORE?.trim().toLowerCase() === 'postgres';
}

function getClientDataFirestore() {
  // The official Firestore emulator supports rules on its default database.
  // Production uses the named database configured for browser-owned records.
  return process.env.FIRESTORE_EMULATOR_HOST
    ? getFirebaseAdminFirestore()
    : getFirebaseAdminFirestore(FIRESTORE_CLIENT_DATABASE_ID);
}

function normalizeFirestoreValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeFirestoreValue);
  if (value && typeof value === 'object') {
    const candidate = value as { toDate?: () => Date };
    if (typeof candidate.toDate === 'function') {
      return candidate.toDate().toISOString();
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, nested]) => [
        key,
        normalizeFirestoreValue(nested),
      ])
    );
  }
  return value;
}

function asPayload(value: unknown): UserDataPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return normalizeFirestoreValue(value) as UserDataPayload;
}

function cleanString(value: unknown, maxLength: number, fallback = ''): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : fallback;
}

export async function getUserProfile(uid: string): Promise<UserDataPayload | null> {
  assertUid(uid);
  if (usePostgresDataStore()) return getPostgresUserProfile(uid);

  const snapshot = await getClientDataFirestore().collection('users').doc(uid).get();
  return snapshot.exists ? asPayload(snapshot.data()) : null;
}

export async function upsertUserProfile(
  uid: string,
  fields: UserDataPayload,
  verifiedEmail?: string
): Promise<UserDataPayload> {
  assertUid(uid);
  const existing = await getUserProfile(uid);
  const now = new Date().toISOString();
  const profile: UserDataPayload = {
    ...(existing ?? {}),
    uid,
    email: cleanString(verifiedEmail, 320, cleanString(existing?.email, 320) ?? '') ?? '',
    displayName: cleanString(fields.displayName, 100, cleanString(existing?.displayName, 100) ?? '') ?? '',
    photoURL: cleanString(fields.photoURL, 2048, cleanString(existing?.photoURL, 2048) ?? '') ?? '',
    preferences: fields.preferences ?? existing?.preferences ?? DEFAULT_PREFERENCES,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastLoginAt: now,
  };

  if (usePostgresDataStore()) {
    await setPostgresUserProfile(uid, profile);
    return profile;
  }

  const ref = getClientDataFirestore().collection('users').doc(uid);
  const existingSnapshot = await ref.get();
  await ref.set(
    {
      uid,
      email: profile.email,
      displayName: profile.displayName,
      photoURL: profile.photoURL,
      preferences: profile.preferences,
      ...(existingSnapshot.exists
        ? {}
        : { createdAt: FieldValue.serverTimestamp() }),
      updatedAt: FieldValue.serverTimestamp(),
      lastLoginAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  const saved = await ref.get();
  return asPayload(saved.data());
}

export async function getUserDownloads(uid: string): Promise<UserDataPayload[]> {
  assertUid(uid);
  if (usePostgresDataStore()) return getPostgresUserDownloads(uid);

  const snapshot = await getClientDataFirestore()
    .collection('users')
    .doc(uid)
    .collection('downloads')
    .orderBy('createdAt', 'desc')
    .limit(100)
    .get();
  return snapshot.docs.map((document) => ({
    id: document.id,
    ...asPayload(document.data()),
  }));
}

export async function upsertUserDownload(
  uid: string,
  downloadId: string,
  payload: UserDataPayload
): Promise<void> {
  assertUid(uid);
  if (!downloadId || downloadId.length > 128) {
    throw new Error('Invalid download identifier.');
  }

  const normalized: Record<string, unknown> = {
    ...asPayload(payload),
    id: downloadId,
    ownerUid: uid,
    updatedAt: new Date().toISOString(),
  };
  if (usePostgresDataStore()) {
    await upsertPostgresUserDownload(uid, downloadId, normalized);
    return;
  }

  const ref = getClientDataFirestore()
    .collection('users')
    .doc(uid)
    .collection('downloads')
    .doc(downloadId);
  const existing = await ref.get();
  if (!existing.exists) {
    await ref.set({
      ...normalized,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  const existingStatus = String(existing.data()?.status ?? '');
  if (['completed', 'failed', 'permanently_failed', 'cancelled'].includes(existingStatus)) {
    return;
  }
  await ref.update({
    status: normalized['status'],
    format: normalized['format'],
    fileSize: normalized['fileSize'],
    note: normalized['note'],
    updatedAt: FieldValue.serverTimestamp(),
  });
}

export async function deleteUserDownloads(
  uid: string,
  downloadIds?: string[]
): Promise<void> {
  assertUid(uid);
  if (usePostgresDataStore()) {
    await deletePostgresUserDownloads(uid, downloadIds);
    return;
  }

  const collection = getClientDataFirestore()
    .collection('users')
    .doc(uid)
    .collection('downloads');
  if (!downloadIds) {
    await getClientDataFirestore().recursiveDelete(collection);
    return;
  }

  const ids = Array.from(new Set(downloadIds))
    .filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)
    .slice(0, 450);
  const batch = getClientDataFirestore().batch();
  for (const id of ids) batch.delete(collection.doc(id));
  if (ids.length > 0) await batch.commit();
}

export async function appendUserActivity(
  uid: string,
  action: string,
  details: UserDataPayload
): Promise<void> {
  assertUid(uid);
  const activityId = randomUUID();
  const payload: UserDataPayload = {
    id: activityId,
    ownerUid: uid,
    action: cleanString(action, 64),
    metadata: asPayload(details),
    timestamp: new Date().toISOString(),
  };

  if (usePostgresDataStore()) {
    await appendPostgresUserActivity(uid, activityId, payload);
    return;
  }

  await getClientDataFirestore()
    .collection('users')
    .doc(uid)
    .collection('activity')
    .doc(activityId)
    .set({
      ...payload,
      timestamp: FieldValue.serverTimestamp(),
    });
}

export async function getUserActivity(uid: string): Promise<UserDataPayload[]> {
  assertUid(uid);
  if (usePostgresDataStore()) return getPostgresUserActivity(uid);

  const snapshot = await getClientDataFirestore()
    .collection('users')
    .doc(uid)
    .collection('activity')
    .orderBy('timestamp', 'desc')
    .limit(50)
    .get();
  return snapshot.docs.map((document) => ({
    id: document.id,
    ...asPayload(document.data()),
  }));
}
