import type { HistoryItem, UserPreferences } from '../../src/types/media.ts';
import { DEFAULT_PREFERENCES } from '../../src/utils/platformDetector.ts';
import { getPostgres } from './postgresClient.ts';

interface StoredUserData {
  history?: HistoryItem[];
  preferences?: UserPreferences;
}

function assertUid(uid: string): void {
  if (typeof uid !== 'string' || !uid.trim() || uid.length > 256) {
    throw new Error('Invalid user identifier.');
  }
}

function withoutUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readHistory(data?: StoredUserData): HistoryItem[] {
  return Array.isArray(data?.history) ? data.history.slice(0, 100) : [];
}

function readPreferences(data?: StoredUserData): UserPreferences {
  return {
    ...DEFAULT_PREFERENCES,
    ...(data?.preferences ?? {}),
  };
}

export async function getPostgresUserHistory(uid: string): Promise<HistoryItem[]> {
  assertUid(uid);
  const sql = getPostgres();
  const rows = await sql`
    SELECT history
      FROM public.downlyx_user_data
     WHERE user_id = ${uid}
     LIMIT 1
  `;
  return readHistory(rows[0] as StoredUserData | undefined);
}

export async function updatePostgresUserHistory<T>(
  uid: string,
  updater: (history: HistoryItem[]) => { history: HistoryItem[]; result: T }
): Promise<T> {
  assertUid(uid);
  const sql = getPostgres();

  const transactionResult = await sql.begin(async (tx) => {
    // Create the row first so concurrent first writes serialize on its primary key.
    await tx`
      INSERT INTO public.downlyx_user_data (user_id)
      VALUES (${uid})
      ON CONFLICT (user_id) DO NOTHING
    `;

    const rows = await tx`
      SELECT history
        FROM public.downlyx_user_data
       WHERE user_id = ${uid}
       FOR UPDATE
    `;
    const updated = updater(readHistory(rows[0] as StoredUserData | undefined));
    const history = withoutUndefined(updated.history.slice(0, 100));

    await tx`
      UPDATE public.downlyx_user_data
         SET history = ${JSON.stringify(history)}::jsonb,
             updated_at = now()
       WHERE user_id = ${uid}
    `;

    return { result: updated.result };
  });
  return transactionResult.result;
}

export async function getPostgresUserPreferences(uid: string): Promise<UserPreferences> {
  assertUid(uid);
  const sql = getPostgres();
  const rows = await sql`
    SELECT preferences
      FROM public.downlyx_user_data
     WHERE user_id = ${uid}
     LIMIT 1
  `;
  return readPreferences(rows[0] as StoredUserData | undefined);
}

export async function setPostgresUserPreferences(
  uid: string,
  preferences: UserPreferences
): Promise<void> {
  assertUid(uid);
  const sql = getPostgres();
  const normalized = withoutUndefined(preferences);
  await sql`
    INSERT INTO public.downlyx_user_data (user_id, preferences)
    VALUES (${uid}, ${JSON.stringify(normalized)}::jsonb)
    ON CONFLICT (user_id)
    DO UPDATE SET
      preferences = EXCLUDED.preferences,
      updated_at = now()
  `;
}


export type UserDataPayload = Record<string, unknown>;

function asPayload(value: unknown): UserDataPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return withoutUndefined(value as UserDataPayload);
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date();
}

export async function getPostgresUserProfile(uid: string): Promise<UserDataPayload | null> {
  assertUid(uid);
  const sql = getPostgres();
  const rows = await sql`
    SELECT profile
      FROM public.downlyx_user_profiles
     WHERE user_id = ${uid}
     LIMIT 1
  `;
  return rows[0]?.profile ? asPayload(rows[0].profile) : null;
}

export async function setPostgresUserProfile(
  uid: string,
  profile: UserDataPayload
): Promise<void> {
  assertUid(uid);
  const sql = getPostgres();
  const normalized = asPayload(profile);
  await sql`
    INSERT INTO public.downlyx_user_profiles (user_id, profile)
    VALUES (${uid}, ${JSON.stringify(normalized)}::jsonb)
    ON CONFLICT (user_id)
    DO UPDATE SET profile = EXCLUDED.profile, updated_at = now()
  `;
}

