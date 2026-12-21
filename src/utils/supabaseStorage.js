import crypto from 'node:crypto';

import { env } from '../config/env.js';
import { ApiError } from './ApiError.js';
import { logger } from './logger.js';

/**
 * Supabase private object storage (Storage REST API v1).
 *
 * The bucket is strictly private: files are never addressed through public URLs.
 * Uploads use short-lived signed upload URLs generated server-side, and downloads use
 * short-lived signed download URLs generated only after an entitlement check.
 * The secret key is read from the server environment and never leaves this module.
 */

const STORAGE_API = () => `${env.SUPABASE.url}/storage/v1`;

export function isSupabaseConfigured() {
  return Boolean(env.SUPABASE_CONFIGURED && env.SUPABASE.url && env.SUPABASE.secretKey);
}

function requireSupabase() {
  if (!isSupabaseConfigured()) {
    throw ApiError.serviceUnavailable(
      'Private file storage (Supabase) is not configured. Set SUPABASE_URL, SUPABASE_SECRET_KEY and SUPABASE_STORAGE_BUCKET.',
      'STORAGE_NOT_CONFIGURED',
    );
  }
  return {
    base: STORAGE_API(),
    bucket: env.SUPABASE.bucket,
    key: env.SUPABASE.secretKey,
  };
}

function authHeaders(extra = {}) {
  const key = env.SUPABASE.secretKey;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'x-client-info': 'digimart-backend',
    ...extra,
  };
}

