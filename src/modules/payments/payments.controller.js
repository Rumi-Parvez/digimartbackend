import { env } from '../../config/env.js';
import { PAYMENT_GATEWAY } from '../../config/constants.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { ApiError } from '../../utils/ApiError.js';
import { logger } from '../../utils/logger.js';
import { isSslCommerzConfigured } from './sslcommerz.client.js';
import { isStripeConfigured } from './stripe.client.js';
import {
  cancelCheckoutPayment,
  createCheckoutSession,
  failCheckoutPayment,
  handleStripeWebhook,
  processSslCommerzCancel,
  processSslCommerzFailure,
  processSslCommerzIpn,
  processSslCommerzSuccess,
  resolveSslCommerzOrderId,
  verifyCheckoutPayment,
} from './payments.service.js';

const GATEWAY_LABELS = Object.freeze({
  [PAYMENT_GATEWAY.STRIPE]: 'Stripe',
  [PAYMENT_GATEWAY.SSLCOMMERZ]: 'SSLCommerz',
});

/** Public payment configuration (never exposes secret keys). */
export const paymentConfig = asyncHandler(async (req, res) => {
  const stripeEnabled = isStripeConfigured();
  const sslCommerzEnabled = isSslCommerzConfigured();

  const gateways = [
    {
      id: PAYMENT_GATEWAY.STRIPE,
      name: 'Stripe',
      enabled: stripeEnabled,
      mode: 'hosted_checkout',
      currencies: ['USD'],
      currency: 'USD',
      publishableKey: env.STRIPE_PUBLISHABLE_KEY || null,
      webhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET),
    },
    {
      id: PAYMENT_GATEWAY.SSLCOMMERZ,
      name: 'SSLCommerz',
      enabled: sslCommerzEnabled,
      mode: 'hosted_checkout',
      // SSLCommerz collects in Bangladeshi Taka; USD order totals are converted server-side.
      currencies: ['BDT'],
      currency: 'BDT',
      baseCurrency: 'USD',
      exchangeRate: env.SSLCOMMERZ.usdToBdtRate,
      sandbox: !env.SSLCOMMERZ.isLive,
    },
  ];

  // Legacy top-level fields stay populated for older clients: `enabled` means at least one
  // gateway is available and `provider` is the primary enabled gateway.
  const primary = stripeEnabled
    ? PAYMENT_GATEWAY.STRIPE
    : sslCommerzEnabled
      ? PAYMENT_GATEWAY.SSLCOMMERZ
      : PAYMENT_GATEWAY.STRIPE;

  return ok(
    res,
    {
      enabled: stripeEnabled || sslCommerzEnabled,
      provider: primary,
      mode: 'hosted_checkout',
      currency: 'USD',
      publishableKey: env.STRIPE_PUBLISHABLE_KEY || null,
      webhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET),
      gateways,
    },
    { message: 'Payment configuration fetched' },
  );
});

/** Buyer starts a hosted checkout (Stripe or SSLCommerz) for one of their unpaid orders. */
export const createCheckout = asyncHandler(async (req, res) => {
  const gateway = req.valid.body.gateway || PAYMENT_GATEWAY.STRIPE;
  const result = await createCheckoutSession({
    user: req.userDoc,
    orderId: req.valid.body.orderId,
    gateway,
  });
  const gatewayLabel = GATEWAY_LABELS[result.gateway] || GATEWAY_LABELS[gateway] || 'secure';
  const message = result.alreadyPaid
    ? 'This order is already paid.'
    : result.free
      ? 'Free order confirmed. Your download is ready.'
      : `Checkout session created. Redirecting to secure ${gatewayLabel} payment.`;
  return ok(res, result, { message });
});

/** Buyer returns from the hosted checkout; backend verifies with the gateway before settling. */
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

// ---------------------------------------------------------------------------
// SSLCommerz hosted checkout callbacks (browser POST/GET) and IPN (server-to-server)
// ---------------------------------------------------------------------------

/** SSLCommerz posts application/x-www-form-urlencoded fields; merge query for GET callbacks. */
function readCallbackPayload(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const query = req.query && typeof req.query === 'object' ? req.query : {};
  return { ...query, ...body };
}

function callbackTranId(payload) {
  return typeof payload?.tran_id === 'string' ? payload.tran_id.trim() : undefined;
}

/**
 * Browser callback path -> canonical result popup kind on the `/payment` page.
 * The frontend shows success/fail/cancel in a popup over `/payment`, never on separate
 * result page paths, and legacy paths redirect there client-side.
 */
const RESULT_KIND_BY_PATH = Object.freeze({
  '/payment/success': 'success',
  '/payment/failed': 'fail',
  '/payment/cancelled': 'cancel',
  // Legacy internal aliases.
  '/payment/fail': 'fail',
  '/payment/cancel': 'cancel',
});

