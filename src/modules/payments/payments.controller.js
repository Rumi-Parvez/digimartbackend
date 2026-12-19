import { env } from '../../config/env.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { ApiError } from '../../utils/ApiError.js';
import { isStripeConfigured } from './stripe.client.js';
import {
  cancelCheckoutPayment,
  createCheckoutSession,
  failCheckoutPayment,
  handleStripeWebhook,
  verifyCheckoutPayment,
} from './payments.service.js';

/** Public payment configuration (never exposes secret keys). */
export const paymentConfig = asyncHandler(async (req, res) => {
  return ok(
    res,
    {
      enabled: isStripeConfigured(),
      provider: 'stripe',
      mode: 'hosted_checkout',
      currency: 'USD',
      publishableKey: env.STRIPE_PUBLISHABLE_KEY || null,
      webhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET),
    },
    { message: 'Payment configuration fetched' },
  );
});

/** Buyer starts a hosted Stripe Checkout session for one of their unpaid orders. */
export const createCheckout = asyncHandler(async (req, res) => {
  const result = await createCheckoutSession({
    user: req.userDoc,
    orderId: req.valid.body.orderId,
  });
  const message = result.alreadyPaid
    ? 'This order is already paid.'
    : result.free
      ? 'Free order confirmed. Your download is ready.'
      : 'Checkout session created. Redirecting to secure payment.';
  return ok(res, result, { message });
});

/** Buyer returns from Stripe; backend verifies the session directly with Stripe before settling. */
export const verifyPayment = asyncHandler(async (req, res) => {
  const result = await verifyCheckoutPayment({
    user: req.userDoc,
    orderId: req.valid.body.orderId,
    sessionId: req.valid.body.sessionId,
  });
  const message = result.paid
    ? 'Payment verified successfully.'
    : 'Payment has not been completed yet.';
  return ok(res, result, { message });
});

/** Buyer cancelled the hosted checkout page. Records cancellation + notifications. */
export const cancelPayment = asyncHandler(async (req, res) => {
  const result = await cancelCheckoutPayment({
    user: req.userDoc,
    orderId: req.valid.body.orderId,
    sessionId: req.valid.body.sessionId,
    reason: req.valid.body.reason,
  });
  return ok(res, result, {
    message: result.alreadyPaid
      ? 'This order was already paid.'
      : result.cancelled
        ? 'Payment cancelled. No charge was made.'
        : 'Nothing to cancel.',
  });
});

/** Buyer reached the failure state (declined / error). Records failure + notifications. */
export const failPayment = asyncHandler(async (req, res) => {
  const result = await failCheckoutPayment({
    user: req.userDoc,
    orderId: req.valid.body.orderId,
    sessionId: req.valid.body.sessionId,
    reason: req.valid.body.reason,
  });
  return ok(res, result, {
    message: result.alreadyPaid
      ? 'This order was already paid.'
      : result.failed
        ? 'Payment failure recorded. You can retry checkout.'
        : 'Nothing to record.',
  });
});

/**
 * Stripe webhook endpoint. Mounted without buyer auth; verified either by the Stripe
 * signature (STRIPE_WEBHOOK_SECRET) or by re-fetching the session from Stripe's API.
 */
export const stripeWebhook = asyncHandler(async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
  let parsedBody = null;
  if (rawBody) {
    try {
      parsedBody = JSON.parse(rawBody.toString('utf8'));
    } catch {
      parsedBody = null;
    }
  } else if (req.body && typeof req.body === 'object') {
    parsedBody = req.body;
  }

  const signature = req.headers['stripe-signature'];
  if (env.STRIPE_WEBHOOK_SECRET && (!rawBody || rawBody.length === 0)) {
    throw ApiError.badRequest('Missing raw webhook payload.', 'INVALID_WEBHOOK_PAYLOAD');
  }

  const result = await handleStripeWebhook({
    rawBody,
    signature: typeof signature === 'string' ? signature : undefined,
    parsedBody,
  });

  return res.status(200).json({ received: true, ...result });
});
