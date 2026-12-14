import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, connectFirestoreEmulator, getDocs, getFirestore, limit, orderBy, query } from 'firebase/firestore';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { Timestamp } from 'firebase-admin/firestore';
import { FIRESTORE_CLIENT_DATABASE_ID, getFirebaseAdminApp, getFirebaseAdminFirestore } from '../server/security/firebaseAdmin.ts';
import { ensureAuthEmulator, loadFirebaseAppletConfig } from './helpers/authEmulator.ts';

process.env.NODE_ENV = 'test';

describe('named Firestore database security rules', () => {
  it('allows a verified owner to list their downloads and denies another owner path', async () => {
    const config = loadFirebaseAppletConfig();
    const emulator = await ensureAuthEmulator(config.projectId);
    process.env.FIREBASE_AUTH_EMULATOR_HOST = emulator.hostPort;
    process.env.FIRESTORE_EMULATOR_HOST = emulator.firestoreHostPort;

    const email = 'firestore-rules-' + Date.now() + '@example.test';
    const password = 'FirestoreRulesTest123!';
    let uid = '';
    const app = initializeApp(config, 'firestore-rules-test-' + Date.now());
    const auth = getAuth(app);
    connectAuthEmulator(auth, emulator.url, { disableWarnings: true });
    const db = getFirestore(app, FIRESTORE_CLIENT_DATABASE_ID);
    connectFirestoreEmulator(db, '127.0.0.1', 8080);

    try {
      const adminAuth = getAdminAuth(getFirebaseAdminApp());
      const created = await adminAuth.createUser({ email, password, emailVerified: true });
      uid = created.uid;
      const adminDb = getFirebaseAdminFirestore(FIRESTORE_CLIENT_DATABASE_ID);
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

      await signInWithEmailAndPassword(auth, email, password);
      const ownQuery = query(
        collection(db, 'users', uid, 'downloads'),
        orderBy('createdAt', 'desc'),
        limit(10)
      );
      const ownSnapshot = await getDocs(ownQuery);
      assert.equal(ownSnapshot.size, 1);

      const otherQuery = query(
        collection(db, 'users', 'another-user', 'downloads'),
        orderBy('createdAt', 'desc'),
        limit(10)
      );
      await assert.rejects(() => getDocs(otherQuery), (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error &&
        String((error as { code: unknown }).code) === 'permission-denied'
      );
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
