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

test('seller application notifications deep-link to existing dashboard pages', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Notification Admin', role: 'admin' });
  const buyer = await makeActor(boot, { name: 'Notification Buyer', role: 'buyer' });

  const created = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', buyer.cookie)
    .send({
      storeName: 'Deep Link Studio',
      storeDescription: 'Testing notification links for seller application review flow.',
    });
  assert.equal(created.status, 201);
  const appId = created.body.data.application.id;

  const adminNote = await db.collection('notification').findOne({
    userId: admin.user.id,
    type: 'seller_application.submitted',
    'meta.applicationId': appId,
  });
  assert.ok(adminNote);
  assert.equal(adminNote.link, '/dashboard/admin/seller-applications');

  const rejected = await request(app)
    .patch(`/api/v1/admin/seller-applications/${appId}/review`)
    .set('Cookie', admin.cookie)
    .send({ action: 'reject', reason: 'Please add a portfolio website before re-applying.' });
  assert.equal(rejected.status, 200);

  const buyerNote = await db.collection('notification').findOne({
    userId: buyer.user.id,
    type: 'seller_application.rejected',
    'meta.applicationId': appId,
  });
  assert.ok(buyerNote);
  assert.equal(buyerNote.link, '/dashboard/buyer/apply-seller');
});
