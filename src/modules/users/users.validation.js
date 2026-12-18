import { z } from 'zod';

const emptyToNull = (v) => (v === '' ? null : v);

export const updateMeSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80).optional(),
    image: z.preprocess(
      emptyToNull,
      z.union([z.string().trim().url('Profile image must be a valid URL').max(600), z.null()]).optional(),
    ),
    phone: z.preprocess(
      emptyToNull,
      z
        .union([
          z.string().trim().regex(/^[0-9+\-\s()]{6,20}$/, 'Phone number is invalid'),
          z.null(),
        ])
        .optional(),
    ),
    bio: z.preprocess(emptyToNull, z.union([z.string().trim().max(500), z.null()]).optional()),
    storeName: z.string().trim().min(2).max(80).optional(),
    storeDescription: z.string().trim().min(10).max(1000).optional(),
  })
  .strict();

export const sellerIdParamSchema = z.object({
  id: z.string().trim().min(1).max(64),
});
