import { Router } from 'express';
import { verifyAdmin, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  adminChangeRole,
  adminGetUser,
  adminListActivity,
  adminListUsers,
  adminOverviewHandler,
  adminSetBlocked,
} from './admin.controller.js';
import {
  activityQuerySchema,
  adminUsersQuerySchema,
  blockUserSchema,
  changeRoleSchema,
  userIdParamsSchema,
} from './admin.validation.js';

/** Core admin routes: overview, user management, activity monitoring. Mounted at /api/v1/admin */
export const adminCoreRouter = Router();
adminCoreRouter.use(verifyToken, verifyAdmin);

adminCoreRouter.get('/overview', adminOverviewHandler);
adminCoreRouter.get('/users', validate({ query: adminUsersQuerySchema }), adminListUsers);
adminCoreRouter.get('/users/:id', validate({ params: userIdParamsSchema }), adminGetUser);
adminCoreRouter.patch(
  '/users/:id/role',
  validate({ params: userIdParamsSchema, body: changeRoleSchema }),
  adminChangeRole,
);
adminCoreRouter.patch(
  '/users/:id/block',
  validate({ params: userIdParamsSchema, body: blockUserSchema }),
  adminSetBlocked,
);
adminCoreRouter.get('/activity', validate({ query: activityQuerySchema }), adminListActivity);
