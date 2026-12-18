import pino from 'pino';
import { env } from '../config/env.js';

export const logger = pino({
  level: env.IS_TEST ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'res.headers["set-cookie"]',
      'password',
      'token',
      'secret',
    ],
    censor: '[redacted]',
  },
});
