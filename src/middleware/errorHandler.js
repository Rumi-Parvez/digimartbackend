import { ZodError } from 'zod';
import { ApiError } from '../utils/ApiError.js';
import { logger } from '../utils/logger.js';

export function notFound(req, res, next) {
  next(ApiError.notFound(`Route ${req.method} ${req.originalUrl} was not found.`, 'ROUTE_NOT_FOUND'));
}

const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: 'Uploaded file is too large.',
  LIMIT_FILE_COUNT: 'Too many files were uploaded.',
  LIMIT_UNEXPECTED_FILE: 'Unexpected file field in upload.',
  LIMIT_FIELD_VALUE: 'A form field value is too large.',
  LIMIT_PART_COUNT: 'Too many form parts were sent.',
};

/** MongoDB driver errors that mean "the database is unreachable", not "the request was bad". */
const DB_UNAVAILABLE_ERRORS = new Set([
  'MongoServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerClosedError',
  'MongoTopologyClosedError',
  'MongoNotConnectedError',
  'MongoTimeoutError',
  'MongoPoolClearedError',
]);

const DB_UNAVAILABLE_CODES = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN']);

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Something went wrong. Please try again later.';
  let details;

  if (err instanceof ZodError) {
    status = 422;
    code = 'VALIDATION_ERROR';
    message = 'Validation failed. Please check the submitted data.';
    details = err.issues.map((issue) => ({
      field: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
  } else if (err?.isApiError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err?.name === 'MulterError') {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 422;
    code = err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : err.code || 'UPLOAD_ERROR';
    message = MULTER_MESSAGES[err.code] || `Upload error: ${err.message}`;
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body contains invalid JSON.';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request body is too large.';
  } else if (DB_UNAVAILABLE_ERRORS.has(err?.name) || DB_UNAVAILABLE_CODES.has(err?.code)) {
    // A dropped/refused MongoDB connection is an availability problem (503), not a bug (500).
    status = 503;
    code = 'DATABASE_UNAVAILABLE';
    message = 'The database is temporarily unavailable. Please try again in a moment.';
  } else if (err?.code === 11000) {
    status = 409;
    code = 'DUPLICATE_KEY';
    message = 'A record with these details already exists.';
    const keyValue = err.keyValue ? Object.keys(err.keyValue).join(', ') : undefined;
    if (keyValue) details = [{ field: keyValue, message: 'Must be unique' }];
  } else if (err?.name === 'BSONError' || err?.name === 'BSONTypeError') {
    status = 400;
    code = 'INVALID_ID';
    message = 'Invalid identifier supplied.';
  } else if (err?.code === 403 && err?.codeName === 'Forbidden') {
    status = 403;
    code = 'DB_FORBIDDEN';
    message = 'Database access denied.';
  }

  if (status >= 500) {
    const logContext = {
      err,
      errorName: err?.name,
      errorCode: err?.code,
      method: req.method,
      url: req.originalUrl,
    };
    // Intentional 5xx responses (e.g. 503 DATABASE_UNAVAILABLE) were already logged with
    // their root cause at the source; avoid reporting the same failure as an unhandled bug.
    if (err?.isApiError) {
      logger.warn(logContext, 'Request completed with a 5xx API error');
    } else {
      logger.error(logContext, 'Unhandled server error');
    }
  }

  const body = { success: false, code, message };
  if (details !== undefined) body.errors = details;
  return res.status(status).json(body);
}
