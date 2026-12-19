import 'dotenv/config';
import { z } from 'zod';

const boolish = (def) =>
  z.preprocess((v) => {
    if (v === undefined || v === '') return def;
    if (typeof v === 'boolean') return v;
    return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
  }, z.boolean());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  DATABASE_NAME: z.string().min(1).default('DigiMart_DB'),
  MONGODB_CLIENT_URL: z.string().min(10, 'MONGODB_CLIENT_URL is required'),
  BETTER_AUTH_SECRET: z.string().min(16, 'BETTER_AUTH_SECRET must be at least 16 characters'),
  BETTER_AUTH_URL: z.string().url().default('http://localhost:3000'),
  AUTH_COOKIE_PREFIX: z.string().min(1).default('better-auth'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  API_PUBLIC_URL: z.string().url().default('http://localhost:5000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  STORAGE_DRIVER: z.enum(['local', 's3']).optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: boolish(false),
  IMGBB_API_KEY: z.string().optional(),
  MAX_DIGITAL_FILE_MB: z.coerce.number().min(1).max(1024).default(100),
  MAX_IMAGE_MB: z.coerce.number().min(1).max(25).default(5),
  RATE_LIMIT_MAX: z.coerce.number().int().min(10).default(300),
  RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(5).default(60),
  DOWNLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  STRIPE_SECRET_KEY: z.string().trim().optional().default(''),
  STRIPE_PUBLISHABLE_KEY: z.string().trim().optional().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().trim().optional().default(''),
  FRONTEND_URL: z.string().url().optional(),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(`Invalid environment configuration -> ${issues}`);
}

const raw = parsed.data;
const isTest = raw.NODE_ENV === 'test';
const s3Configured = Boolean(
  raw.STORAGE_DRIVER === 's3' &&
    raw.S3_ENDPOINT &&
    raw.S3_BUCKET &&
    raw.S3_ACCESS_KEY_ID &&
    raw.S3_SECRET_ACCESS_KEY,
);

export const env = Object.freeze({
  NODE_ENV: raw.NODE_ENV,
  IS_TEST: isTest,
  IS_PROD: raw.NODE_ENV === 'production',
  PORT: raw.PORT,
  MONGO_URI: raw.MONGODB_CLIENT_URL,
  DB_NAME: isTest ? `${raw.DATABASE_NAME}_test` : raw.DATABASE_NAME,
  BETTER_AUTH_SECRET: raw.BETTER_AUTH_SECRET,
  BETTER_AUTH_URL: raw.BETTER_AUTH_URL.replace(/\/$/, ''),
  AUTH_COOKIE_PREFIX: raw.AUTH_COOKIE_PREFIX,
  CORS_ORIGINS: raw.CORS_ORIGINS.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  API_PUBLIC_URL: raw.API_PUBLIC_URL.replace(/\/$/, ''),
  LOG_LEVEL: raw.LOG_LEVEL,
  STORAGE_DRIVER: raw.STORAGE_DRIVER || (s3Configured ? 's3' : 'local'),
  S3: {
    endpoint: raw.S3_ENDPOINT,
    region: raw.S3_REGION || 'auto',
    bucket: raw.S3_BUCKET,
    accessKeyId: raw.S3_ACCESS_KEY_ID,
    secretAccessKey: raw.S3_SECRET_ACCESS_KEY,
    forcePathStyle: raw.S3_FORCE_PATH_STYLE,
  },
  S3_CONFIGURED: s3Configured,
  IMGBB_API_KEY: raw.IMGBB_API_KEY || '',
  MAX_DIGITAL_FILE_MB: raw.MAX_DIGITAL_FILE_MB,
  MAX_IMAGE_MB: raw.MAX_IMAGE_MB,
  RATE_LIMIT_MAX: raw.RATE_LIMIT_MAX,
  RATE_LIMIT_WRITE_MAX: raw.RATE_LIMIT_WRITE_MAX,
  DOWNLOAD_URL_TTL_SECONDS: raw.DOWNLOAD_URL_TTL_SECONDS,
  STRIPE_SECRET_KEY: raw.STRIPE_SECRET_KEY,
  STRIPE_PUBLISHABLE_KEY: raw.STRIPE_PUBLISHABLE_KEY,
  STRIPE_WEBHOOK_SECRET: raw.STRIPE_WEBHOOK_SECRET,
  STRIPE_ENABLED: Boolean(raw.STRIPE_SECRET_KEY),
  FRONTEND_URL: (raw.FRONTEND_URL || raw.BETTER_AUTH_URL).replace(/\/$/, ''),
});
