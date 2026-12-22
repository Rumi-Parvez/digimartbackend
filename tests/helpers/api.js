import crypto from 'node:crypto';
import request from 'supertest';

if (process.env.NODE_ENV === 'test') {
  process.env.API_PUBLIC_URL = 'http://localhost:5000';
  process.env.FRONTEND_URL = 'http://localhost:3000';
  process.env.STORAGE_DRIVER = 'local';
  process.env.IMGBB_API_KEY = '';
  process.env.DOWNLOAD_URL_TTL_SECONDS = '300';
  if (process.env.STRIPE_WEBHOOK_SECRET === undefined) {
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_only';
  }
  // Never let tests hit the real SSLCommerz API or production callback URLs; the payment
  // tests inject an in-memory fake client. Callback URLs derive from the test API_PUBLIC_URL.
  process.env.SSLCOMMERZ_STORE_ID = 'test_store_id';
  process.env.SSLCOMMERZ_STORE_PASSWORD = 'test_store_password';
  process.env.SSLCOMMERZ_IS_LIVE = 'false';
  process.env.SSLCOMMERZ_USD_BDT_RATE = '120';
  process.env.SSLCOMMERZ_SUCCESS_URL = '';
  process.env.SSLCOMMERZ_FAIL_URL = '';
  process.env.SSLCOMMERZ_CANCEL_URL = '';
  process.env.SSLCOMMERZ_IPN_URL = '';
}

/** Import modules AFTER NODE_ENV=test is set by the test file, reset the test DB, build the app. */
export async function bootstrap() {
  const dbMod = await import('../../src/config/db.js');
  const appMod = await import('../../src/app.js');
  const tokensMod = await import('../../src/utils/tokens.js');
  const constants = await import('../../src/config/constants.js');
  const envMod = await import('../../src/config/env.js');

  const db = await dbMod.connectDb();
  for (const c of await db.listCollections().toArray()) {
    await db.collection(c.name).drop().catch(() => {});
  }
  await dbMod.createIndexes(db);

  return {
    app: appMod.createApp(),
    db,
    dbMod,
    env: envMod.env,
    signSessionToken: tokensMod.signSessionToken,
    constants,
  };
}

export async function createUser(db, overrides = {}) {
  const now = new Date();
  const doc = {
    id: overrides.id || crypto.randomBytes(12).toString('hex'),
    name: 'Test User',
    email: `user_${crypto.randomBytes(5).toString('hex')}@test.local`,
    emailVerified: false,
    image: null,
    role: 'buyer',
    blocked: false,
    phone: null,
    bio: null,
    storeName: null,
    storeDescription: null,
    cart: [],
    wishlist: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  await db.collection('user').insertOne(doc);
  return doc;
}

export async function addSession(db, user, { expired = false } = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (expired ? -60000 : 7 * 24 * 60 * 60 * 1000));
  await db.collection('session').insertOne({
    id: crypto.randomUUID(),
    token,
    userId: user.id,
    expiresAt,
    createdAt: now,
    updatedAt: now,
    ipAddress: '127.0.0.1',
    userAgent: 'node-test',
  });
  return token;
}

export function cookieFor(token, signSessionToken) {
  return `better-auth.session_token=${encodeURIComponent(signSessionToken(token))}`;
}

export async function login(db, user, signSessionToken, opts = {}) {
  const token = await addSession(db, user, opts);
  return { token, cookie: cookieFor(token, signSessionToken) };
}

/** Create a DB user and an active session, returning the user plus cookie/Bearer credentials. */
export async function makeActor(boot, overrides = {}) {
  const user = await createUser(boot.db, overrides);
  const { token, cookie } = await login(boot.db, user, boot.signSessionToken);
  return { user, token, cookie };
}

/** Multipart product creation as a seller. Returns the supertest Test object. */
export function createProductRequest(app, cookie, overrides = {}) {
  const fields = {
    name: `Product ${crypto.randomBytes(2).toString('hex')}`,
    category: 'Website Templates',
    shortDescription: 'A short product description for tests.',
    fullDescription: 'A much longer full description of the digital product used for automated tests.',
    regularPrice: '25',
    fileType: 'zip',
    thumbnail: 'https://example.com/thumb.jpg',
    tags: ['test', 'asset'],
    ...overrides.fields,
  };
  let req = request(app).post('/api/v1/seller/products').set('Cookie', cookie);
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    req = req.field(key, Array.isArray(value) ? JSON.stringify(value) : String(value));
  }
  return req.attach('digitalFile', Buffer.from(overrides.content || 'fake-digital-file-content'), {
    filename: overrides.filename || 'asset.zip',
    contentType: overrides.mime || 'application/zip',
  });
}

export async function createApprovedProduct(app, db, adminCookie, sellerCookie, overrides = {}) {
  const res = await createProductRequest(app, sellerCookie, overrides);
  if (res.status !== 201) {
    throw new Error(`createProduct failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const approve = await request(app).patch(`/api/v1/admin/products/${res.body.data.id}/approve`).set('Cookie', adminCookie);
  if (approve.status !== 200) {
    throw new Error(`approve failed: ${approve.status} ${JSON.stringify(approve.body)}`);
  }
  return approve.body.data;
}
