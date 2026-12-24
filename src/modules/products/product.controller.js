import { ObjectId } from 'mongodb';

import { col } from '../../config/db.js';

import {
  COLLECTIONS,
  NOTIFICATION_TYPES,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PRODUCT_STATUS,
  ROLE_VALUES,
} from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { ok, paginationMeta } from '../../utils/http.js';
import { asyncHandler } from '../../utils/http.js';
import { env } from '../../config/env.js';
import { effectivePrice, round2 } from '../../utils/money.js';
import { slugify } from '../../utils/slug.js';
import { deletePrivateFile, savePrivateFile, uploadImage } from '../../utils/storage.js';
import { verifyFileToken } from '../../utils/supabaseStorage.js';
import { logActivity, notifyAdmins, notifyUserById } from '../../utils/notify.js';
import { paging } from '../../utils/validators.js';
import {
  adminProductView,
  creatorCard,
  productCard,
  publicProductDetail,
  sellerProductView,
} from './product.serializer.js';
import {
  findProductById,
  findProductBySlug,
  findSellerProduct,
  formatBytes,
  getFilterMeta,
  listAdminProducts,
  listFeatured,
  listFeaturedCreators,
  listPublicProducts,
  listRecent,
  listSellerProducts,
  listTrending,
} from './product.service.js';
import path from 'node:path';

function assertValidDiscount(regularPrice, discountPrice) {
  if (discountPrice === null || discountPrice === undefined) return;
  if (!(Number(discountPrice) < Number(regularPrice))) {
    throw ApiError.unprocessable('Discount price must be lower than the regular price.', 'INVALID_DISCOUNT', [
      { field: 'discountPrice', message: 'Discount price must be lower than the regular price.' },
    ]);
  }
}

async function uploadPreviewImages(files = []) {
  const urls = [];
  for (const file of files) {
    urls.push(await uploadImage(file.buffer, file.mimetype, file.originalname));
  }
  return urls;
}

function storageDriverForWrite() {
  if (env.STORAGE_DRIVER === 'supabase') return 'supabase';
  if (env.STORAGE_DRIVER === 's3') return 's3';
  return 'local';
}

/**
 * Resolve an opaque `uploadedFileId` (issued by POST /api/v1/files/upload-complete)
 * into a private digitalFile document. The signed token is bound to the seller and
 * only references objects under that seller's `products/{sellerId}/...` prefix.
 */
function resolveUploadedFileRef(uploadedFileId, sellerId) {
  const payload = verifyFileToken(uploadedFileId);
  if (!payload) {
    throw ApiError.unprocessable('The uploaded file reference is invalid. Upload the file again.', 'INVALID_FILE_REFERENCE', [
      { field: 'uploadedFileId', message: 'Invalid uploaded file reference.' },
    ]);
  }
  if (payload.s !== sellerId) {
    throw ApiError.forbidden('You can only attach files you uploaded.', 'FILE_OWNERSHIP_MISMATCH');
  }
  if (!String(payload.p).startsWith(`products/${sellerId}/`)) {
    throw ApiError.forbidden('You can only attach files you uploaded.', 'FILE_OWNERSHIP_MISMATCH');
  }
  return {
    fileId: uploadedFileId,
    storageKey: payload.p,
    storageDriver: 'supabase',
    externalUrl: null,
    fileName: payload.n || 'download',
    mimeType: payload.m || 'application/octet-stream',
    size: payload.z ?? null,
  };
}

async function cascadeDeleteProduct(product) {
  const idHex = String(product._id);
  await col(COLLECTIONS.REVIEW).deleteMany({ productId: idHex });
  await col(COLLECTIONS.USER).updateMany(
    {},
    { $pull: { cart: { productId: idHex }, wishlist: { productId: idHex } } },
  );
  await col(COLLECTIONS.PRODUCT).deleteOne({ _id: product._id });
  await deletePrivateFile(product.digitalFile?.storageKey, product.digitalFile?.storageDriver);
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

export const listPublic = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  if (q.minPrice !== undefined && q.maxPrice !== undefined && q.minPrice > q.maxPrice) {
    throw ApiError.unprocessable('Minimum price cannot be greater than maximum price.', 'INVALID_PRICE_RANGE');
  }
  const { items, total, page, limit } = await listPublicProducts(q);
  return ok(res, items.map(productCard), { message: 'Products fetched', meta: paginationMeta(total, page, limit) });
});

