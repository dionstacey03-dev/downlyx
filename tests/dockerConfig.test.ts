import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('production container configuration', () => {
  const rootDockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf8');
  const workerDockerfile = fs.readFileSync(path.resolve(process.cwd(), 'deploy/Dockerfile.worker'), 'utf8');
  const compose = fs.readFileSync(path.resolve(process.cwd(), 'deploy/docker-compose.worker.yml'), 'utf8');

  it('uses a fixed non-root UID and GID in both images', () => {
    assert.match(rootDockerfile, /addgroup -S -g 10001 downlyx/);
    assert.match(rootDockerfile, /adduser -S -D -H -u 10001 -G downlyx downlyx/);
    assert.match(workerDockerfile, /addgroup -S -g 10001 downlyx/);
    assert.match(workerDockerfile, /adduser -S -D -H -u 10001 -G downlyx downlyx/);
  });

  it('mounts writable scratch storage with matching non-root ownership', () => {
    assert.match(compose, /uid=10001,gid=10001,mode=0700/);
  });

  it('defaults the combined API and frontend image to same-origin API routing', () => {
    assert.match(rootDockerfile, /ARG VITE_API_MODE=same-origin/);
    assert.match(compose, /VITE_API_MODE:\s*"\$\{VITE_API_MODE:-same-origin\}"/);
  });
});
