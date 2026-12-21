import { Router } from 'express';
import { verifyRole, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  completeUpload,
  createUploadUrl,
  discardUpload,
  downloadFileByFileId,
  getUploadConfig,
} from './files.controller.js';
import {
  fileIdParamsSchema,
  uploadCompleteBodySchema,
  uploadUrlBodySchema,
} from './files.validation.js';

/** Private digital-file storage flow. Mounted at /api/v1/files */
export const filesRouter = Router();

/*
 * Private digital files can be uploaded by sellers AND admins. Admin-created
 * products live in the same `product` collection with `sellerId = admin.id`,
 * so the same ownership-bound upload flow applies to both roles.
 */
filesRouter.get('/upload-config', verifyToken, verifyRole('seller', 'admin'), getUploadConfig);
filesRouter.post(
  '/upload-url',
  verifyToken,
  verifyRole('seller', 'admin'),
  validate({ body: uploadUrlBodySchema }),
  createUploadUrl,
);
filesRouter.post(
  '/upload-complete',
  verifyToken,
  verifyRole('seller', 'admin'),
  validate({ body: uploadCompleteBodySchema }),
  completeUpload,
);
filesRouter.delete(
  '/:fileId',
  verifyToken,
  verifyRole('seller', 'admin'),
  validate({ params: fileIdParamsSchema }),
  discardUpload,
);
filesRouter.get(
  '/:fileId/download',
  verifyToken,
  validate({ params: fileIdParamsSchema }),
  downloadFileByFileId,
);
