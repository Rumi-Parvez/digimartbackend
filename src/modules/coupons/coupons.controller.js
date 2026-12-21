import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import { COLLECTIONS } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { logActivity } from '../../utils/notify.js';
import { paging, searchRegex } from '../../utils/validators.js';
import {
  COUPON_TYPE,
  couponView,
  normalizeCouponCode,
  validateCouponForSubtotal,
} from './coupons.service.js';

function couponDocFromBody(body, existing = null) {
  const prev = existing?.meta || {};
  const meta = {
    code: normalizeCouponCode(body.code ?? prev.code),
    description: body.description ?? prev.description ?? '',
    discountType: body.discountType ?? prev.discountType,
    discountValue: body.discountValue ?? prev.discountValue,
    minOrderAmount: body.minOrderAmount !== undefined ? (body.minOrderAmount ?? 0) : (prev.minOrderAmount ?? 0),
    maxDiscountAmount: body.maxDiscountAmount !== undefined ? body.maxDiscountAmount : (prev.maxDiscountAmount ?? null),
    startsAt: body.startsAt !== undefined ? body.startsAt : (prev.startsAt ?? null),
    expiresAt: body.expiresAt !== undefined ? body.expiresAt : (prev.expiresAt ?? null),
    usageLimit: body.usageLimit !== undefined ? body.usageLimit : (prev.usageLimit ?? null),
    perUserLimit: body.perUserLimit ?? prev.perUserLimit ?? 1,
    active: body.active !== undefined ? body.active : (prev.active ?? true),
    usedCount: prev.usedCount ?? 0,
    usageByUser: prev.usageByUser || {},
    updatedAt: new Date(),
  };
  if (meta.discountType === 'percent' && Number(meta.discountValue) > 100) {
    throw ApiError.unprocessable('Percentage discount cannot exceed 100.', 'VALIDATION_ERROR', [
      { field: 'discountValue', message: 'Percentage discount cannot exceed 100.' },
    ]);
  }
  if (meta.startsAt && meta.expiresAt && new Date(meta.startsAt) >= new Date(meta.expiresAt)) {
    throw ApiError.unprocessable('Expiry date must be after the start date.', 'VALIDATION_ERROR', [
      { field: 'expiresAt', message: 'Expiry date must be after the start date.' },
    ]);
  }
  return meta;
}

// ---------------------------------------------------------------------------
// Buyer / public (authenticated) coupon validation for cart preview
// ---------------------------------------------------------------------------

export const validateCoupon = asyncHandler(async (req, res) => {
  const { code, subtotal } = req.valid.body;
  const { coupon, discount, code: normalized } = await validateCouponForSubtotal({
    code,
    userId: req.auth.userId,
    subtotal,
  });
  const m = coupon.meta || {};
  return ok(
    res,
    {
      code: normalized,
      description: m.description || '',
      discountType: m.discountType,
      discountValue: m.discountValue,
      discount,
      subtotal,
      totalAfterDiscount: Math.max(0, Math.round((subtotal - discount) * 100) / 100),
    },
    { message: 'Coupon applied.' },
  );
});

// ---------------------------------------------------------------------------
// Admin CRUD
// ---------------------------------------------------------------------------

export const adminListCoupons = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 20);
  const filter = { type: COUPON_TYPE };
  if (q.search) filter['meta.code'] = searchRegex(q.search.toUpperCase());
  if (q.active === 'true') filter['meta.active'] = { $ne: false };
  if (q.active === 'false') filter['meta.active'] = false;
  const coupons = col(COLLECTIONS.NOTIFICATION);
  const [items, total] = await Promise.all([
    coupons.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    coupons.countDocuments(filter),
  ]);
  return ok(res, items.map(couponView), {
    message: 'Coupons fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const adminCreateCoupon = asyncHandler(async (req, res) => {
  const body = req.valid.body;
  const meta = couponDocFromBody(body);
  const existing = await col(COLLECTIONS.NOTIFICATION).findOne({
    type: COUPON_TYPE,
    'meta.code': meta.code,
  });
  if (existing) {
    throw ApiError.conflict('A coupon with this code already exists.', 'COUPON_EXISTS');
  }
  const now = new Date();
  const doc = {
    userId: null,
    audience: 'admin',
    type: COUPON_TYPE,
    title: `Coupon ${meta.code}`,
    message: meta.description || '',
    link: null,
    meta,
    read: true,
    createdAt: now,
  };
  const result = await col(COLLECTIONS.NOTIFICATION).insertOne(doc);
  await logActivity({
    actor: req.auth,
    action: 'coupon.created',
    targetType: 'coupon',
    targetId: result.insertedId,
    title: 'Coupon created',
    message: `${req.auth.name} created coupon ${meta.code}.`,
    meta: { code: meta.code, discountType: meta.discountType, discountValue: meta.discountValue },
  });
  return ok(res, couponView({ ...doc, _id: result.insertedId }), {
    status: 201,
    message: 'Coupon created successfully.',
  });
});

