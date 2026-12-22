import { MongoClient } from 'mongodb';
import { env } from './env.js';
import { COLLECTIONS } from './constants.js';
import { logger } from '../utils/logger.js';

/**
 * MongoDB access for both a long-running server and short-lived serverless Functions.
 *
 * - The client/database pair is cached on `globalThis`, so it survives module reloads
 *   (`node --watch`) and is reused by every warm Function invocation.
 * - Index creation runs once per process, is grouped per collection, tolerates
 *   pre-existing equivalent indexes with different names (error 85/86), and can never
 *   take the whole API down. A failing index build used to reject `connectDb()` and
 *   turn every API request into an HTTP 500.
 * - Pool sizes stay small because many Function instances may connect at once.
 */

const CACHE_KEY = Symbol.for('digimart.mongodb');
const cache =
  globalThis[CACHE_KEY] ??
  (globalThis[CACHE_KEY] = {
    client: null,
    db: null,
    dbName: null,
    connectPromise: null,
    indexesPromise: null,
    backfillDone: false,
  });

const INDEXES = [
  // 1. Users (Better Auth `user` collection + app fields)
  [COLLECTIONS.USER, { email: 1 }, { unique: true, name: 'email_unique' }],
  [COLLECTIONS.USER, { id: 1 }, { name: 'id_1' }],
  [COLLECTIONS.USER, { role: 1 }, { name: 'role_1' }],
  [COLLECTIONS.USER, { blocked: 1 }, { name: 'blocked_1' }],
  [COLLECTIONS.USER, { 'following.creatorId': 1 }, { name: 'following_creatorId' }],
  [COLLECTIONS.USER, { 'sellerVerification.status': 1 }, { name: 'sellerVerification_status' }],
  [COLLECTIONS.USER, { createdAt: -1 }, { name: 'createdAt_-1' }],

  // Better Auth infrastructure
  [COLLECTIONS.SESSION, { token: 1 }, { name: 'token_1' }],
  [COLLECTIONS.SESSION, { userId: 1 }, { name: 'userId_1' }],
  [COLLECTIONS.SESSION, { expiresAt: 1 }, { name: 'expiresAt_1' }],

  // 2. Products
  [COLLECTIONS.PRODUCT, { slug: 1 }, { unique: true, name: 'slug_unique' }],
  [COLLECTIONS.PRODUCT, { status: 1, createdAt: -1 }, { name: 'status_createdAt' }],
  [COLLECTIONS.PRODUCT, { status: 1, category: 1, createdAt: -1 }, { name: 'status_category_createdAt' }],
  [COLLECTIONS.PRODUCT, { status: 1, effectivePrice: 1 }, { name: 'status_effectivePrice' }],
  [COLLECTIONS.PRODUCT, { status: 1, totalSales: -1 }, { name: 'status_totalSales' }],
  [COLLECTIONS.PRODUCT, { status: 1, rating: -1 }, { name: 'status_rating' }],
  [COLLECTIONS.PRODUCT, { status: 1, fileType: 1 }, { name: 'status_fileType' }],
  [COLLECTIONS.PRODUCT, { sellerId: 1, status: 1, createdAt: -1 }, { name: 'seller_status_createdAt' }],

  // 3. Orders
  [COLLECTIONS.ORDER, { orderId: 1 }, { unique: true, name: 'orderId_unique' }],
  [COLLECTIONS.ORDER, { buyerId: 1, createdAt: -1 }, { name: 'buyer_createdAt' }],
  [COLLECTIONS.ORDER, { status: 1, createdAt: -1 }, { name: 'status_createdAt' }],
  [COLLECTIONS.ORDER, { 'payment.status': 1, 'payment.paidAt': -1 }, { name: 'payment_status_paidAt' }],
  [COLLECTIONS.ORDER, { 'payment.transactionId': 1 }, { name: 'payment_transactionId' }],
  [COLLECTIONS.ORDER, { 'payment.checkoutSessionId': 1 }, { name: 'payment_checkoutSessionId', sparse: true }],
  [COLLECTIONS.ORDER, { 'payment.gatewayMeta.tranIds': 1 }, { name: 'payment_sslcommerz_tranIds', sparse: true }],
  [COLLECTIONS.ORDER, { 'items.sellerId': 1 }, { name: 'items_sellerId' }],
  [COLLECTIONS.ORDER, { 'items.productId': 1, buyerId: 1 }, { name: 'items_productId_buyerId' }],

  // 4. Reviews
  [COLLECTIONS.REVIEW, { productId: 1, buyerId: 1 }, { unique: true, name: 'product_buyer_unique' }],
  [COLLECTIONS.REVIEW, { productId: 1, createdAt: -1 }, { name: 'product_createdAt' }],
  [COLLECTIONS.REVIEW, { sellerId: 1, createdAt: -1 }, { name: 'seller_createdAt' }],
  [COLLECTIONS.REVIEW, { buyerId: 1, createdAt: -1 }, { name: 'buyer_createdAt' }],

  // 5. Seller applications
  [COLLECTIONS.SELLER_APPLICATION, { userId: 1 }, { unique: true, name: 'userId_unique' }],
  [COLLECTIONS.SELLER_APPLICATION, { status: 1, createdAt: -1 }, { name: 'status_createdAt' }],

  // 6. Notifications (+ admin activity log entries)
  [COLLECTIONS.NOTIFICATION, { userId: 1, read: 1, createdAt: -1 }, { name: 'userId_read_createdAt' }],
  [COLLECTIONS.NOTIFICATION, { audience: 1, type: 1, createdAt: -1 }, { name: 'audience_type_createdAt' }],

  // 7. Blog articles (stored inside notification collection, type: 'blog_post')
  [
    COLLECTIONS.NOTIFICATION,
    { 'meta.slug': 1 },
    { unique: true, partialFilterExpression: { type: 'blog_post' }, name: 'blog_slug_unique' },
  ],
  [
    COLLECTIONS.NOTIFICATION,
    { type: 1, 'meta.status': 1, createdAt: -1 },
    { name: 'blog_type_status_createdAt' },
  ],
  // 8. Coupons (stored inside the notification collection, type: 'coupon')
  [
    COLLECTIONS.NOTIFICATION,
    { 'meta.code': 1 },
    { unique: true, partialFilterExpression: { type: 'coupon' }, name: 'coupon_code_unique' },
  ],
  [COLLECTIONS.NOTIFICATION, { type: 1, createdAt: -1 }, { name: 'notification_type_createdAt' }],
];

