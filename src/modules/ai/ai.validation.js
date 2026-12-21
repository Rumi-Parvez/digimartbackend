import { z } from 'zod';
import { env } from '../../config/env.js';
import { limitSchema, optional, pageSchema } from '../../utils/validators.js';

export const conversationIdSchema = z
  .string()
  .trim()
  .min(6, 'Invalid conversation id')
  .max(90, 'Invalid conversation id')
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid conversation id');

export const conversationParamsSchema = z.object({ id: conversationIdSchema });

export const guestHistoryItemSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(4000),
  })
  .strict();

export const chatBodySchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, 'Message is required')
      .max(env.AI.maxMessageLength, `Message must be at most ${env.AI.maxMessageLength} characters`),
    conversationId: optional(conversationIdSchema),
    history: z.array(guestHistoryItemSchema).max(10).optional(),
  })
  .strict();

export const imageBodySchema = z
  .object({
    prompt: z.string().trim().min(1, 'Prompt is required').max(1500, 'Prompt must be at most 1500 characters'),
    aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).default('1:1'),
    imageSize: z.enum(['1K', '2K']).default('1K'),
  })
  .strict();

export const conversationsQuerySchema = z.object({
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 20)),
});

export const feedbackBodySchema = z
  .object({
    conversationId: optional(conversationIdSchema),
    messageId: optional(z.string().trim().min(1).max(100)),
    rating: z.enum(['helpful', 'not_helpful']),
    comment: optional(z.string().trim().max(500)),
  })
  .strict();

export const analyticsQuerySchema = z.object({
  days: optional(z.coerce.number().int().min(1).max(180)),
});
