import type { User } from 'firebase/auth';
import type {
  DownloadStatus,
  HistoryItem,
  MediaTypeLabel,
  PlatformId,
  UserPreferences,
} from '../types/media.ts';
import { auth } from '../firebase.ts';
import { apiUrl } from '../utils/api.ts';
import {
  DEFAULT_PREFERENCES,
  normalizeQualityPreference,
} from '../utils/platformDetector.ts';

type Unsubscribe = () => void;

export type ActivityAction =
  | 'auth_login'
  | 'auth_register'
  | 'auth_logout'
  | 'url_analyzed'
  | 'download_started'
  | 'download_completed'
  | 'download_failed'
  | 'download_cancelled'
  | 'preferences_updated'
  | 'history_cleared';

export interface UserProfileDoc {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  preferences: UserPreferences;
  createdAt?: unknown;
  updatedAt?: unknown;
}

const VALID_PLATFORMS = new Set<PlatformId>([
  'youtube',
  'instagram',
  'tiktok',
  'facebook',
  'x',
  'direct',
  'unsupported',
]);

const VALID_STATUSES = new Set<DownloadStatus>([
  'analyzed',
  'queued',
  'processing',
  'verifying',
  'completed',
  'failed',
  'permanently_failed',
  'cancelled',
  'unsupported',
]);

const ALLOWED_FORMATS = new Set(['mp4', 'webm', 'mp3', 'm4a']);

function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `rec_${Date.now()}`;
}

export function sanitizePreferences(
  prefs: Partial<UserPreferences>
): UserPreferences {
  const format =
    prefs.defaultFormat && ALLOWED_FORMATS.has(prefs.defaultFormat)
      ? prefs.defaultFormat
      : DEFAULT_PREFERENCES.defaultFormat;
  const workspaceName =
    typeof prefs.workspaceName === 'string' && prefs.workspaceName.trim()
      ? prefs.workspaceName.trim().slice(0, 60)
      : DEFAULT_PREFERENCES.workspaceName;

  return {
    defaultQuality: normalizeQualityPreference(prefs.defaultQuality),
    defaultFormat: format,
    autoDetectClipboard: Boolean(prefs.autoDetectClipboard),
    saveHistoryLocally:
      prefs.saveHistoryLocally !== undefined
        ? Boolean(prefs.saveHistoryLocally)
        : DEFAULT_PREFERENCES.saveHistoryLocally,
    autoRetry: Boolean(prefs.autoRetry),
    workspaceName,
  };
}

function sanitizeDisplayName(user: User, overrideName?: string): string {
  const candidate =
    overrideName?.trim() ||
    user.displayName?.trim() ||
    user.email?.split('@')[0]?.trim() ||
    'DOWNLYX User';
  return candidate.slice(0, 80);
}

function timestampToIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value;
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  return new Date().toISOString();
}

function getCurrentUser(uid?: string): User {
  const user = auth.currentUser;
  if (!user || (uid && user.uid !== uid)) {
    throw new Error('You must be signed in to access your DOWNLYX data.');
  }
  return user;
}