export const featured = asyncHandler(async (req, res) => {
  const limit = req.valid.query.limit || 6;
  const items = await listFeatured(Math.min(limit, 12));
  return ok(res, items.map(productCard), { message: 'Featured products fetched' });
});

export const trending = asyncHandler(async (req, res) => {
  const limit = req.valid.query.limit || 8;
  const items = await listTrending(Math.min(limit, 24));
  return ok(res, items.map(productCard), { message: 'Trending products fetched' });
});

export const recent = asyncHandler(async (req, res) => {
  const limit = req.valid.query.limit || 8;
  const items = await listRecent(Math.min(limit, 24));
  return ok(res, items.map(productCard), { message: 'Recently added products fetched' });
});

export const featuredCreators = asyncHandler(async (req, res) => {
  const limit = req.valid.query.limit || 4;
  const items = await listFeaturedCreators(
    Math.min(limit, 48),
    req.valid.query.search || '',
    req.valid.query.verified === true,
  );
  return ok(res, items, { message: 'Featured creators fetched' });
});

export const filterMeta = asyncHandler(async (req, res) => {
  const meta = await getFilterMeta();
  return ok(res, meta, { message: 'Filter metadata fetched' });
});

export const getBySlug = asyncHandler(async (req, res) => {
  const product = await findProductBySlug(req.valid.params.slug);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  if (product.status !== PRODUCT_STATUS.APPROVED) {
    const auth = req.auth;
    const privileged = Boolean(auth && (auth.role === 'admin' || auth.userId === product.sellerId));
    if (!privileged) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
    const seller = await col(COLLECTIONS.USER).findOne(
      { id: product.sellerId },
      { projection: { sellerVerified: 1, storeName: 1 } },
    );
    return ok(
      res,
      {
        ...sellerProductView(product),
        sellerVerified: Boolean(seller?.sellerVerified),
        sellerStoreName: seller?.storeName || null,
      },
      { message: 'Product fetched (preview)' },
    );
  }
  const seller = await col(COLLECTIONS.USER).findOne(
    { id: product.sellerId },
    { projection: { sellerVerified: 1, storeName: 1 } },
  );
  return ok(
    res,
    {
      ...publicProductDetail(product),
      sellerVerified: Boolean(seller?.sellerVerified),
      sellerStoreName: seller?.storeName || null,
    },
    { message: 'Product fetched' },
  );
});

/**
 * Buyer entitlement for a product: is it free, owned, and if so which paid order unlocks
 * the download. Never exposes storage keys or the external download URL itself - those are
 * only returned by the buyer-only download endpoint after an ownership check.
 */
export const getProductAccess = asyncHandler(async (req, res) => {
  const product = await findProductBySlug(req.valid.params.slug);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');

  const auth = req.auth;
  if (product.status !== PRODUCT_STATUS.APPROVED) {
    const privileged = Boolean(auth && (auth.role === 'admin' || auth.userId === product.sellerId));
    if (!privileged) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  }

  const productId = String(product._id);
  const price = round2(effectivePrice(product));
  const payload = {
    productId,
    slug: product.slug,
    price,
    isFree: price <= 0,
    authenticated: Boolean(auth),
    isOwner: Boolean(auth && auth.userId === product.sellerId),
    isAdmin: Boolean(auth && auth.role === 'admin'),
    canBuy: Boolean(auth && auth.role === 'buyer'),
    owned: false,
    entitlement: null,
  };

  if (auth && auth.role === 'buyer') {
    const order = await col(COLLECTIONS.ORDER).findOne(
      {
        buyerId: auth.userId,
        status: ORDER_STATUS.PAID,
        'payment.status': PAYMENT_STATUS.PAID,
        'items.productId': productId,
      },
      { sort: { 'payment.paidAt': -1, createdAt: -1 } },
    );
    if (order) {
      const item = (order.items || []).find((i) => i.productId === productId);
      payload.owned = true;
      payload.entitlement = {
        orderId: order.orderId,
        productId,
        paidAt: order.payment?.paidAt || order.createdAt || null,
        gateway: order.payment?.gateway || null,
        source: order.payment?.gateway === 'free' ? 'free' : 'purchase',
        hasFile: Boolean(item?.digitalFile?.storageKey || item?.digitalFile?.externalUrl),
      };
    }
  }

  return ok(res, payload, { message: 'Product access fetched' });
});

