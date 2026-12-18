import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import { COLLECTIONS } from '../../config/constants.js';

/** Resolve a product reference that may be a 24-hex id or a slug. */
export async function resolveProduct(idOrSlug) {
  const products = col(COLLECTIONS.PRODUCT);
  if (/^[a-f\d]{24}$/i.test(idOrSlug)) {
    const byId = await products.findOne({ _id: new ObjectId(idOrSlug) });
    if (byId) return byId;
  }
  return products.findOne({ slug: idOrSlug });
}

/** Recalculate and persist a product's cached rating/reviewCount using an aggregation pipeline. */
export async function recalculateProductRating(productIdHex) {
  const [agg] = await col(COLLECTIONS.REVIEW)
    .aggregate([
      { $match: { productId: productIdHex } },
      { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
    ])
    .toArray();
  const rating = agg ? Math.round(agg.avg * 10) / 10 : 0;
  const reviewCount = agg ? agg.count : 0;
  if (ObjectId.isValid(productIdHex)) {
    await col(COLLECTIONS.PRODUCT).updateOne(
      { _id: new ObjectId(productIdHex) },
      { $set: { rating, reviewCount, updatedAt: new Date() } },
    );
  }
  return { rating, reviewCount };
}

export function reviewView(r) {
  return {
    id: String(r._id),
    productId: r.productId,
    productName: r.productName || null,
    productSlug: r.productSlug || null,
    productThumbnail: r.productThumbnail || null,
    sellerId: r.sellerId || null,
    buyerId: r.buyerId,
    buyerName: r.buyerName,
    buyerImage: r.buyerImage || null,
    rating: r.rating,
    comment: r.comment,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export const REVIEW_SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  highest: { rating: -1, createdAt: -1 },
  lowest: { rating: 1, createdAt: -1 },
};
