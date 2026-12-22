import 'dotenv/config';
import { z } from 'zod';

/**
 * Environment configuration.
 *
 * Values are validated once at module load. Every string is trimmed (and surrounding
 * quotes stripped) because deployment dashboards frequently store values with trailing
 * whitespace or pasted quotes — which silently breaks MongoDB URIs and the Better Auth
 * cookie HMAC. URLs accept bare hosts (`my-app.vercel.app`) and are normalised to
 * `https://…`, so a missing scheme can no longer crash the whole Function at boot.
 */

const boolish = (def) =>
  z.preprocess((v) => {
    if (v === undefined || v === null || v === '') return def;
    if (typeof v === 'boolean') return v;
    return ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase());
  }, z.boolean());

/** Trim, then strip a matching pair of surrounding quotes. */
function cleanString(value) {
  if (typeof value !== 'string') return value;
  let out = value.trim();
  if (
    (out.startsWith('"') && out.endsWith('"')) ||
    (out.startsWith("'") && out.endsWith("'"))
  ) {
    out = out.slice(1, -1);
  }
  return out.trim();
}

const trimmed = (schema) => z.preprocess(cleanString, schema);

/** Normalise a value into an http(s) URL. Bare hosts become https://<host>. */
function normalizeHttpUrl(value) {
  if (value === undefined || value === null) return undefined;
  const raw = cleanString(String(value)).replace(/\/+$/, '');
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://${raw}`;
}

const httpUrl = (def) =>
  z.preprocess((v) => normalizeHttpUrl(v) ?? def, z.string().url());

