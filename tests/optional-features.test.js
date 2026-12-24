import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let createProductRequest;
let settleOrderAsPaid;

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  createProductRequest = helpers.createProductRequest;
  boot = await helpers.bootstrap();
  const ordersService = await import('../src/modules/orders/orders.service.js');
  settleOrderAsPaid = ordersService.settleOrderAsPaid;
});

after(async () => {
  await boot.dbMod.closeDb();
});

async function approvedProduct(app, adminCookie, sellerCookie, fields = {}) {
  const res = await createProductRequest(app, sellerCookie, { fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const approve = await request(app)
    .patch(`/api/v1/admin/products/${res.body.data.id}/approve`)
    .set('Cookie', adminCookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  return approve.body.data;
}

async function payOrder(app, buyerCookie, productId) {
  const created = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', buyerCookie)
    .send({ items: [{ productId }] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const settled = await settleOrderAsPaid(created.body.data.orderId, {
    gateway: 'test',
    transactionId: `TX-${created.body.data.orderId}`,
    amount: created.body.data.totalAmount,
  });
  return settled.order;
}

test('coupons: admin CRUD, buyer validation, order application, limits and cancel release', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Coupon Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Coupon Seller', role: 'seller', storeName: 'Coupon Studio' });
  const buyer = await makeActor(boot, { name: 'Coupon Buyer', role: 'buyer' });
  const buyer2 = await makeActor(boot, { name: 'Coupon Buyer Two', role: 'buyer' });

  // RBAC
  assert.equal((await request(app).get('/api/v1/admin/coupons')).status, 401);
  assert.equal((await request(app).get('/api/v1/admin/coupons').set('Cookie', buyer.cookie)).status, 403);
  assert.equal((await request(app).post('/api/v1/admin/coupons').set('Cookie', seller.cookie).send({})).status, 403);

  // Create percent coupon and a fixed coupon
  const percentRes = await request(app)
    .post('/api/v1/admin/coupons')
    .set('Cookie', admin.cookie)
    .send({
      code: 'save20',
      description: 'Save 20%',
      discountType: 'percent',
      discountValue: 20,
      minOrderAmount: 10,
      maxDiscountAmount: 50,
      perUserLimit: 1,
      usageLimit: 2,
    });
  assert.equal(percentRes.status, 201, JSON.stringify(percentRes.body));
  assert.equal(percentRes.body.data.code, 'SAVE20');
  const percentId = percentRes.body.data.id;

  const duplicate = await request(app)
    .post('/api/v1/admin/coupons')
    .set('Cookie', admin.cookie)
    .send({ code: 'SAVE20', discountType: 'fixed', discountValue: 5 });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'COUPON_EXISTS');

  const badPercent = await request(app)
    .post('/api/v1/admin/coupons')
    .set('Cookie', admin.cookie)
    .send({ code: 'BAD', discountType: 'percent', discountValue: 150 });
  assert.equal(badPercent.status, 422);

  const strict = await request(app)
    .post('/api/v1/admin/coupons')
    .set('Cookie', admin.cookie)
    .send({ code: 'STRICT', discountType: 'fixed', discountValue: 5, secret: true });
  assert.equal(strict.status, 422);

  const fixedRes = await request(app)
    .post('/api/v1/admin/coupons')
    .set('Cookie', admin.cookie)
    .send({ code: 'FLAT5', discountType: 'fixed', discountValue: 5, active: true });
  assert.equal(fixedRes.status, 201, JSON.stringify(fixedRes.body));
  const fixedId = fixedRes.body.data.id;

  // Validation endpoint requires auth; unknown coupon rejected
  assert.equal(
    (await request(app).post('/api/v1/coupons/validate').send({ code: 'SAVE20', subtotal: 100 })).status,
    401,
  );
  const unknown = await request(app)
    .post('/api/v1/coupons/validate')
    .set('Cookie', buyer.cookie)
    .send({ code: 'NOPE', subtotal: 100 });
  assert.equal(unknown.status, 422);
  assert.equal(unknown.body.code, 'COUPON_INVALID');

  const preview = await request(app)
    .post('/api/v1/coupons/validate')
    .set('Cookie', buyer.cookie)
    .send({ code: 'save20', subtotal: 200 });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.data.discount, 40); // min(20% of 200 = 40, cap 50)
  assert.equal(preview.body.data.totalAfterDiscount, 160);

  const product = await approvedProduct(app, admin.cookie, seller.cookie, {
    name: 'Coupon Product Template',
    category: 'Website Templates',
    regularPrice: '100',
    discountPrice: '80',
  });
  const secondProduct = await approvedProduct(app, admin.cookie, seller.cookie, {
    name: 'Coupon Product Second Template',
    category: 'UI Kits',
    regularPrice: '40',
  });

  // Discount applies to the payable total (80 after product discount)
  const minNotMet = await request(app)
    .post('/api/v1/coupons/validate')
    .set('Cookie', buyer.cookie)
    .send({ code: 'SAVE20', subtotal: 5 });
  assert.equal(minNotMet.status, 422);
  assert.equal(minNotMet.body.code, 'COUPON_MIN_ORDER');

  const orderRes = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', buyer.cookie)
    .send({ items: [{ productId: product.id }], couponCode: 'save20' });
  assert.equal(orderRes.status, 201, JSON.stringify(orderRes.body));
  const order = orderRes.body.data;
  assert.equal(order.couponCode, 'SAVE20');
  assert.equal(order.subtotal, 100);
  assert.equal(order.couponDiscount, 16);
  assert.equal(order.discountTotal, 36); // 20 product discount + 16 coupon
  assert.equal(order.totalAmount, 64);

  // Usage was reserved
  let couponDoc = await db.collection('notification').findOne({ type: 'coupon', 'meta.code': 'SAVE20' });
  assert.equal(couponDoc.meta.usedCount, 1);

  // Per-user limit reached (use a different product so the order is not idempotently reused)
  const secondUse = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', buyer.cookie)
    .send({ items: [{ productId: secondProduct.id }], couponCode: 'SAVE20' });
  assert.equal(secondUse.status, 422);
  assert.equal(secondUse.body.code, 'COUPON_USER_LIMIT');

  // A different buyer can use it, hitting the global usage limit of 2
  const otherBuyerOrder = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', buyer2.cookie)
    .send({ items: [{ productId: product.id }], couponCode: 'SAVE20' });
  assert.equal(otherBuyerOrder.status, 201, JSON.stringify(otherBuyerOrder.body));

  const thirdBuyer = await makeActor(boot, { name: 'Coupon Buyer Three', role: 'buyer' });
  const exhausted = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', thirdBuyer.cookie)
    .send({ items: [{ productId: product.id }], couponCode: 'SAVE20' });
  assert.equal(exhausted.status, 422);
  assert.equal(exhausted.body.code, 'COUPON_USAGE_LIMIT');

  // Cancelling the first order releases the coupon redemption
  const cancel = await request(app)
    .post(`/api/v1/orders/${order.orderId}/cancel`)
    .set('Cookie', buyer.cookie);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  couponDoc = await db.collection('notification').findOne({ type: 'coupon', 'meta.code': 'SAVE20' });
  assert.equal(couponDoc.meta.usedCount, 1);
  assert.equal(Object.values(couponDoc.meta.usageByUser).filter((n) => n > 0).length, 1);

  // Admin list/update/deactivate
  const list = await request(app)
    .get('/api/v1/admin/coupons?search=save&limit=10')
    .set('Cookie', admin.cookie);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].meta, undefined);

  const patch = await request(app)
    .patch(`/api/v1/admin/coupons/${fixedId}`)
    .set('Cookie', admin.cookie)
    .send({ discountValue: 7, maxDiscountAmount: 7 });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));
  assert.equal(patch.body.data.discountValue, 7);

  // Unused coupon is deleted, used coupon is deactivated
  const delFixed = await request(app).delete(`/api/v1/admin/coupons/${fixedId}`).set('Cookie', admin.cookie);
  assert.equal(delFixed.status, 200);
  assert.equal(delFixed.body.data.deactivated, false);
  const delUsed = await request(app).delete(`/api/v1/admin/coupons/${percentId}`).set('Cookie', admin.cookie);
  assert.equal(delUsed.status, 200);
  assert.equal(delUsed.body.data.deactivated, true);
  const inactive = await request(app)
    .post('/api/v1/coupons/validate')
    .set('Cookie', thirdBuyer.cookie)
    .send({ code: 'SAVE20', subtotal: 100 });
  assert.equal(inactive.status, 422);
  assert.equal(inactive.body.code, 'COUPON_INACTIVE');

  // Admin activity logs recorded (stored in notification, type activity)
  const activity = await db.collection('notification').findOne({ type: 'activity', action: 'coupon.created' });
  assert.ok(activity);
});

