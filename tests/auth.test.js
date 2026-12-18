import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let addSession;
let cookieFor;

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  addSession = helpers.addSession;
  cookieFor = helpers.cookieFor;
  boot = await helpers.bootstrap();
});

after(async () => {
  await boot.dbMod.closeDb();
});

test('auth: rejects missing, malformed and invalid credentials', async () => {
  const { app, db, signSessionToken } = boot;
  const buyer = await makeActor(boot, { name: 'Nina Buyer', role: 'buyer' });

  const noToken = await request(app).get('/api/v1/auth/me');
  assert.equal(noToken.status, 401);
  assert.equal(noToken.body.success, false);
  assert.equal(noToken.body.code, 'UNAUTHENTICATED');

  const unsignedCookie = await request(app)
    .get('/api/v1/auth/me')
    .set('Cookie', `better-auth.session_token=${buyer.token}`);
  assert.equal(unsignedCookie.status, 401);

  const tampered = await request(app)
    .get('/api/v1/auth/me')
    .set('Cookie', `better-auth.session_token=${encodeURIComponent(`${buyer.token}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`)}`);
  assert.equal(tampered.status, 401);

  const jwtLike = await request(app)
    .get('/api/v1/auth/me')
    .set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature');
  assert.equal(jwtLike.status, 401);

  const forgedSigned = cookieFor(crypto.randomBytes(24).toString('hex'), signSessionToken);
  const unknownSession = await request(app).get('/api/v1/auth/me').set('Cookie', forgedSigned);
  assert.equal(unknownSession.status, 401);
  assert.equal(unknownSession.body.code, 'INVALID_SESSION');

  // A valid signature over an expired DB session
  const expiredToken = await addSession(db, buyer.user, { expired: true });
  const expired = await request(app)
    .get('/api/v1/auth/me')
    .set('Cookie', cookieFor(expiredToken, signSessionToken));
  assert.equal(expired.status, 401);
  assert.equal(expired.body.code, 'SESSION_EXPIRED');
});

test('auth: accepts signed Better Auth cookie, raw Bearer token and signed Bearer token', async () => {
  const { app, signSessionToken } = boot;
  const buyer = await makeActor(boot, { name: 'Cookie Buyer', role: 'buyer' });

  const viaCookie = await request(app).get('/api/v1/auth/me').set('Cookie', buyer.cookie);
  assert.equal(viaCookie.status, 200);
  assert.equal(viaCookie.body.success, true);
  assert.equal(viaCookie.body.data.user.id, buyer.user.id);
  assert.equal(viaCookie.body.data.user.role, 'buyer');
  assert.equal(viaCookie.body.data.user.email, buyer.user.email);
  assert.equal(viaCookie.body.data.counts.unreadNotifications, 0);
  assert.equal(typeof viaCookie.body.data.counts.cart, 'number');
  // Never leak auth internals
  const serialized = JSON.stringify(viaCookie.body);
  assert.ok(!serialized.includes(buyer.token));
  assert.ok(!serialized.includes('password'));
  assert.ok(!('accounts' in viaCookie.body.data.user));

  const viaRawBearer = await request(app)
    .get('/api/v1/auth/session')
    .set('Authorization', `Bearer ${buyer.token}`);
  assert.equal(viaRawBearer.status, 200);
  assert.equal(viaRawBearer.body.data.user.id, buyer.user.id);

  const viaSignedBearer = await request(app)
    .get('/api/v1/auth/me')
    .set('Authorization', `Bearer ${signSessionToken(buyer.token)}`);
  assert.equal(viaSignedBearer.status, 200);

  // __Secure- cookie name is also accepted
  const secure = await request(app)
    .get('/api/v1/auth/me')
    .set('Cookie', `__Secure-better-auth.session_token=${encodeURIComponent(signSessionToken(buyer.token))}`);
  assert.equal(secure.status, 200);
});

