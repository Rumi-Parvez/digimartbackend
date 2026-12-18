import { col } from '../config/db.js';
import { COLLECTIONS, ROLES } from '../config/constants.js';
import { logger } from './logger.js';
import { emitToAdmins, emitToUser } from '../sockets/index.js';

function serialize(doc, id) {
  return {
    id: String(id),
    userId: doc.userId ?? null,
    audience: doc.audience,
    type: doc.type,
    title: doc.title,
    message: doc.message,
    link: doc.link ?? null,
    meta: doc.meta ?? {},
    read: Boolean(doc.read),
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt,
  };
}

/** Create a notification for one user and push it over Socket.IO when connected. */
export async function notifyUser(user, payload) {
  if (!user || !user.id) return null;
  try {
    const now = new Date();
    const doc = {
      userId: user.id,
      audience: payload.audience || user.role || ROLES.BUYER,
      type: payload.type || 'system',
      title: payload.title || 'PixelMart',
      message: payload.message || '',
      link: payload.link || null,
      meta: payload.meta || {},
      read: false,
      createdAt: now,
    };
    const result = await col(COLLECTIONS.NOTIFICATION).insertOne(doc);
    const dto = serialize(doc, result.insertedId);
    emitToUser(user.id, 'notification:new', dto);
    return dto;
  } catch (err) {
    logger.error({ err: err.message }, 'notifyUser failed');
    return null;
  }
}

export async function notifyUserById(userId, payload) {
  const user = await col(COLLECTIONS.USER).findOne({ id: userId }, { projection: { id: 1, role: 1 } });
  if (!user) return null;
  return notifyUser(user, payload);
}

/** Fan out a notification to every active admin. */
export async function notifyAdmins(payload) {
  try {
    const admins = await col(COLLECTIONS.USER)
      .find({ role: ROLES.ADMIN, blocked: { $ne: true } }, { projection: { id: 1, role: 1 } })
      .toArray();
    const results = [];
    for (const admin of admins) {
      results.push(await notifyUser(admin, { ...payload, audience: ROLES.ADMIN }));
    }
    return results;
  } catch (err) {
    logger.error({ err: err.message }, 'notifyAdmins failed');
    return [];
  }
}

/**
 * Record an admin-visible activity log entry.
 * Activity logs live in the `notification` collection (audience: admin, type: activity) —
 * no extra collection is introduced, keeping the six-collection design intact.
 */
export async function logActivity({ actor, action, targetType = null, targetId = null, title, message, meta = {} }) {
  try {
    const now = new Date();
    const doc = {
      userId: null,
      audience: ROLES.ADMIN,
      type: 'activity',
      action,
      actorId: actor?.userId || null,
      actorRole: actor?.role || 'system',
      actorName: actor?.name || 'System',
      targetType,
      targetId: targetId !== null && targetId !== undefined ? String(targetId) : null,
      title: title || action,
      message: message || '',
      link: null,
      meta,
      read: true,
      createdAt: now,
    };
    const result = await col(COLLECTIONS.NOTIFICATION).insertOne(doc);
    const dto = {
      id: String(result.insertedId),
      action: doc.action,
      actorId: doc.actorId,
      actorRole: doc.actorRole,
      actorName: doc.actorName,
      targetType: doc.targetType,
      targetId: doc.targetId,
      title: doc.title,
      message: doc.message,
      meta: doc.meta,
      createdAt: now.toISOString(),
    };
    emitToAdmins('activity:new', dto);
    return dto;
  } catch (err) {
    logger.error({ err: err.message }, 'logActivity failed');
    return null;
  }
}