function frontendResultUrl(path, params = {}) {
  const base = `${env.FRONTEND_URL.replace(/\/+$/, '')}/`;
  const kind = RESULT_KIND_BY_PATH[path] || 'fail';
  const url = new URL('payment', base);
  for (const [key, value] of Object.entries(params)) {
    if (key === 'result') continue;
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value).slice(0, 400));
  }
  url.searchParams.set('result', kind);
  return url.toString();
}

function redirectToFrontend(req, res, path, params) {
  const target = frontendResultUrl(path, params);
  const status = req.method === 'POST' ? 303 : 302;
  return res.redirect(status, target);
}

/**
 * SSLCommerz success_url: browser returns here after payment. The payment is settled only
 * after server-side validation; the browser is then redirected to the frontend result page.
 */
export const sslCommerzSuccess = asyncHandler(async (req, res) => {
  const payload = readCallbackPayload(req);
  const tranId = callbackTranId(payload);
  try {
    const result = await processSslCommerzSuccess(payload, { source: 'sslcommerz:success' });
    if (result.settled || result.paid) {
      return redirectToFrontend(req, res, '/payment/success', {
        orderId: result.orderId,
        gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      });
    }
    if (result.pending) {
      return redirectToFrontend(req, res, '/payment/success', {
        orderId: result.orderId,
        gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
        pending: '1',
      });
    }
    return redirectToFrontend(req, res, '/payment/failed', {
      orderId: result.orderId,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      reason: result.reason || 'We could not verify this SSLCommerz payment.',
    });
  } catch (err) {
    logger.warn(
      { errCode: err?.code, errMessage: err?.message, tranId },
      'SSLCommerz success callback could not be processed',
    );
    const orderId = tranId
      ? await resolveSslCommerzOrderId(tranId).catch(() => null)
      : null;
    // Transient verification errors: send the buyer to the confirmation page, which can
    // re-check the transaction status; the IPN will settle the order once validation succeeds.
    if (orderId && Number(err?.status) >= 500) {
      return redirectToFrontend(req, res, '/payment/success', {
        orderId,
        gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
        pending: '1',
      });
    }
    return redirectToFrontend(req, res, '/payment/failed', {
      orderId,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      reason: err?.isApiError ? err.message : 'We could not verify this SSLCommerz payment.',
    });
  }
});

/** SSLCommerz fail_url: browser returns here after a failed payment attempt. */
export const sslCommerzFail = asyncHandler(async (req, res) => {
  const payload = readCallbackPayload(req);
  const tranId = callbackTranId(payload);
  try {
    const result = await processSslCommerzFailure(payload, { source: 'sslcommerz:fail' });
    if (result.alreadyPaid && result.orderId) {
      return redirectToFrontend(req, res, '/payment/success', {
        orderId: result.orderId,
        gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      });
    }
    return redirectToFrontend(req, res, '/payment/failed', {
      orderId: result.orderId,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      reason: result.reason || 'The payment was declined or could not be completed by SSLCommerz.',
    });
  } catch (err) {
    logger.warn(
      { errCode: err?.code, errMessage: err?.message, tranId },
      'SSLCommerz fail callback could not be processed',
    );
    const orderId = tranId
      ? await resolveSslCommerzOrderId(tranId).catch(() => null)
      : null;
    return redirectToFrontend(req, res, '/payment/failed', {
      orderId,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      reason: err?.isApiError ? err.message : 'The payment could not be completed.',
    });
  }
});

/** SSLCommerz cancel_url: browser returns here after the buyer cancels the gateway page. */
export const sslCommerzCancel = asyncHandler(async (req, res) => {
  const payload = readCallbackPayload(req);
  const tranId = callbackTranId(payload);
  try {
    const result = await processSslCommerzCancel(payload, { source: 'sslcommerz:cancel' });
    if (result.alreadyPaid && result.orderId) {
      return redirectToFrontend(req, res, '/payment/success', {
        orderId: result.orderId,
        gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      });
    }
    return redirectToFrontend(req, res, '/payment/cancelled', {
      orderId: result.orderId,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      reason: result.reason || 'Checkout was cancelled before payment was completed.',
    });
  } catch (err) {
    logger.warn(
      { errCode: err?.code, errMessage: err?.message, tranId },
      'SSLCommerz cancel callback could not be processed',
    );
    const orderId = tranId
      ? await resolveSslCommerzOrderId(tranId).catch(() => null)
      : null;
    return redirectToFrontend(req, res, '/payment/cancelled', {
      orderId,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      reason: err?.isApiError ? err.message : 'Checkout was cancelled before payment was completed.',
    });
  }
});

/**
 * SSLCommerz IPN (Instant Payment Notification): server-to-server POST. Always validated
 * against the SSLCommerz API; responds 200 once handled so the gateway does not retry.
 */
export const sslCommerzIpn = asyncHandler(async (req, res) => {
  const payload = readCallbackPayload(req);
  const result = await processSslCommerzIpn(payload, { source: 'sslcommerz:ipn' });
  return res.status(200).json({ received: true, ...result });
});
