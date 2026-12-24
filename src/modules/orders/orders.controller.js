import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import {
  COLLECTIONS,
  NOTIFICATION_TYPES,
  ORDER_STATUS,
  PAYMENT_STATUS,
} from '../../config/constants.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { logActivity, notifyUserById } from '../../utils/notify.js';
import { createSignedDownloadUrl, getLocalFilePath, verifyLocalDownloadToken } from '../../utils/storage.js';
import { paging, searchRegex } from '../../utils/validators.js';
import {
  adminOrderView,
  applyCouponToUnpaidOrder,
  buyerOrderView,
  createPendingOrder,
  dedupeBuyerOrders,
  paymentView,
} from './orders.service.js';
import { releaseCouponUsage } from '../coupons/coupons.service.js';

// ---------------------------------------------------------------------------
// Buyer
// ---------------------------------------------------------------------------

export const createOrder = asyncHandler(async (req, res) => {
  const { items, fromCart, couponCode } = req.valid.body;
  const { order, reused, alreadyPaid, skippedOwnedIds = [], consolidatedCount = 0 } = await createPendingOrder({
    user: req.userDoc,
    auth: req.auth,
    items,
    fromCart: Boolean(fromCart),
    couponCode,
  });
  const message = alreadyPaid
    ? `Order ${order.orderId} is already paid. Your downloads are ready.`
    : reused
      ? `Existing order ${order.orderId} found. Continue payment on the same order.`
      : skippedOwnedIds.length > 0
        ? `Order created for your unpaid items (${skippedOwnedIds.length} already purchased item(s) skipped).`
        : 'Order created. Complete payment to unlock your downloads.';
  return ok(
    res,
    {
      ...buyerOrderView(order),
      reused: Boolean(reused),
      alreadyPaid: Boolean(alreadyPaid),
      skippedOwnedIds,
      consolidatedCount,
    },
    { status: reused ? 200 : 201, message },
  );
});

export const updateOrderCoupon = asyncHandler(async (req, res) => {
  const { orderId } = req.valid.params;
  const { couponCode } = req.valid.body;
  const { order, settledFree } = await applyCouponToUnpaidOrder({
    orderId,
    userId: req.auth.userId,
    couponCode,
  });
  const message = settledFree
    ? `Coupon ${order.couponCode} applied — your order is now free and unlocked!`
    : order.couponCode
      ? `Coupon ${order.couponCode} applied. Saved $${Number(order.couponDiscount || 0).toFixed(2)}.`
      : 'Coupon removed from order.';
  return ok(
    res,
    { ...buyerOrderView(order), settledFree: Boolean(settledFree) },
    { message },
  );
});

export const listMyOrders = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit } = paging(q, 10);
  const orders = col(COLLECTIONS.ORDER);
  // Collapse legacy duplicate buyer/product orders (preferring a paid order, then the newest)
  // before status filtering and pagination so one product never appears as several purchases.
  const all = await orders
    .find({ buyerId: req.auth.userId })
    .sort({ createdAt: -1, _id: -1 })
    .toArray();
  let canonical = dedupeBuyerOrders(all);
  if (q.status) canonical = canonical.filter((o) => o.status === q.status);
  const total = canonical.length;
  const start = (page - 1) * limit;
  const items = canonical.slice(start, start + limit);
  return ok(res, items.map(buyerOrderView), {
    message: 'Orders fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const getOrder = asyncHandler(async (req, res) => {
  const order = await col(COLLECTIONS.ORDER).findOne({ orderId: req.valid.params.orderId });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  const isOwner = order.buyerId === req.auth.userId;
  const isAdmin = req.auth.role === 'admin';
  if (!isOwner && !isAdmin) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  return ok(res, isAdmin ? adminOrderView(order) : buyerOrderView(order), { message: 'Order fetched' });
});

