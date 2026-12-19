import { ObjectId } from 'mongodb';

import { col } from '../../config/db.js';

import {
  COLLECTIONS,
  NOTIFICATION_TYPES,
  ROLES,
  ROLE_VALUES,
} from '../../config/constants.js';
import { adminUserView } from '../../services/auth.service.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { logActivity, notifyUserById } from '../../utils/notify.js';
import { paging, searchRegex } from '../../utils/validators.js';
import { adminOverview } from '../dashboard/dashboard.analytics.js';

async function activeAdminCount() {
  return col(COLLECTIONS.USER).countDocuments({ role: ROLES.ADMIN, blocked: { $ne: true } });
}

export const adminOverviewHandler = asyncHandler(async (req, res) => {
  const data = await adminOverview();
  return ok(res, data, { message: 'Admin overview fetched' });
});

export const adminListUsers = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 10);
  const filter = {};
  if (q.role) filter.role = q.role;
  if (q.blocked !== undefined) filter.blocked = q.blocked === 'true';
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ name: rx }, { email: rx }, { storeName: rx }];
  }
  const sort = q.sort === 'oldest' ? { createdAt: 1 } : q.sort === 'name' ? { name: 1 } : { createdAt: -1, _id: -1 };
  const users = col(COLLECTIONS.USER);
  const [items, total] = await Promise.all([
    users.find(filter).sort(sort).skip(skip).limit(limit).toArray(),
    users.countDocuments(filter),
  ]);
  return ok(res, items.map(adminUserView), {
    message: 'Users fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const adminGetUser = asyncHandler(async (req, res) => {
  const user = await col(COLLECTIONS.USER).findOne({ id: req.valid.params.id });
  if (!user) throw ApiError.notFound('User not found.', 'USER_NOT_FOUND');

  const [orderAgg] = await col(COLLECTIONS.ORDER)
    .aggregate([
      { $match: { buyerId: user.id } },
      {
        $facet: {
          totalOrders: [{ $count: 'count' }],
          paid: [
            { $match: { status: 'paid', 'payment.status': 'paid' } },
            { $group: { _id: null, orders: { $sum: 1 }, spent: { $sum: '$totalAmount' } } },
          ],
        },
      },
    ])
    .toArray();
  const [productRows, reviewsWritten, application] = await Promise.all([
    col(COLLECTIONS.PRODUCT)
      .aggregate([{ $match: { sellerId: user.id } }, { $group: { _id: '$status', count: { $sum: 1 } } }])
      .toArray(),
    col(COLLECTIONS.REVIEW).countDocuments({ buyerId: user.id }),
    col(COLLECTIONS.SELLER_APPLICATION).findOne({ userId: user.id }),
  ]);
  const products = { total: 0, pending: 0, approved: 0, rejected: 0, archived: 0 };
  for (const row of productRows) {
    if (row._id in products) products[row._id] = row.count;
    products.total += row.count;
  }
  const paid = orderAgg?.paid?.[0];
  return ok(
    res,
    {
      user: adminUserView(user),
      stats: {
        totalOrders: orderAgg?.totalOrders?.[0]?.count || 0,
        paidOrders: paid?.orders || 0,
        totalSpent: paid ? Math.round(paid.spent * 100) / 100 : 0,
        reviewsWritten,
        products,
        application: application
          ? {
              id: String(application._id),
              status: application.status,
              storeName: application.storeName,
              rejectionReason: application.rejectionReason || null,
              submittedAt: application.submittedAt || application.createdAt,
            }
          : null,
      },
    },
    { message: 'User details fetched' },
  );
});

