import { MongoClient } from 'mongodb';
import { env } from './env.js';
import { COLLECTIONS } from './constants.js';
import { logger } from '../utils/logger.js';

let client = null;
let db = null;
let connectPromise = null;

const INDEXES = [
  // 1. Users (Better Auth `user` collection + app fields)
  [COLLECTIONS.USER, { email: 1 }, { unique: true, name: 'email_unique' }],
  [COLLECTIONS.USER, { id: 1 }, { name: 'id_1' }],
  [COLLECTIONS.USER, { role: 1 }, { name: 'role_1' }],
  [COLLECTIONS.USER, { blocked: 1 }, { name: 'blocked_1' }],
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
];

export async function createIndexes(database) {
  const results = [];
  for (const [collection, keys, options] of INDEXES) {
    await database.collection(collection).createIndex(keys, options);
    results.push(`${collection}:${options.name}`);
  }
  return results;
}

/** Backfill string `id` for Better Auth users stored with ObjectId `_id` only. Idempotent. */
async function backfillUserIds(database) {
  await database.collection(COLLECTIONS.USER).updateMany(
    { id: { $exists: false }, _id: { $type: 'objectId' } },
    [{ $set: { id: { $toString: '$_id' } } }],
  );
}

export async function connectDb({ uri = env.MONGO_URI, dbName = env.DB_NAME } = {}) {
  if (db) return db;
  if (connectPromise) return connectPromise;

  const pendingClient = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  connectPromise = (async () => {
    try {
      await pendingClient.connect();
      const database = pendingClient.db(dbName);
      await createIndexes(database);
      await backfillUserIds(database);
      client = pendingClient;
      db = database;
      logger.info({ db: dbName }, 'MongoDB connected and indexes ensured');
      return database;
    } catch (err) {
      try {
        await pendingClient.close();
      } catch (closeError) {
        logger.warn({ err: closeError.message }, 'Failed to close MongoDB client after connection error');
      }
      throw err;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

export function getDb() {
  if (!db) throw new Error('Database not connected. Call connectDb() first.');
  return db;
}

export function col(name) {
  return getDb().collection(name);
}

export async function closeDb() {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