test('follow creators: follow, idempotency, profile counters, followers list, unfollow, notifications', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Follow Admin', role: 'admin' });
  const seller = await makeActor(boot, {
    name: 'Follow Creator',
    role: 'seller',
    storeName: 'Follow Studio',
    sellerVerified: true,
  });
  const buyer = await makeActor(boot, { name: 'Follow Buyer', role: 'buyer' });

  assert.equal((await request(app).post(`/api/v1/creators/${seller.user.id}/follow`)).status, 401);
  assert.equal((await request(app).get('/api/v1/creators/nonexistent/followers')).status, 404);

  const selfFollow = await request(app)
    .post(`/api/v1/creators/${seller.user.id}/follow`)
    .set('Cookie', seller.cookie);
  assert.equal(selfFollow.status, 400);
  assert.equal(selfFollow.body.code, 'CANNOT_FOLLOW_SELF');

  const follow = await request(app)
    .post(`/api/v1/creators/${seller.user.id}/follow`)
    .set('Cookie', buyer.cookie);
  assert.equal(follow.status, 201, JSON.stringify(follow.body));
  assert.equal(follow.body.data.following, true);
  assert.equal(follow.body.data.followersCount, 1);

  const again = await request(app)
    .post(`/api/v1/creators/${seller.user.id}/follow`)
    .set('Cookie', buyer.cookie);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.followersCount, 1);

  const notif = await db.collection('notification').findOne({
    userId: seller.user.id,
    type: 'creator.new_follower',
  });
  assert.ok(notif);
  assert.equal(notif.meta.followerId, buyer.user.id);

  // Public profile shows verified badge, followers count, and viewer follow state
  const anonProfile = await request(app).get(`/api/v1/users/seller/${seller.user.id}`);
  assert.equal(anonProfile.status, 200);
  assert.equal(anonProfile.body.data.seller.verified, true);
  assert.equal(anonProfile.body.data.seller.followersCount, 1);
  assert.equal(anonProfile.body.data.seller.isFollowing, false);

  const viewerProfile = await request(app)
    .get(`/api/v1/users/seller/${seller.user.id}`)
    .set('Cookie', buyer.cookie);
  assert.equal(viewerProfile.body.data.seller.isFollowing, true);

  const followers = await request(app).get(`/api/v1/creators/${seller.user.id}/followers`);
  assert.equal(followers.status, 200);
  assert.equal(followers.body.data.followersCount, 1);
  assert.equal(followers.body.data.followers[0].id, buyer.user.id);

  const unfollow = await request(app)
    .delete(`/api/v1/creators/${seller.user.id}/follow`)
    .set('Cookie', buyer.cookie);
  assert.equal(unfollow.status, 200);
  assert.equal(unfollow.body.data.following, false);
  assert.equal(unfollow.body.data.followersCount, 0);

  // Follower gets notified when the followed creator publishes a newly approved product
  await request(app).post(`/api/v1/creators/${seller.user.id}/follow`).set('Cookie', buyer.cookie);
  const product = await approvedProduct(app, admin.cookie, seller.cookie, {
    name: 'Follower Alert Kit',
    category: 'UI Kits',
    regularPrice: '15',
  });
  const newProductNotif = await db.collection('notification').findOne({
    userId: buyer.user.id,
    type: 'creator.new_product',
    'meta.productId': product.id,
  });
  assert.ok(newProductNotif);
});

