import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { env } from '../config/env.js';
import { ApiError } from './ApiError.js';
import { logger } from './logger.js';
import {
  createSupabaseSignedDownloadUrl,
  deleteSupabaseObject,
  isSupabaseConfigured,
  uploadSupabaseObject,
  uploadSupabasePublicImage,
} from './supabaseStorage.js';

// Vercel's filesystem is read-only except for /tmp, and /tmp is per-instance/ephemeral.
const ROOT = env.IS_VERCEL
  ? path.join(os.tmpdir(), 'digimart-storage')
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../storage');
export const PRIVATE_DIR = path.join(ROOT, 'private');
export const UPLOADS_DIR = path.join(ROOT, 'uploads');

let storageDirsReady = false;
let storageWarningLogged = false;

/** Create local storage directories once, never throwing during module evaluation. */
export function ensureStorageDirs() {
  if (storageDirsReady) return;
  try {
    for (const dir of [PRIVATE_DIR, UPLOADS_DIR]) fs.mkdirSync(dir, { recursive: true });
    storageDirsReady = true;
  } catch (err) {
    // A read-only filesystem must not crash the whole Function at import time.
    logger.warn({ err: err.message, root: ROOT }, 'Local storage directory is not writable');
  }
}

function warnLocalStorageInProd() {
  if (storageWarningLogged) return;
  storageWarningLogged = true;
  if (env.IS_PROD && env.STORAGE_DRIVER === 'local') {
    logger.warn(
      'STORAGE_DRIVER=local stores files on ephemeral disk. Use STORAGE_DRIVER=s3 (private files) and IMGBB_API_KEY (public images) in production.',
    );
  }
}

ensureStorageDirs();

const IMAGE_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

let s3Client = null;
let s3Modules = null;

async function getS3() {
  if (!env.S3_CONFIGURED) {
    throw ApiError.serviceUnavailable(
      'Private object storage is not configured. Set STORAGE_DRIVER=s3 and the S3_* environment variables.',
      'STORAGE_NOT_CONFIGURED',
    );
  }
  if (!s3Client) {
    s3Modules = {
      ...(await import('@aws-sdk/client-s3')),
      ...(await import('@aws-sdk/s3-request-presigner')),
    };
    const { S3Client } = s3Modules;
    s3Client = new S3Client({
      region: env.S3.region,
      endpoint: env.S3.endpoint,
      forcePathStyle: env.S3.forcePathStyle,
      credentials: { accessKeyId: env.S3.accessKeyId, secretAccessKey: env.S3.secretAccessKey },
    });
  }
  return { client: s3Client, mod: s3Modules };
}

function safeFileName(name = 'file') {
  return String(name).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'file';
}

/** Store a digital product file privately. Returns its private storage key. */
export async function savePrivateFile(buffer, ext = 'bin', options = {}) {
  const safeExt = String(ext).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  const key = options.path || `digital/${Date.now()}-${crypto.randomUUID()}.${safeExt}`;
  if (env.STORAGE_DRIVER === 'supabase') {
    return uploadSupabaseObject({
      path: key,
      buffer,
      mimeType: options.mimeType || 'application/octet-stream',
    });
  }
  if (env.STORAGE_DRIVER === 's3') {
    const { client, mod } = await getS3();
    await client.send(
      new mod.PutObjectCommand({
        Bucket: env.S3.bucket,
        Key: key,
        Body: buffer,
        ContentType: 'application/octet-stream',
      }),
    );
    return key;
  }
  const target = path.join(PRIVATE_DIR, key);
  warnLocalStorageInProd();
  ensureStorageDirs();
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, buffer);
  return key;
}

export async function deletePrivateFile(key, driver) {
  if (!key) return;
  const effectiveDriver = driver || env.STORAGE_DRIVER;
  try {
    if (effectiveDriver === 'supabase') {
      await deleteSupabaseObject(key);
      return;
    }
    if (effectiveDriver === 's3') {
      const { client, mod } = await getS3();
      await client.send(new mod.DeleteObjectCommand({ Bucket: env.S3.bucket, Key: key }));
      return;
    }
    const full = resolvePrivatePath(key);
    if (full) await fsp.unlink(full);
  } catch (err) {
    logger.warn({ err: err.message, key }, 'Failed to delete private file');
  }
}

