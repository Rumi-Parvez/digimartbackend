import { Router } from 'express';
import { col } from '../../config/db.js';
import { CATEGORIES, COLLECTIONS, FILE_TYPES, ROLES, PRODUCT_STATUS } from '../../config/constants.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { productCard } from '../products/product.serializer.js';
import { listFeatured, listFeaturedCreators, listRecent, listTrending } from '../products/product.service.js';
import { reviewView } from '../reviews/reviews.service.js';

/** Public marketing/home endpoints: mounted at /api/v1 */
export const publicRouter = Router();

publicRouter.get(
  '/home',
  asyncHandler(async (req, res) => {
    const users = col(COLLECTIONS.USER);
    const [
      featured,
      trending,
      recent,
      featuredCreators,
      customerReviews,
      approvedProductsCount,
      sellersCount,
      buyersCount,
    ] = await Promise.all([
      listFeatured(6),
      listTrending(8),
      listRecent(8),
      listFeaturedCreators(4),
      col(COLLECTIONS.REVIEW).find({ rating: { $gte: 4 } }).sort({ createdAt: -1, _id: -1 }).limit(6).toArray(),
      col(COLLECTIONS.PRODUCT).countDocuments({ status: PRODUCT_STATUS.APPROVED }),
      users.countDocuments({ role: ROLES.SELLER, blocked: { $ne: true } }),
      users.countDocuments({ role: ROLES.BUYER }),
    ]);

    return ok(
      res,
      {
        featured: featured.map(productCard),
        trending: trending.map(productCard),
        recent: recent.map(productCard),
        featuredCreators,
        customerReviews: customerReviews.map(reviewView),
        stats: {
          approvedProducts: approvedProductsCount,
          sellers: sellersCount,
          buyers: buyersCount,
          assetTypes: CATEGORIES.length,
        },
      },
      { message: 'Home data fetched' },
    );
  }),
);

publicRouter.get('/categories', (req, res) =>
  ok(res, { categories: [...CATEGORIES] }, { message: 'Categories fetched' }),
);

publicRouter.get('/file-types', (req, res) =>
  ok(res, { fileTypes: [...FILE_TYPES] }, { message: 'File types fetched' }),
);
