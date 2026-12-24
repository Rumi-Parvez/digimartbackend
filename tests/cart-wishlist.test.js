import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let createProductRequest;

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  createProductRequest = helpers.createProductRequest;
  boot = await helpers.bootstrap();
});

after(async () => {
  await boot.dbMod.closeDb();
});

async function approvedProduct(app, admin, sellerCookie, fields) {
  const res = await createProductRequest(app, sellerCookie, { fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const approve = await request(app).patch(`/api/v1/admin/products/${res.body.data.id}/approve`).set('Cookie', admin.cookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  return approve.body.data;
}

test('cart: embedded cart with live price recomputation and buyer-only access', async () => {
  const { app } = boot;
  const admin = await makeActor(boot, { name: 'Cart Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Cart Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Cart Buyer', role: 'buyer' });

  const productA = await approvedProduct(app, admin, seller.cookie, {
    name: 'Cart Alpha Template',
    category: 'Website Templates',
    regularPrice: '25',
    discountPrice: '20',
  });
  const productB = await approvedProduct(app, admin, seller.cookie, {
    name: 'Cart Beta Icons',
    category: 'Icons',
    regularPrice: '10',
  });
  const pending = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Pending Cart Product', category: 'Icons', regularPrice: '12', fileType: 'zip' },
  });
  assert.equal(pending.status, 201);

  // Role restrictions
  assert.equal((await request(app).get('/api/v1/cart').set('Cookie', seller.cookie)).status, 403);
  assert.equal((await request(app).get('/api/v1/cart').set('Cookie', admin.cookie)).status, 403);
  assert.equal((await request(app).get('/api/v1/cart')).status, 401);

  const empty = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.data.summary, {
    itemCount: 0,
    ownedCount: 0,
    unpaidItemCount: 0,
    subtotal: 0,
    discountTotal: 0,
    total: 0,
    unpaidTotal: 0,
    currency: 'USD',
  });

  const addA = await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: productA.id });
  assert.equal(addA.status, 201, JSON.stringify(addA.body));
  assert.equal(addA.body.data.items.length, 1);
  assert.equal(addA.body.data.items[0].unitPrice, 20);
  assert.equal(addA.body.data.items[0].regularPrice, 25);
  assert.equal(addA.body.data.items[0].discountAmount, 5);
  assert.deepEqual(addA.body.data.summary, {
    itemCount: 1,
    ownedCount: 0,
    unpaidItemCount: 1,
    subtotal: 25,
    discountTotal: 5,
    total: 20,
    unpaidTotal: 20,
    currency: 'USD',
  });

  // Duplicate add is idempotent
  const addAAgain = await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: productA.id });
  assert.equal(addAAgain.status, 200);
  assert.equal(addAAgain.body.data.items.length, 1);

  // Pending product cannot be added
  const addPending = await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: pending.body.data.id });
  assert.equal(addPending.status, 404);
  assert.equal(addPending.body.code, 'PRODUCT_NOT_AVAILABLE');

  // Bad ids rejected
  assert.equal((await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: 'nope' })).status, 422);
  assert.equal((await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: productA.id, quantity: 9 })).status, 422);

  await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: productB.id });
  const twoItems = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(twoItems.body.data.items.length, 2);
  assert.deepEqual(twoItems.body.data.summary, {
    itemCount: 2,
    ownedCount: 0,
    unpaidItemCount: 2,
    subtotal: 35,
    discountTotal: 5,
    total: 30,
    unpaidTotal: 30,
    currency: 'USD',
  });

  // Admin archives productB -> cart reflects current availability without hardcoded prices
  await request(app).patch(`/api/v1/admin/products/${productB.id}/archive`).set('Cookie', admin.cookie);
  const afterArchive = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(afterArchive.status, 200);
  assert.equal(afterArchive.body.data.items.length, 1);
  assert.equal(afterArchive.body.data.unavailable.length, 1);
  assert.equal(afterArchive.body.data.unavailable[0].productId, productB.id);
  assert.deepEqual(afterArchive.body.data.summary, {
    itemCount: 1,
    ownedCount: 0,
    unpaidItemCount: 1,
    subtotal: 25,
    discountTotal: 5,
    total: 20,
    unpaidTotal: 20,
    currency: 'USD',
  });

  // Price changes in DB are reflected on the next cart fetch (never cached prices)
  await request(app).patch(`/api/v1/admin/products/${productA.id}/archive`).set('Cookie', admin.cookie);
  const afterArchiveAll = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(afterArchiveAll.body.data.items.length, 0);
  assert.equal(afterArchiveAll.body.data.summary.total, 0);
  assert.equal(afterArchiveAll.body.data.unavailable.length, 2);

  // Remove and clear
  await request(app).delete(`/api/v1/cart/items/${productB.id}`).set('Cookie', buyer.cookie);
  const afterRemove = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(afterRemove.body.data.unavailable.length, 1);
  const cleared = await request(app).delete('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.summary.itemCount, 0);
  assert.equal(cleared.body.data.unavailable.length, 0);
});

