import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

describe('Phase 4: Firestore Security Rules & Blueprint Validation', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8')) as {
    entities: Record<string, { required: string[]; properties: Record<string, unknown> }>;
    firestore: Record<string, { schema: { $ref: string } }>;
  };

  it('passes @firebase/eslint-plugin-security-rules audit cleanly with zero warnings or errors', () => {
    const res = spawnSync('npx', ['eslint', 'firestore.rules'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    assert.equal(
      res.status,
      0,
      `ESLint security rules check failed:\n${res.stdout}\n${res.stderr}`
    );
  });

  it('defines blueprint collections matching every collection in firestore.rules', () => {
    assert.ok(blueprint.firestore['/users/{uid}']);
    assert.ok(blueprint.firestore['/users/{uid}/downloads/{downloadId}']);
    assert.ok(blueprint.firestore['/users/{uid}/activity/{activityId}']);

    assert.match(rules, /match \/users\/\{uid\}/);
    assert.match(rules, /match \/downloads\/\{downloadId\}/);
    assert.match(rules, /match \/activity\/\{activityId\}/);
  });

  it('denies direct client access to user data and preserves global default-deny', () => {
    assert.ok(rules.includes('match /users/{uid} {'));
    assert.ok(rules.includes('match /downloads/{downloadId} {'));
    assert.ok(rules.includes('match /activity/{activityId} {'));
    assert.ok(rules.includes('match /downlyxUserData/{documentId} {'));
    assert.match(rules, /match \/\{document=\*\*\}[\s\S]*allow read, write: if false;/);
    assert.ok((rules.match(/allow read, write: if false;/g) ?? []).length >= 5);
    assert.doesNotMatch(rules, /request\.auth/);
    assert.doesNotMatch(rules, /allow (read|write|list): if isVerifiedOwner/);
  });

  it('keeps download and activity subcollections server-only', () => {
    const downloadStart = rules.indexOf('match /downloads/{downloadId} {');
    const activityStart = rules.indexOf('match /activity/{activityId} {');
    const downloadRule = rules.slice(downloadStart, rules.indexOf('\n      }', downloadStart));
    const activityRule = rules.slice(activityStart, rules.indexOf('\n      }', activityStart));

    assert.match(downloadRule, /allow read, write: if false;/);
    assert.match(activityRule, /allow read, write: if false;/);
  });

});