// ---------------------------------------------------------------------------
// Seller
// ---------------------------------------------------------------------------

export const createSellerProduct = asyncHandler(async (req, res) => {
  const body = req.valid.body;
  const files = req.files || {};
  const digitalFile = files.digitalFile?.[0];
  const digitalFileUrl = body.digitalFileUrl || null;
  const uploadedFileId = body.uploadedFileId || null;
  if (!digitalFile && !digitalFileUrl && !uploadedFileId) {
    throw ApiError.unprocessable('Validation failed', 'VALIDATION_ERROR', [
      { field: 'digitalFileUrl', message: 'Digital product file link or upload is required.' },
    ]);
  }
  const discountPrice = body.discountPrice ?? null;
  assertValidDiscount(body.regularPrice, discountPrice);

  let thumbnail = body.thumbnail || null;
  if (files.thumbnailFile?.[0]) {
    thumbnail = await uploadImage(
      files.thumbnailFile[0].buffer,
      files.thumbnailFile[0].mimetype,
      files.thumbnailFile[0].originalname,
    );
  }
  if (!thumbnail) {
    throw ApiError.unprocessable('Validation failed', 'VALIDATION_ERROR', [
      { field: 'thumbnail', message: 'Thumbnail image URL is required.' },
    ]);
  }

  const previewImages = [...(body.previewImages || [])];
  for (const url of await uploadPreviewImages(files.previewFiles || [])) previewImages.push(url);
  if (previewImages.length > 8) {
    throw ApiError.unprocessable('A maximum of 8 preview images is allowed.', 'TOO_MANY_PREVIEW_IMAGES');
  }

  let storageKey = null;
  let digitalFileDoc;
  let resolvedFileSize;

  if (uploadedFileId) {
    digitalFileDoc = resolveUploadedFileRef(uploadedFileId, req.auth.userId);
    resolvedFileSize = formatBytes(digitalFileDoc.size || 0);
  } else if (digitalFile) {
    const ext = path.extname(digitalFile.originalname || '').slice(1).toLowerCase() || 'bin';
    try {
      storageKey = await savePrivateFile(digitalFile.buffer, ext, { mimeType: digitalFile.mimetype });
    } catch (err) {
      if (err?.isApiError) throw err;
      throw ApiError.serviceUnavailable('Could not store the digital file. Please try again.', 'STORAGE_ERROR');
    }
    digitalFileDoc = {
      fileId: null,
      storageKey,
      storageDriver: storageDriverForWrite(),
      externalUrl: null,
      fileName: path.basename(digitalFile.originalname || `product.${ext}`).slice(0, 200),
      mimeType: digitalFile.mimetype || 'application/octet-stream',
      size: digitalFile.buffer.length,
    };
    resolvedFileSize = formatBytes(digitalFile.buffer.length);
  } else {
    const baseSlug = slugify(body.name);
    digitalFileDoc = {
      fileId: null,
      storageKey: null,
      storageDriver: null,
      externalUrl: digitalFileUrl,
      fileName: body.digitalFileName || `${baseSlug}.${body.fileType || 'zip'}`,
      mimeType: 'application/octet-stream',
      size: null,
    };
    resolvedFileSize = body.fileSize || 'Cloud Link';
  }

  const now = new Date();
  const seller = req.userDoc;
  const isAdminCreator = req.auth.role === 'admin';
  const doc = {
    name: body.name,
    slug: slugify(body.name),
    category: body.category,
    shortDescription: body.shortDescription,
    fullDescription: body.fullDescription,
    thumbnail,
    previewImages,
    digitalFile: digitalFileDoc,
    regularPrice: body.regularPrice,
    discountPrice,
    effectivePrice: effectivePrice({ regularPrice: body.regularPrice, discountPrice }),
    tags: body.tags || [],
    fileType: body.fileType,
    fileSize: resolvedFileSize,
    sellerId: req.auth.userId,
    sellerName: seller.name,
    sellerEmail: seller.email,
    sellerImage: seller.image || null,
    rating: 0,
    reviewCount: 0,
    totalSales: 0,
    status: isAdminCreator ? PRODUCT_STATUS.APPROVED : PRODUCT_STATUS.PENDING,
    rejectionReason: null,
    rejectedAt: null,
    approvedAt: isAdminCreator ? now : null,
    archivedAt: null,
    updates: [],
    latestUpdateAt: null,
    createdAt: now,
    updatedAt: now,
  };

  let insertedId;
  try {
    const result = await col(COLLECTIONS.PRODUCT).insertOne(doc);
    insertedId = result.insertedId;
  } catch (err) {
    if (digitalFileDoc?.storageKey) {
      await deletePrivateFile(digitalFileDoc.storageKey, digitalFileDoc.storageDriver);
    }
    throw err;
  }

  if (!isAdminCreator) {
    await notifyAdmins({
      type: NOTIFICATION_TYPES.PRODUCT_SUBMITTED,
      title: 'New product submitted',
      message: `${seller.name} submitted "${doc.name}" for review.`,
      link: '/dashboard/admin/products',
      meta: { productId: String(insertedId), sellerId: req.auth.userId },
    });
  }
  await logActivity({
    actor: req.auth,
    action: isAdminCreator ? 'product.approved' : 'product.submitted',
    targetType: 'product',
    targetId: insertedId,
    title: isAdminCreator ? 'Product created & approved' : 'Product submitted for review',
    message: isAdminCreator
      ? `${seller.name} created and published "${doc.name}".`
      : `${seller.name} submitted "${doc.name}".`,
  });

  return ok(res, sellerProductView({ ...doc, _id: insertedId }), {
    status: 201,
    message: isAdminCreator
      ? 'Product created and approved.'
      : 'Product submitted for admin approval.',
  });
});