/** MongoDB error codes raised when an equivalent index already exists under another name. */
const INDEX_CONFLICT_CODES = new Set([85, 86]);
/** MongoDB error codes raised when another index build is already in progress. */
const INDEX_BUILD_IN_PROGRESS_CODES = new Set([125]);

const MONGO_CLIENT_OPTIONS = Object.freeze({
  maxPoolSize: env.MONGO_MAX_POOL_SIZE,
  minPoolSize: env.MONGO_MIN_POOL_SIZE,
  // A Function must fail fast instead of hanging until Vercel's timeout.
  serverSelectionTimeoutMS: env.DB_CONNECT_TIMEOUT_MS,
  connectTimeoutMS: env.DB_CONNECT_TIMEOUT_MS + 2000,
  socketTimeoutMS: 45000,
  maxIdleTimeMS: 60000,
  retryWrites: true,
  appName: 'digimart-api',
});

function groupIndexes() {
  const grouped = new Map();
  for (const entry of INDEXES) {
    const [collection, keys, options] = entry;
    if (!grouped.has(collection)) grouped.set(collection, []);
    grouped.get(collection).push({ keys, options });
  }
  return grouped;
}

/**
 * Create every index. Equivalent-but-differently-named indexes are logged and skipped,
 * because Better Auth (or an earlier deployment) may have created them already.
 * Real failures (permissions, malformed spec) are re-thrown.
 */
