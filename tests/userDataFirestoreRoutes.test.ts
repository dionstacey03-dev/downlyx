import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { Server } from 'node:http';
import { createUserDataRouter } from '../server/routes/userData.ts';
import type { TokenVerifierFn } from '../server/security/firebaseAdmin.ts';
import { getFirebaseAdminFirestore } from '../server/security/firebaseAdmin.ts';
import { deleteUserData } from '../server/storage/userDataStore.ts';
import { ensureAuthEmulator, loadFirebaseAppletConfig } from './helpers/authEmulator.ts';
import { DEFAULT_PREFERENCES } from '../src/utils/platformDetector.ts';

describe('authenticated user-data API with Firestore fallback', () => {
  let server: Server | undefined;
  let emulator: Awaited<ReturnType<typeof ensureAuthEmulator>> | undefined;
  const uidOne = `firestore-api-one-${Date.now()}`;
  const uidTwo = `firestore-api-two-${Date.now()}`;
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    store: process.env.DOWNLYX_DATA_STORE,
    authEmulator: process.env.FIREBASE_AUTH_EMULATOR_HOST,
    firestoreEmulator: process.env.FIRESTORE_EMULATOR_HOST,
    projectId: process.env.FIREBASE_PROJECT_ID,
  };

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve()))
      );
    }
    if (process.env.FIRESTORE_EMULATOR_HOST) {
      process.env.NODE_ENV = 'production';
      process.env.DOWNLYX_DATA_STORE = 'firestore';
      await deleteUserData(uidOne).catch(() => {});
      await deleteUserData(uidTwo).catch(() => {});
    }
    await emulator?.stop().catch(() => {});
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.store === undefined) delete process.env.DOWNLYX_DATA_STORE;
    else process.env.DOWNLYX_DATA_STORE = previous.store;
    if (previous.authEmulator === undefined) delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    else process.env.FIREBASE_AUTH_EMULATOR_HOST = previous.authEmulator;
    if (previous.firestoreEmulator === undefined) delete process.env.FIRESTORE_EMULATOR_HOST;
    else process.env.FIRESTORE_EMULATOR_HOST = previous.firestoreEmulator;
    if (previous.projectId === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previous.projectId;
  });

  it('uses server-side Firestore adapters and isolates data by verified UID', async () => {
    const config = loadFirebaseAppletConfig();
    emulator = await ensureAuthEmulator(config.projectId);
    process.env.NODE_ENV = 'production';
    process.env.DOWNLYX_DATA_STORE = 'firestore';
    process.env.FIREBASE_AUTH_EMULATOR_HOST = emulator.hostPort;
    process.env.FIRESTORE_EMULATOR_HOST = emulator.firestoreHostPort;
    process.env.FIREBASE_PROJECT_ID = config.projectId;

    const verifier: TokenVerifierFn = async (token) => {
      const uid = token === 'firestore-user-one' ? uidOne : uidTwo;
      const now = Math.floor(Date.now() / 1000);
      return {
        uid,
        email: `${uid}@example.test`,
        emailVerified: true,
        name: 'Firestore API QA',
        picture: null,
        authTimeSeconds: now,
        issuedAtSeconds: now,
      };
    };

    const app = express();
    app.use(express.json({ limit: '16kb' }));
    app.use('/api', createUserDataRouter({ tokenVerifier: verifier }));
    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Unexpected error' });
    });

    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const request = (token: string, path: string, init: RequestInit = {}) =>
      fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
        },
      });

    const profileWrite = await request('firestore-user-one', '/api/user/profile', {
      method: 'PUT',
      body: JSON.stringify({
        displayName: 'Firestore API User',
        photoURL: 'https://example.test/avatar.png',
        preferences: { ...DEFAULT_PREFERENCES, workspaceName: 'Firestore API QA' },
      }),
    });
    assert.equal(profileWrite.status, 200);

    const profileRead = await request('firestore-user-one', '/api/user/profile');
    const profileBody = await profileRead.json() as { profile: { displayName: string; preferences: { workspaceName: string } } };
    assert.equal(profileBody.profile.displayName, 'Firestore API User');
    assert.equal(profileBody.profile.preferences.workspaceName, 'Firestore API QA');

    const downloadWrite = await request('firestore-user-one', '/api/user/downloads', {
      method: 'POST',
      body: JSON.stringify({
        id: 'firestore-download-1',
        record: {
          url: 'https://cdn.example.test/firestore-qa.mp4',
          platform: 'direct',
          platformName: 'Direct Media',
          mediaType: 'Video',
          format: 'mp4',
          qualityPreference: 'best',
          status: 'completed',
          fileSize: 1024,
          resourceId: 'firestore-qa',
          note: 'Firestore API integration',
        },
      }),
    });
    assert.equal(downloadWrite.status, 201);

    const ownDownloads = await request('firestore-user-one', '/api/user/downloads');
    const ownBody = await ownDownloads.json() as { downloads: Array<{ id: string }> };
    assert.equal(ownBody.downloads.length, 1);
    assert.equal(ownBody.downloads[0].id, 'firestore-download-1');

    const otherDownloads = await request('firestore-user-two', '/api/user/downloads');
    const otherBody = await otherDownloads.json() as { downloads: unknown[] };
    assert.equal(otherBody.downloads.length, 0);

    const activityWrite = await request('firestore-user-one', '/api/user/activity', {
      method: 'POST',
      body: JSON.stringify({
        action: 'download_completed',
        metadata: { platform: 'direct', format: 'mp4' },
      }),
    });
    assert.equal(activityWrite.status, 201);

    const activityRead = await request('firestore-user-one', '/api/user/activity');
    const activityBody = await activityRead.json() as { activity: Array<{ action: string }> };
    assert.equal(activityBody.activity.length, 1);
    assert.equal(activityBody.activity[0].action, 'download_completed');

    const clear = await request('firestore-user-one', '/api/user/downloads', { method: 'DELETE' });
    assert.equal(clear.status, 200);
    const afterClear = await request('firestore-user-one', '/api/user/downloads');
    const afterClearBody = await afterClear.json() as { downloads: unknown[] };
    assert.equal(afterClearBody.downloads.length, 0);

    assert.equal((await getFirebaseAdminFirestore()
      .collection('users').doc(uidOne).get()).exists, true);
  });
});
