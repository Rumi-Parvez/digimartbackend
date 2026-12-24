import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import {
  COLLECTIONS,
  NOTIFICATION_TYPES,
  ORDER_STATUS,
  PAYMENT_GATEWAY,
  PAYMENT_STATUS,
  PRODUCT_STATUS,
} from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { effectivePrice, round2 } from '../../utils/money.js';
import { generateOrderId } from '../../utils/slug.js';
import { logActivity, notifyUserById } from '../../utils/notify.js';
import {
  normalizeCouponCode,
  releaseCouponUsage,
  reserveCouponUsage,
  validateCouponForSubtotal,
} from '../coupons/coupons.service.js';

const CURRENCY = 'USD';
const REUSABLE_ORDER_STATUSES = new Set([
  ORDER_STATUS.PENDING,
  ORDER_STATUS.FAILED,
  ORDER_STATUS.CANCELLED,
]);

function isPaidOrder(order) {
  return order?.status === ORDER_STATUS.PAID && order?.payment?.status === PAYMENT_STATUS.PAID;
}

function isReusableUnpaidOrder(order) {
  return (
    REUSABLE_ORDER_STATUSES.has(order?.status) &&
    order?.payment?.status !== PAYMENT_STATUS.PAID
  );
}

function orderProductIds(order) {
  return [...new Set((order?.items || []).map((item) => item.productId).filter(Boolean))];
}