test('seller verification: submit, admin review, approve/reject, notifications and RBAC', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Verify Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Verify Seller', role: 'seller', storeName: 'Verify Store' });
  const buyer = await makeActor(boot, { name: 'Verify Buyer', role: 'buyer' });
  const otherSeller = await makeActor(boot, { name: 'Verify Other Seller', role: 'seller' });

  assert.equal((await request(app).get('/api/v1/seller/verification').set('Cookie', buyer.cookie)).status, 403);
  assert.equal(
    (await request(app).post('/api/v1/seller/verification').set('Cookie', seller.cookie).send({})).status,
    422,
  );

  const initial = await request(app).get('/api/v1/seller/verification').set('Cookie', seller.cookie);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.data.verification.status, 'none');

  const payload = {
    legalName: 'Verify Seller Legal',
    businessName: 'Verify LLC',
    documentType: 'passport',
    documentNumber: 'P-1234567',
    documentUrl: 'https://example.com/docs/id.pdf',
    phone: '+8801712345678',
    website: 'https://verify.example.com',
    notes: 'Please review.',
  };
  const submit = await request(app)
    .post('/api/v1/seller/verification')
    .set('Cookie', seller.cookie)
    .send(payload);
  assert.equal(submit.status, 201, JSON.stringify(submit.body));
  assert.equal(submit.body.data.verification.status, 'pending');

  const resubmitPending = await request(app)
    .post('/api/v1/seller/verification')
    .set('Cookie', seller.cookie)
    .send(payload);
  assert.equal(resubmitPending.status, 409);
  assert.equal(resubmitPending.body.code, 'VERIFICATION_PENDING');

  // Admin-only review routes
  assert.equal((await request(app).get('/api/v1/admin/verifications').set('Cookie', seller.cookie)).status, 403);
  const list = await request(app)
    .get('/api/v1/admin/verifications?status=pending')
    .set('Cookie', admin.cookie);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].userId, seller.user.id);

  // Reject requires a reason
  const noReason = await request(app)
    .patch(`/api/v1/admin/verifications/${seller.user.id}`)
    .set('Cookie', admin.cookie)
    .send({ action: 'reject' });
  assert.equal(noReason.status, 422);

  const reject = await request(app)
    .patch(`/api/v1/admin/verifications/${seller.user.id}`)
    .set('Cookie', admin.cookie)
    .send({ action: 'reject', reason: 'Document photo is blurry.' });
  assert.equal(reject.status, 200, JSON.stringify(reject.body));
  assert.equal(reject.body.data.status, 'rejected');
  assert.equal(reject.body.data.sellerVerified, false);

  const profileRejected = await request(app).get(`/api/v1/users/seller/${seller.user.id}`);
  assert.equal(profileRejected.body.data.seller.verified, false);
  assert.equal(profileRejected.body.data.seller.verifiedAt, null);

  // Seller can re-apply after rejection
  const reapply = await request(app)
    .post('/api/v1/seller/verification')
    .set('Cookie', seller.cookie)
    .send(payload);
  assert.equal(reapply.status, 201, JSON.stringify(reapply.body));

  const approve = await request(app)
    .patch(`/api/v1/admin/verifications/${seller.user.id}`)
    .set('Cookie', admin.cookie)
    .send({ action: 'approve' });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  assert.equal(approve.body.data.status, 'approved');
  assert.equal(approve.body.data.sellerVerified, true);

  // Already pending/approved requests cannot be reviewed again or resubmitted
  const reviewAgain = await request(app)
    .patch(`/api/v1/admin/verifications/${seller.user.id}`)
    .set('Cookie', admin.cookie)
    .send({ action: 'reject', reason: 'Too late' });
  assert.equal(reviewAgain.status, 409);
  const reapplyApproved = await request(app)
    .post('/api/v1/seller/verification')
    .set('Cookie', seller.cookie)
    .send(payload);
  assert.equal(reapplyApproved.status, 409);
  assert.equal(reapplyApproved.body.code, 'ALREADY_VERIFIED');

  const profile = await request(app).get(`/api/v1/users/seller/${seller.user.id}`);
  assert.equal(profile.body.data.seller.verified, true);
  assert.ok(profile.body.data.seller.verifiedAt);

  // Storefront product cards carry the live verified state for the approved seller.
  const verifiedProduct = await approvedProduct(app, admin.cookie, seller.cookie, {
    name: 'Verified Store Asset',
    category: 'UI Kits',
    regularPrice: '12',
  });
  assert.ok(verifiedProduct.id);
  const verifiedProfile = await request(app).get(`/api/v1/users/seller/${seller.user.id}`);
  assert.equal(verifiedProfile.status, 200);
  const storefrontCard = verifiedProfile.body.data.products.find((p) => p.id === verifiedProduct.id);
  assert.equal(storefrontCard.sellerVerified, true);
  assert.equal(storefrontCard.sellerStoreName, 'Verify Store');
  assert.equal(storefrontCard.rating, 0);
  assert.equal(storefrontCard.reviewCount, 0);

  // Unknown / non-seller target
  assert.equal(
    (await request(app).get(`/api/v1/admin/verifications/${otherSeller.user.id}`).set('Cookie', admin.cookie)).status,
    404,
  );
  assert.equal(
    (await request(app).get(`/api/v1/admin/verifications/${buyer.user.id}`).set('Cookie', admin.cookie)).status,
    404,
  );

  const approvedNotif = await db.collection('notification').findOne({
    userId: seller.user.id,
    type: 'seller_verification.approved',
  });
  assert.ok(approvedNotif);
  const rejectedNotif = await db.collection('notification').findOne({
    userId: seller.user.id,
    type: 'seller_verification.rejected',
  });
  assert.ok(rejectedNotif);
});

