import { z } from 'zod';
import {
  ORDER_STATUS_VALUES,
  PAYMENT_STATUS_VALUES,
} from '../../config/constants.js';
import { limitSchema, objectIdSchema, optional, pageSchema } from '../../utils/validators.js';

export const createOrderSchema = z
  .object({
    items: z
      .array(z.object({ productId: objectIdSchema }).strict())
      .max(50)
      .optional(),
    fromCart: z.boolean().optional(),
    couponCode: z.preprocess(
      (v) => (v === '' || v === null || v === undefined ? undefined : v),
      z.string().trim().min(2).max(32).optional(),
    ),
  })
  .strict()
  .superRefine((val, ctx) => {
    if ((!val.items || val.items.length === 0) && !val.fromCart) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: 'Provide at least one item or set fromCart to true.',
      });
    }
  });

export const applyOrderCouponSchema = z
  .object({
    couponCode: z.preprocess(
      (v) => (v === '' || v === undefined ? null : v),
      z.union([z.null(), z.string().trim().min(2, 'Enter a valid coupon code.').max(32)]),
    ),
  })
  .strict();

export const orderIdParamsSchema = z.object({
  orderId: z.string().trim().min(3).max(60),
});

export const downloadParamsSchema = z.object({
  orderId: z.string().trim().min(3).max(60),
  productId: objectIdSchema,
});

export const myOrdersQuerySchema = z.object({
  status: optional(z.enum(ORDER_STATUS_VALUES)),
  page: optional(pageSchema),
  limit: optional(limitSchema(100, 10)),
});

export const adminOrdersQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(120)),
  status: optional(z.enum(ORDER_STATUS_VALUES)),
  paymentStatus: optional(z.enum(PAYMENT_STATUS_VALUES)),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

export const adminPaymentsQuerySchema = z.object({
  transactionId: optional(z.string().trim().min(1).max(120)),
  orderId: optional(z.string().trim().min(1).max(60)),
  status: optional(z.enum(PAYMENT_STATUS_VALUES)),
  gateway: optional(z.string().trim().min(1).max(40)),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});