export const cancelOrder = asyncHandler(async (req, res) => {
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId: req.valid.params.orderId, buyerId: req.auth.userId });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  if (order.status !== ORDER_STATUS.PENDING || order.payment?.status !== PAYMENT_STATUS.UNPAID) {
    throw ApiError.conflict('Only unpaid pending orders can be cancelled.', 'ORDER_NOT_CANCELLABLE');
  }
  const now = new Date();
  const cancelReason = 'Order cancelled by buyer before payment.';
  await orders.updateOne(
    { _id: order._id },
    {
      $set: {
        status: ORDER_STATUS.CANCELLED,
        'payment.status': PAYMENT_STATUS.CANCELLED,
        'payment.cancelReason': cancelReason,
        'payment.cancelledAt': now,
        updatedAt: now,
      },
    },
  );
  if (order.couponCode) {
    await releaseCouponUsage({ code: order.couponCode, userId: order.buyerId });
  }
  await notifyUserById(req.auth.userId, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.ORDER_CANCELLED,
    title: 'Order cancelled',
    message: `Order ${order.orderId} (${Number(order.totalAmount).toFixed(2)} ${order.currency || 'USD'}) was cancelled. No charge was made.`,
    link: '/dashboard/buyer/purchases',
    meta: { orderId: order.orderId, amount: order.totalAmount, currency: order.currency || 'USD', status: 'cancelled', reason: cancelReason },
  });
  const sellerIds = [...new Set(order.items.map((i) => i.sellerId))];
  for (const sellerId of sellerIds) {
    await notifyUserById(sellerId, {
      audience: 'seller',
      type: NOTIFICATION_TYPES.ORDER_CANCELLED,
      title: 'Order cancelled',
      message: `Buyer cancelled order ${order.orderId} before payment.`,
      link: '/dashboard/seller/sales',
      meta: { orderId: order.orderId },
    });
  }
  await logActivity({
    actor: req.auth,
    action: 'order.cancelled',
    targetType: 'order',
    targetId: order.orderId,
    title: 'Order cancelled',
    message: `${req.auth.name} cancelled unpaid order ${order.orderId}.`,
    meta: { orderId: order.orderId },
  });
  const updated = await orders.findOne({ _id: order._id });
  return ok(res, buyerOrderView(updated), { message: 'Order cancelled.' });
});

export const myDownloads = asyncHandler(async (req, res) => {
  const orders = await col(COLLECTIONS.ORDER)
    .find({ buyerId: req.auth.userId, status: ORDER_STATUS.PAID, 'payment.status': PAYMENT_STATUS.PAID })
    .sort({ 'payment.paidAt': -1 })
    .toArray();

  const sellerIds = [
    ...new Set(
      orders.flatMap((order) => (order.items || []).map((item) => item.sellerId).filter(Boolean)),
    ),
  ];
  const verifiedSellerIds = new Set(
    sellerIds.length === 0
      ? []
      : (
          await col(COLLECTIONS.USER)
            .find(
              { id: { $in: sellerIds }, sellerVerified: true },
              { projection: { _id: 0, id: 1 } },
            )
            .toArray()
        ).map((seller) => seller.id),
  );

  const items = [];
  for (const order of orders) {
    for (const item of order.items || []) {
      const dl = (order.downloads || []).find((d) => d.productId === item.productId);
      items.push({
        orderId: order.orderId,
        productId: item.productId,
        name: item.name,
        slug: item.slug || null,
        thumbnail: item.thumbnail || null,
        sellerName: item.sellerName || null,
        sellerVerified: verifiedSellerIds.has(item.sellerId),
        fileName: item.digitalFile?.fileName || null,
        fileType: item.fileType || null,
        fileSize: item.fileSize || null,
        downloadCount: dl?.count || 0,
        lastDownloadedAt: dl?.lastDownloadedAt || null,
        purchasedAt: order.payment?.paidAt || order.createdAt,
      });
    }
  }
  items.sort(
    (a, b) =>
      new Date(b.lastDownloadedAt || 0).getTime() - new Date(a.lastDownloadedAt || 0).getTime() ||
      new Date(b.purchasedAt).getTime() - new Date(a.purchasedAt).getTime(),
  );
  return ok(res, {
    items,
    summary: {
      downloadableCount: items.length,
      downloadedCount: items.filter((i) => i.downloadCount > 0).length,
    },
  });
});

