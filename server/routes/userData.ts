import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  createFirebaseAuthMiddleware,
  requireRecentAuthentication,
  requireVerifiedEmail,
  type FirebaseAuthRequest,
  type TokenVerifierFn,
} from '../security/firebaseAdmin.ts';
import { createRateLimiter } from '../security/urlSecurity.ts';
import { DEFAULT_PREFERENCES, normalizeQualityPreference } from '../../src/utils/platformDetector.ts';
import type { FormatPreference, UserPreferences } from '../../src/types/media.ts';
import { deleteUserData, setUserPreferences } from '../storage/userDataStore.ts';
import {
  appendUserActivity,
  deleteUserDownloads,
  getUserActivity,
  getUserDownloads,
  getUserProfile,
  upsertUserDownload,
  upsertUserProfile,
} from '../storage/userBrowserDataStore.ts';

type JsonObject = Record<string, unknown>;

function isRecord(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function cleanString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized && normalized.length <= maxLength ? normalized : null;
}

function sanitizeUserPreferences(value: unknown): UserPreferences {
  const source = isRecord(value) ? value : {};
  const formats = new Set<FormatPreference>(['mp4', 'webm', 'mp3', 'm4a']);
  const defaultFormat = typeof source.defaultFormat === 'string' &&
    formats.has(source.defaultFormat as FormatPreference)
      ? source.defaultFormat as FormatPreference
      : DEFAULT_PREFERENCES.defaultFormat;

  return {
    defaultQuality: normalizeQualityPreference(source.defaultQuality),
    defaultFormat,
    autoDetectClipboard: typeof source.autoDetectClipboard === 'boolean'
      ? source.autoDetectClipboard
      : DEFAULT_PREFERENCES.autoDetectClipboard,
    saveHistoryLocally: typeof source.saveHistoryLocally === 'boolean'
      ? source.saveHistoryLocally
      : DEFAULT_PREFERENCES.saveHistoryLocally,
    autoRetry: typeof source.autoRetry === 'boolean'
      ? source.autoRetry
      : DEFAULT_PREFERENCES.autoRetry,
    workspaceName: typeof source.workspaceName === 'string' && source.workspaceName.trim()
      ? source.workspaceName.trim().slice(0, 60)
      : DEFAULT_PREFERENCES.workspaceName,
  };
}