export const adminChangeRole = asyncHandler(async (req, res) => {
  const { role } = req.valid.body;
  if (!ROLE_VALUES.includes(role)) {
    throw ApiError.unprocessable('Invalid role.', 'INVALID_ROLE');
  }
  const users = col(COLLECTIONS.USER);
  const target = await users.findOne({ id: req.valid.params.id });
  if (!target) throw ApiError.notFound('User not found.', 'USER_NOT_FOUND');

  const currentRole = ROLE_VALUES.includes(target.role) ? target.role : ROLES.BUYER;
  if (currentRole === role) {
    return ok(res, adminUserView(target), { message: `User already has the ${role} role.` });
  }
  if (target.id === req.auth.userId) {
    throw ApiError.badRequest('You cannot change your own role.', 'CANNOT_CHANGE_OWN_ROLE');
  }
  if (currentRole === ROLES.ADMIN) {
    const admins = await activeAdminCount();
    if (admins <= 1) {
      throw ApiError.conflict(
        'The only active admin account cannot be demoted. Promote another admin first.',
        'LAST_ADMIN_PROTECTED',
      );
    }
  }

  const now = new Date();
  await users.updateOne({ id: target.id }, { $set: { role, updatedAt: now } });
  await notifyUserById(target.id, {
    audience: role,
    type: NOTIFICATION_TYPES.ROLE_CHANGED,
    title: 'Your account role was updated',
    message: `An administrator changed your role from ${currentRole} to ${role}.`,
    link: '/dashboard',
    meta: { previousRole: currentRole, role },
  });
  await logActivity({
    actor: req.auth,
    action: 'user.role_changed',
    targetType: 'user',
    targetId: target.id,
    title: 'User role changed',
    message: `${req.auth.name} changed ${target.name}'s role from ${currentRole} to ${role}.`,
    meta: { userId: target.id, previousRole: currentRole, role },
  });
  const fresh = await users.findOne({ id: target.id });
  return ok(res, adminUserView(fresh), { message: `User role changed to ${role}.` });
});

export const adminSetBlocked = asyncHandler(async (req, res) => {
  const { blocked } = req.valid.body;
  const users = col(COLLECTIONS.USER);
  const target = await users.findOne({ id: req.valid.params.id });
  if (!target) throw ApiError.notFound('User not found.', 'USER_NOT_FOUND');

  if (Boolean(target.blocked) === blocked) {
    return ok(res, adminUserView(target), {
      message: blocked ? 'User is already blocked.' : 'User is already active.',
    });
  }
  if (blocked && target.id === req.auth.userId) {
    throw ApiError.badRequest('You cannot block your own account.', 'CANNOT_BLOCK_SELF');
  }
  if (blocked && target.role === ROLES.ADMIN) {
    const admins = await activeAdminCount();
    if (admins <= 1) {
      throw ApiError.conflict(
        'The only active admin account cannot be blocked.',
        'LAST_ADMIN_PROTECTED',
      );
    }
  }

  const now = new Date();
  await users.updateOne({ id: target.id }, { $set: { blocked, updatedAt: now } });
  if (blocked) {
    // Immediately revoke every active session of the blocked account (Better Auth uses ObjectId userId).
    await col(COLLECTIONS.SESSION).deleteMany({
      $or: [{ userId: target.id }, { userId: target._id }],
    });
  }
  await notifyUserById(target.id, {
    audience: ROLE_VALUES.includes(target.role) ? target.role : ROLES.BUYER,
    type: blocked ? NOTIFICATION_TYPES.USER_BLOCKED : NOTIFICATION_TYPES.USER_UNBLOCKED,
    title: blocked ? 'Account blocked' : 'Account unblocked',
    message: blocked
      ? 'Your account has been blocked by an administrator. You cannot use platform features until it is restored.'
      : 'Your account has been restored. You can use Digimart again.',
    link: '/profile',
    meta: { blocked },
  });
  await logActivity({
    actor: req.auth,
    action: blocked ? 'user.blocked' : 'user.unblocked',
    targetType: 'user',
    targetId: target.id,
    title: blocked ? 'User blocked' : 'User unblocked',
    message: `${req.auth.name} ${blocked ? 'blocked' : 'unblocked'} ${target.name} (${target.email}).`,
    meta: { userId: target.id, blocked },
  });
  const fresh = await users.findOne({ id: target.id });
  return ok(res, adminUserView(fresh), {
    message: blocked ? 'User blocked and all sessions revoked.' : 'User unblocked.',
  });
});

export const adminListActivity = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 20);
  const filter = { audience: ROLES.ADMIN, type: 'activity' };
  if (q.action) filter.action = q.action;
  if (q.actorId) filter.actorId = q.actorId;
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ message: rx }, { title: rx }, { actorName: rx }];
  }
  const notifications = col(COLLECTIONS.NOTIFICATION);
  const [items, total] = await Promise.all([
    notifications.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
    notifications.countDocuments(filter),
  ]);
  return ok(
    res,
    items.map((a) => ({
      id: String(a._id),
      action: a.action,
      actorId: a.actorId || null,
      actorRole: a.actorRole || 'system',
      actorName: a.actorName || 'System',
      targetType: a.targetType || null,
      targetId: a.targetId || null,
      title: a.title,
      message: a.message,
      meta: a.meta || {},
      createdAt: a.createdAt,
    })),
    { message: 'Activity log fetched', meta: paginationMeta(total, page, limit) },
  );
});

/** Re-exported for modules that need a raw ObjectId. */
export function toObjectId(id) {
  return new ObjectId(id);
}
