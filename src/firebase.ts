import { initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
  getFirestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Emulator bindings are development-only. Never allow a production bundle to
// accidentally connect users to a local or externally configured emulator.
const authEmulatorUrl = import.meta.env.DEV
  ? import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_URL ||
    (typeof window !== 'undefined'
      ? (window as Window & { __DOWNLYX_AUTH_EMULATOR_URL__?: string })
          .__DOWNLYX_AUTH_EMULATOR_URL__
      : undefined)
  : undefined;

export const isAuthEmulatorActive = Boolean(authEmulatorUrl);

if (authEmulatorUrl) {
  connectAuthEmulator(auth, authEmulatorUrl, { disableWarnings: true });
}

const firestoreEmulatorUrl = import.meta.env.DEV
  ? import.meta.env.VITE_FIRESTORE_EMULATOR_URL ||
    (typeof window !== 'undefined'
      ? (window as Window & { __DOWNLYX_FIRESTORE_EMULATOR_URL__?: string })
          .__DOWNLYX_FIRESTORE_EMULATOR_URL__
      : undefined)
  : undefined;

let firestoreEmulatorAddress: { host: string; port: number } | null = null;
if (firestoreEmulatorUrl) {
  try {
    const parsed = new URL(firestoreEmulatorUrl);
    if (
      parsed.protocol === 'http:' &&
      parsed.pathname === '/' &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    ) {
      firestoreEmulatorAddress = {
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 8080,
      };
    } else {
      console.error('Invalid Firestore Emulator URL configuration.');
    }
  } catch {
    console.error('Invalid Firestore Emulator URL configuration.');
  }
}

export const isFirestoreEmulatorActive = Boolean(firestoreEmulatorAddress);

// The official Firestore emulator currently enforces rules only for its
// default database. Use that database in development; production uses the
// named database configured in firebase-applet-config.json.
export const db = isFirestoreEmulatorActive
  ? getFirestore(app)
  : getFirestore(app, firebaseConfig.firestoreDatabaseId);

if (firestoreEmulatorAddress) {
  connectFirestoreEmulator(
    db,
    firestoreEmulatorAddress.host,
    firestoreEmulatorAddress.port
  );
}

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
  firebaseConfig.authDomain &&
  firebaseConfig.projectId
);

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    // Ignore permission-denied errors as the test collection may not exist.
    const code = (error as { code?: string })?.code;
    if (code !== 'permission-denied' && code !== 'not-found') {
      console.error('Firebase connection test failed:', error);
    }
  }
}

if (!isAuthEmulatorActive && !isFirestoreEmulatorActive && isFirebaseConfigured) {
  void testConnection();
}

