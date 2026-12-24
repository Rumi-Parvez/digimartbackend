import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../../config/db.js';
import { COLLECTIONS, PRODUCT_STATUS } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { effectivePrice, round2 } from '../../utils/money.js';
import { verifyBuyer, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { objectIdSchema } from '../../utils/validators.js';

const CURRENCY = 'USD';
const MAX_CART_ITEMS = 50;

const addItemSchema = z.object({ productId: objectIdSchema }).strict();
const itemParamsSchema = z.object({ productId: objectIdSchema });

/** Validate live product data for every cart entry and compute totals from the database. */
export async function buildCart(userId) {
  const user = await col(COLLECTIONS.USER).findOne({ id: userId });
  const cart = Array.isArray(user?.cart) ? user.cart : [];
  const ids = cart.map((c) => c.productId).filter((id) => typeof id === 'string' && ObjectId.isValid(id));
  const products = ids.length
    ? await col(COLLECTIONS.PRODUCT).find({ _id: { $in: ids.map((id) => new ObjectId(id)) } }).toArray()
    : [];
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const sellerIds = [...new Set(products.map((p) => p.sellerId).filter(Boolean))];
  const sellers = sellerIds.length
    ? await col(COLLECTIONS.USER)
        .find({ id: { $in: sellerIds } }, { projection: { _id: 0, id: 1, sellerVerified: 1 } })
        .toArray()
    : [];
  const verifiedSellerIds = new Set(sellers.filter((s) => s.sellerVerified === true).map((s) => s.id));

  // Cross-check the buyer's existing orders so the cart UI can distinguish already-purchased
  // items from unpaid/cancelled items ready to be bundled into one combined payment.
  const cartOrders = ids.length
    ? await col(COLLECTIONS.ORDER)
        .find(
          { buyerId: userId, 'items.productId': { $in: ids } },
          { projection: { orderId: 1, status: 1, 'payment.status': 1, 'items.productId': 1, createdAt: 1 } },
        )
        .sort({ createdAt: -1 })
        .toArray()
    : [];
  const ownedProductIds = new Set();
  const unpaidOrderByProduct = new Map();
  for (const order of cartOrders) {
    const isPaid = order.status === 'paid' && order.payment?.status === 'paid';
    const isUnpaid =
      (order.status === 'pending' || order.status === 'failed' || order.status === 'cancelled') &&
      order.payment?.status !== 'paid';
    for (const orderItem of order.items || []) {
      const pid = orderItem.productId;
      if (!pid) continue;
      if (isPaid) {
        ownedProductIds.add(pid);
      } else if (isUnpaid && !unpaidOrderByProduct.has(pid)) {
        unpaidOrderByProduct.set(pid, { orderId: order.orderId, status: order.status });
      }
    }
  }

  const items = [];
  const unavailable = [];
  for (const entry of cart) {
    const product = productMap.get(entry.productId);
    let reason = null;
    if (!product) reason = 'Product no longer exists.';
    else if (product.status !== PRODUCT_STATUS.APPROVED) reason = 'Product is not available for purchase.';
    else if (product.sellerId === userId) reason = 'You cannot purchase your own product.';
    if (reason) {
      unavailable.push({
        productId: entry.productId,
        name: product?.name || null,
        thumbnail: product?.thumbnail || null,
        reason,
      });
      continue;
    }
    const regularPrice = round2(product.regularPrice);
    const unitPrice = product.effectivePrice ?? effectivePrice(product);
    const alreadyOwned = ownedProductIds.has(entry.productId);
    const unpaidInfo = alreadyOwned ? null : unpaidOrderByProduct.get(entry.productId) || null;
    items.push({
      productId: entry.productId,
      name: product.name,
      slug: product.slug,
      thumbnail: product.thumbnail,
      category: product.category,
      fileType: product.fileType,
      fileSize: product.fileSize,
      sellerId: product.sellerId,
      sellerName: product.sellerName,
      sellerVerified: verifiedSellerIds.has(product.sellerId),
      regularPrice,
      discountPrice: product.discountPrice ?? null,
      unitPrice,
      discountAmount: round2(regularPrice - unitPrice),
      quantity: 1,
      lineTotal: unitPrice,
      addedAt: entry.addedAt || null,
      alreadyOwned,
      unpaidOrderId: unpaidInfo?.orderId || null,
      unpaidOrderStatus: unpaidInfo?.status || null,
    });
  }

  const subtotal = round2(items.reduce((sum, item) => sum + item.regularPrice, 0));
  const discountTotal = round2(items.reduce((sum, item) => sum + item.discountAmount, 0));
  const total = round2(items.reduce((sum, item) => sum + item.lineTotal, 0));
  const unpaidItems = items.filter((item) => !item.alreadyOwned);
  const ownedCount = items.length - unpaidItems.length;
  const unpaidTotal = round2(unpaidItems.reduce((sum, item) => sum + item.lineTotal, 0));

  return {
    items,
    unavailable,
    summary: {
      itemCount: items.length,
      ownedCount,
      unpaidItemCount: unpaidItems.length,
      subtotal,
      discountTotal,
      total,
      unpaidTotal,
      currency: CURRENCY,
    },
  };
}

export const getCart = asyncHandler(async (req, res) => {
  const cart = await buildCart(req.auth.userId);
  return ok(res, cart, { message: 'Cart fetched' });
});

export const addToCart = asyncHandler(async (req, res) => {
  const { productId } = req.valid.body;
  const user = await col(COLLECTIONS.USER).findOne({ id: req.auth.userId });
  const cart = Array.isArray(user.cart) ? user.cart : [];

  if (cart.some((c) => c.productId === productId)) {
    const current = await buildCart(req.auth.userId);
    return ok(res, current, { message: 'Product is already in your cart.' });
  }
  const product = await col(COLLECTIONS.PRODUCT).findOne({ _id: new ObjectId(productId) });
  if (!product || product.status !== PRODUCT_STATUS.APPROVED) {
    throw ApiError.notFound('Product is not available for purchase.', 'PRODUCT_NOT_AVAILABLE');
  }
  if (product.sellerId === req.auth.userId) {
    throw ApiError.forbidden('You cannot purchase your own product.', 'OWN_PRODUCT');
  }
  if (cart.length >= MAX_CART_ITEMS) {
    throw ApiError.conflict(`Your cart is full (maximum ${MAX_CART_ITEMS} items).`, 'CART_FULL');
  }

  await col(COLLECTIONS.USER).updateOne(
    { id: req.auth.userId },
    { $push: { cart: { productId, addedAt: new Date() } }, $set: { updatedAt: new Date() } },
  );
  const updated = await buildCart(req.auth.userId);
  return ok(res, updated, { status: 201, message: 'Added to cart.' });
});

export const removeCartItem = asyncHandler(async (req, res) => {
  const { productId } = req.valid.params;
  await col(COLLECTIONS.USER).updateOne(
    { id: req.auth.userId },
    { $pull: { cart: { productId } }, $set: { updatedAt: new Date() } },
  );
  const cart = await buildCart(req.auth.userId);
  return ok(res, cart, { message: 'Item removed from cart.' });
});

export const clearCart = asyncHandler(async (req, res) => {
  await col(COLLECTIONS.USER).updateOne(
    { id: req.auth.userId },
    { $set: { cart: [], updatedAt: new Date() } },
  );
  const cart = await buildCart(req.auth.userId);
  return ok(res, cart, { message: 'Cart cleared.' });
});

export const cartRouter = Router();
cartRouter.use(verifyToken, verifyBuyer);
cartRouter.get('/', getCart);
cartRouter.post('/items', validate({ body: addItemSchema }), addToCart);
cartRouter.delete('/items/:productId', validate({ params: itemParamsSchema }), removeCartItem);
cartRouter.delete('/', clearCart);