async function apiRequest<T>(
  user: User,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const token = await user.getIdToken();
  const response = await fetch(apiUrl(path), {
    ...init,
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  const payload = await response.json().catch(() => ({})) as {
    error?: string;
  } & Record<string, unknown>;

  if (!response.ok) {
    throw new Error(
      typeof payload.error === 'string'
        ? payload.error
        : 'The user data request could not be completed.'
    );
  }
  return payload as T;
}

function normalizeProfile(
  value: Partial<UserProfileDoc> | null | undefined,
  uid: string
): UserProfileDoc | null {
  if (!value) return null;
  return {
    uid,
    displayName: String(value.displayName || 'DOWNLYX User'),
    email: String(value.email || ''),
    photoURL: String(value.photoURL || ''),
    preferences: sanitizePreferences(value.preferences ?? DEFAULT_PREFERENCES),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function normalizeDownload(value: Record<string, unknown>): HistoryItem {
  const rawPlatform = String(value.platform || 'unsupported') as PlatformId;
  const rawStatus = String(value.status || 'analyzed') as DownloadStatus;
  const id = String(value.id || value.jobId || '');
  return {
    id,
    jobId: String(value.jobId || id),
    url: String(value.url || ''),
    platform: VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : 'unsupported',
    platformName: String(value.platformName || 'Source'),
    mediaType: String(value.mediaType || 'Unknown') as MediaTypeLabel,
    fileType: String(value.format || value.fileType || 'Unverified'),
    qualityPreference: String(value.qualityPreference || 'Best Available'),
    status: VALID_STATUSES.has(rawStatus) ? rawStatus : 'analyzed',
    resourceId: value.resourceId ? String(value.resourceId) : null,
    createdAt: timestampToIso(value.createdAt),
    note: String(value.note || ''),
    sizeBytes:
      typeof value.fileSize === 'number' && value.fileSize >= 0
        ? value.fileSize
        : typeof value.sizeBytes === 'number' && value.sizeBytes >= 0
          ? value.sizeBytes
          : undefined,
    downloadUrl: typeof value.downloadUrl === 'string' ? value.downloadUrl : undefined,
    expiresAt: typeof value.expiresAt === 'string' ? value.expiresAt : undefined,
    retryCount: typeof value.retryCount === 'number' ? value.retryCount : undefined,
    maxRetries: typeof value.maxRetries === 'number' ? value.maxRetries : undefined,
  };
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export async function ensureUserProfile(
  user: User,
  fallbackPreferences: UserPreferences = DEFAULT_PREFERENCES
): Promise<void> {
  if (!user.emailVerified) return;
  await apiRequest(user, '/api/user/profile', {
    method: 'PUT',
    body: JSON.stringify({
      displayName: sanitizeDisplayName(user),
      photoURL: (user.photoURL || '').slice(0, 2048),
      preferences: sanitizePreferences(fallbackPreferences),
    }),
  });
}

export function subscribeUserProfile(
  uid: string,
  onProfile: (profile: UserProfileDoc | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  let active = true;
  let inFlight = false;
  let reportedError = false;

  const load = async () => {
    if (!active || inFlight) return;
    inFlight = true;
    try {
      const user = getCurrentUser(uid);
      const response = await apiRequest<{ profile: UserProfileDoc | null }>(
        user,
        '/api/user/profile'
      );
      if (active) onProfile(normalizeProfile(response.profile, uid));
      reportedError = false;
    } catch (error) {
      if (active && !reportedError) onError?.(asError(error));
      reportedError = true;
    } finally {
      inFlight = false;
    }
  };

  void load();
  const timer = setInterval(() => void load(), 30_000);
  return () => {
    active = false;
    clearInterval(timer);
  };
}

export async function updateUserProfileRecord(params: {
  user: User;
  preferences?: UserPreferences;
  displayName?: string;
}): Promise<void> {
  if (!params.user.emailVerified) return;
  await apiRequest(params.user, '/api/user/profile', {
    method: 'PUT',
    body: JSON.stringify({
      ...(params.preferences
        ? { preferences: sanitizePreferences(params.preferences) }
        : {}),
      ...(params.displayName !== undefined
        ? { displayName: sanitizeDisplayName(params.user, params.displayName) }
        : {}),
    }),
  });
}

export function subscribeUserDownloads(
  uid: string,
  onItems: (items: HistoryItem[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  let active = true;
  let inFlight = false;
  let reportedError = false;

  const load = async () => {
    if (!active || inFlight) return;
    inFlight = true;
    try {
      const user = getCurrentUser(uid);
      const response = await apiRequest<{ downloads: Record<string, unknown>[] }>(
        user,
        '/api/user/downloads'
      );
      if (active) onItems(response.downloads.map(normalizeDownload));
      reportedError = false;
    } catch (error) {
      if (active && !reportedError) onError?.(asError(error));
      reportedError = true;
    } finally {
      inFlight = false;
    }
  };

  void load();
  const timer = setInterval(() => void load(), 15_000);
  return () => {
    active = false;
    clearInterval(timer);
  };
}

export async function saveUserDownloadRecord(
  user: User,
  item: HistoryItem
): Promise<void> {
  if (!user.emailVerified) return;
  const docId = sanitizeDocId(item.jobId || item.id);
  const safeUrl = (item.url || '').trim().slice(0, 2048);
  if (safeUrl.length < 10) return;

  await apiRequest(user, '/api/user/downloads', {
    method: 'POST',
    body: JSON.stringify({
      id: docId,
      record: {
        ...item,
        id: docId,
        format: (item.fileType || 'Unverified').slice(0, 32),
        fileSize:
          typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes)
            ? Math.min(Math.max(0, Math.round(item.sizeBytes)), 524_288_000)
            : 0,
      },
    }),
  });
}

export async function deleteUserDownloadRecord(
  uid: string,
  downloadId: string
): Promise<void> {
  await deleteUserDownloadRecordsBatch(uid, [downloadId]);
}

export async function deleteUserDownloadRecordsBatch(
  uid: string,
  downloadIds: string[]
): Promise<void> {
  const user = getCurrentUser(uid);
  const ids = Array.from(new Set(downloadIds.map(sanitizeDocId)));
  for (let index = 0; index < ids.length; index += 100) {
    await apiRequest(user, '/api/user/downloads/batch', {
      method: 'DELETE',
      body: JSON.stringify({ ids: ids.slice(index, index + 100) }),
    });
  }
}

export async function clearAllUserDownloads(uid: string): Promise<void> {
  const user = getCurrentUser(uid);
  await apiRequest(user, '/api/user/downloads', { method: 'DELETE' });
}

export async function logUserActivity(
  user: User,
  action: ActivityAction,
  metadata: Record<string, string | number | boolean> = {}
): Promise<void> {
  if (!user.emailVerified) return;
  const boundedMeta: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(metadata).slice(0, 10)) {
    const boundedKey = key.slice(0, 40);
    if (typeof value === 'string') boundedMeta[boundedKey] = value.slice(0, 200);
    else if (typeof value === 'number' && Number.isFinite(value)) boundedMeta[boundedKey] = value;
    else if (typeof value === 'boolean') boundedMeta[boundedKey] = value;
  }
  await apiRequest(user, '/api/user/activity', {
    method: 'POST',
    body: JSON.stringify({ action, metadata: boundedMeta }),
  });
}

export async function deleteAllUserFirestoreData(uid: string): Promise<void> {
  const user = getCurrentUser(uid);
  await apiRequest(user, '/api/user/data', { method: 'DELETE' });
}
