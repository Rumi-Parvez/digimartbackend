import { z } from 'zod';
import { optional, pageSchema, limitSchema, objectIdSchema } from '../../utils/validators.js';

const emptiesToNull = (v) => (v === '' || v === null || v === 'null' ? null : v);

const optionalDate = z.preprocess(
  emptiesToNull,
  z.union([z.null(), z.coerce.date()]).optional(),
);

const optionalMoney = z.preprocess(
  emptiesToNull,
  z.union([z.null(), z.coerce.number().min(0).max(1_000_000)]).optional(),
);

const optionalInt = z.preprocess(
  emptiesToNull,
  z.union([z.null(), z.coerce.number().int().min(1).max(1_000_000)]).optional(),
);

export const couponBodyBase = {
  code: z
    .string()
    .trim()
    .min(2, 'Coupon code must be at least 2 characters')
    .max(32, 'Coupon code cannot exceed 32 characters')
    .regex(/^[A-Za-z0-9_-]+$/, 'Coupon code may only contain letters, numbers, dashes and underscores'),
  description: z.string().trim().max(200).optional(),
  discountType: z.enum(['percent', 'fixed'], { message: 'Discount type must be percent or fixed' }),
  discountValue: z.coerce.number().positive('Discount value must be greater than 0').max(1_000_000),
  minOrderAmount: optionalMoney,
  maxDiscountAmount: optionalMoney,
  startsAt: optionalDate,
  expiresAt: optionalDate,
  usageLimit: optionalInt,
  perUserLimit: z.coerce.number().int().min(1).max(100).optional(),
  active: z.boolean().optional(),
};

export const createCouponSchema = z
  .object(couponBodyBase)
  .strict()
  .superRefine((val, ctx) => {
    if (val.discountType === 'percent' && val.discountValue > 100) {
      ctx.addIssue({
        code: 'custom',
        path: ['discountValue'],
        message: 'Percentage discount cannot exceed 100.',
      });
    }
    if (val.startsAt && val.expiresAt && new Date(val.startsAt) >= new Date(val.expiresAt)) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiresAt'],
        message: 'Expiry date must be after the start date.',
      });
    }
  });

export const updateCouponSchema = z
  .object({
    code: couponBodyBase.code.optional(),
    description: z.string().trim().max(200).optional(),
    discountType: z.enum(['percent', 'fixed']).optional(),
    discountValue: z.coerce.number().positive().max(1_000_000).optional(),
    minOrderAmount: optionalMoney,
    maxDiscountAmount: optionalMoney,
    startsAt: optionalDate,
    expiresAt: optionalDate,
    usageLimit: optionalInt,
    perUserLimit: z.coerce.number().int().min(1).max(100).optional(),
    active: z.boolean().optional(),
  })
  .strict();

export const couponIdParamsSchema = z.object({ id: objectIdSchema });

export const adminCouponsQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(60)),
  active: optional(z.enum(['true', 'false'])),
  page: optional(pageSchema),
  limit: optional(limitSchema(100, 20)),
});

export const validateCouponSchema = z
  .object({
    code: z.string().trim().min(2).max(32),
    subtotal: z.coerce.number().min(0).max(10_000_000),
  })
  .strict();
