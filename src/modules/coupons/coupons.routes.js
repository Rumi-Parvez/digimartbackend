import { Router } from 'express';
import { verifyAdmin, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  adminCreateCoupon,
  adminDeleteCoupon,
  adminListCoupons,
  adminUpdateCoupon,
  validateCoupon,
} from './coupons.controller.js';
import {
  adminCouponsQuerySchema,
  couponIdParamsSchema,
  createCouponSchema,
  updateCouponSchema,
  validateCouponSchema,
} from './coupons.validation.js';

/** Buyer coupon validation: mounted at /api/v1/coupons */
export const couponsRouter = Router();
couponsRouter.post('/validate', verifyToken, validate({ body: validateCouponSchema }), validateCoupon);

/** Admin coupon management: mounted at /api/v1/admin/coupons */
export const adminCouponsRouter = Router();
adminCouponsRouter.use(verifyToken, verifyAdmin);
adminCouponsRouter.get('/', validate({ query: adminCouponsQuerySchema }), adminListCoupons);
adminCouponsRouter.post('/', validate({ body: createCouponSchema }), adminCreateCoupon);
adminCouponsRouter.patch(
  '/:id',
  validate({ params: couponIdParamsSchema, body: updateCouponSchema }),
  adminUpdateCoupon,
);
adminCouponsRouter.delete('/:id', validate({ params: couponIdParamsSchema }), adminDeleteCoupon);
