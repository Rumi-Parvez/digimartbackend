import { Router } from 'express';
import { z } from 'zod';
import { col } from '../../config/db.js';
import { CATEGORIES, COLLECTIONS, FILE_TYPES, ROLES, PRODUCT_STATUS } from '../../config/constants.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { validate } from '../../middleware/validate.js';
import { notifyAdmins } from '../../utils/notify.js';
import { productCard } from '../products/product.serializer.js';
import { listFeatured, listFeaturedCreators, listRecent, listTrending } from '../products/product.service.js';
import { reviewView } from '../reviews/reviews.service.js';

const contactSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().email().max(120),
    subject: z.string().trim().min(3).max(140),
    message: z.string().trim().min(10).max(2000),
  })
  .strict();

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
      reviewStatsRows,
      approvedProductsCount,
      sellersCount,
      buyersCount,
      assetTypesRows,
    ] = await Promise.all([
      listFeatured(6),
      listTrending(8),
      listRecent(8),
      listFeaturedCreators(8),
      col(COLLECTIONS.REVIEW).find({ rating: { $gte: 4 } }).sort({ createdAt: -1, _id: -1 }).limit(12).toArray(),
      col(COLLECTIONS.REVIEW)
        .aggregate([
          {
            $group: {
              _id: null,
              totalReviews: { $sum: 1 },
              averageRating: { $avg: '$rating' },
            },
          },
        ])
        .toArray(),
      col(COLLECTIONS.PRODUCT).countDocuments({ status: PRODUCT_STATUS.APPROVED }),
      users.countDocuments({ role: ROLES.SELLER, blocked: { $ne: true } }),
      users.countDocuments({ role: ROLES.BUYER }),
      col(COLLECTIONS.PRODUCT)
        .aggregate([
          { $match: { status: PRODUCT_STATUS.APPROVED } },
          { $group: { _id: '$category' } },
          { $count: 'total' },
        ])
        .toArray(),
    ]);

    const reviewStats = reviewStatsRows[0] || { totalReviews: 0, averageRating: 0 };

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
          assetTypes: assetTypesRows[0]?.total || 0,
          totalReviews: reviewStats.totalReviews,
          averageRating: reviewStats.averageRating
            ? Math.round(reviewStats.averageRating * 10) / 10
            : 0,
        },
      },
      { message: 'Home data fetched' },
    );
  }),
);

publicRouter.post(
  '/contact',
  validate({ body: contactSchema }),
  asyncHandler(async (req, res) => {
    const { name, email, subject, message } = req.valid.body;
    await col(COLLECTIONS.NOTIFICATION).insertOne({
      userId: null,
      audience: 'admin',
      type: 'contact_message',
      title: `Contact: ${subject}`,
      message: `${name} (${email}): ${message}`,
      link: '/dashboard/admin/activity',
      read: false,
      createdAt: new Date(),
      meta: { name, email, subject, message },
    });
    await notifyAdmins({
      type: 'contact.received',
      title: `New inquiry: ${subject}`,
      message: `Message from ${name} (${email}).`,
      link: '/dashboard/admin/notifications',
    });
    return ok(res, { received: true }, { status: 201, message: 'Thank you! Your message has been sent to DigiMart Support.' });
  }),
);

publicRouter.get('/categories', (req, res) =>
  ok(res, { categories: [...CATEGORIES] }, { message: 'Categories fetched' }),
);

publicRouter.get('/file-types', (req, res) =>
  ok(res, { fileTypes: [...FILE_TYPES] }, { message: 'File types fetched' }),
);