export const listSellerProductsHandler = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await listSellerProducts(req.auth.userId, req.valid.query);
  return ok(res, items.map(sellerProductView), {
    message: 'Seller products fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const getSellerProduct = asyncHandler(async (req, res) => {
  const product = await findSellerProduct(req.valid.params.id, req.auth.userId);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  return ok(res, sellerProductView(product), { message: 'Product fetched' });
});

export const updateSellerProduct = asyncHandler(async (req, res) => {
  const product = await findSellerProduct(req.valid.params.id, req.auth.userId);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');

  const body = req.valid.body;
  const files = req.files || {};
  const updates = {};
  let changed = false;

  for (const field of ['name', 'category', 'shortDescription', 'fullDescription', 'fileType']) {
    if (body[field] !== undefined) {
      updates[field] = body[field];
      changed = true;
    }
  }
  if (body.tags !== undefined) {
    updates.tags = body.tags;
    changed = true;
  }
  if (body.regularPrice !== undefined) {
    updates.regularPrice = body.regularPrice;
    changed = true;
  }
  if (body.discountPrice !== undefined) {
    updates.discountPrice = body.discountPrice;
    changed = true;
  }
  if (body.thumbnail !== undefined && body.thumbnail) {
    updates.thumbnail = body.thumbnail;
    changed = true;
  }

  let previewImages = body.previewImages !== undefined ? [...body.previewImages] : [...(product.previewImages || [])];
  if (body.previewImages !== undefined) changed = true;
  const uploadedPreviews = await uploadPreviewImages(files.previewFiles || []);
  if (uploadedPreviews.length > 0) {
    // Drop local uploads of this API from the base list only if the client is replacing the list
    previewImages = [...previewImages, ...uploadedPreviews];
    changed = true;
  }
  if (previewImages.length > 8) {
    throw ApiError.unprocessable('A maximum of 8 preview images is allowed.', 'TOO_MANY_PREVIEW_IMAGES');
  }
  updates.previewImages = previewImages;

  if (files.thumbnailFile?.[0]) {
    updates.thumbnail = await uploadImage(
      files.thumbnailFile[0].buffer,
      files.thumbnailFile[0].mimetype,
      files.thumbnailFile[0].originalname,
    );
    changed = true;
  }

  const finalRegular = updates.regularPrice !== undefined ? updates.regularPrice : product.regularPrice;
  const finalDiscount = 'discountPrice' in updates ? updates.discountPrice : (product.discountPrice ?? null);
  assertValidDiscount(finalRegular, finalDiscount);
  updates.effectivePrice = effectivePrice({ regularPrice: finalRegular, discountPrice: finalDiscount });

  let oldStorageKey = null;
  let oldStorageDriver = null;
  if (body.uploadedFileId) {
    oldStorageKey = product.digitalFile?.storageKey || null;
    oldStorageDriver = product.digitalFile?.storageDriver || null;
    const ref = resolveUploadedFileRef(body.uploadedFileId, req.auth.userId);
    updates.digitalFile = ref;
    updates.fileSize = formatBytes(ref.size || 0);
    changed = true;
  } else if (files.digitalFile?.[0]) {
    const file = files.digitalFile[0];
    const ext = path.extname(file.originalname || '').slice(1).toLowerCase() || 'bin';
    try {
      const newKey = await savePrivateFile(file.buffer, ext, { mimeType: file.mimetype });
      oldStorageKey = product.digitalFile?.storageKey || null;
      oldStorageDriver = product.digitalFile?.storageDriver || null;
      updates.digitalFile = {
        fileId: null,
        storageKey: newKey,
        storageDriver: storageDriverForWrite(),
        fileName: path.basename(file.originalname || `product.${ext}`).slice(0, 200),
        mimeType: file.mimetype || 'application/octet-stream',
        size: file.buffer.length,
      };
      updates.fileSize = formatBytes(file.buffer.length);
      changed = true;
    } catch (err) {
      if (err?.isApiError) throw err;
      throw ApiError.serviceUnavailable('Could not store the digital file. Please try again.', 'STORAGE_ERROR');
    }
  } else if (body.digitalFileUrl) {
    oldStorageKey = product.digitalFile?.storageKey || null;
    oldStorageDriver = product.digitalFile?.storageDriver || null;
    updates.digitalFile = {
      fileId: null,
      storageKey: null,
      storageDriver: null,
      externalUrl: body.digitalFileUrl,
      fileName: body.digitalFileName || product.digitalFile?.fileName || `${slugify(body.name || product.name)}.${body.fileType || product.fileType || 'zip'}`,
      mimeType: 'application/octet-stream',
      size: null,
    };
    updates.fileSize = body.fileSize || product.fileSize || 'Cloud Link';
    changed = true;
  } else if (body.fileSize) {
    updates.fileSize = body.fileSize;
    changed = true;
  }

  if (!changed) throw ApiError.badRequest('No changes were provided.', 'NO_CHANGES');

  let resubmitted = false;
  if (product.status !== PRODUCT_STATUS.PENDING) {
    updates.status = PRODUCT_STATUS.PENDING;
    updates.rejectionReason = null;
    updates.rejectedAt = null;
    updates.approvedAt = null;
    updates.archivedAt = null;
    resubmitted = true;
  }
  updates.updatedAt = new Date();

  const result = await col(COLLECTIONS.PRODUCT).updateOne({ _id: product._id }, { $set: updates });
  if (result.matchedCount === 0) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  if (oldStorageKey && oldStorageKey !== updates.digitalFile?.storageKey) {
    await deletePrivateFile(oldStorageKey, oldStorageDriver);
  }

  const fresh = await findProductById(req.valid.params.id);
  if (resubmitted) {
    await notifyAdmins({
      type: NOTIFICATION_TYPES.PRODUCT_SUBMITTED,
      title: 'Product updated — review required',
      message: `${req.auth.name} updated "${fresh.name}". It is pending approval again.`,
      link: '/dashboard/admin/products',
      meta: { productId: String(fresh._id), sellerId: req.auth.userId },
    });
  }
  await logActivity({
    actor: req.auth,
    action: 'product.updated',
    targetType: 'product',
    targetId: fresh._id,
    title: 'Product updated',
    message: `${req.auth.name} updated "${fresh.name}"${resubmitted ? ' (sent back for approval)' : ''}.`,
    meta: { resubmitted },
  });
  return ok(res, sellerProductView(fresh), { message: 'Product updated successfully.' });
});

