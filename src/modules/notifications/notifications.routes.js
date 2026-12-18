import { Router } from 'express';
import { z } from 'zod';
import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import { COLLECTIONS } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { limitSchema, objectIdSchema, optional, pageSchema } from '../../utils/validators.js';
import { paging } from '../../utils/validators.js';

const listQuerySchema = z.object({
  unread: optional(z.enum(['true', 'false'])),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 15)),
});
const idParamsSchema = z.object({ id: objectIdSchema });
const HIDDEN_TYPES = ['activity', 'blog_post', 'withdrawal_request', 'contact_message'];

function notificationView(n) {
  return {
    id: String(n._id),
    audience: n.audience,
    type: n.type,
    title: n.title,
    message: n.message,
    link: n.link || null,
    meta: n.meta || {},
    read: Boolean(n.read),
    createdAt: n.createdAt,
  };
}

export const notificationsRouter = Router();
notificationsRouter.use(verifyToken);

notificationsRouter.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.valid.query;
    const { page, limit, skip } = paging(q, 15);
    const notifications = col(COLLECTIONS.NOTIFICATION);
    const filter = { userId: req.auth.userId, type: { $nin: HIDDEN_TYPES } };
    if (q.unread === 'true') filter.read = false;
    const [items, total, unreadCount] = await Promise.all([
      notifications.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
      notifications.countDocuments(filter),
      notifications.countDocuments({ userId: req.auth.userId, read: false, type: { $nin: HIDDEN_TYPES } }),
    ]);
    return ok(res, items.map(notificationView), {
      message: 'Notifications fetched',
      meta: { ...paginationMeta(total, page, limit), unreadCount },
    });
  }),
);

notificationsRouter.get(
  '/unread-count',
  asyncHandler(async (req, res) => {
    const count = await col(COLLECTIONS.NOTIFICATION).countDocuments({
      userId: req.auth.userId,
      read: false,
      type: { $nin: HIDDEN_TYPES },
    });
    return ok(res, { count }, { message: 'Unread count fetched' });
  }),
);

notificationsRouter.patch(
  '/read-all',
  asyncHandler(async (req, res) => {
    const result = await col(COLLECTIONS.NOTIFICATION).updateMany(
      { userId: req.auth.userId, read: false, type: { $nin: HIDDEN_TYPES } },
      { $set: { read: true } },
    );
    return ok(res, { modified: result.modifiedCount }, { message: 'All notifications marked as read.' });
  }),
);

notificationsRouter.patch(
  '/:id/read',
  validate({ params: idParamsSchema }),
  asyncHandler(async (req, res) => {
    const notifications = col(COLLECTIONS.NOTIFICATION);
    const filter = {
      _id: new ObjectId(req.valid.params.id),
      userId: req.auth.userId,
      type: { $nin: HIDDEN_TYPES },
    };
    const result = await notifications.updateOne(filter, { $set: { read: true } });
    if (result.matchedCount === 0) throw ApiError.notFound('Notification not found.', 'NOTIFICATION_NOT_FOUND');
    const updated = await notifications.findOne(filter);
    return ok(res, notificationView(updated), { message: 'Notification marked as read.' });
  }),
);
