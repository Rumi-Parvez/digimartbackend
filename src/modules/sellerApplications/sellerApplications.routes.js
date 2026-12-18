import { Router } from 'express';
import { verifyAdmin, verifyBuyer, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  adminGetApplication,
  adminListApplications,
  adminReviewApplication,
  applyAsSeller,
  getMyApplication,
} from './sellerApplications.controller.js';
import {
  adminListApplicationsQuerySchema,
  applicationIdParamsSchema,
  createApplicationSchema,
  reviewApplicationSchema,
} from './sellerApplications.validation.js';

/** User-facing: mounted at /api/v1/seller-applications */
export const sellerApplicationsRouter = Router();
sellerApplicationsRouter.post(
  '/',
  verifyToken,
  verifyBuyer,
  validate({ body: createApplicationSchema }),
  applyAsSeller,
);
sellerApplicationsRouter.get('/me', verifyToken, getMyApplication);

/** Admin: mounted at /api/v1/admin/seller-applications */
export const adminSellerApplicationsRouter = Router();
adminSellerApplicationsRouter.use(verifyToken, verifyAdmin);
adminSellerApplicationsRouter.get('/', validate({ query: adminListApplicationsQuerySchema }), adminListApplications);
adminSellerApplicationsRouter.get('/:id', validate({ params: applicationIdParamsSchema }), adminGetApplication);
adminSellerApplicationsRouter.patch(
  '/:id/review',
  validate({ params: applicationIdParamsSchema, body: reviewApplicationSchema }),
  adminReviewApplication,
);
