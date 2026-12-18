import { Router } from 'express';
import { col } from '../../config/db.js';
import { COLLECTIONS } from '../../config/constants.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { verifyToken } from '../../middleware/verifyToken.js';
import { selfUser } from '../../services/auth.service.js';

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

export const authRouter = Router();
authRouter.get('/me', verifyToken, asyncHandler(sessionInfo));
authRouter.get('/session', verifyToken, asyncHandler(sessionInfo));
