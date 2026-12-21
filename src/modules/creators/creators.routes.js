import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../../config/db.js';
import { COLLECTIONS, NOTIFICATION_TYPES, ROLES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { notifyUserById } from '../../utils/notify.js';
import { limitSchema, optional, pageSchema, paging } from '../../utils/validators.js';

const creatorIdParamsSchema = z.object({ id: z.string().trim().min(1).max(64) });

const followersQuerySchema = z.object({
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 20)),
});

function creatorFilter(id) {
  const or = [{ id }];
  if (ObjectId.isValid(id) && /^[a-f0-9]{24}$/i.test(id)) or.push({ _id: new ObjectId(id) });
  return { $or: or, role: ROLES.SELLER, blocked: { $ne: true } };
}

async function findCreator(id) {
  return col(COLLECTIONS.USER).findOne(creatorFilter(id), {
    projection: { id: 1, _id: 1, name: 1, image: 1, storeName: 1, role: 1 },
  });
}

async function countFollowers(creator) {
  const values = [creator.id, creator._id ? String(creator._id) : null].filter(Boolean);
  return col(COLLECTIONS.USER).countDocuments({ 'following.creatorId': { $in: values } });
}

/** Follow / unfollow creators + follower listing. Mounted at /api/v1/creators */
export const creatorsRouter = Router();

creatorsRouter.post(
  '/:id/follow',
  verifyToken,
  validate({ params: creatorIdParamsSchema }),
  asyncHandler(async (req, res) => {
    const creator = await findCreator(req.valid.params.id);
    if (!creator) throw ApiError.notFound('Creator not found.', 'CREATOR_NOT_FOUND');
    const creatorValues = [creator.id, creator._id ? String(creator._id) : null].filter(Boolean);
    if (creatorValues.includes(req.auth.userId)) {
      throw ApiError.badRequest('You cannot follow yourself.', 'CANNOT_FOLLOW_SELF');
    }

    const now = new Date();
    const alreadyFollowing = await col(COLLECTIONS.USER).findOne(
      { id: req.auth.userId, 'following.creatorId': creator.id },
      { projection: { _id: 1 } },
    );
    if (!alreadyFollowing) {
      await col(COLLECTIONS.USER).updateOne(
        { id: req.auth.userId },
        {
          $push: { following: { creatorId: creator.id, followedAt: now } },
          $set: { updatedAt: now },
        },
      );
      await notifyUserById(creator.id, {
        audience: ROLES.SELLER,
        type: NOTIFICATION_TYPES.NEW_FOLLOWER,
        title: 'New follower',
        message: `${req.auth.name} started following your store.`,
        link: `/creators/${encodeURIComponent(req.auth.userId)}`,
        meta: { followerId: req.auth.userId, followerName: req.auth.name },
      });
    }
    const followersCount = await countFollowers(creator);
    return ok(
      res,
      { creatorId: creator.id, following: true, followersCount },
      { status: alreadyFollowing ? 200 : 201, message: alreadyFollowing ? 'Already following this creator.' : 'Creator followed.' },
    );
  }),
);

creatorsRouter.delete(
  '/:id/follow',
  verifyToken,
  validate({ params: creatorIdParamsSchema }),
  asyncHandler(async (req, res) => {
    const creator = await findCreator(req.valid.params.id);
    if (!creator) throw ApiError.notFound('Creator not found.', 'CREATOR_NOT_FOUND');
    const now = new Date();
    await col(COLLECTIONS.USER).updateOne(
      { id: req.auth.userId },
      { $pull: { following: { creatorId: creator.id } }, $set: { updatedAt: now } },
    );
    const followersCount = await countFollowers(creator);
    return ok(res, { creatorId: creator.id, following: false, followersCount }, { message: 'Creator unfollowed.' });
  }),
);

creatorsRouter.get(
  '/:id/followers',
  validate({ params: creatorIdParamsSchema, query: followersQuerySchema }),
  asyncHandler(async (req, res) => {
    const creator = await findCreator(req.valid.params.id);
    if (!creator) throw ApiError.notFound('Creator not found.', 'CREATOR_NOT_FOUND');
    const { page, limit, skip } = paging(req.valid.query, 20);
    const creatorValues = [creator.id, creator._id ? String(creator._id) : null].filter(Boolean);
    const users = col(COLLECTIONS.USER);
    const filter = { 'following.creatorId': { $in: creatorValues } };
    const [rows, total] = await Promise.all([
      users
        .find(filter, { projection: { id: 1, _id: 1, name: 1, image: 1, following: 1 } })
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      users.countDocuments(filter),
    ]);
    const followers = rows.map((u) => {
      const entry = (u.following || []).find((f) => creatorValues.includes(f.creatorId));
      return {
        id: u.id || String(u._id),
        name: u.name,
        image: u.image || null,
        followedAt: entry?.followedAt || null,
      };
    });
    return ok(res, { followers, followersCount: total }, {
      message: 'Followers fetched',
      meta: paginationMeta(total, page, limit),
    });
  }),
);
