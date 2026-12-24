import { z } from 'zod';
import { CATEGORIES, FILE_TYPES } from '../../config/constants.js';
import { limitSchema, optional, pageSchema, objectIdSchema } from '../../utils/validators.js';

const discountPriceField = z.preprocess(
  (v) => (v === '' || v === 'null' || v === 'undefined' ? null : v),
  z.union([z.null(), z.coerce.number().min(0).max(1_000_000)]).optional(),
);

const toListPreprocess = (v) => {
  if (v === undefined || v === null || v === '') return undefined;
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        /* not JSON -> comma separated */
      }
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return v;
};

const textList = (itemMax = 40) =>
  z.preprocess(
    toListPreprocess,
    z.array(z.string().trim().min(1).max(itemMax)).max(15).optional(),
  );

export const urlList = z.preprocess(
  toListPreprocess,
  z.array(z.string().trim().url('Preview images must be valid URLs').max(600)).max(8).optional(),
);

const urlField = z.string().trim().url('Must be a valid URL').max(500);

export const productBodyBase = {
  name: z.string().trim().min(3, 'Product name must be at least 3 characters').max(120),
  category: z.enum(CATEGORIES, {
    message: `Category must be one of: ${CATEGORIES.join(', ')}`,
  }),
  shortDescription: z.string().trim().min(10, 'Short description must be at least 10 characters').max(400),
  fullDescription: z.string().trim().min(20, 'Full description must be at least 20 characters').max(20000),
  regularPrice: z.coerce.number().min(0, 'Regular price cannot be negative').max(1_000_000),
  discountPrice: discountPriceField,
  tags: textList(40),
  fileType: z.enum(FILE_TYPES, { message: `File type must be one of: ${FILE_TYPES.join(', ')}` }),
};

export const createProductBodySchema = z
  .object({
    ...productBodyBase,
    thumbnail: urlField.optional(),
    previewImages: urlList,
    uploadedFileId: z.string().trim().min(20).max(4000).optional(),
    digitalFileUrl: urlField.optional(),
    digitalFileName: z.string().trim().min(1).max(200).optional(),
    fileSize: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

export const updateProductBodySchema = z
  .object({
    name: productBodyBase.name.optional(),
    category: productBodyBase.category.optional(),
    shortDescription: productBodyBase.shortDescription.optional(),
    fullDescription: productBodyBase.fullDescription.optional(),
    regularPrice: productBodyBase.regularPrice.optional(),
    discountPrice: discountPriceField,
    tags: textList(40),
    fileType: productBodyBase.fileType.optional(),
    thumbnail: urlField.optional(),
    previewImages: urlList,
    uploadedFileId: z.string().trim().min(20).max(4000).optional(),
    digitalFileUrl: urlField.optional(),
    digitalFileName: z.string().trim().min(1).max(200).optional(),
    fileSize: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

export const publicListQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(120)),
  category: optional(z.string().trim().min(1).max(80)),
  fileType: optional(z.string().trim().min(1).max(30)),
  minPrice: optional(z.coerce.number().min(0).max(1_000_000)),
  maxPrice: optional(z.coerce.number().min(0).max(1_000_000)),
  rating: optional(z.coerce.number().min(1).max(5)),
  sort: optional(z.enum(['newest', 'price_asc', 'price_desc', 'popular'])),
  page: optional(pageSchema),
  limit: optional(limitSchema(60, 12)),
});

export const featuredQuerySchema = z.object({
  limit: optional(limitSchema(12, 6)),
});

export const featuredCreatorsQuerySchema = z.object({
  limit: optional(limitSchema(48, 6)),
  search: optional(z.string().trim().min(1).max(120)),
  verified: optional(z.enum(['true', 'false']).transform((v) => v === 'true')),
});

export const listLimitQuerySchema = z.object({
  limit: optional(limitSchema(24, 8)),
});

export const productSlugParams = z.object({
  slug: z.string().trim().min(1).max(160).regex(/^[a-z0-9-]+$/, 'Invalid product slug'),
});

export const productIdParams = z.object({ id: objectIdSchema });

export const sellerListQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(120)),
  status: optional(z.enum(['pending', 'approved', 'rejected', 'archived'])),
  category: optional(z.string().trim().min(1).max(80)),
  sort: optional(z.enum(['newest', 'oldest', 'price_asc', 'price_desc', 'popular'])),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

export const adminListQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(120)),
  status: optional(z.enum(['pending', 'approved', 'rejected', 'archived'])),
  category: optional(z.string().trim().min(1).max(80)),
  fileType: optional(z.string().trim().min(1).max(30)),
  sellerId: optional(z.string().trim().min(1).max(64)),
  sort: optional(z.enum(['newest', 'oldest', 'price_asc', 'price_desc', 'popular'])),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 10)),
});

export const rejectProductBodySchema = z
  .object({
    reason: z.string().trim().min(3, 'Rejection reason must be at least 3 characters').max(500),
  })
  .strict();

export const productUpdateBodySchema = z
  .object({
    title: z.string().trim().min(3, 'Update title must be at least 3 characters').max(120),
    message: z.string().trim().min(5, 'Update message must be at least 5 characters').max(2000),
    version: z.string().trim().min(1).max(30).optional(),
  })
  .strict();