function sameProductSet(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

function isEarlierOrder(a, b) {
  const at = new Date(a?.createdAt || 0).getTime();
  const bt = new Date(b?.createdAt || 0).getTime();
  if (at !== bt) return at < bt;
  return String(a?._id || '') < String(b?._id || '');
}

async function clearCartProducts(userId, productIds, now = new Date()) {
  await col(COLLECTIONS.USER).updateOne(
    { id: userId },
    { $pull: { cart: { productId: { $in: productIds } } }, $set: { updatedAt: now } },
  );
}

/**
 * Resolve whether this buyer already has an order for the requested product selection:
 * - a paid order covering the product(s) is returned as-is (never create a second order/payment);
 * - an unpaid order (pending/failed/cancelled) covering the product(s) is reused so the buyer
 *   can pay later on the same order id;
 * - a single-product request reuses any unpaid order containing that product; a multi-product
 *   request only reuses an unpaid order with the exact same product set;
 * - partial overlaps that cannot map to one existing order are rejected with a clear conflict.
 *
 * When `afterOrder` is supplied (the just-inserted order being reconciled after a concurrent
 * request), only paid orders and strictly earlier unpaid orders can win, so simultaneous
 * inserts converge on one deterministic order (the earliest by createdAt/_id).
 */
async function findReusableOrder({ buyerId, productIds, afterOrder = null }) {
  const orders = col(COLLECTIONS.ORDER);
  const query = { buyerId, 'items.productId': { $in: productIds } };
  if (afterOrder?._id) query._id = { $ne: afterOrder._id };
  const overlapping = await orders.find(query).sort({ createdAt: 1, _id: 1 }).toArray();
  if (overlapping.length === 0) return null;

  // A paid purchase always wins over creating or reusing an unpaid order.
  const paidOrders = overlapping.filter(isPaidOrder);
  if (paidOrders.length > 0) {
    const requested = new Set(productIds);
    const ownedIds = new Set();
    for (const order of paidOrders) {
      for (const id of orderProductIds(order)) {
        if (requested.has(id)) ownedIds.add(id);
      }
    }
    if (!productIds.every((id) => ownedIds.has(id))) {
      throw ApiError.conflict(
        'One or more selected products are already purchased. Remove them from your cart before checking out.',
        'PRODUCT_ALREADY_OWNED',
      );
    }
    const coveringPaid = paidOrders.find((order) =>
      productIds.every((id) => orderProductIds(order).includes(id)),
    );
    if (coveringPaid) return { order: coveringPaid, reused: true, alreadyPaid: true };
    throw ApiError.conflict(
      'These products are already purchased in existing orders.',
      'PRODUCT_ALREADY_OWNED',
    );
  }

  // Newer unpaid orders never displace the order currently being reconciled.
  const reusable = overlapping.filter(
    (order) => isReusableUnpaidOrder(order) && (!afterOrder || isEarlierOrder(order, afterOrder)),
  );
  if (reusable.length === 0) return null;

  const match =
    productIds.length === 1
      ? reusable.find((order) => orderProductIds(order).includes(productIds[0]))
      : reusable.find((order) => sameProductSet(orderProductIds(order), productIds));
  if (match) return { order: match, reused: true, alreadyPaid: false };

  throw ApiError.conflict(
    `Some items are already in unpaid order ${reusable[0].orderId}. Complete or cancel that order before starting another one.`,
    'ORDER_ALREADY_PENDING',
  );
}

/** Remove a freshly-inserted pending order whose reservation lost a concurrent race. */
async function discardPendingOrder({ order, couponCode, userId }) {
  const removed = await col(COLLECTIONS.ORDER).findOneAndDelete({
    _id: order._id,
    status: ORDER_STATUS.PENDING,
    'payment.status': PAYMENT_STATUS.UNPAID,
  });
  if (!removed) return false;
  if (couponCode) await releaseCouponUsage({ code: couponCode, userId });
  return true;
}

function isReuseConflict(err) {
  return (
    err?.isApiError &&
    err?.status === 409 &&
    (err.code === 'ORDER_ALREADY_PENDING' || err.code === 'PRODUCT_ALREADY_OWNED')
  );
}

/**
 * Collapse duplicate buyer/product orders for display: keep one canonical order per product
 * set (preferring paid orders, then the newest order), so legacy duplicates from repeated
 * checkout clicks never appear as multiple purchase rows.
 */
export function dedupeBuyerOrders(orders = []) {
  // Canonical choice per product: a paid order always wins; among paid duplicates keep the
  // newest, while unpaid duplicates keep the earliest (matching the order reuse resolver,
  // which resumes the earliest pending/failed/cancelled order containing the product).
  const preferred = [...orders].sort((a, b) => {
    const ap = isPaidOrder(a);
    const bp = isPaidOrder(b);
    if (ap !== bp) return ap ? -1 : 1;
    const at = new Date(a?.createdAt || 0).getTime();
    const bt = new Date(b?.createdAt || 0).getTime();
    if (at !== bt) return ap ? bt - at : at - bt;
    const idCompare = String(a?._id || '').localeCompare(String(b?._id || ''));
    return ap ? -idCompare : idCompare;
  });

  const seenProducts = new Set();
  const chosen = [];
  for (const order of preferred) {
    const ids = orderProductIds(order);
    if (ids.length > 0 && ids.every((id) => seenProducts.has(id))) continue;
    chosen.push(order);
    for (const id of ids) seenProducts.add(id);
  }
  return chosen.sort((a, b) => {
    const at = new Date(a?.createdAt || 0).getTime();
    const bt = new Date(b?.createdAt || 0).getTime();
    if (at !== bt) return bt - at;
    return String(b?._id || '').localeCompare(String(a?._id || ''));
  });
}

/** Shape an order item for API responses — the private digital file (storageKey) is always stripped. */
function orderItemView(item) {
  return {
    productId: item.productId,
    name: item.name,
    slug: item.slug || null,
    thumbnail: item.thumbnail || null,
    sellerId: item.sellerId,
    sellerName: item.sellerName || null,
    sellerVerified: Boolean(item.sellerVerified),
    regularPrice: item.regularPrice,
    discountPrice: item.discountPrice ?? null,
    unitPrice: item.unitPrice,
    discountAmount: round2((item.regularPrice || 0) - (item.unitPrice || 0)),
    quantity: item.quantity || 1,
    lineTotal: item.lineTotal ?? item.unitPrice,
    fileType: item.fileType || null,
    fileSize: item.fileSize || null,
    fileName: item.digitalFile?.fileName || null,
  };
}

function downloadsView(order) {
  return (order.downloads || []).map((d) => ({
    productId: d.productId,
    count: d.count || 0,
    lastDownloadedAt: d.lastDownloadedAt || null,
  }));
}

/** Buyer-facing order view. */
export function buyerOrderView(order) {
  return {
    id: String(order._id),
    orderId: order.orderId,
    buyerId: order.buyerId,
    items: (order.items || []).map(orderItemView),
    subtotal: order.subtotal,
    discountTotal: order.discountTotal,
    couponCode: order.couponCode || null,
    couponDiscount: order.couponDiscount || 0,
    totalAmount: order.totalAmount,
    currency: order.currency || CURRENCY,
    status: order.status,
    payment: {
      status: order.payment?.status || PAYMENT_STATUS.UNPAID,
      gateway: order.payment?.gateway || null,
      transactionId: order.payment?.transactionId || null,
      amount: order.payment?.amount ?? order.totalAmount,
      // For gateways that collect in another currency (SSLCommerz -> BDT), expose what was
      // actually charged separately from the USD order total. Never exposes gatewayMeta.
      gatewayAmount: order.payment?.gatewayMeta?.gatewayAmount ?? null,
      gatewayCurrency: order.payment?.gatewayMeta?.gatewayCurrency ?? null,
      paidAt: order.payment?.paidAt || null,
      validatedAt: order.payment?.validatedAt || null,
      failureReason: order.payment?.failureReason || null,
      cancelReason: order.payment?.cancelReason || null,
      cancelledAt: order.payment?.cancelledAt || null,
    },
    downloads: downloadsView(order),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

/** Admin order view — includes buyer + gateway validation details, never storage keys. */
export function adminOrderView(order) {
  return {
    ...buyerOrderView(order),
    buyerName: order.buyerName,
    buyerEmail: order.buyerEmail,
    payment: {
      ...buyerOrderView(order).payment,
      gatewayMeta: order.payment?.gatewayMeta || {},
    },
  };
}

export function paymentView(order) {
  return {
    orderId: order.orderId,
    transactionId: order.payment?.transactionId || null,
    buyer: { id: order.buyerId, name: order.buyerName, email: order.buyerEmail },
    gateway: order.payment?.gateway || null,
    amount: order.payment?.amount ?? order.totalAmount,
    currency: order.currency || CURRENCY,
    status: order.payment?.status || PAYMENT_STATUS.UNPAID,
    paidAt: order.payment?.paidAt || null,
    validatedAt: order.payment?.validatedAt || null,
    failureReason: order.payment?.failureReason || null,
    cancelReason: order.payment?.cancelReason || null,
    orderStatus: order.status,
    validationDetails: order.payment?.gatewayMeta || {},
    createdAt: order.createdAt,
  };
}

export function orderNumberFilter(orderId) {
  return { orderId };
}

async function generateUniqueOrderId() {
  const orders = col(COLLECTIONS.ORDER);
  for (let i = 0; i < 5; i += 1) {
    const candidate = generateOrderId();
    const exists = await orders.findOne({ orderId: candidate }, { projection: { _id: 1 } });
    if (!exists) return candidate;
  }
  throw ApiError.conflict('Could not generate a unique order id. Please retry.', 'ORDER_ID_CONFLICT');
}

/**
 * Apply or remove a coupon code on an existing unpaid order (pending/failed/cancelled).
 * Recomputes all money server-side, reserves/releases coupon redemptions atomically,
 * invalidates any stale hosted-checkout session id so the gateway charges the new total,
 * and settles immediately as a free order when the discounted total reaches $0.00.
 */
export async function applyCouponToUnpaidOrder({ orderId, userId, couponCode }) {
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId, buyerId: userId });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  if (isPaidOrder(order)) {
    throw ApiError.conflict('Cannot modify a coupon on an already paid order.', 'ORDER_ALREADY_PAID');
  }
  if (!isReusableUnpaidOrder(order)) {
    throw ApiError.conflict('Coupons can only be updated on unpaid orders.', 'ORDER_NOT_EDITABLE');
  }

  const orderItems = Array.isArray(order.items) ? order.items : [];
  const productDiscountTotal = round2(
    orderItems.reduce((sum, i) => sum + ((Number(i.regularPrice) || 0) - (Number(i.unitPrice) || 0)), 0),
  );
  const payableBeforeCoupon = round2(
    orderItems.reduce((sum, i) => sum + (Number(i.lineTotal ?? i.unitPrice) || 0), 0),
  );

  const existingCode = normalizeCouponCode(order.couponCode || '');
  const nextCode = couponCode === null || couponCode === undefined ? '' : normalizeCouponCode(couponCode);

  // No-op when the exact same coupon is already applied.
  if (nextCode === existingCode) {
    return { order, settledFree: false };
  }

  let newCouponDoc = null;
  let newCouponDiscount = 0;
  if (nextCode) {
    const applied = await validateCouponForSubtotal({
      code: nextCode,
      userId,
      subtotal: payableBeforeCoupon,
    });
    newCouponDoc = applied.coupon;
    newCouponDiscount = applied.discount;
    // Reserve the new coupon first so we never drop the buyer's existing coupon on failure.
    await reserveCouponUsage({ couponDoc: newCouponDoc, userId });
  }

  const discountTotal = round2(productDiscountTotal + newCouponDiscount);
  const totalAmount = round2(Math.max(0, payableBeforeCoupon - newCouponDiscount));
  const now = new Date();

  const updated = await orders.findOneAndUpdate(
    { _id: order._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
    {
      $set: {
        status: ORDER_STATUS.PENDING,
        couponCode: nextCode || null,
        couponDiscount: newCouponDiscount,
        discountTotal,
        totalAmount,
        'payment.status': PAYMENT_STATUS.UNPAID,
        'payment.amount': totalAmount,
        'payment.checkoutSessionId': null,
        'payment.failureReason': null,
        'payment.cancelReason': null,
        'payment.cancelledAt': null,
        updatedAt: now,
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    // Lost race against a concurrent payment confirmation — release the newly reserved coupon.
    if (newCouponDoc) await releaseCouponUsage({ code: nextCode, userId });
    throw ApiError.conflict('This order was just paid and can no longer be updated.', 'ORDER_ALREADY_PAID');
  }

  // Release the previous coupon reservation only after the order update succeeded.
  if (existingCode) {
    await releaseCouponUsage({ code: existingCode, userId });
  }

  if (totalAmount <= 0) {
    const settled = await settleOrderAsPaid(updated.orderId, {
      gateway: PAYMENT_GATEWAY.FREE,
      transactionId: `FREE-${updated.orderId}`,
      amount: 0,
      paidAt: now,
      gatewayMeta: { type: 'free_claim', verifiedBy: 'coupon', couponCode: nextCode || null },
    });
    return { order: settled.order, settledFree: true };
  }

  return { order: updated, settledFree: false };
}

/**
 * Supersede overlapping unpaid orders (pending/failed/cancelled) when a buyer bundles
 * multiple unpaid products together from the cart into a single combined order.
 * Only orders that are still unpaid are touched; any reserved coupon on them is released.
 */
async function supersedeUnpaidOrders({ ordersToSupersede, userId, reason }) {
  const orders = col(COLLECTIONS.ORDER);
  const now = new Date();
  let count = 0;
  for (const old of ordersToSupersede) {
    const cancelled = await orders.findOneAndUpdate(
      {
        _id: old._id,
        buyerId: userId,
        status: { $in: [ORDER_STATUS.PENDING, ORDER_STATUS.FAILED, ORDER_STATUS.CANCELLED] },
        'payment.status': { $ne: PAYMENT_STATUS.PAID },
      },
      {
        $set: {
          status: ORDER_STATUS.CANCELLED,
          'payment.status': PAYMENT_STATUS.CANCELLED,
          'payment.cancelReason': reason,
          'payment.cancelledAt': now,
          'payment.checkoutSessionId': null,
          updatedAt: now,
        },
      },
      { returnDocument: 'before' },
    );
    if (!cancelled) continue;
    count += 1;
    if (cancelled.couponCode) {
      await releaseCouponUsage({ code: cancelled.couponCode, userId });
    }
  }
  return count;
}

/**
 * Create a pending (unpaid) order. All prices are recomputed from the database —
 * client-provided prices are never accepted.
 */
export async function createPendingOrder({ user, auth, items, fromCart, couponCode }) {
  let productIds;
  if (Array.isArray(items) && items.length > 0) {
    productIds = [...new Set(items.map((i) => i.productId))];
  } else if (fromCart) {
    productIds = [...new Set((user.cart || []).map((c) => c.productId))];
  } else {
    productIds = [];
  }
  if (productIds.length === 0) {
    throw ApiError.badRequest('Your cart is empty. Add a product before checking out.', 'CART_EMPTY');
  }

  // Filter out products the buyer already owns in a paid order so all remaining unpaid
  // selected products can go to the payment page together seamlessly.
  const paidOverlaps = await col(COLLECTIONS.ORDER)
    .find({
      buyerId: user.id,
      status: ORDER_STATUS.PAID,
      'payment.status': PAYMENT_STATUS.PAID,
      'items.productId': { $in: productIds },
    })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();

  const ownedIdSet = new Set();
  for (const paidOrder of paidOverlaps) {
    for (const id of orderProductIds(paidOrder)) {
      if (productIds.includes(id)) ownedIdSet.add(id);
    }
  }

  const skippedOwnedIds = [...ownedIdSet];
  if (skippedOwnedIds.length > 0) {
    await clearCartProducts(user.id, skippedOwnedIds);
    productIds = productIds.filter((id) => !ownedIdSet.has(id));
    // If every selected item is already paid, return the covering paid order as a receipt.
    if (productIds.length === 0) {
      const coveringPaid = paidOverlaps.find((order) =>
        skippedOwnedIds.every((id) => orderProductIds(order).includes(id)),
      );
      if (coveringPaid) {
        return { order: coveringPaid, reused: true, alreadyPaid: true, skippedOwnedIds };
      }
      throw ApiError.conflict(
        'All selected products are already purchased in your existing orders.',
        'PRODUCT_ALREADY_OWNED',
      );
    }
  }

  // Idempotent reuse / consolidation for unpaid orders overlapping the selected products:
  // - Single-product request reuses an unpaid order containing that product (updating coupon if supplied).
  // - Multi-product request reuses an exact-set unpaid order (updating coupon if supplied),
  //   OR cancels/supersedes overlapping unpaid orders so all selected unpaid products can be
  //   paid together in ONE combined order with the coupon applied.
  const overlappingUnpaid = await col(COLLECTIONS.ORDER)
    .find({
      buyerId: user.id,
      status: { $in: [ORDER_STATUS.PENDING, ORDER_STATUS.FAILED, ORDER_STATUS.CANCELLED] },
      'payment.status': { $ne: PAYMENT_STATUS.PAID },
      'items.productId': { $in: productIds },
    })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();

  const exactUnpaidMatch =
    productIds.length === 1
      ? overlappingUnpaid.find(
          (order) =>
            orderProductIds(order).length === 1 && orderProductIds(order)[0] === productIds[0],
        )
      : overlappingUnpaid.find((order) => sameProductSet(orderProductIds(order), productIds));

  if (exactUnpaidMatch) {
    await clearCartProducts(user.id, productIds);
    let reusedOrder = exactUnpaidMatch;
    let reusedPaid = false;

    if (couponCode) {
      const couponApplied = await applyCouponToUnpaidOrder({
        orderId: reusedOrder.orderId,
        userId: user.id,
        couponCode,
      });
      reusedOrder = couponApplied.order;
      reusedPaid = Boolean(couponApplied.settledFree);
    } else if (
      reusedOrder.status === ORDER_STATUS.PENDING &&
      round2(reusedOrder.totalAmount) <= 0
    ) {
      const settled = await settleOrderAsPaid(reusedOrder.orderId, {
        gateway: PAYMENT_GATEWAY.FREE,
        transactionId: `FREE-${reusedOrder.orderId}`,
        amount: 0,
        gatewayMeta: { type: 'free_claim', verifiedBy: 'reuse' },
      });
      reusedOrder = settled.order;
      reusedPaid = true;
    }

    return {
      order: reusedOrder,
      reused: true,
      alreadyPaid: reusedPaid,
      skippedOwnedIds,
      consolidatedCount: 0,
    };
  }

  let consolidatedCount = 0;
  if (overlappingUnpaid.length > 0) {
    // Supersede old unpaid partial/separate orders so the buyer can pay all selected unpaid
    // products together in one clean order without hitting ORDER_ALREADY_PENDING.
    consolidatedCount = await supersedeUnpaidOrders({
      ordersToSupersede: overlappingUnpaid,
      userId: user.id,
      reason: 'Superseded by a new combined checkout order.',
    });
  }

  const productCol = col(COLLECTIONS.PRODUCT);
  const products = await productCol
    .find({ _id: { $in: productIds.map((id) => new ObjectId(id)) } })
    .toArray();
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const orderSellerIds = [...new Set(products.map((p) => p.sellerId).filter(Boolean))];
  const orderSellers = orderSellerIds.length
    ? await col(COLLECTIONS.USER)
        .find({ id: { $in: orderSellerIds } }, { projection: { _id: 0, id: 1, sellerVerified: 1 } })
        .toArray()
    : [];
  const verifiedSellerIds = new Set(orderSellers.filter((s) => s.sellerVerified === true).map((s) => s.id));

  const orderItems = [];
  for (const productId of productIds) {
    const product = productMap.get(productId);
    if (!product) {
      throw ApiError.notFound(`A product in your order is no longer available (${productId}).`, 'PRODUCT_NOT_AVAILABLE');
    }
    if (product.status !== PRODUCT_STATUS.APPROVED) {
      throw ApiError.conflict(`"${product.name}" is not available for purchase right now.`, 'PRODUCT_NOT_AVAILABLE');
    }
    if (product.sellerId === user.id) {
      throw ApiError.forbidden('You cannot purchase your own product.', 'OWN_PRODUCT');
    }
    if (!product.digitalFile?.storageKey && !product.digitalFile?.externalUrl) {
      throw ApiError.conflict(`"${product.name}" has no downloadable file configured.`, 'FILE_UNAVAILABLE');
    }
    const regularPrice = round2(product.regularPrice);
    const unitPrice = product.effectivePrice ?? effectivePrice(product);
    orderItems.push({
      productId,
      name: product.name,
      slug: product.slug,
      thumbnail: product.thumbnail,
      sellerId: product.sellerId,
      sellerName: product.sellerName,
      sellerVerified: verifiedSellerIds.has(product.sellerId),
      regularPrice,
      discountPrice: product.discountPrice ?? null,
      unitPrice,
      quantity: 1,
      lineTotal: unitPrice,
      fileType: product.fileType,
      fileSize: product.fileSize,
      digitalFile: {
        fileId: product.digitalFile.fileId || null,
        storageKey: product.digitalFile.storageKey || null,
        storageDriver: product.digitalFile.storageDriver || null,
        externalUrl: product.digitalFile.externalUrl || null,
        fileName: product.digitalFile.fileName || null,
        mimeType: product.digitalFile.mimeType || null,
        size: product.digitalFile.size ?? null,
      },
    });
  }

  const subtotal = round2(orderItems.reduce((sum, i) => sum + i.regularPrice, 0));
  const productDiscountTotal = round2(orderItems.reduce((sum, i) => sum + (i.regularPrice - i.unitPrice), 0));
  const payableBeforeCoupon = round2(orderItems.reduce((sum, i) => sum + i.lineTotal, 0));

  // Coupons are validated and redeemed server-side against the DB-stored rules.
  let couponDoc = null;
  let normalizedCoupon = null;
  let couponDiscount = 0;
  if (couponCode) {
    const applied = await validateCouponForSubtotal({
      code: couponCode,
      userId: user.id,
      subtotal: payableBeforeCoupon,
    });
    couponDoc = applied.coupon;
    normalizedCoupon = applied.code;
    couponDiscount = applied.discount;
  }
  const discountTotal = round2(productDiscountTotal + couponDiscount);
  const totalAmount = round2(Math.max(0, payableBeforeCoupon - couponDiscount));

  // Reserve the coupon use atomically before creating the order; release it if the
  // insert fails so a failed checkout never burns a redemption.
  if (couponDoc) {
    await reserveCouponUsage({ couponDoc, userId: user.id });
  }

  const now = new Date();
  const orderId = await generateUniqueOrderId();
  const doc = {
    orderId,
    buyerId: user.id,
    buyerEmail: user.email,
    buyerName: user.name,
    items: orderItems,
    subtotal,
    discountTotal,
    couponCode: normalizedCoupon,
    couponDiscount,
    totalAmount,
    currency: CURRENCY,
    status: ORDER_STATUS.PENDING,
    payment: {
      status: PAYMENT_STATUS.UNPAID,
      gateway: null,
      transactionId: null,
      amount: totalAmount,
      paidAt: null,
      validatedAt: null,
      failureReason: null,
      cancelReason: null,
      cancelledAt: null,
      checkoutSessionId: null,
      gatewayMeta: {},
    },
    downloads: [],
    createdAt: now,
    updatedAt: now,
  };

  const orders = col(COLLECTIONS.ORDER);
  let insertedId;
  try {
    const result = await orders.insertOne(doc);
    insertedId = result.insertedId;
  } catch (err) {
    if (couponDoc) await releaseCouponUsage({ code: normalizedCoupon, userId: user.id });
    if (err?.code === 11000) throw ApiError.conflict('Order id collision. Please retry.', 'ORDER_ID_CONFLICT');
    throw err;
  }
  const order = { ...doc, _id: insertedId };

  // Reconcile simultaneous inserts for the exact same buyer/product selection: a paid order always
  // wins, otherwise the earliest active pending order does. Remove this freshly-inserted order
  // (and release its coupon reservation) before emitting any notifications or side effects.
  const racePaid = await col(COLLECTIONS.ORDER).findOne({
    _id: { $ne: order._id },
    buyerId: user.id,
    status: ORDER_STATUS.PAID,
    'payment.status': PAYMENT_STATUS.PAID,
    'items.productId': { $in: productIds },
  });
  let winner = null;
  if (racePaid) {
    winner = { order: racePaid, reused: true, alreadyPaid: true };
  } else {
    const earlierPending = await col(COLLECTIONS.ORDER)
      .find({
        _id: { $ne: order._id },
        buyerId: user.id,
        status: ORDER_STATUS.PENDING,
        'payment.status': { $ne: PAYMENT_STATUS.PAID },
        'items.productId': { $in: productIds },
      })
      .sort({ createdAt: 1, _id: 1 })
      .toArray();
    const sameSetEarlier = earlierPending.find(
      (candidate) =>
        isEarlierOrder(candidate, order) && sameProductSet(orderProductIds(candidate), productIds),
    );
    if (sameSetEarlier) {
      winner = { order: sameSetEarlier, reused: true, alreadyPaid: false };
    }
  }
  if (winner) {
    await discardPendingOrder({ order, couponCode: normalizedCoupon, userId: user.id });
    await clearCartProducts(user.id, productIds, now);
    let reusedOrder = winner.order;
    let reusedPaid = winner.alreadyPaid;
    if (
      !reusedPaid &&
      reusedOrder.status === ORDER_STATUS.PENDING &&
      round2(reusedOrder.totalAmount) <= 0
    ) {
      const settled = await settleOrderAsPaid(reusedOrder.orderId, {
        gateway: PAYMENT_GATEWAY.FREE,
        transactionId: `FREE-${reusedOrder.orderId}`,
        amount: 0,
        gatewayMeta: { type: 'free_claim', verifiedBy: 'reuse' },
      });
      reusedOrder = settled.order;
      reusedPaid = true;
    }
    return { order: reusedOrder, reused: true, alreadyPaid: reusedPaid, skippedOwnedIds, consolidatedCount };
  }

  // Purchased/ordered products leave the cart.
  await clearCartProducts(user.id, productIds, now);

  // Free products skip the payment gateway entirely: settle immediately as a verified $0 order.
  if (totalAmount <= 0) {
    const settled = await settleOrderAsPaid(orderId, {
      gateway: PAYMENT_GATEWAY.FREE,
      transactionId: `FREE-${orderId}`,
      amount: 0,
      paidAt: now,
      gatewayMeta: { type: 'free_claim', verifiedBy: 'system' },
    });
    return { order: settled.order, reused: false, alreadyPaid: false, skippedOwnedIds, consolidatedCount };
  }

  await notifyUserById(user.id, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.ORDER_CREATED,
    title: 'Order created — awaiting payment',
    message: `Your order ${orderId} (${totalAmount.toFixed(2)} ${CURRENCY}) has been created. Complete payment to unlock downloads.`,
    link: '/dashboard/buyer/purchases',
    meta: { orderId, totalAmount, currency: CURRENCY, couponCode: normalizedCoupon, couponDiscount },
  });
  const sellerIds = [...new Set(orderItems.map((i) => i.sellerId))];
  for (const sellerId of sellerIds) {
    const count = orderItems.filter((i) => i.sellerId === sellerId).length;
    await notifyUserById(sellerId, {
      audience: 'seller',
      type: NOTIFICATION_TYPES.ORDER_CREATED,
      title: 'New order received',
      message: `Order ${orderId} includes ${count} of your product(s). Payment is pending.`,
      link: '/dashboard/seller/sales',
      meta: { orderId },
    });
  }
  await logActivity({
    actor: auth,
    action: 'order.created',
    targetType: 'order',
    targetId: orderId,
    title: 'Order created',
    message: `${user.name} (${user.email}) created order ${orderId} for ${totalAmount.toFixed(2)} ${CURRENCY}.`,
    meta: { orderId, totalAmount, itemCount: orderItems.length, couponCode: normalizedCoupon, couponDiscount },
  });

  return { order, reused: false, alreadyPaid: false, skippedOwnedIds, consolidatedCount };
}

/**
 * INTERNAL: settle an order as paid. This is the only function that increments product
 * `totalSales`; it must only be called from a verified payment gateway callback
 * (Stripe session verification / signed webhook) or the internal free-order flow.
 * Idempotent: calling it twice for the same order never double-counts sales.
 */
export async function settleOrderAsPaid(orderId, payment = {}) {
  const orders = col(COLLECTIONS.ORDER);
  const existing = await orders.findOne({ orderId });
  if (!existing) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');
  if (existing.payment?.status === PAYMENT_STATUS.PAID) {
    return { order: existing, alreadyPaid: true };
  }
  if (existing.status === ORDER_STATUS.CANCELLED) {
    throw ApiError.conflict('A cancelled order cannot be marked as paid.', 'ORDER_CANCELLED');
  }
  if (existing.status === ORDER_STATUS.REFUNDED || existing.payment?.status === 'refunded') {
    throw ApiError.conflict('A refunded order cannot be marked as paid.', 'ORDER_REFUNDED');
  }

  const now = new Date();
  const rawPaidAt = payment.paidAt ? new Date(payment.paidAt) : now;
  const paidAt = Number.isNaN(rawPaidAt.getTime()) ? now : rawPaidAt;
  const gateway = payment.gateway || 'unknown';
  const amountPaid = payment.amount !== undefined ? round2(payment.amount) : round2(existing.totalAmount);
  const gatewayMeta =
    payment.gatewayMeta && typeof payment.gatewayMeta === 'object' && !Array.isArray(payment.gatewayMeta)
      ? payment.gatewayMeta
      : {};
  const transactionId = payment.transactionId || null;
  // Prevent a single gateway transaction from ever being applied to multiple orders.
  if (transactionId && gateway !== PAYMENT_GATEWAY.FREE) {
    const duplicate = await orders.findOne(
      {
        orderId: { $ne: orderId },
        'payment.status': PAYMENT_STATUS.PAID,
        'payment.gateway': gateway,
        'payment.transactionId': transactionId,
      },
      { projection: { orderId: 1 } },
    );
    if (duplicate) {
      throw ApiError.conflict(
        'This transaction has already been applied to another order.',
        'DUPLICATE_TRANSACTION',
      );
    }
  }
  const checkoutSessionId = gatewayMeta.stripeSessionId || existing.payment?.checkoutSessionId || null;

  const updated = await orders.findOneAndUpdate(
    { _id: existing._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
    {
      $set: {
        status: ORDER_STATUS.PAID,
        payment: {
          status: PAYMENT_STATUS.PAID,
          gateway,
          transactionId,
          amount: amountPaid,
          paidAt,
          validatedAt: now,
          failureReason: null,
          cancelReason: null,
          cancelledAt: null,
          checkoutSessionId,
          gatewayMeta,
        },
        updatedAt: now,
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated) {
    const current = await orders.findOne({ orderId });
    return { order: current, alreadyPaid: true };
  }

  // Count sales only now (successfully paid orders).
  const productCol = col(COLLECTIONS.PRODUCT);
  for (const item of updated.items) {
    if (!ObjectId.isValid(item.productId)) continue;
    await productCol.updateOne(
      { _id: new ObjectId(item.productId) },
      { $inc: { totalSales: item.quantity || 1 } },
    );
  }

  const isFree = gateway === PAYMENT_GATEWAY.FREE;
  const currency = updated.currency || CURRENCY;
  const paidAtIso = paidAt.toISOString();
  const buyerMeta = {
    orderId: updated.orderId,
    amount: amountPaid,
    currency,
    gateway,
    transactionId,
    paidAt: paidAtIso,
    status: 'paid',
  };

  await notifyUserById(updated.buyerId, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.ORDER_PAID,
    title: isFree ? 'Free product unlocked' : 'Payment successful',
    message: isFree
      ? `Order ${updated.orderId} is confirmed. Your free download${updated.items.length > 1 ? 's are' : ' is'} ready in My Downloads.`
      : `Payment of ${amountPaid.toFixed(2)} ${currency} for order ${updated.orderId} was verified via ${gateway}. Transaction: ${transactionId || 'n/a'}. Your downloads are now available.`,
    link: '/dashboard/buyer/downloads',
    meta: buyerMeta,
  });

  const sellerIds = [...new Set(updated.items.map((i) => i.sellerId).filter(Boolean))];
  for (const sellerId of sellerIds) {
    await notifyUserById(sellerId, {
      audience: 'seller',
      type: NOTIFICATION_TYPES.ORDER_PAID,
      title: isFree ? 'Free product claimed' : 'Sale confirmed',
      message: isFree
        ? `Order ${updated.orderId} includes your free product(s) and was claimed by a buyer.`
        : `Order ${updated.orderId} has been paid (${amountPaid.toFixed(2)} ${currency}). Your earnings have been updated.`,
      link: '/dashboard/seller/sales',
      meta: { orderId: updated.orderId, amount: amountPaid, currency, gateway, transactionId },
    });
  }

  await logActivity({
    actor: { userId: null, role: 'system', name: 'Payment verification' },
    action: 'order.paid',
    targetType: 'order',
    targetId: updated.orderId,
    title: isFree ? 'Free order completed' : 'Order paid',
    message: isFree
      ? `Free order ${updated.orderId} was claimed (${updated.items.length} item(s)).`
      : `Order ${updated.orderId} was verified as paid via ${gateway} (${amountPaid.toFixed(2)} ${currency}, transaction ${transactionId || 'n/a'}).`,
    meta: buyerMeta,
  });

  return { order: updated, alreadyPaid: false };
}
