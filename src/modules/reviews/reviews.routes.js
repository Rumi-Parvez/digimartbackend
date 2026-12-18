import { Router } from 'express';
import { verifyAdmin, verifyBuyer, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  adminDeleteReview,
  adminListReviews,
  createReview,
  deleteMyReview,
  listMyReviews,
  listProductReviews,
  updateMyReview,
} from './reviews.controller.js';
import {
  adminReviewsQuerySchema,
  createReviewSchema,
  moderateReviewSchema,
  myReviewsQuerySchema,
  publicReviewsQuerySchema,
  reviewIdParamsSchema,
  reviewProductParamsSchema,
  updateReviewSchema,
} from './reviews.validation.js';

/** Mounted inside products router at /products/:productId/reviews */
export const productReviewsRouter = Router({ mergeParams: true });

productReviewsRouter.get(
  '/',
  validate({ params: reviewProductParamsSchema, query: publicReviewsQuerySchema }),
  listProductReviews,
);
productReviewsRouter.post(
  '/',
  verifyToken,
  verifyBuyer,
  validate({ params: reviewProductParamsSchema, body: createReviewSchema }),
  createReview,
);

/** Buyer's own reviews: mounted at /api/v1/reviews */
export const reviewsRouter = Router();

reviewsRouter.get('/me', verifyToken, validate({ query: myReviewsQuerySchema }), listMyReviews);
reviewsRouter.patch(
  '/:id',
  verifyToken,
  validate({ params: reviewIdParamsSchema, body: updateReviewSchema }),
  updateMyReview,
);
reviewsRouter.delete('/:id', verifyToken, validate({ params: reviewIdParamsSchema }), deleteMyReview);

/** Admin review management: mounted at /api/v1/admin/reviews */
export const adminReviewsRouter = Router();
adminReviewsRouter.use(verifyToken, verifyAdmin);

adminReviewsRouter.get('/', validate({ query: adminReviewsQuerySchema }), adminListReviews);
adminReviewsRouter.delete(
  '/:id',
  validate({ params: reviewIdParamsSchema, body: moderateReviewSchema }),
  adminDeleteReview,
);