export async function getPostgresUserDownloads(uid: string): Promise<UserDataPayload[]> {
  assertUid(uid);
  const sql = getPostgres();
  const rows = await sql`
    SELECT payload
      FROM public.downlyx_user_download_history
     WHERE owner_id = ${uid}
     ORDER BY created_at DESC
     LIMIT 100
  `;
  return rows.map((row) => asPayload(row.payload));
}

export async function upsertPostgresUserDownload(
  uid: string,
  downloadId: string,
  payload: UserDataPayload
): Promise<void> {
  assertUid(uid);
  if (!downloadId || downloadId.length > 128) throw new Error('Invalid download identifier.');
  const sql = getPostgres();
  const normalized = asPayload(payload);
  const createdAt = toDate(normalized.createdAt);
  const updatedAt = toDate(normalized.updatedAt);
  await sql`
    INSERT INTO public.downlyx_user_download_history AS current_download
      (owner_id, download_id, payload, created_at, updated_at)
    VALUES (
      ${uid}, ${downloadId}, ${JSON.stringify(normalized)}::jsonb,
      ${createdAt}, ${updatedAt}
    )
    ON CONFLICT (owner_id, download_id)
    DO UPDATE SET
      payload = current_download.payload || jsonb_build_object(
        'status', EXCLUDED.payload -> 'status',
        'format', EXCLUDED.payload -> 'format',
        'fileSize', EXCLUDED.payload -> 'fileSize',
        'note', EXCLUDED.payload -> 'note',
        'updatedAt', EXCLUDED.payload -> 'updatedAt'
      ),
      updated_at = EXCLUDED.updated_at
    WHERE COALESCE(
      current_download.payload ->> 'status',
      ''
    ) NOT IN ('completed', 'failed', 'permanently_failed', 'cancelled')
  `;
}

export async function deletePostgresUserDownloads(
  uid: string,
  downloadIds?: string[]
): Promise<void> {
  assertUid(uid);
  const sql = getPostgres();
  if (!downloadIds) {
    await sql`
      DELETE FROM public.downlyx_user_download_history
       WHERE owner_id = ${uid}
    `;
    return;
  }
  const ids = Array.from(new Set(downloadIds))
    .filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)
    .slice(0, 450);
  if (ids.length === 0) return;
  await sql.begin(async (tx) => {
    for (const id of ids) {
      await tx`
        DELETE FROM public.downlyx_user_download_history
         WHERE owner_id = ${uid} AND download_id = ${id}
      `;
    }
  });
}

export async function appendPostgresUserActivity(
  uid: string,
  activityId: string,
  payload: UserDataPayload
): Promise<void> {
  assertUid(uid);
  if (!activityId || activityId.length > 128) throw new Error('Invalid activity identifier.');
  const sql = getPostgres();
  const normalized = asPayload(payload);
  const createdAt = toDate(normalized.timestamp ?? normalized.createdAt);
  await sql`
    INSERT INTO public.downlyx_user_activity
      (owner_id, activity_id, payload, created_at)
    VALUES (
      ${uid}, ${activityId}, ${JSON.stringify(normalized)}::jsonb, ${createdAt}
    )
    ON CONFLICT (owner_id, activity_id) DO NOTHING
  `;
}

export async function getPostgresUserActivity(uid: string): Promise<UserDataPayload[]> {
  assertUid(uid);
  const sql = getPostgres();
  const rows = await sql`
    SELECT payload
      FROM public.downlyx_user_activity
     WHERE owner_id = ${uid}
     ORDER BY created_at DESC
     LIMIT 50
  `;
  return rows.map((row) => asPayload(row.payload));
}

export async function deletePostgresUserData(uid: string): Promise<void> {
  assertUid(uid);
  const sql = getPostgres();

  await sql.begin(async (tx) => {
    await tx`DELETE FROM public.downlyx_download_jobs WHERE owner_id = ${uid}`;
    await tx`DELETE FROM public.downlyx_user_download_history WHERE owner_id = ${uid}`;
    await tx`DELETE FROM public.downlyx_user_activity WHERE owner_id = ${uid}`;
    await tx`DELETE FROM public.downlyx_user_profiles WHERE user_id = ${uid}`;
    await tx`DELETE FROM public.downlyx_user_data WHERE user_id = ${uid}`;
  });
}
