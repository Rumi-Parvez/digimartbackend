import { rateLimit } from 'express-rate-limit';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

const common = {
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (req, res, next) =>
    next(ApiError.tooMany('Too many requests. Please slow down and try again later.')),
};

/** Global API limiter (skipped in tests). */
export const globalLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  limit: env.RATE_LIMIT_MAX,
  skip: () => env.IS_TEST,
});

/** Stricter limiter for mutating requests (POST/PATCH/PUT/DELETE). */
export const writeLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  limit: env.RATE_LIMIT_WRITE_MAX,
  skip: (req) => env.IS_TEST || ['GET', 'HEAD', 'OPTIONS'].includes(req.method),
});
