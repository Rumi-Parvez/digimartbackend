import { z } from 'zod';
import { objectIdSchema } from '../../utils/validators.js';

export const uploadUrlBodySchema = z
  .object({
    fileName: z.string().trim().min(1, 'File name is required').max(200),
    mimeType: z.string().trim().max(120).optional(),
    size: z.coerce.number().int().positive('File size must be greater than 0').max(500 * 1024 * 1024),
    productId: objectIdSchema.optional(),
  })
  .strict();

export const uploadCompleteBodySchema = z
  .object({
    uploadToken: z.string().trim().min(20).max(4000),
  })
  .strict();

export const fileIdParamsSchema = z.object({
  fileId: z.string().trim().min(1).max(4000),
});