export const downloadOrderItem = asyncHandler(async (req, res) => {
  const { orderId, productId } = req.valid.params;
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId });
  if (!order || order.buyerId !== req.auth.userId) {
    throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  }
  if (order.status !== ORDER_STATUS.PAID || order.payment?.status !== PAYMENT_STATUS.PAID) {
    throw ApiError.forbidden('Only successfully paid orders can be downloaded.', 'PAYMENT_REQUIRED');
  }
  const item = (order.items || []).find((i) => i.productId === productId);
  if (!item) throw ApiError.notFound('Product is not part of this order.', 'ORDER_ITEM_NOT_FOUND');
  const storageKey = item.digitalFile?.storageKey;
  const externalUrl = item.digitalFile?.externalUrl;
  if (!storageKey && !externalUrl) throw ApiError.conflict('The downloadable file is unavailable for this item.', 'FILE_UNAVAILABLE');

  const fileName = item.digitalFile?.fileName || item.name || 'download';
  const link = storageKey
    ? await createSignedDownloadUrl({
        key: storageKey,
        fileName,
        orderId,
        productId,
        buyerId: req.auth.userId,
        driver: item.digitalFile?.storageDriver || undefined,
        expiresIn: env.DOWNLOAD_URL_TTL_SECONDS,
      })
    : {
        url: externalUrl,
        expiresIn: env.DOWNLOAD_URL_TTL_SECONDS,
        expiresAt: new Date(Date.now() + env.DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString(),
      };

  const now = new Date();
  const downloads = Array.isArray(order.downloads) ? [...order.downloads] : [];
  const idx = downloads.findIndex((d) => d.productId === productId);
  if (idx >= 0) {
    const entry = { ...downloads[idx] };
    entry.count = (entry.count || 0) + 1;
    entry.lastDownloadedAt = now;
    entry.history = [...(entry.history || []), { at: now }].slice(-20);
    downloads[idx] = entry;
  } else {
    downloads.push({ productId, count: 1, lastDownloadedAt: now, history: [{ at: now }] });
  }
  await orders.updateOne({ _id: order._id }, { $set: { downloads, updatedAt: now } });

  await notifyUserById(req.auth.userId, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.DOWNLOAD_ACCESSED,
    title: 'Download link generated',
    message: `Your secure download link for "${item.name}" is ready. It expires in ${Math.round(link.expiresIn / 60)} minutes.`,
    link: '/dashboard/buyer/purchases',
    meta: { orderId, productId },
  });
  await logActivity({
    actor: req.auth,
    action: 'download.accessed',
    targetType: 'order',
    targetId: orderId,
    title: 'Product downloaded',
    message: `${req.auth.name} generated a download link for "${item.name}" (order ${orderId}).`,
    meta: { orderId, productId },
  });

  return ok(res, { ...link, productId, orderId }, { message: 'Download link generated.' });
});

// ---------------------------------------------------------------------------
// Signed local download route (public, short-lived signed token)
// ---------------------------------------------------------------------------

export const serveLocalDownload = asyncHandler(async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  const payload = verifyLocalDownloadToken(token);
  if (!payload) {
    throw ApiError.forbidden('This download link is invalid or has expired.', 'INVALID_DOWNLOAD_TOKEN');
  }
  const filePath = getLocalFilePath(payload.k);
  if (!filePath) throw ApiError.notFound('The requested file is no longer available.', 'FILE_NOT_FOUND');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.download(filePath, payload.f || 'download');
});

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export const adminListOrders = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 10);
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.paymentStatus) filter['payment.status'] = q.paymentStatus;
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ orderId: rx }, { buyerEmail: rx }, { buyerName: rx }];
  }
  const orders = col(COLLECTIONS.ORDER);
  const [items, total] = await Promise.all([
    orders.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
    orders.countDocuments(filter),
  ]);
  return ok(res, items.map(adminOrderView), {
    message: 'Orders fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const adminGetOrder = asyncHandler(async (req, res) => {
  const order = await col(COLLECTIONS.ORDER).findOne({ orderId: req.valid.params.orderId });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  return ok(res, adminOrderView(order), { message: 'Order fetched' });
});

export const adminListPayments = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 10);
  const filter = {};
  if (q.status) filter['payment.status'] = q.status;
  if (q.gateway) filter['payment.gateway'] = q.gateway;
  if (q.transactionId) filter['payment.transactionId'] = searchRegex(q.transactionId);
  if (q.orderId) filter.orderId = searchRegex(q.orderId);
  const orders = col(COLLECTIONS.ORDER);
  const [items, total] = await Promise.all([
    orders
      .find(filter)
      .sort({ 'payment.paidAt': -1, 'payment.validatedAt': -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .toArray(),
    orders.countDocuments(filter),
  ]);
  return ok(res, items.map(paymentView), {
    message: 'Payments fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const adminGetPayment = asyncHandler(async (req, res) => {
  const order = await col(COLLECTIONS.ORDER).findOne({ orderId: req.valid.params.orderId });
  if (!order) throw ApiError.notFound('Payment record not found.', 'PAYMENT_NOT_FOUND');
  return ok(res, paymentView(order), { message: 'Payment record fetched' });
});

/** Unique order ids helper exported for other modules. */
export function newObjectIdHex() {
  return new ObjectId().toHexString();
}
