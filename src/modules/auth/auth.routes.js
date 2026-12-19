import { Router } from 'express';
import { col } from '../../config/db.js';
import { COLLECTIONS, ROLES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { validate } from '../../middleware/validate.js';
import { verifyToken } from '../../middleware/verifyToken.js';
import { selfUser } from '../../services/auth.service.js';
import { logActivity } from '../../utils/notify.js';
import { selectRoleSchema } from './auth.validation.js';

const ROLE_SELECTION_WINDOW_MS = 15 * 60 * 1000;

async function sessionInfo(req, res) {
  const user = req.userDoc;
  const unreadNotifications = await col(COLLECTIONS.NOTIFICATION).countDocuments({
    userId: user.id,
    read: false,
    type: { $nin: ['activity', 'blog_post', 'withdrawal_request', 'contact_message'] },
  });
  return ok(
    res,
    {
      user: selfUser(user),
      counts: {
        unreadNotifications,
        cart: (user.cart || []).length,
        wishlist: (user.wishlist || []).length,
      },
    },
    { message: 'Authenticated' },
  );
}

/**
 * Apply the account type chosen on the registration page.
 * Better Auth always creates accounts as buyer; a freshly registered buyer may pick seller here.
 * Only buyer/seller are accepted, the choice is only open right after sign-up, and admin can never be chosen.
 */
async function selectInitialRole(req, res) {
  const requestedRole = req.valid.body.role;
  const user = req.userDoc;

  if (requestedRole === ROLES.BUYER) {
    return ok(res, { user: selfUser(user) }, { message: 'Buyer account is active.' });
  }

  if (user.role === ROLES.ADMIN) {
    throw ApiError.forbidden(
      'Admin accounts cannot be changed through registration.',
      'ADMIN_ROLE_PROTECTED',
    );
  }
  if (user.role === ROLES.SELLER) {
    return ok(res, { user: selfUser(user) }, { message: 'Seller account is already active.' });
  }

  const createdAt = user.createdAt ? new Date(user.createdAt) : null;
  const ageMs =
    createdAt && !Number.isNaN(createdAt.getTime()) ? Date.now() - createdAt.getTime() : Infinity;
  if (ageMs > ROLE_SELECTION_WINDOW_MS) {
    throw ApiError.forbidden(
      'Role selection is only available right after sign-up. Please apply to become a seller from your buyer dashboard.',
      'ROLE_SELECTION_EXPIRED',
    );
  }

  const now = new Date();
  const filter = user._id ? { _id: user._id } : { id: req.auth.userId };
  await col(COLLECTIONS.USER).updateOne(filter, {
    $set: { role: ROLES.SELLER, updatedAt: now },
  });
  const fresh = (await col(COLLECTIONS.USER).findOne(filter)) || {
    ...user,
    role: ROLES.SELLER,
    updatedAt: now,
  };

  await logActivity({
    actor: req.auth,
    action: 'seller.account_registered',
    targetType: 'user',
    targetId: req.auth.userId,
    title: 'Seller account registered directly',
    message: `${req.auth.name} (${req.auth.email}) created a seller account during registration.`,
    meta: { userId: req.auth.userId, role: ROLES.SELLER },
  });

  return ok(res, { user: selfUser(fresh) }, { message: 'Seller account is ready. Welcome to DigiMart!' });
}

export const authRouter = Router();
authRouter.get('/me', verifyToken, asyncHandler(sessionInfo));
authRouter.get('/session', verifyToken, asyncHandler(sessionInfo));
authRouter.post(
  '/select-role',
  verifyToken,
  validate({ body: selectRoleSchema }),
  asyncHandler(selectInitialRole),
);
