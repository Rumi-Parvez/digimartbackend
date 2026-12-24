import crypto from 'node:crypto';
import { col } from '../../config/db.js';
import { env } from '../../config/env.js';
import {
  COLLECTIONS,
  NOTIFICATION_TYPES,
  ORDER_STATUS,
  PAYMENT_GATEWAY,
  PAYMENT_STATUS,
} from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { logger } from '../../utils/logger.js';
import { round2 } from '../../utils/money.js';
import { logActivity, notifyUserById } from '../../utils/notify.js';
import { buyerOrderView, settleOrderAsPaid } from '../orders/orders.service.js';
import { getSslCommerz } from './sslcommerz.client.js';
import { getStripe } from './stripe.client.js';

const STRIPE_CURRENCY = 'usd';
const MIN_CHECKOUT_AMOUNT_CENTS = 50;
const SSLCOMMERZ_SOURCE = 'sslcommerz';
const SSLCOMMERZ_VALID_STATUSES = new Set(['VALID', 'VALIDATED']);
const SSLCOMMERZ_BASE_CURRENCY = 'USD';
const SSLCOMMERZ_CURRENCY = 'BDT';

function toCents(amount) {
  return Math.round((Number(amount) || 0) * 100);
}

function truncate(value, max) {
  const str = String(value ?? '');
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

function requireStripe() {
  const stripe = getStripe();
  if (!stripe) {
    throw ApiError.serviceUnavailable(
      'Online payments are not configured yet. Please try again later.',
      'PAYMENT_GATEWAY_UNAVAILABLE',
    );
  }
  return stripe;
}

function normalizeStripeError(err) {
  if (err?.isApiError) return err;
  const message = err?.raw?.message || err?.message || 'Stripe request failed.';
  logger.error({ stripeType: err?.type, stripeCode: err?.code, message }, 'Stripe API error');
  return new ApiError(502, 'PAYMENT_PROVIDER_ERROR', `Payment provider error: ${message}`);
}

function requireSslCommerz() {
  const sslcz = getSslCommerz();
  if (!sslcz) {
    throw ApiError.serviceUnavailable(
      'SSLCommerz payments are not configured yet. Please choose another payment method or try again later.',
      'PAYMENT_GATEWAY_UNAVAILABLE',
    );
  }
  return sslcz;
}

function normalizeSslCommerzError(err) {
  if (err?.isApiError) return err;
  // The sslcommerz-lts client resolves with an Error object on network failures.
  const message = err?.message || 'SSLCommerz request failed.';
  logger.error({ message }, 'SSLCommerz API error');
  return new ApiError(502, 'PAYMENT_PROVIDER_ERROR', `Payment provider error: ${message}`);
}

// ---------------------------------------------------------------------------
// Stripe Checkout: create session
// ---------------------------------------------------------------------------

/**
 * Distribute an order's coupon discount (in integer cents) proportionally across paid items
 * so that the sum of Stripe line-item `unit_amount` values equals `targetTotalCents` exactly.
 * Never produces a negative line item and guarantees zero rounding drift.
 */
function allocateCouponAcrossItemsCents(paidItems, targetTotalCents) {
  const baseCentsList = paidItems.map((item) => toCents(item.unitPrice));
  const baseTotalCents = baseCentsList.reduce((sum, c) => sum + c, 0);
  if (baseTotalCents === targetTotalCents) return baseCentsList;

  const discountToAllocate = baseTotalCents - targetTotalCents;
  if (discountToAllocate <= 0) {
    return baseCentsList;
  }

  // Proportional floor allocation, then distribute leftover cents to the largest items.
  const rawShares = baseCentsList.map((c) => (discountToAllocate * c) / baseTotalCents);
  const floorShares = rawShares.map((s) => Math.floor(s));
  let remainder = discountToAllocate - floorShares.reduce((sum, s) => sum + s, 0);

  const indicesByFraction = rawShares
    .map((s, idx) => ({ idx, frac: s - Math.floor(s), base: baseCentsList[idx] }))
    .sort((a, b) => b.frac - a.frac || b.base - a.base);

  for (const { idx } of indicesByFraction) {
    if (remainder <= 0) break;
    if (floorShares[idx] < baseCentsList[idx]) {
      floorShares[idx] += 1;
      remainder -= 1;
    }
  }

  const adjusted = baseCentsList.map((base, idx) => Math.max(0, base - floorShares[idx]));
  // Safety pass in case any item hit 0 and remainder is still left.
  let diff = adjusted.reduce((sum, c) => sum + c, 0) - targetTotalCents;
  for (let i = 0; i < adjusted.length && diff !== 0; i += 1) {
    if (diff > 0 && adjusted[i] > 0) {
      const take = Math.min(adjusted[i], diff);
      adjusted[i] -= take;
      diff -= take;
    } else if (diff < 0) {
      adjusted[i] += -diff;
      diff = 0;
    }
  }
  return adjusted;
}

export async function createCheckoutSession({ user, orderId, gateway = PAYMENT_GATEWAY.STRIPE }) {
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId, buyerId: user.id });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');

  if (order.payment?.status === PAYMENT_STATUS.PAID || order.status === ORDER_STATUS.PAID) {
    return {
      alreadyPaid: true,
      free: false,
      url: null,
      sessionId: order.payment?.checkoutSessionId || null,
      gateway: order.payment?.gateway || null,
      orderId: order.orderId,
      order: buyerOrderView(order),
    };
  }
  if (order.status === ORDER_STATUS.REFUNDED || order.payment?.status === 'refunded') {
    throw ApiError.conflict('This order has been refunded and cannot be paid again.', 'ORDER_REFUNDED');
  }

  // Guard legacy duplicate unpaid orders: once any other paid order for this buyer covers a
  // product in this order, never let the duplicate be charged again.
  const orderProductIds = [
    ...new Set((order.items || []).map((item) => item.productId).filter(Boolean)),
  ];
  if (orderProductIds.length > 0) {
    const paidDuplicate = await orders.findOne(
      {
        buyerId: order.buyerId,
        orderId: { $ne: order.orderId },
        status: ORDER_STATUS.PAID,
        'payment.status': PAYMENT_STATUS.PAID,
        'items.productId': { $in: orderProductIds },
      },
      { projection: { orderId: 1 } },
    );
    if (paidDuplicate) {
      throw ApiError.conflict(
        `One or more products in this order are already purchased on paid order ${paidDuplicate.orderId}. This unpaid duplicate cannot be paid again.`,
        'PRODUCT_ALREADY_OWNED',
      );
    }
  }

  // Legacy/free pending orders: settle immediately without contacting a payment gateway.
  if (round2(order.totalAmount) <= 0) {
    const settled = await settleOrderAsPaid(order.orderId, {
      gateway: PAYMENT_GATEWAY.FREE,
      transactionId: `FREE-${order.orderId}`,
      amount: 0,
      gatewayMeta: { type: 'free_claim', verifiedBy: 'checkout' },
    });
    return {
      alreadyPaid: false,
      free: true,
      url: null,
      sessionId: null,
      gateway: PAYMENT_GATEWAY.FREE,
      orderId: order.orderId,
      order: buyerOrderView(settled.order),
    };
  }

  const total = round2(order.totalAmount);
  const amountCents = toCents(total);

  const paidItems = (order.items || []).filter((item) => round2(item.unitPrice) > 0);
  if (paidItems.length === 0) {
    throw ApiError.conflict('This order has no payable items.', 'NO_PAYABLE_ITEMS');
  }
  const lineTotalCents = paidItems.reduce((sum, item) => sum + toCents(item.unitPrice), 0);
  const couponDiscountCents = toCents(Math.max(0, round2(order.couponDiscount || 0)));
  const expectedAfterCouponCents = Math.max(0, lineTotalCents - couponDiscountCents);
  if (Math.abs(expectedAfterCouponCents - amountCents) > 1) {
    logger.error(
      { orderId: order.orderId, lineTotalCents, couponDiscountCents, expectedAfterCouponCents, amountCents },
      'Order totals could not be reconciled',
    );
    throw ApiError.conflict('Order totals could not be reconciled. Please create a new order.', 'ORDER_TOTAL_MISMATCH');
  }

  if (gateway === PAYMENT_GATEWAY.SSLCOMMERZ) {
    return createSslCommerzCheckout({ user, order });
  }
  if (gateway !== PAYMENT_GATEWAY.STRIPE) {
    throw ApiError.badRequest('Unsupported payment gateway.', 'UNSUPPORTED_PAYMENT_GATEWAY');
  }

  if (amountCents < MIN_CHECKOUT_AMOUNT_CENTS) {
    throw new ApiError(
      422,
      'AMOUNT_TOO_SMALL',
      'This order total is below the card processing minimum ($0.50). Please contact support.',
    );
  }

  const stripe = requireStripe();
  const successUrl = `${env.FRONTEND_URL}/payment?orderId=${encodeURIComponent(order.orderId)}&result=success&gateway=stripe&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${env.FRONTEND_URL}/payment?orderId=${encodeURIComponent(order.orderId)}&result=cancel&gateway=stripe&session_id={CHECKOUT_SESSION_ID}`;

  const adjustedUnitCents = allocateCouponAcrossItemsCents(paidItems, amountCents);
  const stripeLineItems = paidItems
    .map((item, idx) => {
      const unitAmount = adjustedUnitCents[idx];
      if (unitAmount <= 0) return null;
      const descriptionParts = [];
      if (item.sellerName) descriptionParts.push(`by ${item.sellerName}`);
      if (item.fileType) descriptionParts.push(String(item.fileType).toUpperCase());
      if (order.couponCode && unitAmount < toCents(item.unitPrice)) {
        descriptionParts.push(`Coupon ${order.couponCode} applied`);
      }
      descriptionParts.push('Digital download');
      return {
        quantity: 1,
        price_data: {
          currency: STRIPE_CURRENCY,
          unit_amount: unitAmount,
          product_data: {
            name: truncate(item.name || 'Digital product', 120),
            description: truncate(descriptionParts.join(' • '), 200),
          },
        },
      };
    })
    .filter(Boolean);

  if (stripeLineItems.length === 0) {
    throw ApiError.conflict('This order has no payable items after coupon discount.', 'NO_PAYABLE_ITEMS');
  }

  const sessionParams = {
    mode: 'payment',
    // Digimart handles its own pricing/fulfilment; opt out of Stripe Managed Payments
    // (which otherwise requires per-product tax codes before a session can be created).
    managed_payments: { enabled: false },
    line_items: stripeLineItems,
    customer_email: order.buyerEmail || undefined,
    client_reference_id: order.orderId,
    metadata: {
      orderId: order.orderId,
      buyerId: order.buyerId,
      ...(order.couponCode ? { couponCode: order.couponCode, couponDiscount: String(round2(order.couponDiscount || 0)) } : {}),
    },
    payment_intent_data: {
      description: order.couponCode
        ? `Digimart order ${order.orderId} (coupon ${order.couponCode})`
        : `Digimart order ${order.orderId}`,
      metadata: {
        orderId: order.orderId,
        buyerId: order.buyerId,
        ...(order.couponCode ? { couponCode: order.couponCode } : {}),
      },
    },
    success_url: successUrl,
    cancel_url: cancelUrl,
  };

  let session;
  try {
    session = await stripe.checkout.sessions.create(sessionParams);
  } catch (err) {
    throw normalizeStripeError(err);
  }
  if (!session?.id || !session?.url) {
    throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', 'Stripe did not return a checkout URL. Please try again.');
  }

  const now = new Date();
  const updated = await orders.findOneAndUpdate(
    { _id: order._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
    {
      $set: {
        status: ORDER_STATUS.PENDING,
        'payment.status': PAYMENT_STATUS.UNPAID,
        'payment.gateway': PAYMENT_GATEWAY.STRIPE,
        'payment.checkoutSessionId': session.id,
        'payment.failureReason': null,
        'payment.cancelReason': null,
        'payment.cancelledAt': null,
        'payment.gatewayMeta.checkoutSessionId': session.id,
        'payment.gatewayMeta.checkoutStatus': session.status || 'open',
        'payment.gatewayMeta.checkoutStartedAt': now.toISOString(),
        updatedAt: now,
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    const fresh = await orders.findOne({ orderId: order.orderId });
    const alreadyPaid = fresh?.payment?.status === PAYMENT_STATUS.PAID;
    return {
      alreadyPaid,
      free: false,
      url: null,
      sessionId: null,
      gateway: fresh?.payment?.gateway || PAYMENT_GATEWAY.STRIPE,
      orderId: order.orderId,
      order: fresh ? buyerOrderView(fresh) : null,
    };
  }

  return {
    alreadyPaid: false,
    free: false,
    url: session.url,
    sessionId: session.id,
    gateway: PAYMENT_GATEWAY.STRIPE,
    orderId: order.orderId,
    order: buyerOrderView(updated),
  };
}

// ---------------------------------------------------------------------------
// SSLCommerz hosted checkout: create transaction
// ---------------------------------------------------------------------------

function truncateField(value, max) {
  const str = String(value ?? '').trim();
  if (!str) return '';
  const clean = str.replace(/\s+/g, ' ');
  return clean.length > max ? clean.slice(0, max).trim() : clean;
}

function sslCommerzPhone(value) {
  const digits = String(value ?? '').replace(/[^\d]/g, '');
  return digits.length >= 10 ? digits.slice(0, 20) : '01700000000';
}

function generateSslCommerzTranId(orderId) {
  // SSLCommerz accepts up to 30 characters. Order IDs are PM-YYYYMMDD-XXXXXXXX (20 chars),
  // so the attempt suffix keeps every init call unique within 27 characters.
  return `${orderId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function createSslCommerzCheckout({ user, order }) {
  const sslcz = requireSslCommerz();
  const orders = col(COLLECTIONS.ORDER);
  const orderAmount = round2(order.totalAmount);
  const orderCurrency = String(order.currency || SSLCOMMERZ_BASE_CURRENCY).toUpperCase();
  if (orderCurrency !== SSLCOMMERZ_BASE_CURRENCY) {
    throw ApiError.conflict(
      'SSLCommerz checkout currently supports USD-priced orders only.',
      'UNSUPPORTED_ORDER_CURRENCY',
    );
  }
  // SSLCommerz collects Bangladeshi Taka. Convert the server-side USD order total to BDT;
  // the order itself stays in USD so sales, earnings and dashboards remain unchanged.
  const exchangeRate = env.SSLCOMMERZ.usdToBdtRate;
  const gatewayAmount = round2(orderAmount * exchangeRate);
  const currency = SSLCOMMERZ_CURRENCY;
  if (!(gatewayAmount > 0)) {
    throw ApiError.conflict('This order has no payable amount in BDT.', 'NO_PAYABLE_ITEMS');
  }
  const tranId = generateSslCommerzTranId(order.orderId);
  const callbacks = env.SSLCOMMERZ.callbacks;
  const items = order.items || [];
  const payableItems = items.filter((item) => round2(item.unitPrice) > 0);
  const productName = truncateField(
    payableItems.map((item) => item.name).filter(Boolean).join(', ') || 'DigiMart digital products',
    100,
  );
  const customerName = truncateField(order.buyerName || user?.name || 'DigiMart Customer', 50);
  const customerEmail = truncateField(order.buyerEmail || user?.email || 'customer@digimart.store', 80);
  const customerPhone = sslCommerzPhone(user?.phone);
  const numOfItem = items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);

  const initData = {
    total_amount: gatewayAmount,
    currency,
    tran_id: tranId,
    success_url: callbacks.success,
    fail_url: callbacks.fail,
    cancel_url: callbacks.cancel,
    ipn_url: callbacks.ipn,
    shipping_method: 'NO',
    product_name: productName,
    product_category: 'Digital Products',
    product_profile: 'general',
    cus_name: customerName,
    cus_email: customerEmail,
    cus_add1: 'N/A',
    cus_add2: 'N/A',
    cus_city: 'N/A',
    cus_state: 'N/A',
    cus_postcode: '1000',
    cus_country: 'Bangladesh',
    cus_phone: customerPhone,
    ship_name: customerName,
    ship_add1: 'N/A',
    ship_add2: 'N/A',
    ship_city: 'N/A',
    ship_state: 'N/A',
    ship_postcode: '1000',
    ship_country: 'Bangladesh',
    num_of_item: numOfItem,
    value_a: order.orderId,
    value_b: order.buyerId,
  };

  let apiResponse;
  try {
    apiResponse = await sslcz.init(initData);
  } catch (err) {
    throw normalizeSslCommerzError(err);
  }
  if (apiResponse instanceof Error) throw normalizeSslCommerzError(apiResponse);

  const gatewayUrl = typeof apiResponse?.GatewayPageURL === 'string' && /^https?:\/\//i.test(apiResponse.GatewayPageURL)
    ? apiResponse.GatewayPageURL
    : null;
  const providerStatus = String(apiResponse?.status || '').toUpperCase();
  if (!gatewayUrl || (providerStatus && providerStatus !== 'SUCCESS')) {
    const failedReason = truncateField(apiResponse?.failedreason || apiResponse?.failedReason || '', 200);
    logger.error(
      { orderId: order.orderId, providerStatus, failedReason },
      'SSLCommerz transaction init failed',
    );
    throw new ApiError(
      502,
      'PAYMENT_PROVIDER_ERROR',
      failedReason
        ? `SSLCommerz could not start checkout: ${failedReason}`
        : 'SSLCommerz did not return a checkout URL. Please try again or choose another payment method.',
    );
  }

  // Keep a history of every tran_id + BDT charge tried for this order. A late success
  // callback from an earlier attempt must still settle at that attempt's quoted BDT amount
  // (the buyer really paid), while fail/cancel callbacks only apply to the current attempt.
  const now = new Date();
  const previousTranIds = Array.isArray(order.payment?.gatewayMeta?.tranIds)
    ? order.payment.gatewayMeta.tranIds.filter((id) => typeof id === 'string' && id !== tranId)
    : order.payment?.gatewayMeta?.tranId
      ? [order.payment.gatewayMeta.tranId]
      : [];
  const tranIds = [...previousTranIds, tranId].slice(-10);
  const previousAttempts = Array.isArray(order.payment?.gatewayMeta?.attempts)
    ? order.payment.gatewayMeta.attempts.filter(
        (entry) => entry && typeof entry.tranId === 'string' && entry.tranId !== tranId,
      )
    : [];
  const attempts = [
    ...previousAttempts,
    {
      tranId,
      orderCurrency,
      orderAmount,
      gatewayCurrency: currency,
      gatewayAmount,
      exchangeRate,
      createdAt: now.toISOString(),
    },
  ].slice(-10);
  const updated = await orders.findOneAndUpdate(
    { _id: order._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
    {
      $set: {
        status: ORDER_STATUS.PENDING,
        'payment.status': PAYMENT_STATUS.UNPAID,
        'payment.gateway': PAYMENT_GATEWAY.SSLCOMMERZ,
        'payment.checkoutSessionId': tranId,
        'payment.failureReason': null,
        'payment.cancelReason': null,
        'payment.cancelledAt': null,
        // Replace gatewayMeta entirely so no Stripe-only fields linger from an earlier attempt.
        'payment.gatewayMeta': {
          gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
          tranId,
          tranIds,
          attempts,
          orderCurrency,
          orderAmount,
          gatewayCurrency: currency,
          gatewayAmount,
          exchangeRate,
          sessionKey: apiResponse.sessionkey ? String(apiResponse.sessionkey) : null,
          gatewayPageUrl: gatewayUrl,
          checkoutStatus: 'initiated',
          checkoutStartedAt: now.toISOString(),
        },
        updatedAt: now,
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    const fresh = await orders.findOne({ orderId: order.orderId });
    return {
      alreadyPaid: fresh?.payment?.status === PAYMENT_STATUS.PAID,
      free: false,
      url: null,
      sessionId: null,
      gateway: fresh?.payment?.gateway || PAYMENT_GATEWAY.SSLCOMMERZ,
      orderId: order.orderId,
      order: fresh ? buyerOrderView(fresh) : null,
    };
  }

  return {
    alreadyPaid: false,
    free: false,
    url: gatewayUrl,
    sessionId: tranId,
    gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
    orderId: order.orderId,
    gatewayAmount,
    gatewayCurrency: currency,
    exchangeRate,
    orderAmount,
    orderCurrency,
    order: buyerOrderView(updated),
  };
}

// ---------------------------------------------------------------------------
// Settle a verified paid Stripe Checkout Session (used by /verify and webhook)
// ---------------------------------------------------------------------------

async function settleFromStripeSession(session, { source }) {
  const orderId = session?.metadata?.orderId;
  if (!orderId) {
    logger.warn({ sessionId: session?.id, source }, 'Stripe session is missing orderId metadata');
    return { ignored: true, reason: 'missing_order_metadata' };
  }

  const orders = col(COLLECTIONS.ORDER);
  let order = await orders.findOne({ orderId });
  if (!order) {
    logger.warn({ orderId, sessionId: session?.id, source }, 'Stripe session references an unknown order');
    return { ignored: true, reason: 'order_not_found' };
  }
  if (session.metadata?.buyerId && session.metadata.buyerId !== order.buyerId) {
    logger.error({ orderId, sessionId: session.id, source }, 'Stripe session buyer does not match order buyer');
    return { ignored: true, reason: 'buyer_mismatch' };
  }
  if (session.payment_status !== 'paid') {
    return { ignored: true, reason: 'not_paid', order };
  }

  const expected = toCents(order.totalAmount);
  const paid = Number(session.amount_total);
  if (!Number.isFinite(paid) || paid !== expected) {
    logger.error({ orderId, sessionId: session.id, expected, paid, source }, 'Stripe amount mismatch - refusing to settle');
    throw ApiError.conflict(
      'The paid amount does not match this order total. Payment was flagged for review.',
      'PAYMENT_AMOUNT_MISMATCH',
    );
  }
  const currency = String(session.currency || '').toLowerCase();
  if (currency && currency !== STRIPE_CURRENCY) {
    logger.error({ orderId, sessionId: session.id, currency, source }, 'Stripe currency mismatch - refusing to settle');
    throw ApiError.conflict('The payment currency does not match this order.', 'PAYMENT_CURRENCY_MISMATCH');
  }
  if (order.payment?.status === PAYMENT_STATUS.PAID) {
    return { ignored: false, order, alreadyPaid: true };
  }
  if (order.status === ORDER_STATUS.REFUNDED || order.payment?.status === 'refunded') {
    logger.warn({ orderId, sessionId: session.id, source }, 'Paid Stripe session for a refunded order - ignoring');
    return { ignored: true, reason: 'order_refunded', order };
  }

  // A cancelled order can still be paid on an older open Stripe session. Because Stripe
  // confirms the money was captured, revive the order and fulfil it instead of losing the payment.
  if (order.status === ORDER_STATUS.CANCELLED || order.payment?.status === PAYMENT_STATUS.CANCELLED) {
    const revived = await orders.findOneAndUpdate(
      { _id: order._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
      {
        $set: {
          status: ORDER_STATUS.PENDING,
          'payment.status': PAYMENT_STATUS.UNPAID,
          'payment.cancelReason': null,
          'payment.cancelledAt': null,
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );
    if (revived) order = revived;
  }

  const paymentIntentId =
    typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null;
  const transactionId = paymentIntentId || session.id;

  const settled = await settleOrderAsPaid(order.orderId, {
    gateway: PAYMENT_GATEWAY.STRIPE,
    transactionId,
    amount: round2(paid / 100),
    paidAt: new Date(),
    gatewayMeta: {
      stripeSessionId: session.id,
      checkoutStatus: session.status || 'complete',
      paymentStatus: session.payment_status,
      paymentIntentId,
      amountTotal: paid,
      currency,
      customerEmail: session.customer_details?.email || order.buyerEmail || null,
      verifiedVia: source,
    },
  });

  return { ignored: false, order: settled.order, alreadyPaid: settled.alreadyPaid };
}

export async function verifyCheckoutPayment({ user, orderId, sessionId }) {
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId, buyerId: user.id });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');

  if (order.payment?.status === PAYMENT_STATUS.PAID) {
    return {
      order: buyerOrderView(order),
      paid: true,
      alreadyPaid: true,
      paymentStatus: PAYMENT_STATUS.PAID,
      gateway: order.payment?.gateway || null,
    };
  }

  if (order.payment?.gateway === PAYMENT_GATEWAY.SSLCOMMERZ) {
    return verifySslCommerzPayment({ order, sessionId });
  }

  const sid = sessionId || order.payment?.checkoutSessionId;
  if (!sid) {
    throw ApiError.conflict('No checkout session was found for this order. Please start payment again.', 'NO_ACTIVE_CHECKOUT');
  }

  const stripe = requireStripe();
  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sid);
  } catch (err) {
    throw normalizeStripeError(err);
  }
  if (!session?.metadata?.orderId || session.metadata.orderId !== order.orderId) {
    throw ApiError.conflict('This checkout session does not belong to this order.', 'SESSION_ORDER_MISMATCH');
  }
  if (session.metadata?.buyerId && session.metadata.buyerId !== user.id) {
    throw ApiError.conflict('This checkout session does not belong to this order.', 'SESSION_ORDER_MISMATCH');
  }

  if (session.payment_status !== 'paid') {
    return {
      order: buyerOrderView(order),
      paid: false,
      alreadyPaid: false,
      paymentStatus: order.payment?.status || PAYMENT_STATUS.UNPAID,
      stripePaymentStatus: session.payment_status || 'unpaid',
      sessionStatus: session.status || 'open',
    };
  }

  const result = await settleFromStripeSession(session, { source: 'verify_endpoint' });
  // The settlement result already carries the fresh order document; avoid another DB round-trip
  // on the buyer's return path from Stripe.
  const fresh = result.order || (await orders.findOne({ orderId }));
  return {
    order: buyerOrderView(fresh),
    paid: fresh?.payment?.status === PAYMENT_STATUS.PAID,
    alreadyPaid: Boolean(result.alreadyPaid),
    paymentStatus: fresh?.payment?.status || PAYMENT_STATUS.UNPAID,
    gateway: PAYMENT_GATEWAY.STRIPE,
  };
}

// ---------------------------------------------------------------------------
// Failure / cancellation transitions (buyer-reported or webhook-driven)
// ---------------------------------------------------------------------------

async function transitionUnpaidOrder(
  order,
  { orderStatus, paymentStatus, reason, sessionId, gateway, extraMeta = {} },
) {
  const orders = col(COLLECTIONS.ORDER);
  const now = new Date();
  const resolvedGateway =
    gateway || order.payment?.gateway || PAYMENT_GATEWAY.STRIPE;
  const set = {
    status: orderStatus,
    'payment.status': paymentStatus,
    'payment.gateway': resolvedGateway,
    'payment.failureReason': paymentStatus === PAYMENT_STATUS.FAILED ? reason || null : order.payment?.failureReason ?? null,
    'payment.cancelReason': paymentStatus === PAYMENT_STATUS.CANCELLED ? reason || null : order.payment?.cancelReason ?? null,
    'payment.cancelledAt': paymentStatus === PAYMENT_STATUS.CANCELLED ? now : null,
    updatedAt: now,
  };
  if (sessionId) {
    set['payment.checkoutSessionId'] = sessionId;
    if (resolvedGateway === PAYMENT_GATEWAY.STRIPE) {
      set['payment.gatewayMeta.stripeSessionId'] = sessionId;
    }
  }
  for (const [key, value] of Object.entries(extraMeta)) {
    set[`payment.gatewayMeta.${key}`] = value;
  }

  return orders.findOneAndUpdate(
    { _id: order._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
    { $set: set },
    { returnDocument: 'after' },
  );
}

async function notifyOrderStakeholders(order, kind, { reason, extraMeta = {} }) {
  const amount = round2(order.totalAmount);
  const currency = order.currency || 'USD';
  const safeReason = reason ? truncate(reason, 240) : null;
  const sellerIds = [...new Set((order.items || []).map((item) => item.sellerId).filter(Boolean))];
  const gateway = order.payment?.gateway || PAYMENT_GATEWAY.STRIPE;

  if (kind === 'failed') {
    const meta = {
      orderId: order.orderId,
      amount,
      currency,
      status: 'failed',
      gateway,
      transactionId: order.payment?.transactionId || null,
      reason: safeReason,
      ...extraMeta,
    };
    await notifyUserById(order.buyerId, {
      audience: 'buyer',
      type: NOTIFICATION_TYPES.PAYMENT_FAILED,
      title: 'Payment failed',
      message: `Payment for order ${order.orderId} (${amount.toFixed(2)} ${currency}) failed${safeReason ? `: ${safeReason}` : ''}. No amount was deducted. You can retry checkout anytime.`,
      link: `/payment?orderId=${encodeURIComponent(order.orderId)}&result=fail`,
      meta,
    });
    for (const sellerId of sellerIds) {
      await notifyUserById(sellerId, {
        audience: 'seller',
        type: NOTIFICATION_TYPES.PAYMENT_FAILED,
        title: 'Buyer payment failed',
        message: `Payment for order ${order.orderId} (${amount.toFixed(2)} ${currency}) containing your product(s) failed${safeReason ? `: ${safeReason}` : ''}. The buyer can retry checkout.`,
        link: '/dashboard/seller/sales',
        meta: { orderId: order.orderId, amount, currency, status: 'failed', reason: safeReason },
      });
    }
    await logActivity({
      actor: { userId: null, role: 'system', name: 'Payment gateway' },
      action: 'payment.failed',
      targetType: 'order',
      targetId: order.orderId,
      title: 'Payment failed',
      message: `Payment for order ${order.orderId} (${amount.toFixed(2)} ${currency}) failed${safeReason ? `: ${safeReason}` : ''}.`,
      meta,
    });
    return;
  }

  if (kind === 'cancelled') {
    const meta = {
      orderId: order.orderId,
      amount,
      currency,
      status: 'cancelled',
      gateway,
      reason: safeReason,
      ...extraMeta,
    };
    await notifyUserById(order.buyerId, {
      audience: 'buyer',
      type: NOTIFICATION_TYPES.PAYMENT_CANCELLED,
      title: 'Payment cancelled',
      message: `Checkout for order ${order.orderId} (${amount.toFixed(2)} ${currency}) was cancelled. No charge was made - you can resume payment anytime.`,
      link: `/payment?orderId=${encodeURIComponent(order.orderId)}`,
      meta,
    });
    for (const sellerId of sellerIds) {
      await notifyUserById(sellerId, {
        audience: 'seller',
        type: NOTIFICATION_TYPES.PAYMENT_CANCELLED,
        title: 'Buyer cancelled payment',
        message: `Buyer cancelled checkout for order ${order.orderId} (${amount.toFixed(2)} ${currency}). Each unpaid order stays open for a retry.`,
        link: '/dashboard/seller/sales',
        meta: { orderId: order.orderId, amount, currency, status: 'cancelled', reason: safeReason },
      });
    }
    await logActivity({
      actor: { userId: null, role: 'system', name: 'Payment gateway' },
      action: 'payment.cancelled',
      targetType: 'order',
      targetId: order.orderId,
      title: 'Payment cancelled',
      message: `Checkout for order ${order.orderId} (${amount.toFixed(2)} ${currency}) was cancelled before payment.`,
      meta,
    });
  }
}

export async function cancelCheckoutPayment({ user, orderId, sessionId, reason }) {
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId, buyerId: user.id });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');

  if (order.payment?.status === PAYMENT_STATUS.PAID || order.status === ORDER_STATUS.PAID) {
    return { order: buyerOrderView(order), cancelled: false, failed: false, alreadyPaid: true };
  }
  if (order.status === ORDER_STATUS.CANCELLED && order.payment?.status === PAYMENT_STATUS.CANCELLED) {
    return { order: buyerOrderView(order), cancelled: true, failed: false, alreadyPaid: false };
  }

  // A stale checkout attempt (old tab / old gateway callback) must never cancel a newer attempt.
  const currentCancelSession = order.payment?.checkoutSessionId || null;
  if (sessionId && currentCancelSession && sessionId !== currentCancelSession) {
    return { order: buyerOrderView(order), cancelled: false, failed: false, alreadyPaid: false, stale: true };
  }

  const cleanedReason = truncate(
    (reason || '').trim() || 'Checkout was cancelled before payment was completed.',
    260,
  );
  const updated = await transitionUnpaidOrder(order, {
    orderStatus: ORDER_STATUS.CANCELLED,
    paymentStatus: PAYMENT_STATUS.CANCELLED,
    reason: cleanedReason,
    sessionId: sessionId || order.payment?.checkoutSessionId || null,
    extraMeta: {
      cancelReason: cleanedReason,
      cancelReportedAt: new Date().toISOString(),
      source: 'buyer_cancel',
    },
  });

  if (!updated || updated.payment?.status === PAYMENT_STATUS.PAID) {
    const fresh = await orders.findOne({ orderId });
    return {
      order: buyerOrderView(fresh),
      cancelled: false,
      failed: false,
      alreadyPaid: fresh?.payment?.status === PAYMENT_STATUS.PAID,
    };
  }

  await notifyOrderStakeholders(updated, 'cancelled', { reason: cleanedReason });
  return { order: buyerOrderView(updated), cancelled: true, failed: false, alreadyPaid: false };
}

export async function failCheckoutPayment({ user, orderId, sessionId, reason }) {
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId, buyerId: user.id });
  if (!order) throw ApiError.notFound('Order not found.', 'ORDER_NOT_FOUND');

  if (order.payment?.status === PAYMENT_STATUS.PAID || order.status === ORDER_STATUS.PAID) {
    return { order: buyerOrderView(order), failed: false, cancelled: false, alreadyPaid: true };
  }
  if (order.status === ORDER_STATUS.FAILED && order.payment?.status === PAYMENT_STATUS.FAILED) {
    return { order: buyerOrderView(order), failed: true, cancelled: false, alreadyPaid: false };
  }

  // A stale checkout attempt (old tab / old gateway callback) must never fail a newer attempt.
  const currentFailSession = order.payment?.checkoutSessionId || null;
  if (sessionId && currentFailSession && sessionId !== currentFailSession) {
    return { order: buyerOrderView(order), failed: false, cancelled: false, alreadyPaid: false, stale: true };
  }

  const cleanedReason = truncate(
    (reason || '').trim() || 'The payment was declined or could not be completed.',
    260,
  );
  const updated = await transitionUnpaidOrder(order, {
    orderStatus: ORDER_STATUS.FAILED,
    paymentStatus: PAYMENT_STATUS.FAILED,
    reason: cleanedReason,
    sessionId: sessionId || order.payment?.checkoutSessionId || null,
    extraMeta: {
      failureReason: cleanedReason,
      failureReportedAt: new Date().toISOString(),
      source: 'buyer_fail',
    },
  });

  if (!updated || updated.payment?.status === PAYMENT_STATUS.PAID) {
    const fresh = await orders.findOne({ orderId });
    return {
      order: buyerOrderView(fresh),
      failed: false,
      cancelled: false,
      alreadyPaid: fresh?.payment?.status === PAYMENT_STATUS.PAID,
    };
  }

  await notifyOrderStakeholders(updated, 'failed', { reason: cleanedReason });
  return { order: buyerOrderView(updated), failed: true, cancelled: false, alreadyPaid: false };
}

// ---------------------------------------------------------------------------
// Stripe webhook (authoritative server-to-server notifications)
// ---------------------------------------------------------------------------

async function markFailedFromSession(session, reason, source) {
  const orderId = session?.metadata?.orderId;
  if (!orderId) return null;
  const orders = col(COLLECTIONS.ORDER);
  const order = await orders.findOne({ orderId });
  if (!order) return null;
  if (order.payment?.status === PAYMENT_STATUS.PAID) return null;
  if (order.status === ORDER_STATUS.FAILED && order.payment?.status === PAYMENT_STATUS.FAILED) return null;

  // Ignore stale events from an old session when the buyer already started a newer checkout.
  const currentSessionId = order.payment?.checkoutSessionId;
  if (currentSessionId && session.id && currentSessionId !== session.id) {
    logger.info({ orderId, staleSessionId: session.id, currentSessionId, source }, 'Ignoring stale session failure event');
    return null;
  }

  const updated = await transitionUnpaidOrder(order, {
    orderStatus: ORDER_STATUS.FAILED,
    paymentStatus: PAYMENT_STATUS.FAILED,
    reason,
    sessionId: session.id || null,
    extraMeta: {
      failureReason: reason,
      failureReportedAt: new Date().toISOString(),
      source,
      stripeSessionStatus: session.status || null,
      stripePaymentStatus: session.payment_status || null,
    },
  });
  if (!updated || updated.payment?.status === PAYMENT_STATUS.PAID) return null;
  await notifyOrderStakeholders(updated, 'failed', { reason, extraMeta: { source } });
  return updated;
}

export async function handleStripeWebhook({ rawBody, signature, parsedBody }) {
  const stripe = requireStripe();
  let event;

  if (env.STRIPE_WEBHOOK_SECRET) {
    if (!signature) throw ApiError.badRequest('Missing Stripe signature header.', 'MISSING_WEBHOOK_SIGNATURE');
    if (!rawBody || !rawBody.length) throw ApiError.badRequest('Missing raw webhook payload.', 'INVALID_WEBHOOK_PAYLOAD');
    try {
      event = stripe.webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
    } catch (err) {
      logger.warn({ message: err?.message }, 'Stripe webhook signature verification failed');
      throw new ApiError(400, 'INVALID_WEBHOOK_SIGNATURE', 'Stripe webhook signature is invalid.');
    }
  } else {
    // Development fallback when STRIPE_WEBHOOK_SECRET is not configured: the payload is untrusted,
    // so every referenced checkout session is re-fetched and verified directly with Stripe below.
    if (!parsedBody || typeof parsedBody !== 'object' || typeof parsedBody.type !== 'string') {
      throw ApiError.badRequest('Invalid webhook payload.', 'INVALID_WEBHOOK_PAYLOAD');
    }
    event = parsedBody;
  }

  const type = event.type;
  const handledTypes = new Set([
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'checkout.session.async_payment_failed',
    'checkout.session.expired',
  ]);
  if (!handledTypes.has(type)) {
    return { received: true, handled: false, type };
  }

  const object = event.data?.object || {};
  const sessionId = object.id;
  if (!sessionId) throw ApiError.badRequest('Webhook event is missing a checkout session id.', 'INVALID_WEBHOOK_PAYLOAD');

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch (err) {
    throw normalizeStripeError(err);
  }

  if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    if (session.payment_status !== 'paid') {
      return { received: true, handled: true, type, settled: false, reason: 'awaiting_payment' };
    }
    const result = await settleFromStripeSession(session, { source: `webhook:${type}` });
    return {
      received: true,
      handled: true,
      type,
      settled: !result.ignored,
      alreadyPaid: Boolean(result.alreadyPaid),
      orderId: session.metadata?.orderId || null,
    };
  }

  if (type === 'checkout.session.async_payment_failed') {
    const reason = 'The payment failed or was declined by the payment provider.';
    const order = await markFailedFromSession(session, reason, `webhook:${type}`);
    return {
      received: true,
      handled: true,
      type,
      failed: Boolean(order),
      orderId: session.metadata?.orderId || null,
    };
  }

  // checkout.session.expired
  const reason = 'The checkout session expired before payment was completed.';
  const order = await markFailedFromSession(session, reason, `webhook:${type}`);
  return {
    received: true,
    handled: true,
    type,
    failed: Boolean(order),
    orderId: session.metadata?.orderId || null,
  };
}

// ---------------------------------------------------------------------------
// SSLCommerz verification, settlement, callbacks and IPN
// ---------------------------------------------------------------------------

function cleanCallbackValue(value) {
  if (Array.isArray(value)) return cleanCallbackValue(value[0]);
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

async function findOrderBySslCommerzTranId(tranId) {
  if (!tranId) return null;
  const orders = col(COLLECTIONS.ORDER);
  return orders.findOne({
    $or: [
      { 'payment.gatewayMeta.tranIds': tranId },
      { 'payment.gatewayMeta.tranId': tranId },
      { 'payment.checkoutSessionId': tranId, 'payment.gateway': PAYMENT_GATEWAY.SSLCOMMERZ },
    ],
  });
}

/**
 * SSLCommerz returns both the original (sent) amount/currency and the settlement
 * amount/currency. Prefer the original fields (`currency_type` / `currency_amount`)
 * so we compare what we asked SSLCommerz to collect (BDT) like for like.
 */
function extractSslCommerzChargedAmounts(validation) {
  const hasCurrencyType = Boolean(cleanCallbackValue(validation?.currency_type));
  const rawAmount =
    validation?.currency_amount !== undefined &&
    validation?.currency_amount !== null &&
    validation?.currency_amount !== ''
      ? validation.currency_amount
      : validation?.amount;
  const amount = Number(rawAmount);
  const currency = cleanCallbackValue(
    hasCurrencyType ? validation.currency_type : validation?.currency,
  ).toUpperCase();
  return { amount, currency, valid: Number.isFinite(amount) && Boolean(currency) };
}

/**
 * Resolve what a specific SSLCommerz tran_id was initialized to collect. Each attempt is
 * stored with its own BDT amount/rate so a late success callback still matches its quote.
 * Legacy attempts (created before BDT conversion) fall back to the USD order total.
 */
function resolveSslCommerzExpectedCharge(order, tranId) {
  const meta = order.payment?.gatewayMeta;
  const orderAmount = round2(order.totalAmount);
  const orderCurrency = String(order.currency || SSLCOMMERZ_BASE_CURRENCY).toUpperCase();
  const attempts = Array.isArray(meta?.attempts) ? meta.attempts : [];
  const matched =
    attempts.find((entry) => entry && cleanCallbackValue(entry.tranId) === tranId) ||
    (cleanCallbackValue(meta?.tranId) === tranId ? meta : null);

  if (matched) {
    const gatewayCurrency = cleanCallbackValue(matched.gatewayCurrency).toUpperCase();
    const gatewayAmount = Number(matched.gatewayAmount);
    const exchangeRate = Number(matched.exchangeRate);
    if (gatewayCurrency && Number.isFinite(gatewayAmount) && gatewayAmount > 0) {
      return {
        orderAmount,
        orderCurrency,
        gatewayAmount: round2(gatewayAmount),
        gatewayCurrency,
        exchangeRate: Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : null,
      };
    }
  }

  return {
    orderAmount,
    orderCurrency,
    gatewayAmount: orderAmount,
    gatewayCurrency: orderCurrency,
    exchangeRate: null,
  };
}

async function settleVerifiedSslCommerz({ order, tranId, validation, payload, source }) {
  const validationStatus = cleanCallbackValue(validation?.status).toUpperCase();
  if (!SSLCOMMERZ_VALID_STATUSES.has(validationStatus)) {
    throw new ApiError(409, 'PAYMENT_NOT_VALID', 'SSLCommerz has not validated this payment.');
  }
  if (cleanCallbackValue(validation?.tran_id) !== tranId) {
    logger.error(
      { orderId: order.orderId, tranId, validatedTranId: validation?.tran_id, source },
      'SSLCommerz validated a different transaction id',
    );
    throw new ApiError(409, 'TRANSACTION_MISMATCH', 'SSLCommerz transaction reference mismatch.');
  }

  const expected = resolveSslCommerzExpectedCharge(order, tranId);
  const orderAmount = expected.orderAmount;
  const orderCurrency = expected.orderCurrency;
  const expectedGatewayAmount = expected.gatewayAmount;
  const expectedGatewayCurrency = expected.gatewayCurrency;
  const charged = extractSslCommerzChargedAmounts(validation);
  if (!charged.valid) {
    throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', 'SSLCommerz validation response is incomplete.');
  }
  if (round2(charged.amount) !== expectedGatewayAmount) {
    logger.error(
      {
        orderId: order.orderId,
        tranId,
        expectedAmount: expectedGatewayAmount,
        expectedCurrency: expectedGatewayCurrency,
        paidAmount: charged.amount,
        paidCurrency: charged.currency,
        source,
      },
      'SSLCommerz amount mismatch - refusing to settle',
    );
    throw ApiError.conflict(
      'The paid amount does not match this order total. Payment was flagged for review.',
      'PAYMENT_AMOUNT_MISMATCH',
    );
  }
  if (charged.currency !== expectedGatewayCurrency) {
    logger.error(
      {
        orderId: order.orderId,
        tranId,
        expectedCurrency: expectedGatewayCurrency,
        paidCurrency: charged.currency,
        source,
      },
      'SSLCommerz currency mismatch - refusing to settle',
    );
    throw ApiError.conflict(
      'The payment currency does not match this order. Payment was flagged for review.',
      'PAYMENT_CURRENCY_MISMATCH',
    );
  }

  const orders = col(COLLECTIONS.ORDER);
  let current = order;
  if (current.payment?.status === PAYMENT_STATUS.PAID) {
    return { ignored: false, order: current, alreadyPaid: true };
  }
  if (current.status === ORDER_STATUS.REFUNDED || current.payment?.status === 'refunded') {
    logger.warn({ orderId: current.orderId, tranId, source }, 'Valid SSLCommerz payment for a refunded order - ignoring');
    return { ignored: true, reason: 'order_refunded', order: current };
  }

  // A cancelled order can still be paid (the buyer completed payment on an open SSLCommerz
  // page after cancelling here). Money was captured, so revive and fulfil the order.
  if (current.status === ORDER_STATUS.CANCELLED || current.payment?.status === PAYMENT_STATUS.CANCELLED) {
    const revived = await orders.findOneAndUpdate(
      { _id: current._id, 'payment.status': { $ne: PAYMENT_STATUS.PAID } },
      {
        $set: {
          status: ORDER_STATUS.PENDING,
          'payment.status': PAYMENT_STATUS.UNPAID,
          'payment.cancelReason': null,
          'payment.cancelledAt': null,
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after' },
    );
    if (revived) current = revived;
  }

  const valId = cleanCallbackValue(validation?.val_id) || cleanCallbackValue(payload?.val_id) || null;
  const bankTranId =
    cleanCallbackValue(validation?.bank_tran_id) || cleanCallbackValue(payload?.bank_tran_id) || null;
  const transactionId = bankTranId || valId || tranId;
  const existingTranIds = Array.isArray(current.payment?.gatewayMeta?.tranIds)
    ? current.payment.gatewayMeta.tranIds.filter((id) => typeof id === 'string')
    : [];
  const tranIds = [...new Set([...existingTranIds, cleanCallbackValue(current.payment?.gatewayMeta?.tranId), tranId].filter(Boolean))].slice(-10);

  const settled = await settleOrderAsPaid(current.orderId, {
    gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
    transactionId,
    // Keep the order/payment accounting amount in the base order currency (USD); the BDT
    // amount actually collected by SSLCommerz is recorded alongside it in gatewayMeta.
    amount: orderAmount,
    paidAt: new Date(),
    gatewayMeta: {
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      tranId,
      tranIds,
      sslcommerzTranId: tranId,
      valId,
      bankTranId,
      status: validationStatus,
      amount: orderAmount,
      currency: orderCurrency,
      orderAmount,
      orderCurrency,
      currencyType: charged.currency,
      gatewayAmount: round2(charged.amount),
      gatewayCurrency: charged.currency,
      expectedGatewayAmount,
      expectedGatewayCurrency,
      exchangeRate: expected.exchangeRate,
      settlementAmount: validation?.store_amount ?? null,
      settlementCurrency: validation?.currency || null,
      cardType: validation?.card_type || null,
      cardBrand: validation?.card_brand || null,
      cardIssuer: validation?.card_issuer || null,
      cardIssuerCountry: validation?.card_issuer_country || null,
      riskLevel: validation?.risk_level ?? null,
      riskTitle: validation?.risk_title || null,
      validatedOn: validation?.validated_on || null,
      customerEmail: current.buyerEmail || null,
      verifiedVia: source,
    },
  });

  return { ignored: false, order: settled.order, alreadyPaid: settled.alreadyPaid };
}

async function recordSslCommerzTransition(order, kind, { reason, tranId, source, extra = {} }) {
  const isCancel = kind === 'cancelled';
  const currentTranId =
    order.payment?.gatewayMeta?.tranId || order.payment?.checkoutSessionId || null;

  // Failure/cancel notices from an outdated attempt must not disturb the current attempt.
  if (tranId && currentTranId && tranId !== currentTranId) {
    logger.info(
      { orderId: order.orderId, tranId, currentTranId, source, kind },
      'Ignoring stale SSLCommerz callback',
    );
    return null;
  }
  if (order.payment?.status === PAYMENT_STATUS.PAID || order.status === ORDER_STATUS.PAID) {
    return null;
  }
  const alreadyInState = isCancel
    ? order.status === ORDER_STATUS.CANCELLED && order.payment?.status === PAYMENT_STATUS.CANCELLED
    : order.status === ORDER_STATUS.FAILED && order.payment?.status === PAYMENT_STATUS.FAILED;
  if (alreadyInState) return order;

  const cleanedReason = truncate(reason, 260);
  const nowIso = new Date().toISOString();
  const updated = await transitionUnpaidOrder(order, {
    orderStatus: isCancel ? ORDER_STATUS.CANCELLED : ORDER_STATUS.FAILED,
    paymentStatus: isCancel ? PAYMENT_STATUS.CANCELLED : PAYMENT_STATUS.FAILED,
    reason: cleanedReason,
    sessionId: tranId || currentTranId,
    gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
    extraMeta: {
      source,
      ...(isCancel ? { cancelReportedAt: nowIso } : { failureReportedAt: nowIso }),
      ...extra,
    },
  });
  if (!updated || updated.payment?.status === PAYMENT_STATUS.PAID) return null;

  await notifyOrderStakeholders(updated, isCancel ? 'cancelled' : 'failed', {
    reason: cleanedReason,
    extraMeta: { source, gateway: PAYMENT_GATEWAY.SSLCOMMERZ },
  });
  return updated;
}

/**
 * Verify + settle a successful SSLCommerz callback (browser success_url POST or IPN).
 * The callback body is only a hint: the payment is settled solely from the
 * server-to-server validation API response, after matching tran_id, amount and currency.
 */
export async function processSslCommerzSuccess(payload, { source = 'sslcommerz:success' } = {}) {
  const tranId = cleanCallbackValue(payload?.tran_id);
  const valId = cleanCallbackValue(payload?.val_id);
  if (!tranId) {
    throw new ApiError(400, 'INVALID_SSLCOMMERZ_CALLBACK', 'Missing SSLCommerz transaction id.');
  }
  const order = await findOrderBySslCommerzTranId(tranId);
  if (!order) {
    logger.warn({ tranId, source }, 'SSLCommerz callback references an unknown transaction');
    return { ignored: true, reason: 'order_not_found', tranId, orderId: null, settled: false, paid: false };
  }
  if (order.payment?.status === PAYMENT_STATUS.PAID) {
    return {
      ignored: false,
      alreadyPaid: true,
      settled: true,
      paid: true,
      orderId: order.orderId,
      order: buyerOrderView(order),
    };
  }
  if (!valId) {
    const reason = 'SSLCommerz did not return a validation reference for this payment.';
    const failed = await recordSslCommerzTransition(order, 'failed', { reason, tranId, source });
    return {
      ignored: false,
      settled: false,
      paid: false,
      failed: Boolean(failed),
      reason,
      orderId: order.orderId,
      order: buyerOrderView(failed || order),
    };
  }

  const sslcz = requireSslCommerz();
  let validation;
  try {
    validation = await sslcz.validate({ val_id: valId });
  } catch (err) {
    throw normalizeSslCommerzError(err);
  }
  if (validation instanceof Error) throw normalizeSslCommerzError(validation);
  if (!validation || typeof validation !== 'object') {
    throw new ApiError(502, 'PAYMENT_PROVIDER_ERROR', 'SSLCommerz returned an invalid validation response.');
  }

  const validationStatus = cleanCallbackValue(validation.status).toUpperCase();
  if (validationStatus === 'PENDING') {
    return {
      ignored: false,
      settled: false,
      paid: false,
      pending: true,
      gatewayStatus: 'pending',
      orderId: order.orderId,
      order: buyerOrderView(order),
    };
  }
  if (!SSLCOMMERZ_VALID_STATUSES.has(validationStatus)) {
    logger.warn(
      { orderId: order.orderId, tranId, validationStatus, source },
      'SSLCommerz validation was not successful',
    );
    const reason =
      validationStatus === 'INVALID_TRANSACTION'
        ? 'SSLCommerz could not validate this transaction.'
        : `SSLCommerz rejected the payment (status: ${validationStatus || 'unknown'}).`;
    const failed = await recordSslCommerzTransition(order, 'failed', {
      reason,
      tranId,
      source,
      extra: { validationStatus: validationStatus || 'unknown' },
    });
    return {
      ignored: false,
      settled: false,
      paid: false,
      failed: Boolean(failed),
      reason,
      orderId: order.orderId,
      order: buyerOrderView(failed || order),
    };
  }

  try {
    const settled = await settleVerifiedSslCommerz({ order, tranId, validation, payload, source });
    const fresh = settled.order || (await col(COLLECTIONS.ORDER).findOne({ orderId: order.orderId }));
    return {
      ignored: Boolean(settled.ignored),
      alreadyPaid: Boolean(settled.alreadyPaid),
      settled: !settled.ignored,
      paid: fresh?.payment?.status === PAYMENT_STATUS.PAID,
      orderId: order.orderId,
      order: fresh ? buyerOrderView(fresh) : null,
    };
  } catch (err) {
    if (
      err?.isApiError &&
      (err.code === 'PAYMENT_AMOUNT_MISMATCH' || err.code === 'PAYMENT_CURRENCY_MISMATCH')
    ) {
      const reason =
        err.code === 'PAYMENT_AMOUNT_MISMATCH'
          ? 'The paid amount did not match this order total. Payment was flagged for review.'
          : 'The payment currency did not match this order. Payment was flagged for review.';
      const failed = await recordSslCommerzTransition(order, 'failed', {
        reason,
        tranId,
        source,
        extra: { flagged: true, mismatch: err.code },
      });
      return {
        ignored: false,
        settled: false,
        paid: false,
        failed: Boolean(failed),
        reason,
        orderId: order.orderId,
        order: buyerOrderView(failed || order),
      };
    }
    throw err;
  }
}

export async function processSslCommerzFailure(payload, { source = 'sslcommerz:fail' } = {}) {
  const tranId = cleanCallbackValue(payload?.tran_id);
  if (!tranId) {
    throw new ApiError(400, 'INVALID_SSLCOMMERZ_CALLBACK', 'Missing SSLCommerz transaction id.');
  }
  const order = await findOrderBySslCommerzTranId(tranId);
  if (!order) {
    return { ignored: true, reason: 'order_not_found', tranId, orderId: null, failed: false };
  }
  if (order.payment?.status === PAYMENT_STATUS.PAID) {
    return {
      ignored: false,
      alreadyPaid: true,
      failed: false,
      orderId: order.orderId,
      order: buyerOrderView(order),
    };
  }
  const rawReason =
    cleanCallbackValue(payload?.error) ||
    cleanCallbackValue(payload?.failedreason) ||
    cleanCallbackValue(payload?.status);
  const reason = truncate(
    rawReason && !/^(failed|fail|unpaid)$/i.test(rawReason)
      ? rawReason
      : 'The payment was declined or could not be completed by SSLCommerz.',
    260,
  );
  const updated = await recordSslCommerzTransition(order, 'failed', { reason, tranId, source });
  const currentTranId =
    order.payment?.gatewayMeta?.tranId || order.payment?.checkoutSessionId || null;
  return {
    ignored: !updated,
    stale: !updated && Boolean(currentTranId && currentTranId !== tranId),
    alreadyPaid: false,
    failed: Boolean(updated),
    reason,
    orderId: order.orderId,
    order: buyerOrderView(updated || order),
  };
}

export async function processSslCommerzCancel(payload, { source = 'sslcommerz:cancel' } = {}) {
  const tranId = cleanCallbackValue(payload?.tran_id);
  if (!tranId) {
    throw new ApiError(400, 'INVALID_SSLCOMMERZ_CALLBACK', 'Missing SSLCommerz transaction id.');
  }
  const order = await findOrderBySslCommerzTranId(tranId);
  if (!order) {
    return { ignored: true, reason: 'order_not_found', tranId, orderId: null, cancelled: false };
  }
  if (order.payment?.status === PAYMENT_STATUS.PAID) {
    return {
      ignored: false,
      alreadyPaid: true,
      cancelled: false,
      orderId: order.orderId,
      order: buyerOrderView(order),
    };
  }
  const reason = truncate(
    cleanCallbackValue(payload?.error) ||
      'Checkout was cancelled in SSLCommerz before payment was completed.',
    260,
  );
  const updated = await recordSslCommerzTransition(order, 'cancelled', { reason, tranId, source });
  const currentTranId =
    order.payment?.gatewayMeta?.tranId || order.payment?.checkoutSessionId || null;
  return {
    ignored: !updated,
    stale: !updated && Boolean(currentTranId && currentTranId !== tranId),
    alreadyPaid: false,
    cancelled: Boolean(updated),
    reason,
    orderId: order.orderId,
    order: buyerOrderView(updated || order),
  };
}

async function verifySslCommerzTransaction({ order, sessionId, source }) {
  const tranId =
    sessionId || order.payment?.gatewayMeta?.tranId || order.payment?.checkoutSessionId || null;
  if (!tranId) {
    throw ApiError.conflict(
      'No SSLCommerz transaction was found for this order. Please start payment again.',
      'NO_ACTIVE_CHECKOUT',
    );
  }
  const sslcz = requireSslCommerz();
  let query;
  try {
    query = await sslcz.transactionQueryByTransactionId({ tran_id: tranId });
  } catch (err) {
    throw normalizeSslCommerzError(err);
  }
  if (query instanceof Error) throw normalizeSslCommerzError(query);

  const elements = Array.isArray(query?.element)
    ? query.element
    : query?.element && typeof query.element === 'object'
      ? [query.element]
      : [];
  const element =
    elements.find((entry) => cleanCallbackValue(entry?.tran_id) === tranId) || elements[0] || null;
  const readFresh = async () => {
    const fresh = await col(COLLECTIONS.ORDER).findOne({ orderId: order.orderId });
    const doc = fresh || order;
    const paid = doc.payment?.status === PAYMENT_STATUS.PAID;
    return { doc, paid };
  };

  if (!element) {
    const { doc, paid } = await readFresh();
    return {
      order: buyerOrderView(doc),
      paid,
      alreadyPaid: paid,
      paymentStatus: doc.payment?.status || PAYMENT_STATUS.UNPAID,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      gatewayStatus: 'not_found',
    };
  }

  const status = cleanCallbackValue(element.status).toUpperCase();
  if (!SSLCOMMERZ_VALID_STATUSES.has(status)) {
    const { doc, paid } = await readFresh();
    return {
      order: buyerOrderView(doc),
      paid,
      alreadyPaid: paid,
      paymentStatus: doc.payment?.status || PAYMENT_STATUS.UNPAID,
      gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
      gatewayStatus: status ? status.toLowerCase() : 'unknown',
    };
  }
  if (cleanCallbackValue(element.tran_id) !== tranId) {
    throw ApiError.conflict(
      'The gateway returned a different transaction reference.',
      'TRANSACTION_MISMATCH',
    );
  }

  const settled = await settleVerifiedSslCommerz({
    order,
    tranId,
    validation: element,
    payload: {},
    source,
  });
  const { doc, paid } = await readFresh();
  return {
    order: buyerOrderView(doc),
    paid,
    alreadyPaid: Boolean(settled.alreadyPaid) && paid,
    paymentStatus: doc.payment?.status || PAYMENT_STATUS.UNPAID,
    gateway: PAYMENT_GATEWAY.SSLCOMMERZ,
    gatewayStatus: status.toLowerCase(),
  };
}

async function verifySslCommerzPayment({ order, sessionId }) {
  const currentTranId =
    order.payment?.gatewayMeta?.tranId || order.payment?.checkoutSessionId || null;
  const tranId = sessionId || currentTranId;
  if (!tranId) {
    throw ApiError.conflict(
      'No SSLCommerz transaction was found for this order. Please start payment again.',
      'NO_ACTIVE_CHECKOUT',
    );
  }
  const knownTranIds = new Set(
    [...(order.payment?.gatewayMeta?.tranIds || []), currentTranId].filter(Boolean),
  );
  if (!knownTranIds.has(tranId)) {
    throw ApiError.conflict(
      'This payment session does not belong to this order.',
      'SESSION_ORDER_MISMATCH',
    );
  }
  return verifySslCommerzTransaction({ order, sessionId: tranId, source: 'verify_endpoint' });
}

/**
 * Server-to-server IPN entry point. A FAILED/CANCELLED status updates the order
 * accordingly; anything else is treated as a success claim and only settled after
 * validation (directly when val_id is present, otherwise via transaction query).
 */
export async function processSslCommerzIpn(payload, { source = 'sslcommerz:ipn' } = {}) {
  const tranId = cleanCallbackValue(payload?.tran_id);
  if (!tranId) {
    throw new ApiError(400, 'INVALID_SSLCOMMERZ_CALLBACK', 'Missing SSLCommerz transaction id.');
  }
  const status = cleanCallbackValue(payload?.status).toUpperCase();
  if (status === 'FAILED') return processSslCommerzFailure(payload, { source });
  if (status === 'CANCELLED' || status === 'CANCELED') {
    return processSslCommerzCancel(payload, { source });
  }
  if (cleanCallbackValue(payload?.val_id)) return processSslCommerzSuccess(payload, { source });

  const order = await findOrderBySslCommerzTranId(tranId);
  if (!order) {
    return { ignored: true, reason: 'order_not_found', tranId, orderId: null, settled: false, paid: false };
  }
  if (order.payment?.status === PAYMENT_STATUS.PAID) {
    return { ignored: false, alreadyPaid: true, settled: true, paid: true, orderId: order.orderId };
  }
  const verified = await verifySslCommerzTransaction({ order, sessionId: tranId, source });
  return { ...verified, settled: verified.paid, tranId, orderId: order.orderId };
}

/** Resolve an order id for a tran_id (used only to pick the right redirect page). */
export async function resolveSslCommerzOrderId(tranId) {
  const order = await findOrderBySslCommerzTranId(cleanCallbackValue(tranId));
  return order?.orderId || null;
}
