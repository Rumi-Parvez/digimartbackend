import { z } from 'zod';
import { limitSchema, optional, pageSchema, objectIdSchema } from '../../utils/validators.js';

export const createApplicationSchema = z
  .object({
    storeName: z.string().trim().min(2, 'Store name must be at least 2 characters').max(80),
    storeDescription: z
      .string()
      .trim()
      .min(20, 'Store description must be at least 20 characters')
      .max(1000),
    phone: z
      .string()
      .trim()
      .regex(/^[0-9+\-\s()]{6,20}$/, 'Phone number is invalid')
      .optional(),
    website: z
      .string()
      .trim()
      .max(300)
      .optional()
      .refine((v) => !v || /^https?:\/\/[^\s]+$/i.test(v), 'Website must be a valid http(s) URL'),
  })
  .strict();

export const applicationIdParamsSchema = z.object({ id: objectIdSchema });

export const adminListApplicationsQuerySchema = z.object({
  status: optional(z.enum(['pending', 'approved', 'rejected'])),
  search: optional(z.string().trim().min(1).max(120)),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

export const reviewApplicationSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.action === 'reject' && (!val.reason || val.reason.trim().length < 3)) {
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'A rejection reason of at least 3 characters is required.',
      });
    }
  });
