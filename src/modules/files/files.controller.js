import path from 'node:path';
import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import {
  COLLECTIONS,
  DIGITAL_FILE_EXTENSIONS,
  DIGITAL_FILE_MIME_TYPES,
  NOTIFICATION_TYPES,
  ORDER_STATUS,
  PAYMENT_STATUS,
} from '../../config/constants.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { logActivity, notifyUserById } from '../../utils/notify.js';
import { formatBytes } from '../products/product.service.js';
import { findSellerProduct } from '../products/product.service.js';
import { createSignedDownloadUrl } from '../../utils/storage.js';
import {
  createFileToken,
  createSupabaseSignedUpload,
  createUploadToken,
  deleteSupabaseObject,
  getSupabaseObjectInfo,
  isSupabaseConfigured,
  supabaseMaxFileBytes,
  supabaseMaxFileMb,
  verifyFileToken,
  verifyUploadToken,
} from '../../utils/supabaseStorage.js';

function assertSupabase() {
  if (!isSupabaseConfigured()) {
    throw ApiError.serviceUnavailable(
      'Supabase private storage is not configured. Set SUPABASE_URL, SUPABASE_SECRET_KEY and SUPABASE_STORAGE_BUCKET.',
      'STORAGE_NOT_CONFIGURED',
    );
  }
}

function validateFileMeta({ fileName, mimeType, size }) {
  const safeName = path.basename(String(fileName).replace(/\\/g, '/'));
  if (!safeName.includes('.')) {
    throw ApiError.unprocessable('File name must include an extension.', 'INVALID_DIGITAL_FILE_TYPE', [
      { field: 'fileName', message: 'File name must include an extension.' },
    ]);
  }
  const ext = safeName.split('.').pop().toLowerCase();
  if (!DIGITAL_FILE_EXTENSIONS.includes(ext)) {
    throw ApiError.unprocessable(
      `Unsupported file extension ".${ext}". Allowed: ${DIGITAL_FILE_EXTENSIONS.join(', ')}.`,
      'INVALID_DIGITAL_FILE_TYPE',
    );
  }
  const allowedMimes = DIGITAL_FILE_MIME_TYPES[ext] || ['application/octet-stream'];
  const normalizedMime = String(mimeType || 'application/octet-stream').toLowerCase().trim() || 'application/octet-stream';
  if (!allowedMimes.includes(normalizedMime)) {
    throw ApiError.unprocessable(
      `File type "${normalizedMime}" is not allowed for .${ext} files.`,
      'INVALID_DIGITAL_FILE_TYPE',
    );
  }
  const maxBytes = supabaseMaxFileBytes();
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    throw ApiError.unprocessable('A valid file size is required.', 'INVALID_FILE_SIZE');
  }
  if (bytes > maxBytes) {
    throw ApiError.unprocessable(
      `File is too large. Maximum allowed size is ${supabaseMaxFileMb()} MB.`,
      'FILE_TOO_LARGE',
    );
  }
  return { safeName, ext, mimeType: normalizedMime, size: bytes };
}

// ---------------------------------------------------------------------------
// Seller: storage config + signed upload flow
// ---------------------------------------------------------------------------

export const getUploadConfig = asyncHandler(async (req, res) => {
  return ok(
    res,
    {
      provider: isSupabaseConfigured() ? 'supabase' : 'legacy',
      maxFileMb: isSupabaseConfigured() ? supabaseMaxFileMb() : env.MAX_DIGITAL_FILE_MB,
      uploadTtlSeconds: env.SUPABASE.uploadTtlSeconds,
      downloadTtlSeconds: env.SUPABASE.downloadTtlSeconds,
      extensions: DIGITAL_FILE_EXTENSIONS,
      privateBucket: true,
    },
    { message: 'Upload configuration fetched.' },
  );
});

export const createUploadUrl = asyncHandler(async (req, res) => {
  assertSupabase();
  const { fileName, mimeType, size, productId } = req.valid.body;
  const meta = validateFileMeta({ fileName, mimeType, size });

  let productSegment;
  if (productId) {
    const owned = await findSellerProduct(productId, req.auth.userId);
    if (!owned) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
    productSegment = productId;
  } else {
    productSegment = new ObjectId().toHexString();
  }

  const signed = await createSupabaseSignedUpload({
    sellerId: req.auth.userId,
    productId: productSegment,
    fileName: meta.safeName,
    mimeType: meta.mimeType,
    size: meta.size,
  });
  const uploadToken = createUploadToken({
    sellerId: req.auth.userId,
    productId: productSegment,
    path: signed.path,
    fileName: meta.safeName,
    mimeType: meta.mimeType,
    size: meta.size,
  });
  return ok(
    res,
    {
      uploadUrl: signed.uploadUrl,
      method: signed.method,
      headers: { 'Content-Type': meta.mimeType },
      expiresIn: signed.expiresIn,
      uploadToken,
      fileName: meta.safeName,
      mimeType: meta.mimeType,
      size: meta.size,
      maxFileMb: supabaseMaxFileMb(),
    },
    { status: 201, message: 'Signed upload URL created.' },
  );
});

