import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../../config/db.js';
import { COLLECTIONS, PRODUCT_STATUS } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { objectIdSchema } from '../../utils/validators.js';
import { attachSellerInfo } from '../products/product.service.js';
import { productCard } from '../products/product.serializer.js';

const MAX_WISHLIST_ITEMS = 100;

const addItemSchema = z.object({ productId: objectIdSchema }).strict();
const itemParamsSchema = z.object({ productId: objectIdSchema });

/** Wishlist is embedded in the user document — no extra collection. */
export async function buildWishlist(userId) {
  const user = await col(COLLECTIONS.USER).findOne({ id: userId });
  const wishlist = Array.isArray(user?.wishlist) ? user.wishlist : [];
  const ids = wishlist.map((w) => w.productId).filter((id) => typeof id === 'string' && ObjectId.isValid(id));
  const products = ids.length
    ? await col(COLLECTIONS.PRODUCT).find({ _id: { $in: ids.map((id) => new ObjectId(id)) } }).toArray()
    : [];
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const productsWithSeller = await attachSellerInfo(products);
  const productCardMap = new Map(productsWithSeller.map((p) => [String(p._id), p]));

  const items = [];
  for (const entry of wishlist) {
    const product = productMap.get(entry.productId);
    if (!product) continue;
    items.push({
      ...productCard(productCardMap.get(entry.productId)),
      status: product.status,
      available: product.status === PRODUCT_STATUS.APPROVED,
      addedAt: entry.addedAt || null,
    });
  }
  // Preserve most-recently-added first
  items.sort((a, b) => new Date(b.addedAt || 0) - new Date(a.addedAt || 0));
  return { items, summary: { count: items.length } };
}

export const getWishlist = asyncHandler(async (req, res) => {
  const wishlist = await buildWishlist(req.auth.userId);
  return ok(res, wishlist, { message: 'Wishlist fetched' });
});

export const addToWishlist = asyncHandler(async (req, res) => {
  const { productId } = req.valid.body;
  const user = await col(COLLECTIONS.USER).findOne({ id: req.auth.userId });
  const wishlist = Array.isArray(user.wishlist) ? user.wishlist : [];

  if (wishlist.some((w) => w.productId === productId)) {
    const current = await buildWishlist(req.auth.userId);
    return ok(res, current, { message: 'Product is already in your wishlist.' });
  }
  const product = await col(COLLECTIONS.PRODUCT).findOne({ _id: new ObjectId(productId) });
  if (!product || product.status !== PRODUCT_STATUS.APPROVED) {
    throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  }
  if (wishlist.length >= MAX_WISHLIST_ITEMS) {
    throw ApiError.conflict(`Your wishlist is full (maximum ${MAX_WISHLIST_ITEMS} items).`, 'WISHLIST_FULL');
  }

  await col(COLLECTIONS.USER).updateOne(
    { id: req.auth.userId },
    { $push: { wishlist: { productId, addedAt: new Date() } }, $set: { updatedAt: new Date() } },
  );
  const updated = await buildWishlist(req.auth.userId);
  return ok(res, updated, { status: 201, message: 'Added to wishlist.' });
});

export const removeFromWishlist = asyncHandler(async (req, res) => {
  const { productId } = req.valid.params;
  await col(COLLECTIONS.USER).updateOne(
    { id: req.auth.userId },
    { $pull: { wishlist: { productId } }, $set: { updatedAt: new Date() } },
  );
  const wishlist = await buildWishlist(req.auth.userId);
  return ok(res, wishlist, { message: 'Removed from wishlist.' });
});

export const wishlistRouter = Router();
wishlistRouter.use(verifyToken);
wishlistRouter.get('/', getWishlist);
wishlistRouter.post('/items', validate({ body: addItemSchema }), addToWishlist);
wishlistRouter.delete('/items/:productId', validate({ params: itemParamsSchema }), removeFromWishlist);