const optionalHttpUrl = z.preprocess(
  (v) => normalizeHttpUrl(v),
  z.string().url().optional(),
);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  DATABASE_NAME: trimmed(z.string().min(1).default('DigiMart_DB')),
  MONGODB_CLIENT_URL: trimmed(z.string().min(10, 'MONGODB_CLIENT_URL is required')),

  // Serverless-friendly connection pooling (each Function instance owns one client).
  MONGODB_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  MONGODB_MIN_POOL_SIZE: z.coerce.number().int().min(0).max(100).default(0),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(8000),
  DB_INDEX_SYNC: boolish(true),

  BETTER_AUTH_SECRET: trimmed(z.string().min(16, 'BETTER_AUTH_SECRET must be at least 16 characters')),
  BETTER_AUTH_URL: httpUrl('http://localhost:3000'),
  AUTH_COOKIE_PREFIX: trimmed(z.string().min(1).default('better-auth')),
  CORS_ORIGINS: trimmed(z.string().default('http://localhost:3000')),
  API_PUBLIC_URL: optionalHttpUrl,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  STORAGE_DRIVER: trimmed(z.enum(['local', 's3', 'supabase']).optional()),
  S3_ENDPOINT: trimmed(z.string().optional()),
  S3_REGION: trimmed(z.string().optional()),
  S3_BUCKET: trimmed(z.string().optional()),
  S3_ACCESS_KEY_ID: trimmed(z.string().optional()),
  S3_SECRET_ACCESS_KEY: trimmed(z.string().optional()),
  S3_FORCE_PATH_STYLE: boolish(false),

  // Supabase private storage (secret key is server-side only — never expose to the browser).
  SUPABASE_URL: trimmed(z.string().url().optional().or(z.literal(''))),
  SUPABASE_SECRET_KEY: trimmed(z.string().optional()),
  SUPABASE_SERVICE_ROLE_KEY: trimmed(z.string().optional()),
  SUPABASE_STORAGE_BUCKET: trimmed(z.string().min(1).default('digimart-private-files')),
  SUPABASE_MAX_FILE_MB: z.coerce.number().min(1).max(500).default(50),
  SUPABASE_SIGNED_UPLOAD_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(120),
  SUPABASE_SIGNED_DOWNLOAD_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(120),

  IMGBB_API_KEY: trimmed(z.string().optional()),
  MAX_DIGITAL_FILE_MB: z.coerce.number().min(1).max(1024).default(100),
  MAX_IMAGE_MB: z.coerce.number().min(1).max(25).default(5),
  RATE_LIMIT_MAX: z.coerce.number().int().min(10).default(300),
  RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(5).default(60),
  DOWNLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  STRIPE_SECRET_KEY: trimmed(z.string().optional().default('')),
  STRIPE_PUBLISHABLE_KEY: trimmed(z.string().optional().default('')),
  STRIPE_WEBHOOK_SECRET: trimmed(z.string().optional().default('')),

  // SSLCommerz hosted checkout (server-side credentials only — never expose to the browser).
  SSLCOMMERZ_STORE_ID: trimmed(z.string().optional().default('')),
  SSLCOMMERZ_STORE_PASSWORD: trimmed(z.string().optional().default('')),
  SSLCOMMERZ_IS_LIVE: boolish(false),
  // SSLCommerz collects payments in Bangladeshi Taka (BDT). Product prices are stored in USD,
  // so each SSLCommerz checkout converts the server-side order total with this rate (BDT per 1 USD).
  SSLCOMMERZ_USD_BDT_RATE: z.coerce.number().finite().min(1).max(1000).default(122),
  // Optional callback overrides. When omitted, callbacks are derived from API_PUBLIC_URL:
  // <API_PUBLIC_URL>/api/v1/payments/sslcommerz/{success,fail,cancel,ipn}
  SSLCOMMERZ_SUCCESS_URL: optionalHttpUrl,
  SSLCOMMERZ_FAIL_URL: optionalHttpUrl,
  SSLCOMMERZ_CANCEL_URL: optionalHttpUrl,
  SSLCOMMERZ_IPN_URL: optionalHttpUrl,
  FRONTEND_URL: optionalHttpUrl,

  // ---------------------------------------------------------------------------
  // DigiMart Intelligence — Google AI assistant configuration
  // ---------------------------------------------------------------------------
  GOOGLE_AI_API_KEY: trimmed(z.string().optional().default('')),
  AI_ENABLED: boolish(true),
  AI_PRIMARY_PROVIDER: trimmed(z.string().min(1).default('google')),
  AI_PRIMARY_MODEL: trimmed(z.string().min(1).default('gemini-3.5-flash-lite')),
  AI_FALLBACK_ENABLED: boolish(true),
  AI_FALLBACK_PROVIDER: trimmed(z.string().min(1).default('google')),
  AI_FALLBACK_MODEL: trimmed(z.string().min(1).default('gemini-3.5-flash')),
  AI_IMAGE_MODEL: trimmed(z.string().min(1).default('gemini-nano-banana-3')),
  AI_IMAGE_REQUEST_TIMEOUT: z.coerce.number().int().min(1000).max(180000).default(90000),
  AI_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.4),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(32768).default(2048),
  AI_REQUEST_TIMEOUT: z.coerce.number().int().min(1000).max(120000).default(30000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(1),
  AI_STREAMING_ENABLED: boolish(true),
  AI_WEB_SEARCH_ENABLED: boolish(true),
  AI_KNOWLEDGE_ENABLED: boolish(true),
  AI_RAG_ENABLED: boolish(true),
  AI_MAX_HISTORY_MESSAGES: z.coerce.number().int().min(1).max(50).default(15),
  AI_MAX_MESSAGE_LENGTH: z.coerce.number().int().min(100).max(20000).default(5000),
  AI_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60000),
  AI_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(20),
  AI_VECTOR_SEARCH_ENABLED: boolish(false),
  AI_EMBEDDING_MODEL: trimmed(z.string().optional().default('')),

  // Injected automatically by the Vercel platform.
  VERCEL: trimmed(z.string().optional()),
  VERCEL_URL: trimmed(z.string().optional()),
  VERCEL_PROJECT_PRODUCTION_URL: trimmed(z.string().optional()),
  VERCEL_ENV: trimmed(z.string().optional()),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  throw new Error(
    `Invalid environment configuration -> ${issues}. ` +
      'Set these variables in the deployment dashboard (Vercel: Project > Settings > Environment Variables).',
  );
}

