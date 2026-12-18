import { ApiError } from './ApiError.js';

/** Wraps async route handlers/controllers so rejected promises reach the error middleware. */
export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/** Standard success envelope: { success, message, data, meta? } */
export function ok(res, data, { status = 200, message = 'OK', meta } = {}) {
  const body = { success: true, message, data };
  if (meta !== undefined) body.meta = meta;
  return res.status(status).json(body);
}

/** Standard pagination metadata. */
export function paginationMeta(total, page, limit) {
  const safeTotal = Number(total) || 0;
  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / limit);
  return {
    page,
    limit,
    total: safeTotal,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1 && totalPages > 0,
  };
}

export function assertObjectIdString(value, message = 'Invalid id') {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) {
    throw ApiError.badRequest(message, 'INVALID_ID');
  }
  return value;
}
