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

const application = {
  storeName: 'Pixel Forge Studio',
  storeDescription: 'We craft premium UI kits and website templates for modern teams.',
  phone: '+8801712345678',
  website: 'https://pixelforge.example.com',
};

test('seller applications: apply, reject, re-apply, approve and promote to seller', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Admin One', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Existing Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Amina Buyer', role: 'buyer' });
  const buyer2 = await makeActor(boot, { name: 'Second Buyer', role: 'buyer' });

  // Only buyers can apply
  const sellerApply = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', seller.cookie)
    .send(application);
  assert.equal(sellerApply.status, 403);

  // Validation
  const invalid = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', buyer.cookie)
    .send({ ...application, storeDescription: 'too short', extra: 'nope' });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.code, 'VALIDATION_ERROR');
  assert.ok(invalid.body.errors.some((e) => e.field === 'storeDescription'));

  const noApp = await request(app).get('/api/v1/seller-applications/me').set('Cookie', buyer.cookie);
  assert.equal(noApp.status, 200);
  assert.equal(noApp.body.data.application, null);

  const created = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', buyer.cookie)
    .send(application);
  assert.equal(created.status, 201);
  assert.equal(created.body.data.application.status, 'pending');
  assert.equal(created.body.data.application.storeName, application.storeName);
  const appId = created.body.data.application.id;

  // One pending application per user
  const duplicate = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', buyer.cookie)
    .send(application);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'APPLICATION_PENDING');

  // Admin sees it
  const list = await request(app)
    .get('/api/v1/admin/seller-applications?status=pending&search=pixel%20forge')
    .set('Cookie', admin.cookie);
  assert.equal(list.status, 200);
  assert.equal(list.body.meta.total, 1);
  assert.equal(list.body.data[0].id, appId);

  const detail = await request(app).get(`/api/v1/admin/seller-applications/${appId}`).set('Cookie', admin.cookie);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.userId, buyer.user.id);

  // Buyer can't read admin endpoints
  assert.equal((await request(app).get('/api/v1/admin/seller-applications').set('Cookie', buyer.cookie)).status, 403);
  assert.equal((await request(app).get(`/api/v1/admin/seller-applications/${appId}`).set('Cookie', seller.cookie)).status, 403);

  // Reject requires a meaningful reason
  const rejectNoReason = await request(app)
    .patch(`/api/v1/admin/seller-applications/${appId}/review`)
    .set('Cookie', admin.cookie)
    .send({ action: 'reject', reason: 'no' });
  assert.equal(rejectNoReason.status, 422);

  const rejected = await request(app)
    .patch(`/api/v1/admin/seller-applications/${appId}/review`)
    .set('Cookie', admin.cookie)
    .send({ action: 'reject', reason: 'Store description needs more detail.' });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.data.status, 'rejected');
  assert.equal(rejected.body.data.rejectionReason, 'Store description needs more detail.');

  // Buyer stays buyer and sees the rejection
  const buyerDocAfterReject = await db.collection('user').findOne({ id: buyer.user.id });
  assert.equal(buyerDocAfterReject.role, 'buyer');
  const mineRejected = await request(app).get('/api/v1/seller-applications/me').set('Cookie', buyer.cookie);
  assert.equal(mineRejected.body.data.application.status, 'rejected');
  assert.equal(mineRejected.body.data.application.rejectionReason, 'Store description needs more detail.');

  // Re-applying updates the same document instead of creating a second one
  const reapplied = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', buyer.cookie)
    .send({ ...application, storeDescription: 'We craft premium UI kits, dashboards and website templates with full documentation.' });
  assert.equal(reapplied.status, 201);
  assert.equal(reapplied.body.data.application.id, appId);
  assert.equal(reapplied.body.data.application.status, 'pending');
  assert.equal(reapplied.body.data.application.rejectionReason, null);
  assert.equal(await db.collection('sellerApplication').countDocuments({ userId: buyer.user.id }), 1);

  // Cannot review twice
  const staleReview = await request(app)
    .patch(`/api/v1/admin/seller-applications/${appId}/review`)
    .set('Cookie', admin.cookie)
    .send({ action: 'approve' });
  assert.equal(staleReview.status, 200);

  const againReview = await request(app)
    .patch(`/api/v1/admin/seller-applications/${appId}/review`)
    .set('Cookie', admin.cookie)
    .send({ action: 'approve' });
  assert.equal(againReview.status, 409);
  assert.equal(againReview.body.code, 'ALREADY_REVIEWED');

  // Approval promotes the user to seller with store fields
  const buyerDoc = await db.collection('user').findOne({ id: buyer.user.id });
  assert.equal(buyerDoc.role, 'seller');
  assert.equal(buyerDoc.storeName, application.storeName);
  assert.ok(buyerDoc.storeDescription.startsWith('We craft premium'));
  assert.equal(buyerDoc.sellerProfile.storeName, application.storeName);
  assert.equal(buyerDoc.sellerProfile.website, application.website);

  // Existing session now resolves as seller on the very next request
  const me = await request(app).get('/api/v1/auth/me').set('Cookie', buyer.cookie);
  assert.equal(me.status, 200);
  assert.equal(me.body.data.user.role, 'seller');
  assert.equal(me.body.data.user.storeName, application.storeName);

  // New seller can access seller routes
  assert.equal((await request(app).get('/api/v1/seller/products').set('Cookie', buyer.cookie)).status, 200);

  // Approved sellers cannot apply again
  const applyAgain = await request(app)
    .post('/api/v1/seller-applications')
    .set('Cookie', buyer.cookie)
    .send(application);
  assert.equal(applyAgain.status, 403);

  // Admin notifications and activity logs recorded
  const adminNotes = await db.collection('notification').find({ userId: admin.user.id, type: { $ne: 'activity' } }).toArray();
  assert.ok(adminNotes.length >= 2);
  assert.ok(adminNotes.every((n) => n.type === 'seller_application.submitted'));

  const buyerNotes = await db.collection('notification').find({ userId: buyer.user.id }).toArray();
  assert.ok(buyerNotes.some((n) => n.type === 'seller_application.rejected'));
  assert.ok(buyerNotes.some((n) => n.type === 'seller_application.approved'));

  const activity = await request(app).get('/api/v1/admin/activity').set('Cookie', admin.cookie);
  assert.equal(activity.status, 200);
  const actions = activity.body.data.map((a) => a.action);
  assert.ok(actions.includes('seller_application.submitted'));
  assert.ok(actions.includes('seller_application.rejected'));
  assert.ok(actions.includes('seller_application.approved'));
  assert.ok(activity.body.meta.total >= 4);

  // Unrelated buyer is untouched
  const other = await db.collection('user').findOne({ id: buyer2.user.id });
  assert.equal(other.role, 'buyer');
});