/**
 * Seller posts an update/changelog entry on an approved product. Every buyer with a
 * verified paid order for the product is notified (and only real paid buyers).
 */
export const postProductUpdate = asyncHandler(async (req, res) => {
  const product = await findSellerProduct(req.valid.params.id, req.auth.userId);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  if (product.status !== PRODUCT_STATUS.APPROVED) {
    throw ApiError.conflict(
      'Updates can only be posted on approved, published products.',
      'PRODUCT_NOT_PUBLISHED',
    );
  }
  const { title, message, version } = req.valid.body;
  const now = new Date();
  const update = {
    id: new ObjectId().toHexString(),
    title,
    message,
    version: version || null,
    createdAt: now,
  };
  await col(COLLECTIONS.PRODUCT).updateOne(
    { _id: product._id },
    {
      $push: { updates: { $each: [update], $position: 0, $slice: 50 } },
      $set: { latestUpdateAt: now, updatedAt: now },
    },
  );

  const idHex = String(product._id);
  const paidOrders = await col(COLLECTIONS.ORDER)
    .find(
      {
        status: ORDER_STATUS.PAID,
        'payment.status': PAYMENT_STATUS.PAID,
        'items.productId': idHex,
      },
      { projection: { buyerId: 1 } },
    )
    .toArray();
  const buyerIds = [...new Set(paidOrders.map((o) => o.buyerId).filter(Boolean))];
  const shortMessage = message.length > 180 ? `${message.slice(0, 177)}...` : message;
  for (const buyerId of buyerIds) {
    await notifyUserById(buyerId, {
      audience: 'buyer',
      type: NOTIFICATION_TYPES.PRODUCT_UPDATE,
      title: `Update on "${product.name}"`,
      message: `${title}${version ? ` (v${version})` : ''} — ${shortMessage}`,
      link: `/products/${product.slug}`,
      meta: { productId: idHex, slug: product.slug, updateId: update.id, version: version || null },
    });
  }

  await logActivity({
    actor: req.auth,
    action: 'product.update_posted',
    targetType: 'product',
    targetId: product._id,
    title: 'Product update posted',
    message: `${req.auth.name} posted an update on "${product.name}" (${buyerIds.length} buyer(s) notified).`,
    meta: { productId: idHex, updateId: update.id, notifiedBuyers: buyerIds.length },
  });

  return ok(
    res,
    {
      update: { ...update, createdAt: update.createdAt.toISOString() },
      notifiedBuyers: buyerIds.length,
    },
    { status: 201, message: `Update published. ${buyerIds.length} buyer(s) notified.` },
  );
});

