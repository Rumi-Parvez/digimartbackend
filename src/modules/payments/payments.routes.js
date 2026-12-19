import { Router } from 'express';
import { verifyBuyer, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  cancelPayment,
  createCheckout,
  failPayment,
  paymentConfig,
  stripeWebhook,
  verifyPayment,
} from './payments.controller.js';
import {
  cancelBodySchema,
  checkoutBodySchema,
  failBodySchema,
  verifyBodySchema,
} from './payments.validation.js';

/** Payments: mounted at /api/v1/payments */
export const paymentsRouter = Router();

// Stripe webhook must stay unauthenticated (verified by signature / Stripe API re-fetch).
paymentsRouter.post('/webhook', stripeWebhook);

// Public payment config (no secrets).
paymentsRouter.get('/config', paymentConfig);

// Buyer-only hosted checkout lifecycle. Purchases/downloads are buyer-only.
paymentsRouter.post(
  '/checkout',
  verifyToken,
  verifyBuyer,
  validate({ body: checkoutBodySchema }),
  createCheckout,
);
paymentsRouter.post(
  '/verify',
  verifyToken,
  verifyBuyer,
  validate({ body: verifyBodySchema }),
  verifyPayment,
);
paymentsRouter.post(
  '/cancel',
  verifyToken,
  verifyBuyer,
  validate({ body: cancelBodySchema }),
  cancelPayment,
);
paymentsRouter.post(
  '/fail',
  verifyToken,
  verifyBuyer,
  validate({ body: failBodySchema }),
  failPayment,
);
