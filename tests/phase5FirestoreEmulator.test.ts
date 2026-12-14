import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, connectFirestoreEmulator, getDocs, getFirestore, limit, orderBy, query } from 'firebase/firestore';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { Timestamp } from 'firebase-admin/firestore';
import { FIRESTORE_CLIENT_DATABASE_ID, getFirebaseAdminApp, getFirebaseAdminFirestore } from '../server/security/firebaseAdmin.ts';
import { deleteUserData } from '../server/storage/userDataStore.ts';
import { ensureAuthEmulator, loadFirebaseAppletConfig } from './helpers/authEmulator.ts';

process.env.NODE_ENV = 'test';

describe('named Firestore database security rules', () => {
  it('denies direct browser reads after the authenticated API migration', async () => {
    const config = loadFirebaseAppletConfig();
    const emulator = await ensureAuthEmulator(config.projectId);
    process.env.FIREBASE_AUTH_EMULATOR_HOST = emulator.hostPort;
    process.env.FIRESTORE_EMULATOR_HOST = emulator.firestoreHostPort;
    process.env.FIREBASE_PROJECT_ID = config.projectId;

    const email = 'firestore-rules-' + Date.now() + '@example.test';
    const password = 'FirestoreRulesTest123!';
    let uid = '';
    const app = initializeApp(config, 'firestore-rules-test-' + Date.now());
    const auth = getAuth(app);
    connectAuthEmulator(auth, emulator.url, { disableWarnings: true });
    // The official Firestore emulator currently does not enforce per-named-database rules.
    // Exercise the same rules file against its supported default database instead.
    const db = getFirestore(app);
    connectFirestoreEmulator(db, '127.0.0.1', 8080);

    try {
      const adminAuth = getAdminAuth(getFirebaseAdminApp());
      const created = await adminAuth.createUser({ email, password, emailVerified: true });
      uid = created.uid;
      const adminDb = getFirebaseAdminFirestore();
      await adminDb.collection('users').doc(uid).collection('downloads').doc('seed').set({
        ownerUid: uid,
        url: 'https://cdn.example.test/media.mp4',
        platform: 'direct',
        platformName: 'Direct Media',
        mediaType: 'Video',
        format: 'mp4',
        qualityPreference: 'best',
        status: 'completed',
        fileSize: 1024,
        resourceId: 'seed-resource',
        note: '',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await adminDb.collection('users').doc('another-user').set({ uid: 'another-user' });
      await adminDb.collection('users').doc('another-user').collection('downloads').doc('seed').set({
        ownerUid: 'another-user',
        createdAt: Timestamp.now(),
      });

      await signInWithEmailAndPassword(auth, email, password);
      const ownQuery = query(
        collection(db, 'users', uid, 'downloads'),
        orderBy('createdAt', 'desc'),
        limit(10)
      );
      await assert.rejects(() => getDocs(ownQuery), (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error &&
        String((error as { code: unknown }).code) === 'permission-denied'
      );

      const otherQuery = query(
        collection(db, 'users', 'another-user', 'downloads'),
        orderBy('createdAt', 'desc'),
        limit(10)
      );
      await assert.rejects(() => getDocs(otherQuery), (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error &&
        String((error as { code: unknown }).code) === 'permission-denied'
      );

      // Seed legacy records in both the backend's default database and the
      // browser's named database, then exercise the real recursive purge path.
      const defaultDb = getFirebaseAdminFirestore();
      const namedDb = getFirebaseAdminFirestore(FIRESTORE_CLIENT_DATABASE_ID);
      await defaultDb.collection('users').doc(uid).set({ uid });
      await defaultDb.collection('users').doc(uid).collection('downloads').doc('legacy').set({ ownerUid: uid });
      const legacyUserDataId = Buffer.from(uid, 'utf8').toString('base64url');
      await defaultDb.collection('downlyxUserData').doc(legacyUserDataId).set({
        history: [],
        preferences: {},
      });
      await namedDb.collection('users').doc(uid).set({ uid });
      await namedDb.collection('users').doc(uid).collection('activity').doc('activity').set({
        ownerUid: uid,
      });

      const previousNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await deleteUserData(uid);
      } finally {
        process.env.NODE_ENV = previousNodeEnv;
      }

      assert.equal((await defaultDb.collection('users').doc(uid).get()).exists, false);
      assert.equal((await defaultDb.collection('users').doc(uid).collection('downloads').get()).size, 0);
      assert.equal((await defaultDb.collection('downlyxUserData').doc(legacyUserDataId).get()).exists, false);
      assert.equal((await namedDb.collection('users').doc(uid).get()).exists, false);
      assert.equal((await namedDb.collection('users').doc(uid).collection('downloads').get()).size, 0);
      assert.equal((await namedDb.collection('users').doc(uid).collection('activity').get()).size, 0);
      await defaultDb.recursiveDelete(defaultDb.collection('users').doc('another-user'));
    } finally {
      await signOut(auth).catch(() => {});
      if (uid) {
        const adminDb = getFirebaseAdminFirestore(FIRESTORE_CLIENT_DATABASE_ID);
        await adminDb.recursiveDelete(adminDb.collection('users').doc(uid)).catch(() => {});
        await getAdminAuth(getFirebaseAdminApp()).deleteUser(uid).catch(() => {});
      }
      await deleteApp(app);
      await emulator.stop();
    }
  });
});
