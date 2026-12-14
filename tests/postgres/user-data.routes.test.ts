import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { Server } from 'node:http';
import { createUserDataRouter } from '../../server/routes/userData.ts';
import type { TokenVerifierFn } from '../../server/security/firebaseAdmin.ts';
import { closePostgres } from '../../server/storage/postgresClient.ts';
import { deletePostgresUserData } from '../../server/storage/postgresUserDataStore.ts';
import { DEFAULT_PREFERENCES } from '../../src/utils/platformDetector.ts';

describe('authenticated user-data API with Neon storage', () => {
  let server: Server | undefined;
  const userOne = `api-user-one-${randomUUID()}`;
  const userTwo = `api-user-two-${randomUUID()}`;
  const previousStore = process.env.DOWNLYX_DATA_STORE;
  const previousNodeEnv = process.env.NODE_ENV;

  after(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve()))
      );
    }
    if (process.env.DATABASE_URL) {
      await deletePostgresUserData(userOne).catch(() => {});
      await deletePostgresUserData(userTwo).catch(() => {});
    }
    await closePostgres();
    if (previousStore === undefined) delete process.env.DOWNLYX_DATA_STORE;
    else process.env.DOWNLYX_DATA_STORE = previousStore;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });

  it('isolates profiles, downloads, and activity by verified Firebase UID', {
    skip: !process.env.DATABASE_URL,
  }, async () => {
    process.env.DOWNLYX_DATA_STORE = 'postgres';
    process.env.NODE_ENV = 'production';

    const verifier: TokenVerifierFn = async (token) => {
      const uid = token === 'user-one-token' ? userOne : userTwo;
      const now = Math.floor(Date.now() / 1000);
      return {
        uid,
        email: `${uid}@example.test`,
        emailVerified: true,
        name: 'Neon QA User',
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

    const preferences = {
      ...DEFAULT_PREFERENCES,
      workspaceName: 'Neon API QA',
      autoRetry: true,
    };
    const profileWrite = await request('user-one-token', '/api/user/profile', {
      method: 'PUT',
      body: JSON.stringify({
        displayName: 'Neon QA User',
        photoURL: 'https://example.test/avatar.png',
        preferences,
      }),
    });
    assert.equal(profileWrite.status, 200);

    const profileRead = await request('user-one-token', '/api/user/profile');
    const profileBody = await profileRead.json() as { profile: { displayName: string; preferences: { workspaceName: string } } };
    assert.equal(profileBody.profile.displayName, 'Neon QA User');
    assert.equal(profileBody.profile.preferences.workspaceName, 'Neon API QA');

    const downloadWrite = await request('user-one-token', '/api/user/downloads', {
      method: 'POST',
      body: JSON.stringify({
        id: 'download-qa-1',
        record: {
          url: 'https://cdn.example.test/neon-qa.mp4',
          platform: 'direct',
          platformName: 'Direct Media',
          mediaType: 'Video',
          format: 'mp4',
          qualityPreference: 'best',
          status: 'completed',
          fileSize: 2048,
          resourceId: 'neon-qa-resource',
          note: 'API integration',
          createdAt: new Date().toISOString(),
        },
      }),
    });
    assert.equal(downloadWrite.status, 201);

    const ownDownloads = await request('user-one-token', '/api/user/downloads');
    const ownDownloadBody = await ownDownloads.json() as { downloads: Array<{ id: string }> };
    assert.equal(ownDownloadBody.downloads.length, 1);
    assert.equal(ownDownloadBody.downloads[0].id, 'download-qa-1');

    const attemptedTerminalOverwrite = await request('user-one-token', '/api/user/downloads', {
      method: 'POST',
      body: JSON.stringify({
        id: 'download-qa-1',
        record: {
          url: 'https://cdn.example.test/neon-qa.mp4',
          platform: 'direct',
          platformName: 'Direct Media',
          mediaType: 'Video',
          format: 'mp4',
          qualityPreference: 'best',
          status: 'processing',
          fileSize: 2048,
          resourceId: 'neon-qa-resource',
          note: 'must not overwrite terminal status',
        },
      }),
    });
    assert.equal(attemptedTerminalOverwrite.status, 201);
    const terminalRead = await request('user-one-token', '/api/user/downloads');
    const terminalBody = await terminalRead.json() as { downloads: Array<{ status: string }> };
    assert.equal(terminalBody.downloads[0].status, 'completed');

    const activeCreate = await request('user-one-token', '/api/user/downloads', {
      method: 'POST',
      body: JSON.stringify({
        id: 'download-qa-active',
        record: {
          url: 'https://cdn.example.test/original.mp4',
          platform: 'direct',
          platformName: 'Original Source',
          mediaType: 'Video',
          format: 'mp4',
          qualityPreference: 'best',
          status: 'processing',
          fileSize: 100,
          resourceId: 'original-resource',
          note: 'initial',
        },
      }),
    });
    assert.equal(activeCreate.status, 201);

    const activeUpdate = await request('user-one-token', '/api/user/downloads', {
      method: 'POST',
      body: JSON.stringify({
        id: 'download-qa-active',
        record: {
          url: 'https://cdn.example.test/changed.mp4',
          platform: 'direct',
          platformName: 'Changed Source',
          mediaType: 'Audio',
          format: 'mp3',
          qualityPreference: 'audio',
          status: 'completed',
          fileSize: 300,
          resourceId: 'changed-resource',
          note: 'finished',
        },
      }),
    });
    assert.equal(activeUpdate.status, 201);
    const activeRead = await request('user-one-token', '/api/user/downloads');
    const activeBody = await activeRead.json() as { downloads: Array<Record<string, unknown>> };
    const activeRecord = activeBody.downloads.find((item) => item.id === 'download-qa-active');
    assert.ok(activeRecord);
    assert.equal(activeRecord.status, 'completed');
    assert.equal(activeRecord.url, 'https://cdn.example.test/original.mp4');
    assert.equal(activeRecord.platformName, 'Original Source');
    assert.equal(activeRecord.qualityPreference, 'best');
    assert.equal(activeRecord.resourceId, 'original-resource');
    assert.equal(activeRecord.fileSize, 300);
    assert.equal(activeRecord.note, 'finished');

    const otherDownloads = await request('user-two-token', '/api/user/downloads');
    const otherDownloadBody = await otherDownloads.json() as { downloads: unknown[] };
    assert.equal(otherDownloadBody.downloads.length, 0);

    const activityWrite = await request('user-one-token', '/api/user/activity', {
      method: 'POST',
      body: JSON.stringify({
        action: 'download_completed',
        metadata: { platform: 'direct', format: 'mp4', fileSize: 2048 },
      }),
    });
    assert.equal(activityWrite.status, 201);

    const activityRead = await request('user-one-token', '/api/user/activity');
    const activityBody = await activityRead.json() as { activity: Array<{ action: string }> };
    assert.equal(activityBody.activity.length, 1);
    assert.equal(activityBody.activity[0].action, 'download_completed');

    const crossOwnerDelete = await request('user-two-token', '/api/user/downloads/batch', {
      method: 'DELETE',
      body: JSON.stringify({ ids: ['download-qa-1'] }),
    });
    assert.equal(crossOwnerDelete.status, 200);

    const stillOwned = await request('user-one-token', '/api/user/downloads');
    const stillOwnedBody = await stillOwned.json() as { downloads: unknown[] };
    assert.equal(stillOwnedBody.downloads.length, 1);

    const clear = await request('user-one-token', '/api/user/downloads', { method: 'DELETE' });
    assert.equal(clear.status, 200);
    const afterClear = await request('user-one-token', '/api/user/downloads');
    const afterClearBody = await afterClear.json() as { downloads: unknown[] };
    assert.equal(afterClearBody.downloads.length, 0);
  });
});
