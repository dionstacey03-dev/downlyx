import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { registerApiNotFoundHandler, registerSpaFallback } from '../server/httpRouting.ts';

describe('Express 4 production routing', () => {
  it('returns JSON 404 for unknown API paths instead of the SPA document', async () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'downlyx-routing-'));
    fs.writeFileSync(path.join(distDir, 'index.html'), '<main>DOWNLYX</main>');
    const app = express();
    registerApiNotFoundHandler(app);
    registerSpaFallback(app, distDir);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    try {
      const apiResponse = await fetch('http://127.0.0.1:' + address.port + '/api/unknown');
      assert.equal(apiResponse.status, 404);
      assert.equal(apiResponse.headers.get('content-type')?.includes('application/json'), true);
      const body = (await apiResponse.json()) as { code?: string };
      assert.equal(body.code, 'api/not-found');

      const pageResponse = await fetch('http://127.0.0.1:' + address.port + '/downloads');
      assert.equal(pageResponse.status, 200);
      assert.equal(await pageResponse.text(), '<main>DOWNLYX</main>');

      const missingAsset = await fetch('http://127.0.0.1:' + address.port + '/assets/missing.js');
      assert.equal(missingAsset.status, 404);
      assert.notEqual(await missingAsset.text(), '<main>DOWNLYX</main>');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      fs.rmSync(distDir, { recursive: true, force: true });
    }
  });
});
