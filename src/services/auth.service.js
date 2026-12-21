import { ObjectId } from 'mongodb';

import { COLLECTIONS, ROLE_VALUES, ROLES } from '../config/constants.js';
import { col } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Better Auth 1.7's MongoDB adapter stores the user's primary key as an ObjectId `_id`
 * (and `session.userId` as that ObjectId), while seeded/legacy app users use a string
 * `id`. Resolve both shapes without trusting anything from the client.
 */
function sessionUserFilter(userId) {
  if (userId instanceof ObjectId) {
    return { $or: [{ _id: userId }, { id: userId.toHexString() }] };
  }
  if (typeof userId === 'string' && userId) {
    const or = [{ id: userId }];
    if (ObjectId.isValid(userId) && /^[a-f0-9]{24}$/i.test(userId)) {
      or.push({ _id: new ObjectId(userId) });
    }
    return { $or: or };
  }
  return null;
}

function resolveUserId(user) {
  if (!user) return undefined;
  return user.id || (user._id ? String(user._id) : undefined);
}

/** Ensures existing Better Auth users get safe Digimart defaults without ever elevating privileges. */
export async function ensureUserDefaults(user) {
  if (!user) return user;
  const updates = {};
  if (!user.id && user._id) updates.id = String(user._id);
  if (!ROLE_VALUES.includes(user.role)) updates.role = ROLES.BUYER; // missing/invalid role always falls back to buyer
  if (typeof user.blocked !== 'boolean') updates.blocked = false;
  if (!Array.isArray(user.cart)) updates.cart = [];
  if (!Array.isArray(user.wishlist)) updates.wishlist = [];
  if (!Array.isArray(user.following)) updates.following = [];
  if (Object.keys(updates).length === 0) return user;
  updates.updatedAt = new Date();
  await col(COLLECTIONS.USER).updateOne({ _id: user._id }, { $set: updates });
  return { ...user, ...updates };
}

/**
 * Resolve a Better Auth session token into a verified Digimart user.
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

  const userFilter = sessionUserFilter(session.userId);
  if (!userFilter) {
    return { error: ApiError.unauthorized('No account is associated with this session.', 'INVALID_SESSION') };
  }
  let user = await col(COLLECTIONS.USER).findOne(userFilter);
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
    id: resolveUserId(user),
    name: user.name,
    email: user.email,
    image: user.image || null,
    role: user.role || ROLES.BUYER,
    phone: user.phone || null,
    bio: user.bio || null,
    storeName: user.storeName || null,
    storeDescription: user.storeDescription || null,
    sellerVerified: Boolean(user.sellerVerified),
    sellerVerificationStatus: user.sellerVerification?.status || null,
    followingCount: Array.isArray(user.following) ? user.following.length : 0,
    blocked: Boolean(user.blocked),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    ...extra,
  };
}

/** Safe user representation for admin tables. */
export function adminUserView(user) {
  return {
    id: resolveUserId(user),
    name: user.name,
    email: user.email,
    image: user.image || null,
    role: user.role || ROLES.BUYER,
    blocked: Boolean(user.blocked),
    sellerVerified: Boolean(user.sellerVerified),
    phone: user.phone || null,
    bio: user.bio || null,
    storeName: user.storeName || null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
