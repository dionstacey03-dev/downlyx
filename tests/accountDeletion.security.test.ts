import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { VerifiedFirebaseUser } from '../server/security/firebaseAdmin.ts';
import { createMediaRouter } from '../server/routes/media.ts';
import { MediaWorkerManager } from '../server/worker/mediaWorkerManager.ts';

process.env.NODE_ENV = 'test';

describe('account deletion security', () => {
  it('rejects account deletion when Firebase authentication is older than five minutes', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'downlyx-account-delete-'));
    const manager = new MediaWorkerManager({ tempDir, disableAutoSweeper: true });
    const staleUser: VerifiedFirebaseUser = {
      uid: 'stale-account-user', email: 'stale@example.test', emailVerified: true,
      name: 'Stale User', picture: null,
      authTimeSeconds: Math.floor(Date.now() / 1000) - 10 * 60,
      issuedAtSeconds: Math.floor(Date.now() / 1000),
    };

    const app = express();
    app.use('/api', createMediaRouter({
      workerManager: manager, tempDir,
      tokenVerifier: async () => staleUser,
    }));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;

    try {
      const response = await fetch('http://127.0.0.1:' + address.port + '/api/account', {
        method: 'DELETE', headers: { Authorization: 'Bearer stale-test-token' },
      });
      assert.equal(response.status, 401);
      const body = (await response.json()) as { code?: string };
      assert.equal(body.code, 'auth/recent-login-required');
    } finally {
      await manager.shutdown();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
