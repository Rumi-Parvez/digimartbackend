import { col } from '../config/db.js';
import { COLLECTIONS, ORDER_STATUS, PAYMENT_STATUS } from '../config/constants.js';

/**
 * Recompute every product's cached `rating` / `reviewCount` from the real `review`
 * collection. Products without reviews are reset to 0 / 0 so stale or seeded values
 * can never surface as ratings on product cards.
 */
export async function recalculateProductRatings() {
  const products = await col(COLLECTIONS.PRODUCT)
    .find({}, { projection: { _id: 1 } })
    .toArray();
  const ratingRows = await col(COLLECTIONS.REVIEW)
    .aggregate([
      { $group: { _id: '$productId', avg: { $avg: '$rating' }, count: { $sum: 1 } } },
    ])
    .toArray();
  const ratingMap = new Map(
    ratingRows.map((row) => [
      String(row._id),
      { rating: Math.round(row.avg * 10) / 10, reviewCount: row.count },
    ]),
  );

  if (products.length === 0) return { products: 0, ratedProducts: 0 };
  const operations = products.map((product) => {
    const stats = ratingMap.get(String(product._id)) || { rating: 0, reviewCount: 0 };
    return {
      updateOne: {
        filter: { _id: product._id },
        update: { $set: { rating: stats.rating, reviewCount: stats.reviewCount } },
      },
    };
  });
  await col(COLLECTIONS.PRODUCT).bulkWrite(operations, { ordered: false });
  return { products: products.length, ratedProducts: ratingMap.size };
}

/**
 * Recompute every product's `totalSales` from genuinely paid orders only
 * (order.status === 'paid' && order.payment.status === 'paid').
 */
export async function recalculateProductSales() {
  const products = await col(COLLECTIONS.PRODUCT)
    .find({}, { projection: { _id: 1 } })
    .toArray();
  const salesRows = await col(COLLECTIONS.ORDER)
    .aggregate([
      { $match: { status: ORDER_STATUS.PAID, 'payment.status': PAYMENT_STATUS.PAID } },
      { $unwind: '$items' },
      { $match: { 'items.productId': { $type: 'string' } } },
      {
        $group: {
          _id: '$items.productId',
          totalSales: { $sum: { $ifNull: ['$items.quantity', 1] } },
        },
      },
    ])
    .toArray();
  const salesMap = new Map(salesRows.map((row) => [String(row._id), row.totalSales]));

  if (products.length === 0) return { products: 0, soldProducts: 0 };
  const operations = products.map((product) => ({
    updateOne: {
      filter: { _id: product._id },
      update: { $set: { totalSales: salesMap.get(String(product._id)) || 0 } },
    },
  }));
  await col(COLLECTIONS.PRODUCT).bulkWrite(operations, { ordered: false });
  return { products: products.length, soldProducts: salesMap.size };
}

/** Sync all cached product aggregate counters from their real source collections. */
export async function syncProductStats() {
  const ratings = await recalculateProductRatings();
  const sales = await recalculateProductSales();
  return { ratings, sales };
}
