import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closePostgres, getPostgres } from '../../server/storage/postgresClient.ts';
import {
  deletePostgresUserData,
  getPostgresUserHistory,
  getPostgresUserPreferences,
  setPostgresUserPreferences,
  updatePostgresUserHistory,
} from '../../server/storage/postgresUserDataStore.ts';

describe('PostgreSQL user data adapter', () => {
  after(async () => {
    await closePostgres();
  });

  it('persists history and preferences transactionally and purges all user data', {
    skip: !process.env.DATABASE_URL,
  }, async () => {
    const uid = `pg-adapter-${randomUUID()}`;
    const sql = getPostgres();

    const defaults = await getPostgresUserPreferences(uid);
    assert.equal(typeof defaults.defaultFormat, 'string');

    await setPostgresUserPreferences(uid, {
      ...defaults,
      workspaceName: 'Postgres QA Workspace',
      autoRetry: true,
    });
    const savedPreferences = await getPostgresUserPreferences(uid);
    assert.equal(savedPreferences.workspaceName, 'Postgres QA Workspace');
    assert.equal(savedPreferences.autoRetry, true);

    const item = {
      id: 'history-item-1',
      url: 'https://cdn.example.test/qa.mp4',
      platform: 'direct' as const,
      platformName: 'Direct Media',
      mediaType: 'Video' as const,
      fileType: 'mp4',
      qualityPreference: 'best',
      status: 'completed' as const,
      resourceId: 'qa-resource',
      createdAt: new Date().toISOString(),
      note: 'PostgreSQL adapter integration test',
    };

    const result = await updatePostgresUserHistory(uid, (history) => ({
      history: [...history, item],
      result: 'history-written',
    }));
    assert.equal(result, 'history-written');
    assert.deepEqual(await getPostgresUserHistory(uid), [item]);

    await sql`
      INSERT INTO public.downlyx_user_profiles (user_id, profile)
      VALUES (${uid}, ${JSON.stringify({ displayName: 'QA User' })}::jsonb)
    `;
    await sql`
      INSERT INTO public.downlyx_user_download_history
        (owner_id, download_id, payload)
      VALUES (${uid}, 'download-1', ${JSON.stringify({ status: 'completed' })}::jsonb)
    `;
    await sql`
      INSERT INTO public.downlyx_user_activity
        (owner_id, activity_id, payload)
      VALUES (${uid}, 'activity-1', ${JSON.stringify({ action: 'download_completed' })}::jsonb)
    `;

    await deletePostgresUserData(uid);

    assert.deepEqual(await getPostgresUserHistory(uid), []);
    assert.equal(
      (await getPostgresUserPreferences(uid)).workspaceName,
      defaults.workspaceName
    );
    const remaining = await sql`
      SELECT
        (SELECT count(*)::int FROM public.downlyx_user_profiles WHERE user_id = ${uid}) AS profiles,
        (SELECT count(*)::int FROM public.downlyx_user_download_history WHERE owner_id = ${uid}) AS downloads,
        (SELECT count(*)::int FROM public.downlyx_user_activity WHERE owner_id = ${uid}) AS activity,
        (SELECT count(*)::int FROM public.downlyx_download_jobs WHERE owner_id = ${uid}) AS jobs
    `;
    assert.deepEqual(remaining[0], {
      profiles: 0,
      downloads: 0,
      activity: 0,
      jobs: 0,
    });
  });
});