export const adminUpdateCoupon = asyncHandler(async (req, res) => {
  const coupon = await col(COLLECTIONS.NOTIFICATION).findOne({
    _id: new ObjectId(req.valid.params.id),
    type: COUPON_TYPE,
  });
  if (!coupon) throw ApiError.notFound('Coupon not found.', 'COUPON_NOT_FOUND');

  const body = req.valid.body;
  if (Object.keys(body).length === 0) {
    throw ApiError.badRequest('No changes were provided.', 'NO_CHANGES');
  }
  const meta = couponDocFromBody(body, coupon);
  if (meta.code !== coupon.meta?.code) {
    const duplicate = await col(COLLECTIONS.NOTIFICATION).findOne({
      type: COUPON_TYPE,
      'meta.code': meta.code,
      _id: { $ne: coupon._id },
    });
    if (duplicate) throw ApiError.conflict('A coupon with this code already exists.', 'COUPON_EXISTS');
  }
  await col(COLLECTIONS.NOTIFICATION).updateOne(
    { _id: coupon._id },
    { $set: { title: `Coupon ${meta.code}`, message: meta.description || '', meta } },
  );
  await logActivity({
    actor: req.auth,
    action: 'coupon.updated',
    targetType: 'coupon',
    targetId: coupon._id,
    title: 'Coupon updated',
    message: `${req.auth.name} updated coupon ${meta.code}.`,
    meta: { code: meta.code, active: meta.active },
  });
  const fresh = await col(COLLECTIONS.NOTIFICATION).findOne({ _id: coupon._id });
  return ok(res, couponView(fresh), { message: 'Coupon updated successfully.' });
});

export const adminDeleteCoupon = asyncHandler(async (req, res) => {
  const coupon = await col(COLLECTIONS.NOTIFICATION).findOne({
    _id: new ObjectId(req.valid.params.id),
    type: COUPON_TYPE,
  });
  if (!coupon) throw ApiError.notFound('Coupon not found.', 'COUPON_NOT_FOUND');
  const usedCount = Number(coupon.meta?.usedCount) || 0;
  // Coupons already redeemed by buyers are deactivated rather than deleted so order
  // history keeps a resolvable code reference.
  if (usedCount > 0) {
    await col(COLLECTIONS.NOTIFICATION).updateOne(
      { _id: coupon._id },
      { $set: { 'meta.active': false, 'meta.updatedAt': new Date() } },
    );
  } else {
    await col(COLLECTIONS.NOTIFICATION).deleteOne({ _id: coupon._id });
  }
  await logActivity({
    actor: req.auth,
    action: usedCount > 0 ? 'coupon.deactivated' : 'coupon.deleted',
    targetType: 'coupon',
    targetId: coupon._id,
    title: usedCount > 0 ? 'Coupon deactivated' : 'Coupon deleted',
    message: `${req.auth.name} ${usedCount > 0 ? 'deactivated' : 'deleted'} coupon ${coupon.meta?.code}.`,
    meta: { code: coupon.meta?.code, usedCount },
  });
  return ok(
    res,
    { id: String(coupon._id), deactivated: usedCount > 0 },
    { message: usedCount > 0 ? 'Coupon deactivated (it has already been used).' : 'Coupon deleted.' },
  );
});
