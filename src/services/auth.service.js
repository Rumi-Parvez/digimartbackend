import { col } from '../config/db.js';
import { COLLECTIONS, ROLE_VALUES, ROLES } from '../config/constants.js';
import { ApiError } from '../utils/ApiError.js';

/** Ensures existing Better Auth users get safe PixelMart defaults without ever elevating privileges. */
export async function ensureUserDefaults(user) {
  if (!user) return user;
  const updates = {};
  if (!ROLE_VALUES.includes(user.role)) updates.role = ROLES.BUYER; // missing/invalid role always falls back to buyer
  if (typeof user.blocked !== 'boolean') updates.blocked = false;
  if (!Array.isArray(user.cart)) updates.cart = [];
  if (!Array.isArray(user.wishlist)) updates.wishlist = [];
  if (Object.keys(updates).length === 0) return user;
  updates.updatedAt = new Date();
  await col(COLLECTIONS.USER).updateOne({ _id: user._id }, { $set: updates });
  return { ...user, ...updates };
}

/**
 * Resolve a Better Auth session token into a verified PixelMart user.
 * The role is always read from the database user document — never from the client.
 */
export async function getUserBySessionToken(token) {
  if (!token) return { error: ApiError.unauthorized('Authentication required', 'UNAUTHENTICATED') };

  const session = await col(COLLECTIONS.SESSION).findOne({ token });
  if (!session) {
    return { error: ApiError.unauthorized('Invalid session. Please log in again.', 'INVALID_SESSION') };
  }
  const expiresAt = session.expiresAt ? new Date(session.expiresAt) : null;
  if (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    return { error: ApiError.unauthorized('Your session has expired. Please log in again.', 'SESSION_EXPIRED') };
  }

  let user = await col(COLLECTIONS.USER).findOne({ id: session.userId });
  if (!user) {
    return { error: ApiError.unauthorized('No account is associated with this session.', 'INVALID_SESSION') };
  }
  user = await ensureUserDefaults(user);

  if (user.blocked === true) {
    return {
      error: new ApiError(403, 'ACCOUNT_BLOCKED', 'Your account has been blocked by an administrator.'),
    };
  }

  return { user, session };
}

/** Safe user representation for the authenticated user themself. */
export function selfUser(user, extra = {}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image || null,
    role: user.role || ROLES.BUYER,
    phone: user.phone || null,
    bio: user.bio || null,
    storeName: user.storeName || null,
    storeDescription: user.storeDescription || null,
    blocked: Boolean(user.blocked),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    ...extra,
  };
}

/** Safe user representation for admin tables. */
export function adminUserView(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image || null,
    role: user.role || ROLES.BUYER,
    blocked: Boolean(user.blocked),
    phone: user.phone || null,
    bio: user.bio || null,
    storeName: user.storeName || null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
