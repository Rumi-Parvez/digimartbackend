import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import { COLLECTIONS, NOTIFICATION_TYPES, ORDER_STATUS, PAYMENT_STATUS, PRODUCT_STATUS } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { effectivePrice, round2 } from '../../utils/money.js';
import { generateOrderId } from '../../utils/slug.js';
import { logActivity, notifyUserById } from '../../utils/notify.js';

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
    totalAmount: order.totalAmount,
    currency: order.currency || CURRENCY,
    status: order.status,
    payment: {
      status: order.payment?.status || PAYMENT_STATUS.UNPAID,
      gateway: order.payment?.gateway || null,
      transactionId: order.payment?.transactionId || null,
      amount: order.payment?.amount ?? order.totalAmount,
      paidAt: order.payment?.paidAt || null,
      validatedAt: order.payment?.validatedAt || null,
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
export async function createPendingOrder({ user, auth, items, fromCart }) {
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
        storageKey: product.digitalFile.storageKey || null,
        externalUrl: product.digitalFile.externalUrl || null,
        fileName: product.digitalFile.fileName || null,
        mimeType: product.digitalFile.mimeType || null,
        size: product.digitalFile.size ?? null,
      },
    });
  }

  const subtotal = round2(orderItems.reduce((sum, i) => sum + i.regularPrice, 0));
  const discountTotal = round2(orderItems.reduce((sum, i) => sum + (i.regularPrice - i.unitPrice), 0));
  const totalAmount = round2(orderItems.reduce((sum, i) => sum + i.lineTotal, 0));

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
    if (err?.code === 11000) throw ApiError.conflict('Order id collision. Please retry.', 'ORDER_ID_CONFLICT');
    throw err;
  }
  const order = { ...doc, _id: insertedId };

  // Purchased/ordered products leave the cart.
  await col(COLLECTIONS.USER).updateOne(
    { id: user.id },
    { $pull: { cart: { productId: { $in: productIds } } }, $set: { updatedAt: now } },
  );

  await notifyUserById(user.id, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.ORDER_CREATED,
    title: 'Order created — awaiting payment',
    message: `Your order ${orderId} (${totalAmount.toFixed(2)} ${CURRENCY}) has been created. Complete payment to unlock downloads.`,
    link: '/dashboard/buyer/purchases',
    meta: { orderId, totalAmount, currency: CURRENCY },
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
    meta: { orderId, totalAmount, itemCount: orderItems.length },
  });

  return order;
}

/**
 * INTERNAL: settle an order as paid. This is the only function that increments product
 * `totalSales`; it must only be called from a verified payment gateway callback (Phase 08)
 * and is intentionally NOT exposed through any HTTP route.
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

  const now = new Date();
  const paidAt = payment.paidAt ? new Date(payment.paidAt) : now;
  const updated = await orders.findOneAndUpdate(
    { _id: existing._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
    {
      $set: {
        status: ORDER_STATUS.PAID,
        payment: {
          status: PAYMENT_STATUS.PAID,
          gateway: payment.gateway || 'unverified-test',
          transactionId: payment.transactionId || null,
          amount: payment.amount !== undefined ? round2(payment.amount) : existing.totalAmount,
          paidAt,
          validatedAt: now,
          gatewayMeta: payment.gatewayMeta || {},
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

  await notifyUserById(updated.buyerId, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.ORDER_PAID,
    title: 'Payment confirmed',
    message: `Payment for order ${updated.orderId} was verified. Your downloads are now available.`,
    link: '/dashboard/buyer/purchases',
    meta: { orderId: updated.orderId, transactionId: updated.payment.transactionId },
  });
  const sellerIds = [...new Set(updated.items.map((i) => i.sellerId))];
  for (const sellerId of sellerIds) {
    await notifyUserById(sellerId, {
      audience: 'seller',
      type: NOTIFICATION_TYPES.ORDER_PAID,
      title: 'Sale confirmed',
      message: `Order ${updated.orderId} has been paid. Your earnings have been updated.`,
      link: '/dashboard/seller/sales',
      meta: { orderId: updated.orderId },
    });
  }
  await logActivity({
    actor: { userId: null, role: 'system', name: 'Payment verification' },
    action: 'order.paid',
    targetType: 'order',
    targetId: updated.orderId,
    title: 'Order paid',
    message: `Order ${updated.orderId} was verified as paid (${updated.payment.transactionId || 'no transaction id'}).`,
    meta: { orderId: updated.orderId, gateway: updated.payment.gateway, amount: updated.payment.amount },
  });

  return { order: updated, alreadyPaid: false };
}
