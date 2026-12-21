import { Router } from 'express';
import { optionalAuth, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { getMe, getPublicSeller, updateMe } from './users.controller.js';
import { sellerIdParamSchema, updateMeSchema } from './users.validation.js';

export const usersRouter = Router();

usersRouter.get('/me', verifyToken, getMe);
usersRouter.patch('/me', verifyToken, validate({ body: updateMeSchema }), updateMe);
usersRouter.get('/seller/:id', optionalAuth, validate({ params: sellerIdParamSchema }), getPublicSeller);
