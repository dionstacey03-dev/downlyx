import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('production frontend API configuration', () => {
  const apiSource = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/api.ts'), 'utf8');
  const entrySource = fs.readFileSync(path.resolve(process.cwd(), 'src/main.tsx'), 'utf8');

  it('requires an explicit API origin for every production frontend hostname', () => {
    assert.match(entrySource, /import\.meta\.env\.PROD\s*&&\s*!isApiBaseConfigured/);
    assert.doesNotMatch(entrySource, /hostname\.endsWith\(['"]vercel\.app['"]\)/);
  });

  it('does not accept insecure HTTP API origins in production builds', () => {
    assert.match(apiSource, /import\.meta\.env\.PROD/);
    assert.match(apiSource, /url\.protocol\s*!==\s*'https:'/);
  });
});
