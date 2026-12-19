import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';

import { connectDb } from './config/db.js';
import { env } from './config/env.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { globalLimiter, writeLimiter } from './middleware/rateLimit.js';
import { apiRouter } from './routes.js';
import { ApiError } from './utils/ApiError.js';
import { logger } from './utils/logger.js';
import { UPLOADS_DIR } from './utils/storage.js';

function createApp() {
  const app = express();

  app.disable('x-powered-by');

  if (env.IS_PROD) {
    app.set('trust proxy', 1);
  }

  // Security
  app.use(helmet({ crossOriginResourcePolicy: false }));

  // CORS
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin) return cb(null, true);

        const normalized = String(origin).replace(/\/$/, '');

        if (env.CORS_ORIGINS.includes(normalized)) {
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
      ],
      maxAge: 86400,
    }),
  );

  // Cookies
  app.use(cookieParser());

  // Stripe webhook: raw body must come before express.json()
  app.use(
    '/api/v1/payments/webhook',
    express.raw({
      type: 'application/json',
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

  // Health check
  app.get('/health', (req, res) => {
    res.status(200).json({
      success: true,
      message: 'Digimart API is healthy',
      data: {
        status: 'ok',
        service: 'digimart-api',
        environment: env.NODE_ENV,
        storage: env.STORAGE_DRIVER,
        uptime: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    });
  });

  // Static uploads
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

  // Lazy MongoDB connection for API requests
  app.use('/api', async (_req, _res, next) => {
    await connectDb();
    next();
  });

  // API routes
  app.use('/api/v1', apiRouter);

  // Error handling
  app.use(notFound);
  app.use(errorHandler);

  return app;
}

const app = createApp();

export default app;
