import { col } from '../../config/db.js';
import { COLLECTIONS } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { round2 } from '../../utils/money.js';

/**
 * Coupons are stored in the existing `notification` collection
 * (`type: 'coupon'`, `audience: 'admin'`) — no additional collection is created.
 * All validation and discount math happens on the server.
 */
export const COUPON_TYPE = 'coupon';

export function normalizeCouponCode(value) {
  return String(value || '').trim().toUpperCase();
}

/** MongoDB map keys cannot contain `.` or start with `$`. */
function usageKey(userId) {
  return String(userId || '').replace(/[.$]/g, '_');
}

export function couponView(doc) {
  const m = doc.meta || {};
  const now = Date.now();
  const expiresAt = m.expiresAt || null;
  const usageLimit = m.usageLimit ?? null;
  const usedCount = Number(m.usedCount) || 0;
  return {
    id: String(doc._id),
    code: m.code,
    description: m.description || '',
    discountType: m.discountType,
    discountValue: m.discountValue,
    minOrderAmount: Number(m.minOrderAmount) || 0,
    maxDiscountAmount: m.maxDiscountAmount ?? null,
    startsAt: m.startsAt || null,
    expiresAt,
    usageLimit,
    perUserLimit: Number(m.perUserLimit) || 1,
    active: m.active !== false,
    usedCount,
    remainingUses: usageLimit === null ? null : Math.max(0, usageLimit - usedCount),
    expired: Boolean(expiresAt && new Date(expiresAt).getTime() < now),
    createdAt: doc.createdAt,
    updatedAt: m.updatedAt || doc.createdAt,
  };
}

/** Server-side discount computation for a payable amount. Never returns more than the subtotal. */
export function computeCouponDiscount(couponDoc, subtotal) {
  const base = Math.max(0, Number(subtotal) || 0);
  const m = couponDoc?.meta || {};
  let discount = 0;
  if (m.discountType === 'percent') {
    discount = (base * (Number(m.discountValue) || 0)) / 100;
    const cap = m.maxDiscountAmount;
    if (cap !== null && cap !== undefined && Number(cap) > 0) {
      discount = Math.min(discount, Number(cap));
    }
  } else {
    discount = Number(m.discountValue) || 0;
  }
  return round2(Math.min(Math.max(0, discount), base));
}

/**
 * Validate a coupon code against the current subtotal + user and compute the discount.
 * Throws ApiError(422, COUPON_*) with a user-safe message when not applicable.
 */
export async function validateCouponForSubtotal({ code, userId, subtotal }) {
  const normalized = normalizeCouponCode(code);
  if (!normalized || normalized.length < 2 || normalized.length > 32) {
    throw ApiError.unprocessable('Enter a valid coupon code.', 'COUPON_INVALID');
  }
  const doc = await col(COLLECTIONS.NOTIFICATION).findOne({
    type: COUPON_TYPE,
    'meta.code': normalized,
  });
  if (!doc) {
    throw ApiError.unprocessable('This coupon code is not valid.', 'COUPON_INVALID');
  }

  const m = doc.meta || {};
  const now = new Date();
  if (m.active === false) {
    throw ApiError.unprocessable('This coupon is no longer active.', 'COUPON_INACTIVE');
  }
  if (m.startsAt && new Date(m.startsAt).getTime() > now.getTime()) {
    throw ApiError.unprocessable('This coupon is not active yet.', 'COUPON_NOT_STARTED');
  }
  if (m.expiresAt && new Date(m.expiresAt).getTime() < now.getTime()) {
    throw ApiError.unprocessable('This coupon has expired.', 'COUPON_EXPIRED');
  }

  const base = round2(Math.max(0, Number(subtotal) || 0));
  const minOrder = Number(m.minOrderAmount) || 0;
  if (base < minOrder) {
    throw ApiError.unprocessable(
      `This coupon requires a minimum order of $${minOrder.toFixed(2)}.`,
      'COUPON_MIN_ORDER',
    );
  }

  if (m.usageLimit !== null && m.usageLimit !== undefined) {
    if ((Number(m.usedCount) || 0) >= Number(m.usageLimit)) {
      throw ApiError.unprocessable('This coupon has reached its usage limit.', 'COUPON_USAGE_LIMIT');
    }
  }

  if (userId) {
    const perUserLimit = Number(m.perUserLimit) || 1;
    const usedByUser = Number(m.usageByUser?.[usageKey(userId)] || 0);
    if (usedByUser >= perUserLimit) {
      throw ApiError.unprocessable(
        'You have already used this coupon the maximum number of times.',
        'COUPON_USER_LIMIT',
      );
    }
  }

  const discount = computeCouponDiscount(doc, base);
  return { coupon: doc, code: normalized, discount };
}

/**
 * Atomically reserve one use of a coupon (called when a pending order with a coupon is
 * created). The filter re-checks limits at write time so concurrent orders cannot
 * exceed the usage limit.
 */
export async function reserveCouponUsage({ couponDoc, userId }) {
  const key = usageKey(userId);
  const usagePath = `meta.usageByUser.${key}`;
  const m = couponDoc.meta || {};
  const perUserLimit = Number(m.perUserLimit) || 1;
  const filter = {
    _id: couponDoc._id,
    'meta.active': { $ne: false },
    $or: [{ [usagePath]: { $exists: false } }, { [usagePath]: { $lt: perUserLimit } }],
  };
  if (m.usageLimit !== null && m.usageLimit !== undefined) {
    filter['meta.usedCount'] = { $lt: Number(m.usageLimit) };
  }
  const res = await col(COLLECTIONS.NOTIFICATION).updateOne(filter, {
    $inc: { 'meta.usedCount': 1, [usagePath]: 1 },
    $set: { 'meta.updatedAt': new Date() },
  });
  if (res.modifiedCount !== 1) {
    throw ApiError.unprocessable(
      'This coupon is no longer available. Please review your order and try again.',
      'COUPON_UNAVAILABLE',
    );
  }
}

/** Release a previously reserved coupon use (pending order cancelled before payment). */
export async function releaseCouponUsage({ code, userId }) {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return;
  const key = usageKey(userId);
  const usagePath = `meta.usageByUser.${key}`;
  const coupon = await col(COLLECTIONS.NOTIFICATION).findOne(
    { type: COUPON_TYPE, 'meta.code': normalized },
    { projection: { _id: 1, 'meta.usedCount': 1, [usagePath]: 1 } },
  );
  if (!coupon) return;
  const usedByUser = Number(coupon.meta?.usageByUser?.[key] || 0);
  if (usedByUser > 0) {
    await col(COLLECTIONS.NOTIFICATION).updateOne(
      { _id: coupon._id, 'meta.usedCount': { $gt: 0 }, [usagePath]: { $gt: 0 } },
      { $inc: { 'meta.usedCount': -1, [usagePath]: -1 } },
    );
    return;
  }
  await col(COLLECTIONS.NOTIFICATION).updateOne(
    { _id: coupon._id, 'meta.usedCount': { $gt: 0 } },
    { $inc: { 'meta.usedCount': -1 } },
  );
}
