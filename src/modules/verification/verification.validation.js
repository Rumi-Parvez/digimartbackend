import { z } from 'zod';
import { optional, pageSchema, limitSchema } from '../../utils/validators.js';

const emptyToNull = (v) => (v === '' || v === null ? null : v);

const optionalUrl = z.preprocess(
  emptyToNull,
  z.union([z.null(), z.string().trim().url('Must be a valid URL').max(600)]).optional(),
);

const verificationBody = {
  legalName: z.string().trim().min(2, 'Legal name must be at least 2 characters').max(120),
  businessName: z.string().trim().max(120).optional(),
  documentType: z.enum(
    ['national_id', 'passport', 'driving_license', 'business_registration', 'tax_document'],
    { message: 'Choose a valid document type.' },
  ),
  documentNumber: z.string().trim().min(4, 'Document number is too short').max(60),
  documentUrl: z.string().trim().url('Document link must be a valid URL').max(600),
  phone: z.string().trim().regex(/^[0-9+\-\s()]{6,20}$/, 'Phone number is invalid').optional(),
  website: optionalUrl,
  notes: z.string().trim().max(1000).optional(),
};

export const submitVerificationSchema = z.object(verificationBody).strict();

export const verificationParamsSchema = z.object({ userId: z.string().trim().min(1).max(64) });

export const adminVerificationsQuerySchema = z.object({
  status: optional(z.enum(['pending', 'approved', 'rejected'])),
  search: optional(z.string().trim().min(1).max(120)),
  page: optional(pageSchema),
  limit: optional(limitSchema(100, 20)),
});

export const reviewVerificationSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.action === 'reject' && (!val.reason || val.reason.length < 3)) {
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'A rejection reason of at least 3 characters is required.',
      });
    }
  });
