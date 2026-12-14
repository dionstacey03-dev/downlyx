import { initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
  getFirestore,
} from 'firebase/firestore';
import firebaseConfigJson from '../firebase-applet-config.json';

const firebaseConfig = {
  ...firebaseConfigJson,
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || firebaseConfigJson.apiKey,
};

export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey?.trim());

export const app = initializeApp({
  ...firebaseConfig,
  // Keep the module graph loadable so the app can show its configuration screen.
  apiKey: firebaseConfig.apiKey?.trim() || 'missing-firebase-api-key',
});
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    authenticated: boolean;
  };
  errorCode?: string;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawErrorCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  const errInfo: FirestoreErrorInfo = {
    error: 'Firestore operation failed.',
    authInfo: {
      authenticated: Boolean(auth.currentUser),
    },
    operationType,
    path: path ? path.replace(/users\/[^/]+/g, 'users/[redacted]') : null,
    ...(rawErrorCode ? { errorCode: rawErrorCode } : {}),
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (!isAuthEmulatorActive && !isFirestoreEmulatorActive && isFirebaseConfigured) {
  void testConnection();
}