function sanitizeDownloadRecord(value: unknown): JsonObject | null {
  if (!isRecord(value)) return null;

  const url = cleanString(value.url, 2048);
  const platform = cleanString(value.platform, 64);
  const platformName = cleanString(value.platformName, 128);
  const mediaType = cleanString(value.mediaType, 32);
  const format = cleanString(value.format, 16);
  const qualityPreference = cleanString(value.qualityPreference, 32);
  const status = cleanString(value.status, 32);
  const resourceId = typeof value.resourceId === 'string'
    ? value.resourceId.slice(0, 256)
    : '';
  const note = typeof value.note === 'string' ? value.note.slice(0, 1000) : '';
  const fileSize = typeof value.fileSize === 'number' && Number.isSafeInteger(value.fileSize) && value.fileSize >= 0
    ? Math.min(value.fileSize, 524_288_000)
    : 0;

  if (!url || !platform || !platformName || !mediaType || !format || !qualityPreference || !status) {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  } catch {
    return null;
  }

  if (!['analyzed', 'queued', 'processing', 'verifying', 'completed', 'failed', 'permanently_failed', 'cancelled', 'unsupported'].includes(status)) {
    return null;
  }

  const createdAt = typeof value.createdAt === 'string' ? value.createdAt.slice(0, 64) : undefined;
  const jobId = typeof value.jobId === 'string' ? value.jobId.slice(0, 128) : undefined;
  const rawDownloadUrl = typeof value.downloadUrl === 'string' ? value.downloadUrl.slice(0, 2048) : undefined;
  let downloadUrl: string | undefined;
  if (rawDownloadUrl?.startsWith('/api/downloads/')) {
    downloadUrl = rawDownloadUrl;
  } else if (rawDownloadUrl) {
    try {
      const parsedDownloadUrl = new URL(rawDownloadUrl);
      if (parsedDownloadUrl.protocol === 'https:' && !parsedDownloadUrl.username && !parsedDownloadUrl.password) {
        downloadUrl = parsedDownloadUrl.toString();
      }
    } catch {
      downloadUrl = undefined;
    }
  }
  const expiresAt = typeof value.expiresAt === 'string' ? value.expiresAt.slice(0, 64) : undefined;
  const retryCount = typeof value.retryCount === 'number' && Number.isSafeInteger(value.retryCount) && value.retryCount >= 0
    ? Math.min(value.retryCount, 10)
    : undefined;
  const maxRetries = typeof value.maxRetries === 'number' && Number.isSafeInteger(value.maxRetries) && value.maxRetries >= 0
    ? Math.min(value.maxRetries, 10)
    : undefined;
  const sizeBytes = typeof value.sizeBytes === 'number' && Number.isSafeInteger(value.sizeBytes) && value.sizeBytes >= 0
    ? Math.min(value.sizeBytes, 524_288_000)
    : undefined;

  return {
    url,
    platform,
    platformName,
    mediaType,
    format,
    qualityPreference,
    status,
    fileSize,
    resourceId,
    note,
    ...(createdAt ? { createdAt } : {}),
    ...(jobId ? { jobId } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(retryCount !== undefined ? { retryCount } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

function sanitizeActivityDetails(value: unknown): JsonObject {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value).slice(0, 20);
  const result: JsonObject = {};
  for (const [key, item] of entries) {
    if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(key)) continue;
    if (typeof item === 'string') result[key] = item.slice(0, 512);
    else if (typeof item === 'number' && Number.isFinite(item)) result[key] = item;
    else if (typeof item === 'boolean' || item === null) result[key] = item;
  }
  return result;
}

function asyncHandler(
  handler: (req: FirebaseAuthRequest, res: Response) => Promise<void>
): RequestHandler {
  return (req: Request, res: Response, next) => {
    void handler(req as FirebaseAuthRequest, res).catch(next);
  };
}

export interface UserDataRouterOptions {
  tokenVerifier?: TokenVerifierFn;
  requireEmailVerification?: boolean;
}

export function createUserDataRouter(options?: UserDataRouterOptions) {
  const router = express.Router();
  const requireAuth = createFirebaseAuthMiddleware(options?.tokenVerifier);
  const enforceVerifiedEmail = options?.requireEmailVerification === false
    ? (_req: FirebaseAuthRequest, _res: Response, next: NextFunction) => next()
    : requireVerifiedEmail;
  const readLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 300 });
  const writeLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  router.use(requireAuth, enforceVerifiedEmail);

  router.get(
    '/user/profile',
    readLimiter,
    asyncHandler(async (req, res) => {
      const profile = await getUserProfile(req.authUser!.uid);
      res.status(200).json({ profile });
    })
  );

  router.put(
    '/user/profile',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const body = isRecord(req.body) ? req.body : {};
      if (body.preferences !== undefined && !isRecord(body.preferences)) {
        res.status(400).json({ error: 'Preferences must be an object.' });
        return;
      }
      const preferences = body.preferences === undefined
        ? undefined
        : sanitizeUserPreferences(body.preferences);
      const photoURL = typeof body.photoURL === 'string'
        ? body.photoURL.trim().slice(0, 2048)
        : undefined;
      if (photoURL) {
        try {
          const parsedPhotoURL = new URL(photoURL);
          if (parsedPhotoURL.protocol !== 'https:' || parsedPhotoURL.username || parsedPhotoURL.password) {
            throw new Error('Invalid photo URL');
          }
        } catch {
          res.status(400).json({ error: 'Profile photo URL must use HTTPS.' });
          return;
        }
      }
      const fields: JsonObject = {
        ...(typeof body.displayName === 'string'
          ? { displayName: body.displayName.slice(0, 100) }
          : {}),
        ...(photoURL !== undefined ? { photoURL } : {}),
        ...(preferences ? { preferences } : {}),
      };
      const profile = await upsertUserProfile(
        req.authUser!.uid,
        fields,
        typeof req.authUser!.email === 'string' ? req.authUser!.email : undefined
      );
      if (preferences) await setUserPreferences(req.authUser!.uid, preferences);
      res.status(200).json({ profile });
    })
  );

  router.get(
    '/user/downloads',
    readLimiter,
    asyncHandler(async (req, res) => {
      const downloads = await getUserDownloads(req.authUser!.uid);
      res.status(200).json({ downloads });
    })
  );

  router.post(
    '/user/downloads',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const body = isRecord(req.body) ? req.body : {};
      const downloadId = cleanString(body.id, 128);
      const record = sanitizeDownloadRecord(body.record);
      if (!downloadId || !/^[A-Za-z0-9_-]{1,128}$/.test(downloadId) || !record) {
        res.status(400).json({ error: 'A valid download identifier and record are required.' });
        return;
      }
      await upsertUserDownload(req.authUser!.uid, downloadId, record);
      res.status(201).json({ saved: true });
    })
  );

  router.delete(
    '/user/downloads',
    writeLimiter,
    asyncHandler(async (req, res) => {
      await deleteUserDownloads(req.authUser!.uid);
      res.status(200).json({ deleted: true });
    })
  );

  router.delete(
    '/user/downloads/batch',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const body = isRecord(req.body) ? req.body : {};
      if (!Array.isArray(body.ids) || body.ids.length > 100) {
        res.status(400).json({ error: 'A list of at most 100 download identifiers is required.' });
        return;
      }
      const ids = body.ids.filter(
        (id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
      );
      await deleteUserDownloads(req.authUser!.uid, ids);
      res.status(200).json({ deleted: ids.length });
    })
  );

  router.post(
    '/user/activity',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const body = isRecord(req.body) ? req.body : {};
      const action = cleanString(body.action, 64);
      if (!action) {
        res.status(400).json({ error: 'A valid activity action is required.' });
        return;
      }
      await appendUserActivity(
        req.authUser!.uid,
        action,
        sanitizeActivityDetails(body.metadata)
      );
      res.status(201).json({ saved: true });
    })
  );

  router.delete(
    '/user/data',
    writeLimiter,
    requireRecentAuthentication,
    asyncHandler(async (req, res) => {
      await deleteUserData(req.authUser!.uid);
      res.status(200).json({ deleted: true });
    })
  );

  router.get(
    '/user/activity',
    readLimiter,
    asyncHandler(async (req, res) => {
      const activity = await getUserActivity(req.authUser!.uid);
      res.status(200).json({ activity });
    })
  );

  return router;
}
