import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Firebase multi-database configuration', () => {
  const firebaseJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase.json'), 'utf8')) as {
    firestore: Array<{ database: string; rules: string }>;
  };
  const emulatorJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase.emulator.json'), 'utf8')) as {
    firestore: { rules: string };
  };
  const applet = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8')) as {
    firestoreDatabaseId: string;
  };
  const storeSource = fs.readFileSync(path.resolve(process.cwd(), 'server/storage/userDataStore.ts'), 'utf8');
  const adminSource = fs.readFileSync(path.resolve(process.cwd(), 'server/security/firebaseAdmin.ts'), 'utf8');
  const clientFirebaseSource = fs.readFileSync(path.resolve(process.cwd(), 'src/firebase.ts'), 'utf8');
  const clientStoreSource = fs.readFileSync(path.resolve(process.cwd(), 'src/services/userFirestore.ts'), 'utf8');

  it('deploys the rules file to both the default and client-named Firestore databases', () => {
    assert.ok(Array.isArray(firebaseJson.firestore));
    const configuredIds = firebaseJson.firestore.map((entry) => entry.database);
    assert.ok(configuredIds.includes('(default)'));
    assert.ok(configuredIds.includes(applet.firestoreDatabaseId));
    assert.ok(firebaseJson.firestore.every((entry) => entry.rules === 'firestore.rules'));
    assert.ok(adminSource.includes(`'${applet.firestoreDatabaseId}'`));
  });

  it('recursively removes user workspace records from the client database as well as backend data', () => {
    assert.match(storeSource, /getFirebaseAdminFirestore\(FIRESTORE_CLIENT_DATABASE_ID\)/);
    assert.match(storeSource, /recursiveDelete/);
  });
  it('connects both Firebase SDKs to emulators only in development', () => {
    assert.match(clientFirebaseSource, /import\.meta\.env\.DEV/);
    assert.match(clientFirebaseSource, /connectFirestoreEmulator/);
    assert.match(clientFirebaseSource, /isFirestoreEmulatorActive\s*\?\s*getFirestore\(app\)\s*:\s*getFirestore\(app,\s*firebaseConfig\.firestoreDatabaseId\)/);
    assert.doesNotMatch(clientFirebaseSource, /getDocFromServer|testConnection\(\)/);
    assert.match(clientStoreSource, /apiRequest/);
    assert.match(clientStoreSource, /\/api\/user\/profile/);
    assert.doesNotMatch(clientStoreSource, /firebase\/firestore|onSnapshot|getFirestore|collection\(/);
  });

  it('uses a separate default-database-only emulator config because the official emulator cannot enforce named database rules', () => {
    assert.equal(Array.isArray(emulatorJson.firestore), false);
    assert.equal(emulatorJson.firestore.rules, 'firestore.rules');
  });

});