export function encodeStoragePath(path) {
  return String(path)
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function storageFetch(url, options = {}) {
  try {
    return await fetch(url, options);
  } catch (err) {
    logger.error({ err: err?.message }, 'Supabase storage request failed');
    throw new ApiError(502, 'STORAGE_ERROR', 'File storage is temporarily unreachable. Please try again.');
  }
}

async function readJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function safeSegment(value) {
  return String(value || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'unknown';
}

function safeFileName(name = 'file') {
  return String(name).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'file';
}

function maxFileBytes() {
  return Math.round(env.SUPABASE.maxFileMb * 1024 * 1024);
}

export function supabaseMaxFileMb() {
  return env.SUPABASE.maxFileMb;
}

export function supabaseMaxFileBytes() {
  return maxFileBytes();
}

/**
 * Create a signed upload URL for a private object.
 * Object key layout: products/{sellerId}/{productId}/{uniqueFileId}
 */
export async function createSupabaseSignedUpload({ sellerId, productId, fileName, mimeType, size }) {
  const { base, bucket } = requireSupabase();
  const ext = String(fileName || '').split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  const uniqueFileId = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
  const productSegment = safeSegment(productId);
  const path = `products/${safeSegment(sellerId)}/${productSegment}/${uniqueFileId}`;
  const encoded = encodeStoragePath(path);

  const res = await storageFetch(`${base}/object/upload/sign/${bucket}/${encoded}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({}),
  });
  const json = await readJsonSafe(res);
  if (!res.ok) {
    logger.error({ status: res.status, error: json?.message || json?.error }, 'Failed to create signed upload URL');
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not prepare the file upload. Please try again.');
  }
  const rawUrl = json?.url || json?.signedURL || json?.signedUrl;
  if (!rawUrl) throw new ApiError(502, 'STORAGE_ERROR', 'Storage did not return an upload URL.');
  const uploadUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `${base}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;

  return {
    path,
    uploadUrl,
    method: 'PUT',
    mimeType,
    size,
    expiresIn: env.SUPABASE.uploadTtlSeconds,
  };
}

/** Verify an uploaded object exists and return its stored metadata. */
export async function getSupabaseObjectInfo(path) {
  const { base, bucket } = requireSupabase();
  const encoded = encodeStoragePath(path);
  const res = await storageFetch(`${base}/object/info/${bucket}/${encoded}`, {
    method: 'GET',
    headers: authHeaders(),
  });
  if (res.status === 404 || res.status === 400) {
    const json = await readJsonSafe(res);
    const code = json?.code || json?.error || json?.statusCode;
    if (res.status === 404 || code === 'NoSuchKey' || code === 'not_found') {
      return { exists: false, size: null, mimeType: null, raw: json };
    }
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not verify the uploaded file.');
  }
  if (!res.ok) {
    const json = await readJsonSafe(res);
    logger.error({ status: res.status, error: json?.message || json?.error }, 'Supabase object info failed');
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not verify the uploaded file.');
  }
  const json = (await readJsonSafe(res)) || {};
  // Supabase returns either flat metadata or { metadata: {...} } depending on API version.
  const meta = json.metadata || json;
  const sizeValue = meta.size ?? meta.contentLength ?? json.size;
  const size = Number.isFinite(Number(sizeValue)) ? Number(sizeValue) : null;
  return {
    exists: true,
    size,
    mimeType: meta.mimetype || meta.mimeType || json.mimetype || null,
    raw: json,
  };
}

/** Create a short-lived signed download URL (default 120 seconds). */
export async function createSupabaseSignedDownloadUrl({ path, fileName = 'download', expiresIn }) {
  const { base, bucket } = requireSupabase();
  const ttl = Math.min(300, Math.max(30, Number(expiresIn) || env.SUPABASE.downloadTtlSeconds));
  const encoded = encodeStoragePath(path);
  const res = await storageFetch(`${base}/object/sign/${bucket}/${encoded}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expiresIn: ttl }),
  });
  const json = await readJsonSafe(res);
  if (!res.ok) {
    logger.error({ status: res.status, error: json?.message || json?.error }, 'Failed to sign Supabase download URL');
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not generate a download link. Please try again.');
  }
  const rawUrl = json?.signedURL || json?.signedUrl || json?.url;
  if (!rawUrl) throw new ApiError(502, 'STORAGE_ERROR', 'Storage did not return a download URL.');
  let url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `${base}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  if (fileName) {
    url += `${url.includes('?') ? '&' : '?'}download=${encodeURIComponent(safeFileName(fileName))}`;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    url,
    expiresIn: ttl,
    expiresAt: new Date((nowSec + ttl) * 1000).toISOString(),
    fileName,
  };
}

/** Delete a private object. Logs and swallows failures (callers treat deletion as best-effort). */
export async function deleteSupabaseObject(path) {
  if (!path || !isSupabaseConfigured()) return;
  const { base, bucket } = requireSupabase();
  try {
    const res = await storageFetch(`${base}/object/${bucket}`, {
      method: 'DELETE',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: [String(path)] }),
    });
    if (!res.ok) {
      logger.warn({ status: res.status, path }, 'Failed to delete Supabase object');
    }
  } catch (err) {
    logger.warn({ err: err?.message, path }, 'Failed to delete Supabase object');
  }
}

/** Server-side direct upload to a private bucket (used by the legacy multipart flow). */
export async function uploadSupabaseObject({ path, buffer, mimeType = 'application/octet-stream' }) {
  const { base, bucket } = requireSupabase();
  const encoded = encodeStoragePath(path);
  const res = await storageFetch(`${base}/object/${bucket}/${encoded}`, {
    method: 'POST',
    headers: authHeaders({
      'Content-Type': mimeType,
      'cache-control': 'max-age=3600',
      'x-upsert': 'true',
    }),
    body: buffer,
  });
  if (!res.ok) {
    const json = await readJsonSafe(res);
    logger.error({ status: res.status, error: json?.message || json?.error }, 'Supabase object upload failed');
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not store the digital file. Please try again.');
  }
  return path;
}

/** Ensure the private bucket exists with the 50 MB limit and is not public. Used by setup script. */
export async function ensureSupabaseBucket() {
  const { base, bucket, key } = requireSupabase();
  const getRes = await storageFetch(`${base}/bucket/${encodeURIComponent(bucket)}`, {
    method: 'GET',
    headers: authHeaders(),
  });
  const limitBytes = maxFileBytes();
  if (getRes.ok) {
    const existing = (await readJsonSafe(getRes)) || {};
    if (existing.public === true || Number(existing.file_size_limit ?? 0) !== limitBytes) {
      const upd = await storageFetch(`${base}/bucket/${encodeURIComponent(bucket)}`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ public: false, file_size_limit: limitBytes }),
      });
      if (!upd.ok) {
        const json = await readJsonSafe(upd);
        throw new ApiError(502, 'STORAGE_ERROR', `Could not update the storage bucket: ${json?.message || upd.status}`);
      }
      return { created: false, updated: true, bucket, public: false, fileSizeLimit: limitBytes, keyPresent: Boolean(key) };
    }
    return { created: false, updated: false, bucket, public: false, fileSizeLimit: limitBytes, keyPresent: Boolean(key) };
  }
  if (getRes.status !== 404 && getRes.status !== 400) {
    const json = await readJsonSafe(getRes);
    throw new ApiError(502, 'STORAGE_ERROR', `Could not inspect the storage bucket: ${json?.message || getRes.status}`);
  }
  const createRes = await storageFetch(`${base}/bucket`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      id: bucket,
      name: bucket,
      public: false,
      file_size_limit: limitBytes,
      allowed_mime_types: null,
    }),
  });
  if (!createRes.ok) {
    const json = await readJsonSafe(createRes);
    throw new ApiError(502, 'STORAGE_ERROR', `Could not create the storage bucket: ${json?.message || createRes.status}`);
  }
  return { created: true, updated: false, bucket, public: false, fileSizeLimit: limitBytes };
}

const PUBLIC_IMAGES_BUCKET = 'digimart-public-images';
let publicImagesBucketReady = false;