test('product updates: seller publishes updates, only paid buyers are notified, public detail lists updates', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Update Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Update Seller', role: 'seller', storeName: 'Update Studio' });
  const otherSeller = await makeActor(boot, { name: 'Update Other Seller', role: 'seller' });
  const paidBuyer = await makeActor(boot, { name: 'Update Paid Buyer', role: 'buyer' });
  const unpaidBuyer = await makeActor(boot, { name: 'Update Unpaid Buyer', role: 'buyer' });

  const product = await approvedProduct(app, admin.cookie, seller.cookie, {
    name: 'Updateable UI Kit',
    category: 'UI Kits',
    regularPrice: '30',
  });

  await payOrder(app, paidBuyer.cookie, product.id);
  const unpaid = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', unpaidBuyer.cookie)
    .send({ items: [{ productId: product.id }] });
  assert.equal(unpaid.status, 201);

  assert.equal(
    (await request(app).post(`/api/v1/seller/products/${product.id}/updates`).set('Cookie', seller.cookie).send({ title: 'x' })).status,
    422,
  );
  assert.equal(
    (await request(app)
      .post(`/api/v1/seller/products/${product.id}/updates`)
      .set('Cookie', otherSeller.cookie)
      .send({ title: 'Not mine', message: 'Should not be allowed.' })).status,
    404,
  );

  const first = await request(app)
    .post(`/api/v1/seller/products/${product.id}/updates`)
    .set('Cookie', seller.cookie)
    .send({ title: 'Version 1.1 released', message: 'Added 12 new dashboard components.', version: '1.1' });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.data.notifiedBuyers, 1);
  assert.equal(first.body.data.update.version, '1.1');

  const second = await request(app)
    .post(`/api/v1/seller/products/${product.id}/updates`)
    .set('Cookie', seller.cookie)
    .send({ title: 'Bug fixes', message: 'Fixed dark mode contrast issues.' });
  assert.equal(second.status, 201, JSON.stringify(second.body));

  const paidNotifs = await db
    .collection('notification')
    .find({ userId: paidBuyer.user.id, type: 'product.update' })
    .toArray();
  assert.equal(paidNotifs.length, 2);
  assert.ok(paidNotifs[0].link.startsWith(`/products/`));
  assert.equal(paidNotifs[0].meta.productId, product.id);

  const unpaidNotifs = await db
    .collection('notification')
    .countDocuments({ userId: unpaidBuyer.user.id, type: 'product.update' });
  assert.equal(unpaidNotifs, 0);

  const detail = await request(app).get(`/api/v1/products/${product.slug}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.updates.length, 2);
  assert.equal(detail.body.data.updates[0].title, 'Bug fixes');
  assert.equal(detail.body.data.updates[1].version, '1.1');
  assert.equal(detail.body.data.updates[1].message, 'Added 12 new dashboard components.');
  assert.ok(detail.body.data.latestUpdateAt);
  assert.equal(detail.body.data.digitalFile, undefined);

  // Pending (not yet approved) products cannot receive buyer updates
  const pending = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Pending Update Product', category: 'Icons', regularPrice: '9' },
  });
  assert.equal(pending.status, 201);
  const pendingUpdate = await request(app)
    .post(`/api/v1/seller/products/${pending.body.data.id}/updates`)
    .set('Cookie', seller.cookie)
    .send({ title: 'Pending update', message: 'Cannot publish yet.' });
  assert.equal(pendingUpdate.status, 409);
  assert.equal(pendingUpdate.body.code, 'PRODUCT_NOT_PUBLISHED');
});

test('search matches product names AND creator names/store names', async () => {
  const { app } = boot;
  const admin = await makeActor(boot, { name: 'Search Admin', role: 'admin' });
  const seller = await makeActor(boot, {
    name: 'Zara Nightingale',
    role: 'seller',
    storeName: 'Nightingale Design Lab',
  });
  const otherSeller = await makeActor(boot, { name: 'Other Maker', role: 'seller', storeName: 'Other Store' });

  const product = await approvedProduct(app, admin.cookie, seller.cookie, {
    name: 'Aurora Dashboard Pack',
    category: 'UI Kits',
    regularPrice: '40',
    tags: ['dashboard'],
  });
  await approvedProduct(app, admin.cookie, otherSeller.cookie, {
    name: 'Unrelated Icon Pack',
    category: 'Icons',
    regularPrice: '12',
  });

  // Product-name match
  const byName = await request(app).get('/api/v1/products?search=Aurora');
  assert.equal(byName.status, 200);
  assert.equal(byName.body.data.length, 1);
  assert.equal(byName.body.data[0].id, product.id);

  // Creator person-name match
  const byCreator = await request(app).get('/api/v1/products?search=Nightingale');
  assert.equal(byCreator.status, 200);
  assert.ok(byCreator.body.data.some((p) => p.id === product.id));

  // Creator store-name match
  const byStore = await request(app).get('/api/v1/products?search=Design%20Lab');
  assert.equal(byStore.status, 200);
  assert.ok(byStore.body.data.some((p) => p.id === product.id));

  // Creator search matches featured creators endpoint too
  const creators = await request(app).get('/api/v1/products/featured-creators?search=Nightingale');
  assert.equal(creators.status, 200);
  assert.equal(creators.body.data.length, 1);
  assert.equal(creators.body.data[0].id, seller.user.id);

  // No false positives
  const none = await request(app).get('/api/v1/products?search=zzzz-no-such-thing');
  assert.equal(none.status, 200);
  assert.equal(none.body.data.length, 0);
});
