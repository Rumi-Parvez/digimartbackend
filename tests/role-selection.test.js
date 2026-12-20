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

test('registration: self-service role selection is removed; new accounts stay buyers until approved', async () => {
  const { app, db } = boot;

  const buyer = await makeActor(boot, { name: 'Default Buyer', role: 'buyer' });
  assert.equal((await db.collection('user').findOne({ id: buyer.user.id })).role, 'buyer');

  // The old signup role picker endpoint must not exist, authenticated or not.
  const anon = await request(app).post('/api/v1/auth/select-role').send({ role: 'seller' });
  assert.equal(anon.status, 404);
  assert.equal(anon.body.code, 'ROUTE_NOT_FOUND');

  const selfPromote = await request(app)
    .post('/api/v1/auth/select-role')
    .set('Cookie', buyer.cookie)
    .send({ role: 'seller' });
  assert.equal(selfPromote.status, 404);
  assert.equal(selfPromote.body.code, 'ROUTE_NOT_FOUND');
  assert.equal((await db.collection('user').findOne({ id: buyer.user.id })).role, 'buyer');

  // Profile updates cannot change roles either (strict whitelist).
  const profileAttempt = await request(app)
    .patch('/api/v1/users/me')
    .set('Cookie', buyer.cookie)
    .send({ role: 'seller' });
  assert.notEqual(profileAttempt.status, 200);
  assert.equal((await db.collection('user').findOne({ id: buyer.user.id })).role, 'buyer');

  // Seller-only routes stay locked for the buyer.
  const sellerArea = await request(app)
    .get('/api/v1/seller/products')
    .set('Cookie', buyer.cookie);
  assert.equal(sellerArea.status, 403);

  // The existing Become a Seller application flow remains the promotion path.
  const applied = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', buyer.cookie)
    .send({
      storeName: 'Default Buyer Studio',
      storeDescription: 'A detailed store description for admin review.',
    });
  assert.equal(applied.status, 201);
  assert.equal(applied.body.data.application.status, 'pending');
});