test('auth: missing role falls back to buyer and is persisted; blocked users are rejected', async () => {
  const { app, db } = boot;
  const noRole = await makeActor(boot, { name: 'No Role', role: undefined });
  // createUser spread overrides sets role undefined explicitly
  const before = await request(app).get('/api/v1/auth/me').set('Cookie', noRole.cookie);
  assert.equal(before.status, 200);
  assert.equal(before.body.data.user.role, 'buyer');
  const persisted = await db.collection('user').findOne({ id: noRole.user.id });
  assert.equal(persisted.role, 'buyer');

  // An invalid/unknown role is never trusted
  const weird = await makeActor(boot, { name: 'Weird Role', role: 'superadmin' });
  const weirdRes = await request(app).get('/api/v1/auth/me').set('Cookie', weird.cookie);
  assert.equal(weirdRes.status, 200);
  assert.equal(weirdRes.body.data.user.role, 'buyer');

  const blocked = await makeActor(boot, { name: 'Blocked User', role: 'buyer', blocked: true });
  const blockedRes = await request(app).get('/api/v1/auth/me').set('Cookie', blocked.cookie);
  assert.equal(blockedRes.status, 403);
  assert.equal(blockedRes.body.code, 'ACCOUNT_BLOCKED');
  const blockedCart = await request(app).get('/api/v1/cart').set('Cookie', blocked.cookie);
  assert.equal(blockedCart.status, 403);
});

test('auth: role guards are enforced from DB role only', async () => {
  const { app } = boot;
  const admin = await makeActor(boot, { name: 'Ada Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Sam Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Bob Buyer', role: 'buyer' });

  assert.equal((await request(app).get('/api/v1/admin/overview').set('Cookie', buyer.cookie)).status, 403);
  assert.equal((await request(app).get('/api/v1/admin/overview').set('Cookie', seller.cookie)).status, 403);

  const sellerOnCart = await request(app).get('/api/v1/cart').set('Cookie', seller.cookie);
  assert.equal(sellerOnCart.status, 403);
  assert.equal(sellerOnCart.body.code, 'FORBIDDEN_ROLE');

  const adminOnCart = await request(app).get('/api/v1/cart').set('Cookie', admin.cookie);
  assert.equal(adminOnCart.status, 403);

  const buyerOnAdmin = await request(app)
    .patch(`/api/v1/admin/users/${buyer.user.id}/role`)
    .set('Cookie', buyer.cookie)
    .send({ role: 'admin' });
  assert.equal(buyerOnAdmin.status, 403);

  const buyerOnSeller = await request(app).get('/api/v1/seller/products').set('Cookie', buyer.cookie);
  assert.equal(buyerOnSeller.status, 403);

  // Client-supplied role headers/body can never elevate
  const spoofed = await request(app)
    .post('/api/v1/products/000000000000000000000000/reviews')
    .set('Cookie', buyer.cookie)
    .set('x-role', 'admin')
    .send({ rating: 5, comment: 'spoof attempt', role: 'admin' });
  assert.equal(spoofed.status, 422); // strict schema rejects unknown "role"
});

test('http: health, CORS allowlist and unknown routes', async () => {
  const { app } = boot;
  const health = await request(app).get('/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.data.status, 'ok');

  const allowed = await request(app).get('/api/v1/categories').set('Origin', 'http://localhost:3000');
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers['access-control-allow-origin'], 'http://localhost:3000');
  assert.equal(allowed.headers['access-control-allow-credentials'], 'true');

  const blocked = await request(app).get('/api/v1/categories').set('Origin', 'http://evil.example.com');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'CORS_BLOCKED');

  const missing = await request(app).get('/api/v1/does-not-exist');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'ROUTE_NOT_FOUND');

  const badJson = await request(app)
    .post('/api/v1/seller-applications')
    .set('Content-Type', 'application/json')
    .send('{"broken":');
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, 'INVALID_JSON');
});

test('auth: resolves Better Auth ObjectId user/session shapes and backfills string id', async () => {
  const { app, db, signSessionToken } = boot;
  const { ObjectId } = await import('mongodb');
  const now = new Date();
  const _id = new ObjectId();
  const token = crypto.randomBytes(24).toString('hex');
  await db.collection('user').insertOne({
    _id,
    name: 'ObjectId Buyer',
    email: `objectid_${crypto.randomBytes(4).toString('hex')}@test.local`,
    emailVerified: false,
    image: null,
    role: 'buyer',
    blocked: false,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('session').insertOne({
    _id: new ObjectId(),
    token,
    userId: _id,
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  });

  const cookie = cookieFor(token, signSessionToken);
  const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
  assert.equal(me.status, 200);
  assert.equal(me.body.data.user.id, _id.toHexString());
  assert.equal(me.body.data.user.role, 'buyer');
  assert.equal(me.body.data.counts.wishlist, 0);

  const stored = await db.collection('user').findOne({ _id });
  assert.equal(stored.id, _id.toHexString());
  assert.deepEqual(stored.cart, []);
  assert.deepEqual(stored.wishlist, []);

  const wishlist = await request(app).get('/api/v1/wishlist').set('Cookie', cookie);
  assert.equal(wishlist.status, 200);
});