export const completeUpload = asyncHandler(async (req, res) => {
  assertSupabase();
  const payload = verifyUploadToken(req.valid.body.uploadToken);
  if (payload.s !== req.auth.userId) {
    throw ApiError.forbidden('This upload belongs to another account.', 'UPLOAD_OWNERSHIP_MISMATCH');
  }
  if (!String(payload.p).startsWith(`products/${req.auth.userId}/`)) {
    throw ApiError.unprocessable('Invalid upload path.', 'INVALID_UPLOAD_TOKEN');
  }
  const info = await getSupabaseObjectInfo(payload.p);
  if (!info.exists) {
    throw ApiError.unprocessable('The file was not found in storage. Please upload it again.', 'UPLOAD_NOT_FOUND');
  }
  const actualSize = info.size ?? Number(payload.z) ?? 0;
  if (actualSize > supabaseMaxFileBytes()) {
    await deleteSupabaseObject(payload.p);
    throw ApiError.unprocessable(
      `File is too large. Maximum allowed size is ${supabaseMaxFileMb()} MB.`,
      'FILE_TOO_LARGE',
    );
  }
  const fileId = createFileToken({
    sellerId: req.auth.userId,
    path: payload.p,
    fileName: payload.n,
    mimeType: payload.m,
    size: actualSize,
  });
  return ok(
    res,
    {
      fileId,
      fileName: payload.n,
      mimeType: payload.m || 'application/octet-stream',
      size: actualSize,
      sizeLabel: formatBytes(actualSize),
      verified: true,
    },
    { status: 201, message: 'File uploaded and verified.' },
  );
});

export const discardUpload = asyncHandler(async (req, res) => {
  assertSupabase();
  const payload = verifyFileToken(req.valid.params.fileId);
  if (!payload) {
    throw ApiError.unprocessable('Invalid file reference.', 'INVALID_FILE_REFERENCE');
  }
  if (payload.s !== req.auth.userId) {
    throw ApiError.notFound('File not found.', 'FILE_NOT_FOUND');
  }
  await deleteSupabaseObject(payload.p);
  return ok(res, { deleted: true }, { message: 'Uploaded file discarded.' });
});

// ---------------------------------------------------------------------------
// Buyer: entitlement-checked signed download
// ---------------------------------------------------------------------------

export const downloadFileByFileId = asyncHandler(async (req, res) => {
  const { fileId } = req.valid.params;
  const token = verifyFileToken(fileId);

  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne(
    {
      buyerId: req.auth.userId,
      status: ORDER_STATUS.PAID,
      'payment.status': PAYMENT_STATUS.PAID,
      $or: [{ 'items.digitalFile.fileId': fileId }, { 'items.productId': fileId }],
    },
    { sort: { 'payment.paidAt': -1, createdAt: -1 } },
  );
  if (!order) throw ApiError.notFound('File not found.', 'FILE_NOT_FOUND');
  const item = (order.items || []).find(
    (i) => i.digitalFile?.fileId === fileId || i.productId === fileId,
  );
  if (!item) throw ApiError.notFound('File not found.', 'FILE_NOT_FOUND');

  const storageKey = item.digitalFile?.storageKey;
  const externalUrl = item.digitalFile?.externalUrl;
  if (!storageKey && !externalUrl) {
    throw ApiError.conflict('The downloadable file is unavailable for this item.', 'FILE_UNAVAILABLE');
  }
  // The stored order snapshot is the source of truth for the path + driver. A valid signed
  // token must match that snapshot; a productId fallback resolves through the snapshot too.
  if (token && storageKey && token.p !== storageKey) {
    throw ApiError.notFound('File not found.', 'FILE_NOT_FOUND');
  }
  const driver = item.digitalFile?.storageDriver || token?.d || undefined;
  const fileName = item.digitalFile?.fileName || item.name || 'download';

  const link = storageKey
    ? await createSignedDownloadUrl({
        key: storageKey,
        fileName,
        orderId: order.orderId,
        productId: item.productId,
        buyerId: req.auth.userId,
        driver,
        expiresIn: env.SUPABASE.downloadTtlSeconds,
      })
    : {
        url: externalUrl,
        expiresIn: env.SUPABASE.downloadTtlSeconds,
        expiresAt: new Date(Date.now() + env.SUPABASE.downloadTtlSeconds * 1000).toISOString(),
        fileName,
      };

  const now = new Date();
  const downloads = Array.isArray(order.downloads) ? [...order.downloads] : [];
  const idx = downloads.findIndex((d) => d.productId === item.productId);
  if (idx >= 0) {
    const entry = { ...downloads[idx] };
    entry.count = (entry.count || 0) + 1;
    entry.lastDownloadedAt = now;
    entry.history = [...(entry.history || []), { at: now }].slice(-20);
    downloads[idx] = entry;
  } else {
    downloads.push({ productId: item.productId, count: 1, lastDownloadedAt: now, history: [{ at: now }] });
  }
  await orders.updateOne({ _id: order._id }, { $set: { downloads, updatedAt: now } });

  await logActivity({
    actor: req.auth,
    action: 'download.accessed',
    targetType: 'order',
    targetId: order.orderId,
    title: 'Product downloaded',
    message: `${req.auth.name} generated a secure download link for "${item.name}" (order ${order.orderId}).`,
    meta: { orderId: order.orderId, productId: item.productId, fileId: item.digitalFile?.fileId || item.productId },
  });

  res.setHeader('Cache-Control', 'no-store');
  return ok(
    res,
    {
      ...link,
      fileId: item.digitalFile?.fileId || item.productId,
      productId: item.productId,
      orderId: order.orderId,
    },
    { message: 'Download link generated.' },
  );
});
