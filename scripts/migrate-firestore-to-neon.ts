import { createHash } from 'node:crypto';
import {
  FieldPath,
  type CollectionReference,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  FIRESTORE_CLIENT_DATABASE_ID,
  getFirebaseAdminFirestore,
} from '../server/security/firebaseAdmin.ts';
import { closePostgres, getPostgres } from '../server/storage/postgresClient.ts';

interface MigrationStats {
  firestoreHistoryDocuments: number;
  firestoreUserProfiles: number;
  firestoreDownloads: number;
  firestoreActivity: number;
  postgresRowsInserted: number;
  postgresRowsUpdated: number;
  postgresRowsSkipped: number;
  checksums: Record<string, string>;
}

function parseArgs(args: string[]) {
  const apply = args.includes('--apply');
  const overwrite = args.includes('--overwrite');
  const batchArg = args.find((arg) => arg.startsWith('--batch-size='));
  const batchSize = batchArg ? Number(batchArg.split('=')[1]) : 200;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
    throw new Error('--batch-size must be an integer between 1 and 500.');
  }
  if (overwrite && !apply) throw new Error('--overwrite requires --apply.');
  return { apply, overwrite, batchSize };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeFirestoreValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeFirestoreValue);
  if (value && typeof value === 'object') {
    const candidate = value as { toDate?: () => Date };
    if (typeof candidate.toDate === 'function') return candidate.toDate().toISOString();
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, nested]) => [
        key,
        normalizeFirestoreValue(nested),
      ])
    );
  }
  return value;
}