const raw = parsed.data;
const isTest = raw.NODE_ENV === 'test';
const isVercel = Boolean(process.env.VERCEL) || Boolean(raw.VERCEL);
const s3Configured = Boolean(
  raw.STORAGE_DRIVER === 's3' &&
    raw.S3_ENDPOINT &&
    raw.S3_BUCKET &&
    raw.S3_ACCESS_KEY_ID &&
    raw.S3_SECRET_ACCESS_KEY,
);
const supabaseSecretKey = (raw.SUPABASE_SECRET_KEY || raw.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const supabaseConfigured = Boolean(
  raw.SUPABASE_URL && supabaseSecretKey && raw.SUPABASE_STORAGE_BUCKET,
);

/** Stable deployment origin provided by Vercel (no scheme), e.g. `my-api.vercel.app`. */
const vercelOrigin = (() => {
  const host = String(raw.VERCEL_PROJECT_PRODUCTION_URL || raw.VERCEL_URL || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (!host) return '';
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  return `${isLocal ? 'http' : 'https'}://${host}`;
})();

/** Origin normalisation for CORS entries (scheme-less values become https). */
function normalizeOrigin(value) {
  const entry = cleanString(String(value ?? '')).replace(/\/+$/, '');
  if (!entry) return '';
  if (entry === '*') return '*';
  if (/^https?:\/\//i.test(entry)) return entry;
  return `https://${entry}`;
}

const betterAuthUrl = raw.BETTER_AUTH_URL.replace(/\/+$/, '');
const configuredCors = raw.CORS_ORIGINS.split(',')
  .map(normalizeOrigin)
  .filter(Boolean);

// The frontend origin is always reachable: CORS_ORIGINS may be omitted on a fresh
// deployment while BETTER_AUTH_URL / FRONTEND_URL already point at the frontend.
const frontendUrl = (
  raw.FRONTEND_URL ||
  configuredCors.find((origin) => origin !== '*') ||
  betterAuthUrl
).replace(/\/+$/, '');

// Loopback origins are always reachable so a localhost frontend (including
// through Next.js's same-origin `/api/v1` rewrite proxy) can call this API even
// when the API itself is deployed. The backend keeps no browser-cookie auth
// state on its own host, so this does not weaken the env-driven allowlist.
const loopbackDevOrigins = [
  'http://localhost',
  'http://localhost:3000',
  'http://localhost:*',
  'http://127.0.0.1',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:*',
  'http://[::1]',
  'http://[::1]:*',
];

const corsOrigins = [
  ...new Set(
    [...configuredCors, betterAuthUrl, frontendUrl, ...loopbackDevOrigins]
      .map(normalizeOrigin)
      .filter(Boolean),
  ),
];

const apiPublicUrl = (
  raw.API_PUBLIC_URL ||
  vercelOrigin ||
  `http://localhost:${raw.PORT}`
).replace(/\/+$/, '');

// SSLCommerz callbacks always hit our backend first (server-side validation), then redirect
// the browser to the frontend result page. Explicit env overrides win when provided.
const sslCommerzCallbackBase = `${apiPublicUrl}/api/v1/payments/sslcommerz`;
const sslCommerzCallbacks = Object.freeze({
  success: raw.SSLCOMMERZ_SUCCESS_URL || `${sslCommerzCallbackBase}/success`,
  fail: raw.SSLCOMMERZ_FAIL_URL || `${sslCommerzCallbackBase}/fail`,
  cancel: raw.SSLCOMMERZ_CANCEL_URL || `${sslCommerzCallbackBase}/cancel`,
  ipn: raw.SSLCOMMERZ_IPN_URL || `${sslCommerzCallbackBase}/ipn`,
});
const sslCommerzConfigured = Boolean(raw.SSLCOMMERZ_STORE_ID && raw.SSLCOMMERZ_STORE_PASSWORD);

if (!corsOrigins.length) {
  console.warn('[env] CORS_ORIGINS is empty; browser requests will be blocked.');
}

export const env = Object.freeze({
  NODE_ENV: raw.NODE_ENV,
  IS_TEST: isTest,
  IS_PROD: raw.NODE_ENV === 'production',
  IS_VERCEL: isVercel,
  PORT: raw.PORT,
  MONGO_URI: raw.MONGODB_CLIENT_URL,
  DB_NAME: isTest ? `${raw.DATABASE_NAME}_test` : raw.DATABASE_NAME,
  MONGO_MAX_POOL_SIZE: raw.MONGODB_MAX_POOL_SIZE,
  MONGO_MIN_POOL_SIZE: raw.MONGODB_MIN_POOL_SIZE,
  DB_CONNECT_TIMEOUT_MS: raw.DB_CONNECT_TIMEOUT_MS,
  DB_INDEX_SYNC: raw.DB_INDEX_SYNC,
  BETTER_AUTH_SECRET: raw.BETTER_AUTH_SECRET,
  BETTER_AUTH_URL: betterAuthUrl,
  AUTH_COOKIE_PREFIX: raw.AUTH_COOKIE_PREFIX,
  CORS_ORIGINS: corsOrigins,
  API_PUBLIC_URL: apiPublicUrl,
  LOG_LEVEL: raw.LOG_LEVEL,
  STORAGE_DRIVER:
    raw.STORAGE_DRIVER ||
    (s3Configured ? 's3' : supabaseConfigured ? 'supabase' : 'local'),
  S3: {
    endpoint: raw.S3_ENDPOINT,
    region: raw.S3_REGION || 'auto',
    bucket: raw.S3_BUCKET,
    accessKeyId: raw.S3_ACCESS_KEY_ID,
    secretAccessKey: raw.S3_SECRET_ACCESS_KEY,
    forcePathStyle: raw.S3_FORCE_PATH_STYLE,
  },
  S3_CONFIGURED: s3Configured,
  SUPABASE: {
    url: (raw.SUPABASE_URL || '').replace(/\/+$/, ''),
    secretKey: supabaseSecretKey,
    bucket: raw.SUPABASE_STORAGE_BUCKET,
    maxFileMb: raw.SUPABASE_MAX_FILE_MB,
    uploadTtlSeconds: raw.SUPABASE_SIGNED_UPLOAD_TTL_SECONDS,
    downloadTtlSeconds: raw.SUPABASE_SIGNED_DOWNLOAD_TTL_SECONDS,
  },
  SUPABASE_CONFIGURED: supabaseConfigured,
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
  SSLCOMMERZ: Object.freeze({
    storeId: raw.SSLCOMMERZ_STORE_ID,
    storePassword: raw.SSLCOMMERZ_STORE_PASSWORD,
    isLive: raw.SSLCOMMERZ_IS_LIVE,
    usdToBdtRate: raw.SSLCOMMERZ_USD_BDT_RATE,
    callbacks: sslCommerzCallbacks,
  }),
  SSLCOMMERZ_ENABLED: sslCommerzConfigured,
  FRONTEND_URL: frontendUrl,
  AI: {
    enabled: raw.AI_ENABLED,
    apiKey: raw.GOOGLE_AI_API_KEY || '',
    hasApiKey: Boolean(raw.GOOGLE_AI_API_KEY),
    primaryProvider: raw.AI_PRIMARY_PROVIDER.toLowerCase(),
    primaryModel: raw.AI_PRIMARY_MODEL,
    fallbackEnabled: raw.AI_FALLBACK_ENABLED,
    fallbackProvider: raw.AI_FALLBACK_PROVIDER.toLowerCase(),
    fallbackModel: raw.AI_FALLBACK_MODEL,
    imageModel: raw.AI_IMAGE_MODEL,
    imageRequestTimeoutMs: raw.AI_IMAGE_REQUEST_TIMEOUT,
    temperature: raw.AI_TEMPERATURE,
    maxOutputTokens: raw.AI_MAX_OUTPUT_TOKENS,
    requestTimeoutMs: raw.AI_REQUEST_TIMEOUT,
    maxRetries: raw.AI_MAX_RETRIES,
    streamingEnabled: raw.AI_STREAMING_ENABLED,
    webSearchEnabled: raw.AI_WEB_SEARCH_ENABLED,
    knowledgeEnabled: raw.AI_KNOWLEDGE_ENABLED,
    ragEnabled: raw.AI_RAG_ENABLED,
    maxHistoryMessages: raw.AI_MAX_HISTORY_MESSAGES,
    maxMessageLength: raw.AI_MAX_MESSAGE_LENGTH,
    rateLimitWindowMs: raw.AI_RATE_LIMIT_WINDOW_MS,
    rateLimitMaxRequests: raw.AI_RATE_LIMIT_MAX_REQUESTS,
    vectorSearchEnabled: raw.AI_VECTOR_SEARCH_ENABLED,
    embeddingModel: raw.AI_EMBEDDING_MODEL || '',
  },
});
