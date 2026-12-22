import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';

import { connectDb, pingDb, resetDb } from './config/db.js';
import { env } from './config/env.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { globalLimiter, writeLimiter } from './middleware/rateLimit.js';
import { apiRouter } from './routes.js';
import { ApiError } from './utils/ApiError.js';
import { logger } from './utils/logger.js';
import { UPLOADS_DIR } from './utils/storage.js';

/** Stripe posts here; the raw body must reach the signature verifier untouched. */
const WEBHOOK_PATH = '/api/v1/payments/webhook';

/**
 * External payment gateway callbacks and webhooks (SSLCommerz form POST/GET, IPN,
 * Stripe webhook). These are not browser fetch requests from our frontend; SSLCommerz
 * submits an HTML form directly from the gateway/bank OTP origin, which would be
 * wrongly rejected by frontend CORS. They are verified server-to-server instead.
 */
function isExternalPaymentCallback(req) {
  const path = req.path || '';
  return (
    path === WEBHOOK_PATH ||
    path.startsWith('/api/v1/payments/sslcommerz/')
  );
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build origin matchers from CORS_ORIGINS.
 * Exact origins are compared literally; entries containing `*` (for example
 * `https://my-app-*.vercel.app`) become anchored wildcard patterns.
 */
function buildOriginMatchers(entries) {
  return entries.map((entry) => {
    if (entry === '*') return () => true;
    if (!entry.includes('*')) return (origin) => origin === entry;
    const pattern = new RegExp(`^${entry.split('*').map(escapeRegex).join('[^/]*')}$`, 'i');
    return (origin) => pattern.test(origin);
  });
}

export function createApp() {
  const app = express();

  app.disable('x-powered-by');

  // Vercel (and any reverse proxy) terminates TLS in front of the Function.
  // `1` (a hop count, not `true`) keeps express-rate-limit's trust-proxy validation happy
  // and makes req.ip resolve to the real client instead of the proxy.
  app.set('trust proxy', 1);

  // Security
  app.use(helmet({ crossOriginResourcePolicy: false }));

  // CORS (skipped for external payment callbacks/webhooks which come from gateway origins)
  const originMatchers = buildOriginMatchers(env.CORS_ORIGINS);
  const corsMiddleware = cors({
    origin(origin, cb) {
      if (!origin) return cb(null, true);

      const normalized = String(origin).replace(/\/+$/, '');

      if (originMatchers.some((matches) => matches(normalized))) {
        return cb(null, true);
      }

      return cb(
        ApiError.forbidden(
          'Origin is not allowed by CORS.',
          'CORS_BLOCKED',
        ),
      );
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Accept',
      'Origin',
      'Stripe-Signature',
    ],
    exposedHeaders: ['RateLimit', 'RateLimit-Policy', 'Retry-After'],
    maxAge: 86400,
  });

  app.use((req, res, next) => {
    if (isExternalPaymentCallback(req)) return next();
    return corsMiddleware(req, res, next);
  });

  // Cookies
  app.use(cookieParser());

  // Stripe webhook: raw body must be parsed before express.json().
  app.use(
    WEBHOOK_PATH,
    express.raw({
      type: ['application/json', 'application/*+json'],
      limit: '1mb',
    }),
  );

  // Body parsers
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // HTTP logging
  if (!env.IS_TEST) {
    app.use(
      pinoHttp({
        logger,
        autoLogging: {
          ignore: (req) => req.url === '/health',
        },
        serializers: {
          req(req) {
            return {
              id: req.id,
              method: req.method,
              url: req.url,
            };
          },
          res(res) {
            return {
              statusCode: res.statusCode,
            };
          },
        },
      }),
    );
  }

  // Root endpoint
  app.get('/', (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Welcome to DigiMart API',
      service: 'digimart-api',
    });
  });

  // Health check (no database access unless ?db=1 is requested)
  app.get('/health', async (req, res) => {
    const wantsDb = req.query.db === '1' || req.query.db === 'true';
    let database = { status: 'not_checked', latencyMs: null };

    if (wantsDb) {
      try {
        await connectDb();
        database = await pingDb();
      } catch (err) {
        logger.warn(
          { err: { name: err?.name, code: err?.code, message: err?.message } },
          'Health check database connection failed',
        );
        database = { status: 'down', latencyMs: null };
      }
    }

    res.status(200).json({
      success: true,
      message: 'Digimart API is healthy',
      data: {
        status: 'ok',
        service: 'digimart-api',
        environment: env.NODE_ENV,
        storage: env.STORAGE_DRIVER,
        vercel: env.IS_VERCEL,
        database,
        uptime: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    });
  });

  // Static uploads (local driver only; Vercel's filesystem is ephemeral)
  app.use(
    '/api/v1/uploads',
    express.static(UPLOADS_DIR, {
      index: false,
      dotfiles: 'deny',
      maxAge: '7d',
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    }),
  );

  // API rate limits
  app.use('/api', globalLimiter, writeLimiter);

  // Lazily connect MongoDB for API requests and reuse the client across invocations.
  app.use('/api', async (_req, _res, next) => {
    try {
      await connectDb();
      return next();
    } catch (err) {
      logger.error(
        {
          err: {
            name: err?.name,
            code: err?.code,
            message: err?.message,
          },
        },
        'MongoDB connection failed',
      );
      // Drop the broken client so the next request can retry cleanly.
      await resetDb().catch(() => {});
      return next(
        ApiError.serviceUnavailable(
          'The database is temporarily unavailable. Please try again in a moment.',
          'DATABASE_UNAVAILABLE',
        ),
      );
    }
  });

  // API routes
  app.use('/api/v1', apiRouter);

  // Error handling
  app.use(notFound);
  app.use(errorHandler);

  if (env.IS_PROD && env.STORAGE_DRIVER === 'local' && !env.IMGBB_API_KEY) {
    logger.warn(
      'STORAGE_DRIVER=local on a serverless deployment: files are written to the ephemeral /tmp filesystem and are not shared between Function instances. Set STORAGE_DRIVER=s3 and IMGBB_API_KEY for production uploads.',
    );
  }

  return app;
}

export default createApp();
