import { Router } from 'express';
import { verifyBuyer, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  cancelPayment,
  createCheckout,
  failPayment,
  paymentConfig,
  sslCommerzCancel,
  sslCommerzFail,
  sslCommerzIpn,
  sslCommerzSuccess,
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

// SSLCommerz hosted-checkout callbacks. They cannot carry our auth cookie, so they are
// unauthenticated and verified against the SSLCommerz validation / transaction APIs.
// GET routes are registered too in case the gateway redirects with query parameters.
paymentsRouter.post('/sslcommerz/success', sslCommerzSuccess);
paymentsRouter.get('/sslcommerz/success', sslCommerzSuccess);
paymentsRouter.post('/sslcommerz/fail', sslCommerzFail);
paymentsRouter.get('/sslcommerz/fail', sslCommerzFail);
paymentsRouter.post('/sslcommerz/cancel', sslCommerzCancel);
paymentsRouter.get('/sslcommerz/cancel', sslCommerzCancel);
paymentsRouter.post('/sslcommerz/ipn', sslCommerzIpn);
paymentsRouter.get('/sslcommerz/ipn', sslCommerzIpn);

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