export const deleteSellerProduct = asyncHandler(async (req, res) => {
  const product = await findSellerProduct(req.valid.params.id, req.auth.userId);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  const idHex = String(product._id);

  const paidSales = await col(COLLECTIONS.ORDER).countDocuments({
    'payment.status': 'paid',
    'items.productId': idHex,
  });

  if (paidSales > 0) {
    if (product.status === PRODUCT_STATUS.ARCHIVED) {
      return ok(res, { archived: true, id: idHex }, { message: 'Product is already archived.' });
    }
    const now = new Date();
    await col(COLLECTIONS.PRODUCT).updateOne(
      { _id: product._id },
      { $set: { status: PRODUCT_STATUS.ARCHIVED, archivedAt: now, updatedAt: now } },
    );
    await logActivity({
      actor: req.auth,
      action: 'product.archived',
      targetType: 'product',
      targetId: idHex,
      title: 'Product archived by seller',
      message: `${req.auth.name} archived "${product.name}" (it has sales, so it was archived instead of deleted).`,
    });
    return ok(res, { archived: true, id: idHex }, {
      message: 'This product has sales, so it was archived instead of deleted.',
    });
  }

  await cascadeDeleteProduct(product);
  await logActivity({
    actor: req.auth,
    action: 'product.deleted',
    targetType: 'product',
    targetId: idHex,
    title: 'Product deleted by seller',
    message: `${req.auth.name} deleted "${product.name}".`,
  });
  return ok(res, { deleted: true, id: idHex }, { message: 'Product deleted successfully.' });
});

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export const adminListProducts = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await listAdminProducts(req.valid.query);
  return ok(res, items.map(adminProductView), {
    message: 'All products fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const adminGetProduct = asyncHandler(async (req, res) => {
  const product = await findProductById(req.valid.params.id);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  return ok(res, adminProductView(product), { message: 'Product fetched' });
});