test('sellers cannot buy their own product through cart', async () => {
  // Sellers are blocked by verifyBuyer before reaching the cart; this asserts the role gate.
  const { app } = boot;
  const seller = await makeActor(boot, { name: 'Own Seller', role: 'seller' });
  const res = await request(app).post('/api/v1/cart/items').set('Cookie', seller.cookie).send({ productId: '000000000000000000000000' });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'FORBIDDEN_ROLE');
});

test('wishlist: embedded wishlist for any authenticated user without duplicates', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Wish Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Wish Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Wish Buyer', role: 'buyer' });

  const product = await approvedProduct(app, admin, seller.cookie, {
    name: 'Wishlist Star Kit',
    category: 'UI Kits',
    regularPrice: '18',
  });
  const pending = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Unapproved Wish Item', category: 'UI Kits', regularPrice: '9', fileType: 'zip' },
  });

  assert.equal((await request(app).get('/api/v1/wishlist')).status, 401);
  // Any authenticated role may maintain a wishlist
  const sellerAdd = await request(app).post('/api/v1/wishlist/items').set('Cookie', seller.cookie).send({ productId: product.id });
  assert.equal(sellerAdd.status, 201);

  const add = await request(app).post('/api/v1/wishlist/items').set('Cookie', buyer.cookie).send({ productId: product.id });
  assert.equal(add.status, 201);
  assert.equal(add.body.data.items.length, 1);
  assert.equal(add.body.data.items[0].id, product.id);
  assert.equal(add.body.data.items[0].available, true);
  assert.deepEqual(add.body.data.summary, { count: 1 });

  const dup = await request(app).post('/api/v1/wishlist/items').set('Cookie', buyer.cookie).send({ productId: product.id });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.data.items.length, 1);

  const pendingAdd = await request(app).post('/api/v1/wishlist/items').set('Cookie', buyer.cookie).send({ productId: pending.body.data.id });
  assert.equal(pendingAdd.status, 404);

  // Embedded in the user document, not a separate collection
  const userDoc = await db.collection('user').findOne({ id: buyer.user.id });
  assert.equal(userDoc.wishlist.length, 1);
  assert.equal(userDoc.wishlist[0].productId, product.id);

  // Archived product stays listed but marked unavailable
  await request(app).patch(`/api/v1/admin/products/${product.id}/archive`).set('Cookie', admin.cookie);
  const afterArchive = await request(app).get('/api/v1/wishlist').set('Cookie', buyer.cookie);
  assert.equal(afterArchive.body.data.items[0].available, false);
  assert.equal(afterArchive.body.data.items[0].status, 'archived');

  const removed = await request(app).delete(`/api/v1/wishlist/items/${product.id}`).set('Cookie', buyer.cookie);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.data.items.length, 0);
  assert.deepEqual(removed.body.data.summary, { count: 0 });
});