function resolvePrivatePath(key) {
  if (!key || typeof key !== 'string' || key.includes('\0')) return null;
  const full = path.resolve(PRIVATE_DIR, key);
  const rootWithSep = PRIVATE_DIR.endsWith(path.sep) ? PRIVATE_DIR : PRIVATE_DIR + path.sep;
  if (!full.startsWith(rootWithSep)) return null;
  return full;
}

function signPayload(payloadB64) {
  return crypto.createHmac('sha256', env.BETTER_AUTH_SECRET).update(payloadB64).digest('base64url');
}

/**
 * Create a short-lived download URL for a private digital file.
 * - local driver: signed API URL streaming the file from private storage
 * - s3 driver: presigned GET URL with attachment disposition
 */
export async function createSignedDownloadUrl({
  key,
  fileName = 'download',
  orderId,
  productId,
  buyerId,
  driver,
  expiresIn = env.DOWNLOAD_URL_TTL_SECONDS,
}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const effectiveDriver = driver || env.STORAGE_DRIVER;
  if (effectiveDriver === 'supabase') {
    // Supabase signed URLs are short-lived (120 seconds by default).
    const ttl = Math.min(Number(expiresIn) || env.SUPABASE.downloadTtlSeconds, env.SUPABASE.downloadTtlSeconds);
    return createSupabaseSignedDownloadUrl({ path: key, fileName, expiresIn: ttl });
  }
  const ttl = Math.min(900, Math.max(30, Number(expiresIn) || 300));
  if (effectiveDriver === 's3') {
    const { client, mod } = await getS3();
    const url = await mod.getSignedUrl(
      client,
      new mod.GetObjectCommand({
        Bucket: env.S3.bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${safeFileName(fileName)}"`,
      }),
      { expiresIn: ttl },
    );
    return { url, expiresIn: ttl, expiresAt: new Date((nowSec + ttl) * 1000).toISOString(), fileName };
  }
  const payload = Buffer.from(
    JSON.stringify({ k: key, f: fileName, o: orderId, p: productId, u: buyerId, e: nowSec + ttl }),
  ).toString('base64url');
  const token = `${payload}.${signPayload(payload)}`;
  const url = `${env.API_PUBLIC_URL}/api/v1/downloads/file?token=${encodeURIComponent(token)}`;
  return { url, expiresIn: ttl, expiresAt: new Date((nowSec + ttl) * 1000).toISOString(), fileName };
}

/** Verify a signed local download token. Returns payload or null. */
export function verifyLocalDownloadToken(token) {
  if (typeof token !== 'string') return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const payloadB64 = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = signPayload(payloadB64);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || typeof payload.k !== 'string') return null;
    if (!payload.e || Number(payload.e) <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function getLocalFilePath(key) {
  const full = resolvePrivatePath(key);
  if (!full || !fs.existsSync(full)) return null;
  return full;
}

const IMGBB_UPLOAD_URL = 'https://api.imgbb.com/1/upload';

/** Upload a public image (avatars, thumbnails, previews). Uses imgbb, then Supabase public images, then local disk. */
export async function uploadImage(buffer, mime, originalName = 'image') {
  const ext = IMAGE_EXT[mime] || 'jpg';
  if (env.IMGBB_API_KEY) {
    const body = new URLSearchParams();
    body.set('image', buffer.toString('base64'));
    body.set('name', safeFileName(path.parse(originalName).name).slice(0, 60) || 'digimart');
    const res = await fetch(`${IMGBB_UPLOAD_URL}?key=${encodeURIComponent(env.IMGBB_API_KEY)}`, {
      method: 'POST',
      body,
    });
    const json = await res.json().catch(() => null);
    const url = json?.data?.url || json?.data?.display_url;
    if (!res.ok || !url) {
      logger.error({ status: res.status, error: json?.error?.message }, 'imgbb upload failed');
      throw new ApiError(502, 'IMAGE_UPLOAD_FAILED', 'Image upload failed. Please try again.');
    }
    return url;
  }
  if (isSupabaseConfigured()) {
    return uploadSupabasePublicImage({ buffer, mimeType: mime, ext });
  }
  const filename = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  warnLocalStorageInProd();
  ensureStorageDirs();
  await fsp.mkdir(UPLOADS_DIR, { recursive: true });
  await fsp.writeFile(path.join(UPLOADS_DIR, filename), buffer);
  return `${env.API_PUBLIC_URL}/api/v1/uploads/${filename}`;
}