async function loadProductForAdmin(id) {
  const product = await findProductById(id);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  return product;
}

export const approveProduct = asyncHandler(async (req, res) => {
  const product = await loadProductForAdmin(req.valid.params.id);
  if (product.status === PRODUCT_STATUS.ARCHIVED) {
    throw ApiError.conflict('Archived products cannot be approved.', 'INVALID_PRODUCT_STATE');
  }
  const now = new Date();
  // Pressing Approve on an already-approved product toggles it back to pending.
  if (product.status === PRODUCT_STATUS.APPROVED) {
    await col(COLLECTIONS.PRODUCT).updateOne(
      { _id: product._id },
      {
        $set: {
          status: PRODUCT_STATUS.PENDING,
          approvedAt: null,
          updatedAt: now,
        },
      },
    );
    await logActivity({
      actor: req.auth,
      action: 'product.set_pending',
      targetType: 'product',
      targetId: product._id,
      title: 'Product moved to pending',
      message: `${req.auth.name} moved "${product.name}" back to pending review.`,
      meta: { sellerId: product.sellerId },
    });
    const fresh = await findProductById(req.valid.params.id);
    return ok(res, adminProductView(fresh), { message: 'Product moved back to pending.' });
  }
  await col(COLLECTIONS.PRODUCT).updateOne(
    { _id: product._id },
    {
      $set: {
        status: PRODUCT_STATUS.APPROVED,
        approvedAt: now,
        rejectionReason: null,
        rejectedAt: null,
        updatedAt: now,
      },
    },
  );
  await notifyUserById(product.sellerId, {
    audience: 'seller',
    type: NOTIFICATION_TYPES.PRODUCT_APPROVED,
    title: 'Product approved',
    message: `"${product.name}" has been approved and is now live on Digimart.`,
    link: '/dashboard/seller/products',
    meta: { productId: String(product._id) },
  });
  // Notify followers of this creator about the newly published product.
  const followers = await col(COLLECTIONS.USER)
    .find({ 'following.creatorId': product.sellerId, blocked: { $ne: true } }, { projection: { id: 1 } })
    .limit(500)
    .toArray();
  for (const follower of followers) {
    await notifyUserById(follower.id, {
      audience: 'buyer',
      type: NOTIFICATION_TYPES.CREATOR_NEW_PRODUCT,
      title: 'New product from a creator you follow',
      message: `${product.sellerName || 'A creator you follow'} published "${product.name}".`,
      link: `/products/${product.slug}`,
      meta: { productId: String(product._id), sellerId: product.sellerId, slug: product.slug },
    });
  }
  await logActivity({
    actor: req.auth,
    action: 'product.approved',
    targetType: 'product',
    targetId: product._id,
    title: 'Product approved',
    message: `${req.auth.name} approved "${product.name}".`,
    meta: { sellerId: product.sellerId },
  });
  const fresh = await findProductById(req.valid.params.id);
  return ok(res, adminProductView(fresh), { message: 'Product approved successfully.' });
});