async function ensurePublicImagesBucket() {
  if (publicImagesBucketReady) return PUBLIC_IMAGES_BUCKET;
  const { base } = requireSupabase();
  const getRes = await storageFetch(`${base}/bucket/${encodeURIComponent(PUBLIC_IMAGES_BUCKET)}`, {
    method: 'GET',
    headers: authHeaders(),
  });
  if (getRes.ok) {
    publicImagesBucketReady = true;
    return PUBLIC_IMAGES_BUCKET;
  }
  if (getRes.status === 404 || getRes.status === 400) {
    const createRes = await storageFetch(`${base}/bucket`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: PUBLIC_IMAGES_BUCKET,
        name: PUBLIC_IMAGES_BUCKET,
        public: true,
        file_size_limit: 10 * 1024 * 1024,
        allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
      }),
    });
    if (!createRes.ok) {
      const json = await readJsonSafe(createRes);
      throw new ApiError(502, 'STORAGE_ERROR', `Could not prepare image storage: ${json?.message || createRes.status}`);
    }
    publicImagesBucketReady = true;
    return PUBLIC_IMAGES_BUCKET;
  }
  const json = await readJsonSafe(getRes);
  throw new ApiError(502, 'STORAGE_ERROR', `Could not access image storage: ${json?.message || getRes.status}`);
}

/** Upload a public image (thumbnail / avatar / preview) to Supabase and return its public URL. */
export async function uploadSupabasePublicImage({ buffer, mimeType = 'image/jpeg', ext = 'jpg' }) {
  const { base } = requireSupabase();
  const bucket = await ensurePublicImagesBucket();
  const safeExt = String(ext || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const objectPath = `images/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${safeExt}`;
  const encoded = encodeStoragePath(objectPath);
  const res = await storageFetch(`${base}/object/${bucket}/${encoded}`, {
    method: 'POST',
    headers: authHeaders({
      'Content-Type': mimeType,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-upsert': 'true',
    }),
    body: buffer,
  });
  if (!res.ok) {
    const json = await readJsonSafe(res);
    logger.error({ status: res.status, error: json?.message || json?.error }, 'Supabase public image upload failed');
    throw new ApiError(502, 'IMAGE_UPLOAD_FAILED', 'Image upload failed. Please try again.');
  }
  return `${base}/object/public/${bucket}/${encoded}`;
}

// ---------------------------------------------------------------------------
// Opaque HMAC-signed tokens (upload authorization + persistent file id)
// ---------------------------------------------------------------------------

function sign(value) {
  return crypto.createHmac('sha256', env.BETTER_AUTH_SECRET).update(value).digest('base64url');
}

function signPayload(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body)}`;
}

function verifyPayload(token) {
  if (typeof token !== 'string') return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** Short-lived token that authorises upload-complete for one generated object path. */
export function createUploadToken({ sellerId, productId, path, fileName, mimeType, size }) {
  const nowSec = Math.floor(Date.now() / 1000);
  return signPayload({
    t: 'upload',
    s: String(sellerId),
    p: path,
    pid: String(productId),
    n: fileName,
    m: mimeType,
    z: size,
    e: nowSec + env.SUPABASE.uploadTtlSeconds,
  });
}

export function verifyUploadToken(token) {
  const payload = verifyPayload(token);
  if (!payload || payload.t !== 'upload' || typeof payload.p !== 'string' || typeof payload.s !== 'string') {
    throw ApiError.unprocessable('The upload token is invalid. Start the upload again.', 'INVALID_UPLOAD_TOKEN');
  }
  if (!payload.e || Number(payload.e) <= Math.floor(Date.now() / 1000)) {
    throw ApiError.unprocessable('The upload session has expired. Start the upload again.', 'UPLOAD_TOKEN_EXPIRED');
  }
  return payload;
}

// Persistent file ids are AES-256-GCM encrypted (in addition to being authenticated) so
// the private object path is never readable from API responses.
function fileEncryptionKey() {
  return crypto.createHash('sha256').update(`${env.BETTER_AUTH_SECRET}:digimart-file-token`).digest();
}

/** Persistent, opaque file reference stored as product.digitalFile.fileId. */
export function createFileToken({ sellerId, path, fileName, mimeType, size }) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', fileEncryptionKey(), iv);
  const payload = JSON.stringify({
    t: 'file',
    s: String(sellerId),
    p: path,
    n: fileName,
    m: mimeType,
    z: size,
    d: 'supabase',
    iat: Math.floor(Date.now() / 1000),
  });
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `f1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/** Returns the decrypted token payload or null when the file id is malformed/forged. */
export function verifyFileToken(fileId) {
  if (typeof fileId !== 'string') return null;
  const parts = fileId.split('.');
  if (parts.length !== 4 || parts[0] !== 'f1') return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const encrypted = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', fileEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const payload = JSON.parse(json);
    if (!payload || payload.t !== 'file' || typeof payload.p !== 'string') return null;
    return payload;
  } catch {
    return null;
  }
}
