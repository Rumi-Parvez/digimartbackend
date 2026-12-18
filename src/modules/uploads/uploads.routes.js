import { Router } from 'express';
import { verifyToken } from '../../middleware/verifyToken.js';
import { imageUpload } from '../../middleware/upload.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { uploadImage } from '../../utils/storage.js';

/** Image uploads for avatars / product thumbnails / previews. Mounted at /api/v1/uploads */
export const uploadsRouter = Router();

uploadsRouter.post(
  '/image',
  verifyToken,
  imageUpload,
  asyncHandler(async (req, res) => {
    if (!req.file) throw ApiError.badRequest('An image file is required (form field "image").', 'NO_FILE');
    const url = await uploadImage(req.file.buffer, req.file.mimetype, req.file.originalname);
    return ok(res, { url }, { status: 201, message: 'Image uploaded successfully.' });
  }),
);