export const rejectProduct = asyncHandler(async (req, res) => {
  const product = await loadProductForAdmin(req.valid.params.id);
  if (product.status !== PRODUCT_STATUS.PENDING) {
    throw ApiError.conflict('Only pending products can be rejected.', 'INVALID_PRODUCT_STATE');
  }
  const { reason } = req.valid.body;
  const now = new Date();
  await col(COLLECTIONS.PRODUCT).updateOne(
    { _id: product._id },
    {
      $set: {
        status: PRODUCT_STATUS.REJECTED,
        rejectionReason: reason,
        rejectedAt: now,
        approvedAt: null,
        updatedAt: now,
      },
    },
  );
  await notifyUserById(product.sellerId, {
    audience: 'seller',
    type: NOTIFICATION_TYPES.PRODUCT_REJECTED,
    title: 'Product rejected',
    message: `"${product.name}" was rejected. Reason: ${reason}`,
    link: '/dashboard/seller/products',
    meta: { productId: String(product._id), reason },
  });
  await logActivity({
    actor: req.auth,
    action: 'product.rejected',
    targetType: 'product',
    targetId: product._id,
    title: 'Product rejected',
    message: `${req.auth.name} rejected "${product.name}". Reason: ${reason}`,
    meta: { sellerId: product.sellerId, reason },
  });
  const fresh = await findProductById(req.valid.params.id);
  return ok(res, adminProductView(fresh), { message: 'Product rejected.' });
});

export const archiveProduct = asyncHandler(async (req, res) => {
  const product = await loadProductForAdmin(req.valid.params.id);
  if (product.status === PRODUCT_STATUS.ARCHIVED) {
    throw ApiError.conflict('This product is already archived.', 'ALREADY_ARCHIVED');
  }
  const now = new Date();
  await col(COLLECTIONS.PRODUCT).updateOne(
    { _id: product._id },
    { $set: { status: PRODUCT_STATUS.ARCHIVED, archivedAt: now, updatedAt: now } },
  );
  await notifyUserById(product.sellerId, {
    audience: 'seller',
    type: NOTIFICATION_TYPES.PRODUCT_ARCHIVED,
    title: 'Product archived',
    message: `"${product.name}" has been archived by an administrator and is no longer listed publicly.`,
    link: '/dashboard/seller/products',
    meta: { productId: String(product._id) },
  });
  await logActivity({
    actor: req.auth,
    action: 'product.archived',
    targetType: 'product',
    targetId: product._id,
    title: 'Product archived by admin',
    message: `${req.auth.name} archived "${product.name}".`,
    meta: { sellerId: product.sellerId },
  });
  const fresh = await findProductById(req.valid.params.id);
  return ok(res, adminProductView(fresh), { message: 'Product archived.' });
});

export const adminDeleteProduct = asyncHandler(async (req, res) => {
  const product = await loadProductForAdmin(req.valid.params.id);
  await cascadeDeleteProduct(product);
  await logActivity({
    actor: req.auth,
    action: 'product.deleted',
    targetType: 'product',
    targetId: product._id,
    title: 'Product deleted by admin',
    message: `${req.auth.name} deleted "${product.name}".`,
    meta: { sellerId: product.sellerId },
  });
  return ok(res, { deleted: true, id: String(product._id) }, { message: 'Product deleted.' });
});

// Re-exported for other modules that need a public card serializer
export { productCard };
