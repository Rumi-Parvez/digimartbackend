import { z } from 'zod';
import { limitSchema, optional, pageSchema, objectIdSchema } from '../../utils/validators.js';

export const adminUsersQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(120)),
  role: optional(z.enum(['admin', 'seller', 'buyer'])),
  blocked: optional(z.enum(['true', 'false'])),
  sort: optional(z.enum(['newest', 'oldest', 'name'])),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

export const userIdParamsSchema = z.object({
  id: z.string().trim().min(1).max(64),
});

export const changeRoleSchema = z.object({ role: z.enum(['admin', 'seller', 'buyer']) }).strict();

export const blockUserSchema = z.object({ blocked: z.boolean() }).strict();

export const activityQuerySchema = z.object({
  action: optional(z.string().trim().min(1).max(80)),
  actorId: optional(z.string().trim().min(1).max(64)),
  search: optional(z.string().trim().min(1).max(120)),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 20)),
});

export const activityIdSchema = z.object({ id: objectIdSchema });
