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
