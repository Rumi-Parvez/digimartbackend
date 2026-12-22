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

/** Shape an order item for API responses — the private digital file (storageKey) is always stripped. */
function orderItemView(item) {
  return {
    productId: item.productId,
    name: item.name,
    slug: item.slug || null,
    thumbnail: item.thumbnail || null,
    sellerId: item.sellerId,
    sellerName: item.sellerName || null,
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

  const productCol = col(COLLECTIONS.PRODUCT);
  const products = await productCol
    .find({ _id: { $in: productIds.map((id) => new ObjectId(id)) } })
    .toArray();
  const productMap = new Map(products.map((p) => [String(p._id), p]));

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

  // Purchased/ordered products leave the cart.
  await col(COLLECTIONS.USER).updateOne(
    { id: user.id },
    { $pull: { cart: { productId: { $in: productIds } } }, $set: { updatedAt: now } },
  );

  // Free products skip the payment gateway entirely: settle immediately as a verified $0 order.
  if (totalAmount <= 0) {
    const settled = await settleOrderAsPaid(orderId, {
      gateway: PAYMENT_GATEWAY.FREE,
      transactionId: `FREE-${orderId}`,
      amount: 0,
      paidAt: now,
      gatewayMeta: { type: 'free_claim', verifiedBy: 'system' },
    });
    return settled.order;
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

  return order;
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
