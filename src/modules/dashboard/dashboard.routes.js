import { Router } from 'express';
import { z } from 'zod';
import { col } from '../../config/db.js';
import { COLLECTIONS } from '../../config/constants.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { verifyBuyer, verifySeller, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { limitSchema, optional, pageSchema, searchSchema } from '../../utils/validators.js';
import { paging } from '../../utils/validators.js';
import { buyerOverview, sellerEarningsSummary, sellerOverview, sellerSalesRows } from './dashboard.analytics.js';
import { listMyOrders, myDownloads } from '../orders/orders.controller.js';
import { myOrdersQuerySchema } from '../orders/orders.validation.js';
import { reviewView } from '../reviews/reviews.service.js';

const sellerSalesQuerySchema = z.object({
  search: optional(searchSchema),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

const sellerEarningsQuerySchema = z.object({
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

const sellerReviewsQuerySchema = z.object({
  productId: optional(z.string().trim().min(1).max(64)),
  rating: optional(z.coerce.number().int().min(1).max(5)),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

export const dashboardRouter = Router();

// ------------------------------- Buyer -------------------------------------
dashboardRouter.get(
  '/buyer/overview',
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const data = await buyerOverview(req.auth.userId);
    return ok(res, data, { message: 'Buyer overview fetched' });
  }),
);
dashboardRouter.get(
  '/buyer/purchases',
  verifyToken,
  verifyBuyer,
  validate({ query: myOrdersQuerySchema }),
  listMyOrders,
);
dashboardRouter.get('/buyer/downloads', verifyToken, verifyBuyer, myDownloads);

// ------------------------------- Seller ------------------------------------
dashboardRouter.get(
  '/seller/overview',
  verifyToken,
  verifySeller,
  asyncHandler(async (req, res) => {
    const data = await sellerOverview(req.auth.userId);
    return ok(res, data, { message: 'Seller overview fetched' });
  }),
);

dashboardRouter.get(
  '/seller/sales',
  verifyToken,
  verifySeller,
  validate({ query: sellerSalesQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.valid.query;
    const { page, limit, skip } = paging(q, 10);
    const { rows, total } = await sellerSalesRows(req.auth.userId, { skip, limit, search: q.search });
    return ok(res, rows, { message: 'Sales fetched', meta: paginationMeta(total, page, limit) });
  }),
);

dashboardRouter.get(
  '/seller/earnings',
  verifyToken,
  verifySeller,
  validate({ query: sellerEarningsQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.valid.query;
    const { page, limit, skip } = paging(q, 10);
    const [summary, { rows, total }] = await Promise.all([
      sellerEarningsSummary(req.auth.userId),
      sellerSalesRows(req.auth.userId, { skip, limit }),
    ]);
    return ok(
      res,
      { ...summary, history: rows },
      { message: 'Earnings fetched', meta: paginationMeta(total, page, limit) },
    );
  }),
);

dashboardRouter.get(
  '/seller/reviews',
  verifyToken,
  verifySeller,
  validate({ query: sellerReviewsQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.valid.query;
    const { page, limit, skip } = paging(q, 10);
    const filter = { sellerId: req.auth.userId };
    if (q.productId) filter.productId = q.productId;
    if (q.rating !== undefined) filter.rating = q.rating;
    const reviews = col(COLLECTIONS.REVIEW);
    const [items, total] = await Promise.all([
      reviews.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
      reviews.countDocuments(filter),
    ]);
    return ok(res, items.map(reviewView), {
      message: 'Product reviews fetched',
      meta: paginationMeta(total, page, limit),
    });
  }),
);
