import { COMMISSION_RATE, SELLER_SHARE_RATE } from '../config/constants.js';

export function round2(value) {
  const n = Number(value) || 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Effective selling price: discountPrice when it is a valid discount, otherwise regularPrice. */
export function effectivePrice(product) {
  const regular = Number(product?.regularPrice) || 0;
  const discount = product?.discountPrice;
  if (discount !== null && discount !== undefined && Number(discount) >= 0 && Number(discount) < regular) {
    return round2(discount);
  }
  return round2(regular);
}

export function commissionOf(amount) {
  return round2((Number(amount) || 0) * COMMISSION_RATE);
}

export function sellerNetOf(amount) {
  return round2((Number(amount) || 0) * SELLER_SHARE_RATE);
}
