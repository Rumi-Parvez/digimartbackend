import { ZodError } from 'zod';
import { ApiError } from '../utils/ApiError.js';

/** Validate request parts against Zod schemas and store parsed output on req.valid. */
export function validate({ body, query, params } = {}) {
  return (req, res, next) => {
    try {
      const valid = {};
      if (body !== undefined) valid.body = body.parse(req.body ?? {});
      if (query !== undefined) valid.query = query.parse(req.query ?? {});
      if (params !== undefined) valid.params = params.parse(req.params ?? {});
      req.valid = valid;
      return next();
    } catch (err) {
      if (err instanceof ZodError) {
        const details = err.issues.map((issue) => ({
          field: issue.path.join('.') || '(root)',
          message: issue.message,
        }));
        return next(ApiError.unprocessable('Validation failed. Please check the submitted data.', 'VALIDATION_ERROR', details));
      }
      return next(err);
    }
  };
}