export async function createIndexes(database) {
  const results = [];
  for (const [collection, entries] of groupIndexes()) {
    const settled = await Promise.allSettled(
      entries.map(({ keys, options }) =>
        database.collection(collection).createIndex(keys, options),
      ),
    );

    settled.forEach((result, index) => {
      const { options } = entries[index];
      if (result.status === 'fulfilled') {
        results.push(`${collection}:${options.name}`);
        return;
      }

      const err = result.reason || {};
      if (INDEX_CONFLICT_CODES.has(err.code) || INDEX_BUILD_IN_PROGRESS_CODES.has(err.code)) {
        logger.warn(
          { collection, index: options.name, code: err.code },
          'Index already exists with a different definition/name; keeping the existing index',
        );
        return;
      }

      logger.error(
        { collection, index: options.name, code: err.code, err: err.message },
        'Failed to create MongoDB index',
      );
      throw err;
    });
  }
  return results;
}

/** Best-effort index sync used at connection time: never rejects. */
export async function ensureIndexes(database) {
  if (!env.DB_INDEX_SYNC) return [];
  if (cache.indexesPromise) return cache.indexesPromise;

  cache.indexesPromise = (async () => {
    try {
      return await createIndexes(database);
    } catch (err) {
      logger.error(
        { err: err.message, code: err.code },
        'Index synchronisation failed; continuing without blocking API traffic',
      );
      return [];
    }
  })();

  return cache.indexesPromise;
}

/** Backfill string `id` for Better Auth users stored with ObjectId `_id` only. Idempotent. */
async function backfillUserIds(database) {
  if (cache.backfillDone) return;
  try {
    await database.collection(COLLECTIONS.USER).updateMany(
      { id: { $exists: false }, _id: { $type: 'objectId' } },
      [{ $set: { id: { $toString: '$_id' } } }],
    );
    cache.backfillDone = true;
  } catch (err) {
    // Non-fatal: authentication resolves both `id` and `_id` shapes anyway.
    logger.warn({ err: err.message }, 'User id backfill skipped');
  }
}

/**
 * Connect (or reuse) the MongoDB client.
 * Concurrent callers share one in-flight connection promise.
 */
export async function connectDb({ uri = env.MONGO_URI, dbName = env.DB_NAME } = {}) {
  if (cache.db && cache.dbName === dbName) return cache.db;
  if (cache.connectPromise && cache.dbName === dbName) return cache.connectPromise;

  // A cached client bound to another database (tests, scripts) must be released first.
  if (cache.client) await closeDb().catch(() => {});

  cache.dbName = dbName;
  const pendingClient = new MongoClient(uri, MONGO_CLIENT_OPTIONS);

  cache.connectPromise = (async () => {
    try {
      await pendingClient.connect();
      const database = pendingClient.db(dbName);
      cache.client = pendingClient;
      cache.db = database;

      await ensureIndexes(database);
      await backfillUserIds(database);

      logger.info({ db: dbName }, 'MongoDB connected and indexes ensured');
      return database;
    } catch (err) {
      cache.client = null;
      cache.db = null;
      cache.indexesPromise = null;
      try {
        await pendingClient.close();
      } catch (closeError) {
        logger.warn({ err: closeError.message }, 'Failed to close MongoDB client after connection error');
      }
      throw err;
    } finally {
      cache.connectPromise = null;
    }
  })();

  return cache.connectPromise;
}

export function getDb() {
  if (!cache.db) throw new Error('Database not connected. Call connectDb() first.');
  return cache.db;
}

export function col(name) {
  return getDb().collection(name);
}

/** Ping the database with a hard timeout (used by /health?db=1). Never throws. */
export async function pingDb(timeoutMs = 2000) {
  if (!cache.db) return { status: 'down', latencyMs: null };
  const startedAt = Date.now();
  let timer;
  try {
    await Promise.race([
      cache.db.command({ ping: 1 }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('MongoDB ping timed out')), timeoutMs);
      }),
    ]);
    return { status: 'up', latencyMs: Date.now() - startedAt };
  } catch (err) {
    logger.warn({ err: err.message }, 'MongoDB ping failed');
    return { status: 'down', latencyMs: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Drop the cached client so the next request attempts a fresh connection. */
export async function resetDb() {
  const current = cache.client;
  cache.client = null;
  cache.db = null;
  cache.dbName = null;
  cache.connectPromise = null;
  cache.indexesPromise = null;
  cache.backfillDone = false;
  if (current) {
    try {
      await current.close();
    } catch (err) {
      logger.warn({ err: err.message }, 'Failed to close MongoDB client');
    }
  }
}

export async function closeDb() {
  await resetDb();
}
