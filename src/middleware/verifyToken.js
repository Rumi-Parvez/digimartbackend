import { ApiError } from '../utils/ApiError.js';
import { extractSessionToken } from '../utils/tokens.js';
import { getUserBySessionToken } from '../services/auth.service.js';

/**
 * Verifies a Better Auth session independently (signed cookie HMAC + DB session lookup)
 * and attaches req.auth from verified database data only.
 */
export async function verifyToken(req, res, next) {
  try {
    const token = extractSessionToken(req);
    if (!token) {
      return next(ApiError.unauthorized('Authentication required. Please log in.', 'UNAUTHENTICATED'));
    }
    const { user, error } = await getUserBySessionToken(token);
    if (error) return next(error);
    req.auth = {
      userId: user.id,
      role: user.role,
      email: user.email,
      name: user.name,
      image: user.image || null,
    };
    req.userDoc = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

/** Same resolution as verifyToken, but guests continue unauthenticated (invalid tokens are ignored). */
export async function optionalAuth(req, res, next) {
  try {
    const token = extractSessionToken(req);
    if (!token) return next();
    const { user, error } = await getUserBySessionToken(token);
    if (!error && user) {
      req.auth = {
        userId: user.id,
        role: user.role,
        email: user.email,
        name: user.name,
        image: user.image || null,
      };
      req.userDoc = user;
    }
    return next();
  } catch {
    return next();
  }
}

/** Role gate — must run after verifyToken. Always 403 for authenticated users with the wrong role. */
export function verifyRole(...roles) {
  return (req, res, next) => {
    if (!req.auth) {
      return next(ApiError.unauthorized('Authentication required. Please log in.', 'UNAUTHENTICATED'));
    }
    if (!roles.includes(req.auth.role)) {
      return next(
        ApiError.forbidden(
          `Access denied. This resource requires one of the following roles: ${roles.join(', ')}.`,
          'FORBIDDEN_ROLE',
        ),
      );
    }
    return next();
  };
}

export const verifyAdmin = verifyRole('admin');
export const verifySeller = verifyRole('seller');
export const verifyBuyer = verifyRole('buyer');
