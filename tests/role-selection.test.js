import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  boot = await helpers.bootstrap();
});

after(async () => {
  await boot.dbMod.closeDb();
});

test('registration role selection: fresh buyer can become seller, admin is never selectable', async () => {
  const { app, db } = boot;

  // Unauthenticated callers cannot select a role.
  const anon = await request(app).post('/api/v1/auth/select-role').send({ role: 'seller' });
  assert.equal(anon.status, 401);

  // Buyer choosing buyer stays buyer.
  const buyer = await makeActor(boot, { name: 'Buyer Chooser', role: 'buyer' });
  const keepBuyer = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', buyer.cookie)
    .send({ role: 'buyer' });
  assert.equal(keepBuyer.status, 200);
  assert.equal(keepBuyer.body.data.user.role, 'buyer');

  // Fresh buyer choosing seller is promoted immediately.
  const freshSeller = await makeActor(boot, { name: 'Fresh Seller', role: 'buyer' });
  const promoted = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', freshSeller.cookie)
    .send({ role: 'seller' });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.data.user.role, 'seller');

  // Persisted in DB and visible on the verified session immediately.
  const doc = await db.collection('user').findOne({ id: freshSeller.user.id });
  assert.equal(doc.role, 'seller');
  const session = await request(app).get('/api/v1/auth/me').set('Cookie', freshSeller.cookie);
  assert.equal(session.status, 200);
  assert.equal(session.body.data.user.role, 'seller');

  // Seller endpoints unlock without re-login.
  const sellerProducts = await request(app)
    .get('/api/v1/seller/products')
    .set('Cookie', freshSeller.cookie);
  assert.equal(sellerProducts.status, 200);

  // Activity log recorded for the admin audit trail.
  const activity = await db.collection('notification').findOne({
    type: 'activity',
    action: 'seller.account_registered',
  });
  assert.ok(activity);
  assert.equal(activity.meta.userId, freshSeller.user.id);

  // Idempotent for an existing seller.
  const again = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', freshSeller.cookie)
    .send({ role: 'seller' });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.user.role, 'seller');

  // Admin is never an accepted role (rejected by validation before touching the DB).
  const toAdmin = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', buyer.cookie)
    .send({ role: 'admin' });
  assert.equal(toAdmin.status, 422);
  assert.equal(toAdmin.body.code, 'VALIDATION_ERROR');
  assert.equal((await db.collection('user').findOne({ id: buyer.user.id })).role, 'buyer');

  // Unknown/extra fields are rejected by the strict schema.
  const extraFields = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', buyer.cookie)
    .send({ role: 'seller', userId: 'someone-else' });
  assert.equal(extraFields.status, 422);
  assert.equal((await db.collection('user').findOne({ id: buyer.user.id })).role, 'buyer');

  // Existing admins and sellers are protected from the registration role picker.
  const admin = await makeActor(boot, { name: 'Admin Guard', role: 'admin' });
  const adminAttempt = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', admin.cookie)
    .send({ role: 'seller' });
  assert.equal(adminAttempt.status, 403);
  assert.equal(adminAttempt.body.code, 'ADMIN_ROLE_PROTECTED');
  assert.equal((await db.collection('user').findOne({ id: admin.user.id })).role, 'admin');

  const seller = await makeActor(boot, { name: 'Existing Seller', role: 'seller' });
  const sellerAttempt = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', seller.cookie)
    .send({ role: 'buyer' });
  assert.equal(sellerAttempt.status, 200);
  assert.equal((await db.collection('user').findOne({ id: seller.user.id })).role, 'seller');

  // Old buyer accounts cannot use the signup role picker; they must apply via seller-applications.
  const oldBuyer = await makeActor(boot, {
    name: 'Long Time Buyer',
    role: 'buyer',
    createdAt: new Date(Date.now() - 60 * 60 * 1000),
  });
  const expired = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', oldBuyer.cookie)
    .send({ role: 'seller' });
  assert.equal(expired.status, 403);
  assert.equal(expired.body.code, 'ROLE_SELECTION_EXPIRED');
  assert.equal((await db.collection('user').findOne({ id: oldBuyer.user.id })).role, 'buyer');

  // ...and the buyer application path still works for them.
  const applied = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', oldBuyer.cookie)
    .send({
      storeName: 'Old Buyer Studio',
      storeDescription: 'A detailed store description from a long-time buyer account.',
    });
  assert.equal(applied.status, 201);
  assert.equal(applied.body.data.application.status, 'pending');
});

