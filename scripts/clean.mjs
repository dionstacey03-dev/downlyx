import { rmSync } from 'node:fs';

for (const target of ['dist', 'server.js']) {
  rmSync(target, { recursive: true, force: true });
}

console.log('Removed dist and generated server.js artifacts.');
