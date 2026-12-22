import { z } from 'zod';

const orderIdField = z.string().trim().min(3, 'Order id is required').max(60);

const optionalSessionId = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? undefined : v),
  z.string().trim().min(3).max(200).optional(),
);

const optionalReason = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? undefined : v),
  z.string().trim().min(2).max(280).optional(),
);

export const checkoutBodySchema = z
  .object({
    orderId: orderIdField,
    gateway: z.enum(['stripe', 'sslcommerz']).optional(),
  })
  .strict();

export const verifyBodySchema = z
  .object({
    orderId: orderIdField,
    sessionId: optionalSessionId,
  })
  .strict();

export const cancelBodySchema = z
  .object({
    orderId: orderIdField,
    sessionId: optionalSessionId,
    reason: optionalReason,
  })
  .strict();

export const failBodySchema = z
  .object({
    orderId: orderIdField,
    sessionId: optionalSessionId,
    reason: optionalReason,
  })
  .strict();
