import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('production frontend API configuration', () => {
  const apiSource = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/api.ts'), 'utf8');
  const entrySource = fs.readFileSync(path.resolve(process.cwd(), 'src/main.tsx'), 'utf8');

  it('requires an API origin unless the production bundle explicitly serves the API on the same origin', () => {
    assert.match(entrySource, /import\.meta\.env\.PROD\s*&&\s*import\.meta\.env\.VITE_API_MODE\s*!==\s*['"]same-origin['"]\s*&&\s*!isApiBaseConfigured/);
    assert.doesNotMatch(entrySource, /hostname\.endsWith\(['"]vercel\.app['"]\)/);
  });

  it('allows HTTP only in development and requires HTTPS for external production APIs', () => {
    assert.match(apiSource, /url\.protocol\s*===\s*'https:'/);
    assert.match(apiSource, /!import\.meta\.env\.PROD\s*&&\s*url\.protocol\s*===\s*'http:'/);
  });
});
