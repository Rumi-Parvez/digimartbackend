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

test('deployment: default-exported Express app serves API routes without a custom listener', async () => {
  const { default: serverlessApp } = await import('../src/app.js');
  const res = await request(serverlessApp).get('/api/v1/categories');

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(Array.isArray(res.body.data.categories));
});

async function approvedProduct(app, admin, sellerCookie, fields) {
  const res = await createProductRequest(app, sellerCookie, { fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const approve = await request(app).patch(`/api/v1/admin/products/${res.body.data.id}/approve`).set('Cookie', admin.cookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  return approve.body.data;
}

async function paidOrder(app, buyerCookie, productId, txn) {
  const res = await request(app).post('/api/v1/orders').set('Cookie', buyerCookie).send({ items: [{ productId }] });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const settled = await settleOrderAsPaid(res.body.data.orderId, {
    gateway: 'bkash',
    transactionId: txn,
    amount: res.body.data.totalAmount,
  });
  assert.equal(settled.alreadyPaid, false);
  return res.body.data;
}

test('profile, public seller, home, categories and notifications', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Misc Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Misc Seller', role: 'seller', storeName: 'Old Store', image: 'https://example.com/s.png' });
  const buyer = await makeActor(boot, { name: 'Misc Buyer', role: 'buyer', email: 'misc.buyer@test.local' });
  const buyer2 = await makeActor(boot, { name: 'Misc Buyer Two', role: 'buyer' });

  // Profile: strict whitelist never allows role/blocked/email changes
  const escalate = await request(app).patch('/api/v1/users/me').set('Cookie', buyer.cookie).send({ role: 'admin' });
  assert.equal(escalate.status, 422);
  const blockedField = await request(app).patch('/api/v1/users/me').set('Cookie', buyer.cookie).send({ blocked: false });
  assert.equal(blockedField.status, 422);
  const emailField = await request(app).patch('/api/v1/users/me').set('Cookie', buyer.cookie).send({ email: 'hacker@test.local' });
  assert.equal(emailField.status, 422);
  const noFields = await request(app).patch('/api/v1/users/me').set('Cookie', buyer.cookie).send({});
  assert.equal(noFields.status, 400);

  const updated = await request(app)
    .patch('/api/v1/users/me')
    .set('Cookie', buyer.cookie)
    .send({ name: 'Misc Buyer Renamed', bio: 'Loves digital design assets.', phone: '+8801712345678', image: 'https://example.com/buyer.png' });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.data.user.name, 'Misc Buyer Renamed');
  assert.equal(updated.body.data.user.bio, 'Loves digital design assets.');
  assert.equal(updated.body.data.user.phone, '+8801712345678');
  assert.equal(updated.body.data.user.role, 'buyer');
  const dbBuyer = await db.collection('user').findOne({ id: buyer.user.id });
  assert.equal(dbBuyer.role, 'buyer');
  assert.equal(dbBuyer.email, 'misc.buyer@test.local');

  const buyerStore = await request(app).patch('/api/v1/users/me').set('Cookie', buyer.cookie).send({ storeName: 'Fake Store' });
  assert.equal(buyerStore.status, 403);
  assert.equal(buyerStore.body.code, 'SELLER_ONLY_FIELDS');

  const sellerUpdate = await request(app)
    .patch('/api/v1/users/me')
    .set('Cookie', seller.cookie)
    .send({ storeName: 'Nova Studio Deluxe', storeDescription: 'We build delightful digital products for modern teams.' });
  assert.equal(sellerUpdate.status, 200);
  assert.equal(sellerUpdate.body.data.user.storeName, 'Nova Studio Deluxe');

  const myProfile = await request(app).get('/api/v1/users/me').set('Cookie', buyer.cookie);
  assert.equal(myProfile.status, 200);
  assert.equal(myProfile.body.data.user.name, 'Misc Buyer Renamed');

  // Public seller profile: only approved products, no private fields
  const product = await approvedProduct(app, admin, seller.cookie, {
    name: 'Misc Seller Kit',
    category: 'Marketing Assets',
    regularPrice: '35',
    fileType: 'zip',
  });
  const pending = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Misc Seller Hidden', category: 'Marketing Assets', regularPrice: '35', fileType: 'zip' },
  });
  assert.equal(pending.status, 201);

  const publicSeller = await request(app).get(`/api/v1/users/seller/${seller.user.id}`);
  assert.equal(publicSeller.status, 200, JSON.stringify(publicSeller.body));
  assert.equal(publicSeller.body.data.seller.id, seller.user.id);
  assert.equal(publicSeller.body.data.seller.storeName, 'Nova Studio Deluxe');
  assert.equal(publicSeller.body.data.seller.email, undefined);
  assert.equal(publicSeller.body.data.products.length, 1);
  assert.equal(publicSeller.body.data.products[0].id, product.id);
  assert.equal(publicSeller.body.data.stats.productsCount, 1);
  assert.equal(publicSeller.body.data.stats.totalSales, 0);
  assert.equal((await request(app).get('/api/v1/users/seller/nobody-here')).status, 404);
  // Buyers don't have public seller profiles
  assert.equal((await request(app).get(`/api/v1/users/seller/${buyer.user.id}`)).status, 404);

  // Categories, file types
  const categories = await request(app).get('/api/v1/categories');
  assert.equal(categories.status, 200);
  assert.equal(categories.body.data.categories.length, 12);
  assert.ok(categories.body.data.categories.includes('UI Kits'));
  const fileTypes = await request(app).get('/api/v1/file-types');
  assert.equal(fileTypes.status, 200);
  assert.ok(fileTypes.body.data.fileTypes.includes('zip'));

  // Create paid orders + high and low rated reviews (home only shows ratings >= 4)
  const buyer2Buy = await request(app).post('/api/v1/orders').set('Cookie', buyer2.cookie).send({ items: [{ productId: product.id }] });
  assert.equal(buyer2Buy.status, 201);
  await settleOrderAsPaid(buyer2Buy.body.data.orderId, { gateway: 'test', transactionId: 'TXN-MISC-1', amount: 35 });

  const secondProduct = await approvedProduct(app, admin, seller.cookie, {
    name: 'Misc Seller Second Kit',
    category: 'Icons',
    regularPrice: '15',
    fileType: 'zip',
  });
  const order = await paidOrder(app, buyer.cookie, secondProduct.id, 'TXN-MISC-2');

  const reviewLow = await request(app)
    .post(`/api/v1/products/${product.id}/reviews`)
    .set('Cookie', buyer2.cookie)
    .send({ rating: 2, comment: 'Not a great fit for our needs.' });
  assert.equal(reviewLow.status, 201);
  const reviewHigh = await request(app)
    .post(`/api/v1/products/${secondProduct.id}/reviews`)
    .set('Cookie', buyer.cookie)
    .send({ rating: 5, comment: 'Superb icon set, highly recommended!' });
  assert.equal(reviewHigh.status, 201);

  const home = await request(app).get('/api/v1/home');
  assert.equal(home.status, 200, JSON.stringify(home.body));
  const hd = home.body.data;
  assert.equal(hd.featured.length, 2);
  assert.equal(hd.trending.length, 2);
  assert.equal(hd.recent.length, 2);
  assert.equal(hd.featuredCreators.length, 1);
  assert.equal(hd.featuredCreators[0].id, seller.user.id);
  assert.equal(hd.customerReviews.length, 1); // only ratings >= 4
  assert.equal(hd.customerReviews[0].rating, 5);
  assert.equal(hd.stats.approvedProducts, 2);
  assert.equal(hd.stats.sellers, 1);
  assert.equal(hd.stats.buyers, 2);
  assert.equal(hd.stats.assetTypes, 12);
  assert.ok(!JSON.stringify(home.body).includes('storageKey'));

  // ---------------- Notifications ----------------
  const notifList = await request(app).get('/api/v1/notifications').set('Cookie', buyer.cookie);
  assert.equal(notifList.status, 200, JSON.stringify(notifList.body));
  assert.ok(notifList.body.data.length >= 2); // order created + order paid
  assert.ok(notifList.body.data.every((n) => n.type !== 'activity'));
  assert.equal(notifList.body.meta.unreadCount, notifList.body.data.filter((n) => !n.read).length);

  const unread = await request(app).get('/api/v1/notifications/unread-count').set('Cookie', buyer.cookie);
  assert.equal(unread.status, 200);
  const unreadBefore = unread.body.data.count;
  assert.ok(unreadBefore >= 2);

  const unreadList = await request(app).get('/api/v1/notifications?unread=true').set('Cookie', buyer.cookie);
  assert.ok(unreadList.body.data.every((n) => n.read === false));
  assert.equal(unreadList.body.data.length, unreadBefore);

  const buyerNoteId = notifList.body.data[0].id;
  // Another user cannot mark someone else's notification as read
  const foreign = await request(app).patch(`/api/v1/notifications/${buyerNoteId}/read`).set('Cookie', buyer2.cookie);
  assert.equal(foreign.status, 404);
  // Invalid notification id -> 422
  assert.equal((await request(app).patch('/api/v1/notifications/not-an-id/read').set('Cookie', buyer.cookie)).status, 422);

  const marked = await request(app).patch(`/api/v1/notifications/${buyerNoteId}/read`).set('Cookie', buyer.cookie);
  assert.equal(marked.status, 200);
  assert.equal(marked.body.data.read, true);
  const unreadAfter = await request(app).get('/api/v1/notifications/unread-count').set('Cookie', buyer.cookie);
  assert.equal(unreadAfter.body.data.count, unreadBefore - 1);

  const readAll = await request(app).patch('/api/v1/notifications/read-all').set('Cookie', buyer.cookie);
  assert.equal(readAll.status, 200);
  assert.equal(readAll.body.data.modified, unreadBefore - 1);
  const unreadZero = await request(app).get('/api/v1/notifications/unread-count').set('Cookie', buyer.cookie);
  assert.equal(unreadZero.body.data.count, 0);

  // Seller got order + review notifications; buyer2 has their own
  const sellerNotes = await request(app).get('/api/v1/notifications').set('Cookie', seller.cookie);
  assert.ok(sellerNotes.body.data.some((n) => n.type === 'order.paid'));
  assert.ok(sellerNotes.body.data.some((n) => n.type === 'review.created'));
  const buyer2Notes = await request(app).get('/api/v1/notifications').set('Cookie', buyer2.cookie);
  assert.ok(buyer2Notes.body.data.length >= 1);

  // Activity log entries are never exposed through the user notification feed
  const adminNotes = await request(app).get('/api/v1/notifications').set('Cookie', admin.cookie);
  assert.equal(adminNotes.status, 200);
  assert.ok(adminNotes.body.data.every((n) => n.type !== 'activity'));

  // Unread counts in /auth/me stay consistent
  const me = await request(app).get('/api/v1/auth/me').set('Cookie', buyer.cookie);
  assert.equal(me.body.data.counts.unreadNotifications, 0);

  // Order sanity
  assert.equal(order.orderId.startsWith('PM-'), true);
});
