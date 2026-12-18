import { z } from 'zod';
import { limitSchema, optional, pageSchema, objectIdSchema } from '../../utils/validators.js';

export const createReviewSchema = z
  .object({
    rating: z.coerce.number().int('Rating must be a whole number').min(1).max(5),
    comment: z.string().trim().min(3, 'Comment must be at least 3 characters').max(1000),
  })
  .strict();

export const updateReviewSchema = z
  .object({
    rating: z.coerce.number().int('Rating must be a whole number').min(1).max(5).optional(),
    comment: z.string().trim().min(3, 'Comment must be at least 3 characters').max(1000).optional(),
  })
  .strict();

export const reviewProductParamsSchema = z.object({
  productId: z.string().trim().min(1).max(180),
});

export const reviewIdParamsSchema = z.object({ id: objectIdSchema });

export const publicReviewsQuerySchema = z.object({
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
  rating: optional(z.coerce.number().int().min(1).max(5)),
  sort: optional(z.enum(['newest', 'highest', 'lowest'])),
});

export const myReviewsQuerySchema = z.object({
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
  rating: optional(z.coerce.number().int().min(1).max(5)),
});

export const adminReviewsQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(120)),
  rating: optional(z.coerce.number().int().min(1).max(5)),
  productId: optional(z.string().trim().min(1).max(64)),
  sort: optional(z.enum(['newest', 'oldest', 'highest', 'lowest'])),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

export const moderateReviewSchema = z
  .object({
    reason: z.string().trim().min(3, 'Moderation reason must be at least 3 characters').max(500),
  })
  .strict();
