import path from 'node:path';
import multer from 'multer';
import { env } from '../config/env.js';
import { DIGITAL_FILE_EXTENSIONS, IMAGE_MIME_TYPES } from '../config/constants.js';
import { ApiError } from '../utils/ApiError.js';

const memory = multer.memoryStorage();

const imageLimit = Math.round(env.MAX_IMAGE_MB * 1024 * 1024);
const fileLimit = Math.round(env.MAX_DIGITAL_FILE_MB * 1024 * 1024);

/** Single public image upload (field name: "image"). */
export const imageUpload = multer({
  storage: memory,
  limits: { fileSize: imageLimit, files: 1, fields: 5 },
  fileFilter: (req, file, cb) => {
    if (!IMAGE_MIME_TYPES.includes(file.mimetype)) {
      return cb(ApiError.unprocessable('Only JPEG, PNG, WEBP and GIF images are allowed.', 'INVALID_IMAGE_TYPE'));
    }
    return cb(null, true);
  },
}).single('image');

const productFileFilter = (req, file, cb) => {
  if (file.fieldname === 'digitalFile') {
    const ext = path.extname(file.originalname || '').slice(1).toLowerCase();
    if (!DIGITAL_FILE_EXTENSIONS.includes(ext)) {
      return cb(
        ApiError.unprocessable(
          `Unsupported digital file extension ".${ext || 'unknown'}". Allowed: ${DIGITAL_FILE_EXTENSIONS.join(', ')}.`,
          'INVALID_DIGITAL_FILE_TYPE',
        ),
      );
    }
    return cb(null, true);
  }
  if (file.fieldname === 'thumbnailFile' || file.fieldname === 'previewFiles') {
    if (!IMAGE_MIME_TYPES.includes(file.mimetype)) {
      return cb(ApiError.unprocessable('Thumbnail and preview images must be JPEG, PNG, WEBP or GIF.', 'INVALID_IMAGE_TYPE'));
    }
    return cb(null, true);
  }
  return cb(ApiError.unprocessable(`Unexpected upload field "${file.fieldname}".`, 'UNEXPECTED_FILE_FIELD'));
};

/** Seller product multipart upload: digitalFile (required on create) + optional thumbnailFile / previewFiles. */
export const productUpload = multer({
  storage: memory,
  limits: { fileSize: fileLimit, files: 11, fields: 30, fieldSize: 512 * 1024 },
  fileFilter: productFileFilter,
}).fields([
  { name: 'digitalFile', maxCount: 1 },
  { name: 'thumbnailFile', maxCount: 1 },
  { name: 'previewFiles', maxCount: 8 },
]);

export const UPLOAD_LIMITS = Object.freeze({ imageLimit, fileLimit });