function normalizeObject(value: unknown): Record<string, unknown> {
  const normalized = normalizeFirestoreValue(value);
  return isRecord(normalized) ? normalized : {};
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${stableStringify(value[key])}`
    ).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function addChecksum(hash: ReturnType<typeof createHash>, key: string, value: unknown) {
  hash.update(key).update('\0').update(stableStringify(value)).update('\n');
}

function decodeUserId(documentId: string): string | null {
  try {
    const uid = Buffer.from(documentId, 'base64url').toString('utf8');
    if (!uid || uid.length > 256) return null;
    return Buffer.from(uid, 'utf8').toString('base64url') === documentId ? uid : null;
  } catch {
    return null;
  }
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date();
}

async function* readDocuments(
  collection: CollectionReference,
  batchSize: number
): AsyncGenerator<QueryDocumentSnapshot> {
  let lastDocument: QueryDocumentSnapshot | undefined;
  while (true) {
    let query = collection.orderBy(FieldPath.documentId()).limit(batchSize);
    if (lastDocument) query = query.startAfter(lastDocument);
    const snapshot = await query.get();
    if (snapshot.empty) return;
    for (const document of snapshot.docs) yield document;
    lastDocument = snapshot.docs[snapshot.docs.length - 1];
    if (snapshot.size < batchSize) return;
  }
}

function createStats(): MigrationStats {
  return {
    firestoreHistoryDocuments: 0,
    firestoreUserProfiles: 0,
    firestoreDownloads: 0,
    firestoreActivity: 0,
    postgresRowsInserted: 0,
    postgresRowsUpdated: 0,
    postgresRowsSkipped: 0,
    checksums: {},
  };
}

async function migrateOneUser(params: {
  uid: string;
  historyDocument?: QueryDocumentSnapshot;
  namedDb: ReturnType<typeof getFirebaseAdminFirestore>;
  batchSize: number;
  apply: boolean;
  overwrite: boolean;
  stats: MigrationStats;
  hashes: Record<string, ReturnType<typeof createHash>>;
}): Promise<void> {
  const { uid, historyDocument, namedDb, batchSize, apply, overwrite, stats, hashes } = params;
  const profileRef = namedDb.collection('users').doc(uid);
  const profileSnapshot = await profileRef.get();
  const profile = profileSnapshot.exists
    ? { ...normalizeObject(profileSnapshot.data()), uid }
    : null;

  const downloads: Array<{ id: string; payload: Record<string, unknown> }> = [];
  for await (const document of readDocuments(profileRef.collection('downloads'), batchSize)) {
    const payload = { ...normalizeObject(document.data()), id: document.id, ownerUid: uid };
    downloads.push({ id: document.id, payload });
    stats.firestoreDownloads += 1;
    addChecksum(hashes.downloads, `${uid}/${document.id}`, payload);
  }

  const activity: Array<{ id: string; payload: Record<string, unknown> }> = [];
  for await (const document of readDocuments(profileRef.collection('activity'), batchSize)) {
    const payload = { ...normalizeObject(document.data()), id: document.id, ownerUid: uid };
    activity.push({ id: document.id, payload });
    stats.firestoreActivity += 1;
    addChecksum(hashes.activity, `${uid}/${document.id}`, payload);
  }

  if (profile) {
    stats.firestoreUserProfiles += 1;
    addChecksum(hashes.profiles, uid, profile);
  }
  if (historyDocument) {
    stats.firestoreHistoryDocuments += 1;
    addChecksum(hashes.history, uid, normalizeObject(historyDocument.data()));
  }
  if (!apply) return;

  const historyData = historyDocument ? normalizeObject(historyDocument.data()) : null;
  const history = Array.isArray(historyData?.history)
    ? normalizeFirestoreValue(historyData.history)
    : [];
  const preferences = isRecord(historyData?.preferences)
    ? normalizeObject(historyData.preferences)
    : {};

  const sql = getPostgres();
  await sql.begin(async (tx) => {
    if (historyData) {
      const result = overwrite
        ? await tx`
            INSERT INTO public.downlyx_user_data (user_id, history, preferences)
            VALUES (${uid}, ${JSON.stringify(history)}::jsonb, ${JSON.stringify(preferences)}::jsonb)
            ON CONFLICT (user_id)
            DO UPDATE SET history = EXCLUDED.history,
                          preferences = EXCLUDED.preferences,
                          updated_at = now()
            RETURNING user_id
          `
        : await tx`
            INSERT INTO public.downlyx_user_data (user_id, history, preferences)
            VALUES (${uid}, ${JSON.stringify(history)}::jsonb, ${JSON.stringify(preferences)}::jsonb)
            ON CONFLICT (user_id) DO NOTHING
            RETURNING user_id
          `;
      if (result.length) {
        if (overwrite) stats.postgresRowsUpdated += 1;
        else stats.postgresRowsInserted += 1;
      } else stats.postgresRowsSkipped += 1;
    }

    if (profile) {
      const result = overwrite
        ? await tx`
            INSERT INTO public.downlyx_user_profiles (user_id, profile)
            VALUES (${uid}, ${JSON.stringify(profile)}::jsonb)
            ON CONFLICT (user_id)
            DO UPDATE SET profile = EXCLUDED.profile, updated_at = now()
            RETURNING user_id
          `
        : await tx`
            INSERT INTO public.downlyx_user_profiles (user_id, profile)
            VALUES (${uid}, ${JSON.stringify(profile)}::jsonb)
            ON CONFLICT (user_id) DO NOTHING
            RETURNING user_id
          `;
      if (result.length) {
        if (overwrite) stats.postgresRowsUpdated += 1;
        else stats.postgresRowsInserted += 1;
      } else stats.postgresRowsSkipped += 1;
    }

    for (const item of downloads) {
      const createdAt = toDate(item.payload.createdAt);
      const updatedAt = toDate(item.payload.updatedAt ?? item.payload.createdAt);
      const result = overwrite
        ? await tx`
            INSERT INTO public.downlyx_user_download_history
              (owner_id, download_id, payload, created_at, updated_at)
            VALUES (
              ${uid}, ${item.id}, ${JSON.stringify(item.payload)}::jsonb,
              ${createdAt}, ${updatedAt}
            )
            ON CONFLICT (owner_id, download_id)
            DO UPDATE SET payload = EXCLUDED.payload,
                          created_at = EXCLUDED.created_at,
                          updated_at = EXCLUDED.updated_at
            RETURNING download_id
          `
        : await tx`
            INSERT INTO public.downlyx_user_download_history
              (owner_id, download_id, payload, created_at, updated_at)
            VALUES (
              ${uid}, ${item.id}, ${JSON.stringify(item.payload)}::jsonb,
              ${createdAt}, ${updatedAt}
            )
            ON CONFLICT (owner_id, download_id) DO NOTHING
            RETURNING download_id
          `;
      if (result.length) {
        if (overwrite) stats.postgresRowsUpdated += 1;
        else stats.postgresRowsInserted += 1;
      } else stats.postgresRowsSkipped += 1;
    }

    for (const item of activity) {
      const createdAt = toDate(item.payload.timestamp ?? item.payload.createdAt);
      const result = overwrite
        ? await tx`
            INSERT INTO public.downlyx_user_activity
              (owner_id, activity_id, payload, created_at)
            VALUES (${uid}, ${item.id}, ${JSON.stringify(item.payload)}::jsonb, ${createdAt})
            ON CONFLICT (owner_id, activity_id)
            DO UPDATE SET payload = EXCLUDED.payload, created_at = EXCLUDED.created_at
            RETURNING activity_id
          `
        : await tx`
            INSERT INTO public.downlyx_user_activity
              (owner_id, activity_id, payload, created_at)
            VALUES (${uid}, ${item.id}, ${JSON.stringify(item.payload)}::jsonb, ${createdAt})
            ON CONFLICT (owner_id, activity_id) DO NOTHING
            RETURNING activity_id
          `;
      if (result.length) {
        if (overwrite) stats.postgresRowsUpdated += 1;
        else stats.postgresRowsInserted += 1;
      } else stats.postgresRowsSkipped += 1;
    }
  });
}

async function main() {
  const { apply, overwrite, batchSize } = parseArgs(process.argv.slice(2));
  if (apply && !process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required when --apply is used.');
  }

  const defaultDb = getFirebaseAdminFirestore();
  const namedDb = process.env.FIRESTORE_EMULATOR_HOST
    ? getFirebaseAdminFirestore()
    : getFirebaseAdminFirestore(FIRESTORE_CLIENT_DATABASE_ID);
  const stats = createStats();
  const hashes = {
    history: createHash('sha256'),
    profiles: createHash('sha256'),
    downloads: createHash('sha256'),
    activity: createHash('sha256'),
  };
  const migratedUsers = new Set<string>();

  console.log(apply
    ? 'APPLY mode: writing Firestore records to Neon. Firestore data will not be deleted.'
    : 'DRY-RUN mode: no PostgreSQL writes will be made. Use --apply to write.');
  if (overwrite) {
    console.warn('OVERWRITE enabled: matching PostgreSQL records will be replaced by Firestore values.');
  }

  for await (const historyDocument of readDocuments(
    defaultDb.collection('downlyxUserData'),
    batchSize
  )) {
    const uid = decodeUserId(historyDocument.id);
    if (!uid) {
      console.warn(`Skipping invalid encoded Firestore user document: ${historyDocument.id}`);
      continue;
    }
    migratedUsers.add(uid);
    await migrateOneUser({
      uid, historyDocument, namedDb, batchSize, apply, overwrite, stats, hashes,
    });
  }

  for await (const profileDocument of readDocuments(namedDb.collection('users'), batchSize)) {
    const uid = profileDocument.id;
    if (!uid || uid.length > 256 || migratedUsers.has(uid)) continue;
    migratedUsers.add(uid);
    await migrateOneUser({
      uid, namedDb, batchSize, apply, overwrite, stats, hashes,
    });
  }

  stats.checksums = {
    history: hashes.history.digest('hex'),
    profiles: hashes.profiles.digest('hex'),
    downloads: hashes.downloads.digest('hex'),
    activity: hashes.activity.digest('hex'),
  };

  console.log(JSON.stringify({
    mode: apply ? (overwrite ? 'apply-overwrite' : 'apply-insert-only') : 'dry-run',
    usersVisited: migratedUsers.size,
    ...stats,
    firestoreSourcePreserved: true,
  }, null, 2));
}

main()
  .catch((error) => {
    console.error('Firestore-to-Neon migration failed:', error instanceof Error ? error.message : 'Unknown error');
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePostgres().catch(() => {});
  });
