import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let createProductRequest;
let settleOrderAsPaid;
let setStripeClientForTests;

const fakeSessions = new Map();
let stripeCreateCalls = 0;
let stripeRetrieveCalls = 0;

const fakeStripe = {
  checkout: {
    sessions: {
      async create(params) {
        stripeCreateCalls += 1;
        const id = `cs_test_${crypto.randomBytes(8).toString('hex')}`;
        const amount = params.line_items.reduce(
          (sum, item) => sum + item.price_data.unit_amount * (item.quantity || 1),
          0,
        );
        const session = {
          id,
          object: 'checkout.session',
          url: `https://checkout.stripe.test/c/pay/${id}`,
          status: 'open',
          payment_status: 'unpaid',
          amount_total: amount,
          currency: 'usd',
          metadata: params.metadata,
          payment_intent: null,
        };
        fakeSessions.set(id, session);
        return session;
      },
      async retrieve(id) {
        stripeRetrieveCalls += 1;
        const session = fakeSessions.get(id);
        if (!session) throw new Error(`No such checkout session: ${id}`);
        return session;
      },
    },
  },
  webhooks: {
    constructEvent(rawBody) {
      return JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
    },
  },
};

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  createProductRequest = helpers.createProductRequest;
  boot = await helpers.bootstrap();
  const ordersService = await import('../src/modules/orders/orders.service.js');
  settleOrderAsPaid = ordersService.settleOrderAsPaid;
  const stripeClient = await import('../src/modules/payments/stripe.client.js');
  setStripeClientForTests = stripeClient.setStripeClientForTests;
  setStripeClientForTests(fakeStripe);
});

after(async () => {
  setStripeClientForTests?.(null);
  await boot.dbMod.closeDb();
});

async function approvedProduct(app, admin, sellerCookie, fields) {
  const res = await createProductRequest(app, sellerCookie, { fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const approve = await request(app)
    .patch(`/api/v1/admin/products/${res.body.data.id}/approve`)
    .set('Cookie', admin.cookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  return approve.body.data;
}

function postOrder(app, cookie, body) {
  return request(app).post('/api/v1/orders').set('Cookie', cookie).send(body);
}

async function insertLegacyOrder(db, baseOrder, { orderId, status, paymentStatus, createdAt }) {
  const { _id, ...rest } = baseOrder;
  await db.collection('order').insertOne({
    ...rest,
    orderId,
    status,
    payment: {
      ...rest.payment,
      status: paymentStatus,
      failureReason: paymentStatus === 'failed' ? 'Legacy failure' : null,
      cancelReason: paymentStatus === 'cancelled' ? 'Legacy cancellation' : null,
      cancelledAt: paymentStatus === 'cancelled' ? createdAt : null,
    },
    downloads: [],
    createdAt,
    updatedAt: createdAt,
  });
}

test('orders: repeated clicks reuse one order per buyer and product across pending, cancelled, failed and paid states', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Idem Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Idem Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Idem Buyer', role: 'buyer' });
  const buyer2 = await makeActor(boot, { name: 'Idem Buyer Two', role: 'buyer' });
  const product = await approvedProduct(app, admin, seller.cookie, {
    name: 'Idem Template Pack',
    category: 'Website Templates',
    regularPrice: '25',
    fileType: 'zip',
  });

  const first = await postOrder(app, buyer.cookie, { items: [{ productId: product.id }] });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.data.reused, false);
  assert.equal(first.body.data.alreadyPaid, false);
  assert.match(first.body.data.orderId, /^PM-\d{8}-[A-F0-9]{8}$/);
  const orderId = first.body.data.orderId;

  // Repeat click: same order id, no new order or order.created notification.
  const repeat = await postOrder(app, buyer.cookie, { items: [{ productId: product.id }] });
  assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
  assert.equal(repeat.body.data.reused, true);
  assert.equal(repeat.body.data.alreadyPaid, false);
  assert.equal(repeat.body.data.orderId, orderId);
  assert.equal(repeat.body.data.status, 'pending');
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer.user.id }), 1);
  assert.equal(
    await db.collection('notification').countDocuments({ userId: buyer.user.id, type: 'order.created' }),
    1,
  );

  // Another buyer gets their own order for the same product.
  const otherBuyer = await postOrder(app, buyer2.cookie, { items: [{ productId: product.id }] });
  assert.equal(otherBuyer.status, 201, JSON.stringify(otherBuyer.body));
  assert.notEqual(otherBuyer.body.data.orderId, orderId);
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer2.user.id }), 1);

  // Reused checkout clears the ordered product from the cart.
  const added = await request(app)
    .post('/api/v1/cart/items')
    .set('Cookie', buyer.cookie)
    .send({ productId: product.id });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.equal(added.body.data.summary.itemCount, 1);
  const reusedWithCart = await postOrder(app, buyer.cookie, { items: [{ productId: product.id }] });
  assert.equal(reusedWithCart.status, 200);
  assert.equal(reusedWithCart.body.data.orderId, orderId);
  const cartAfter = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(cartAfter.body.data.summary.itemCount, 0);

  // Start hosted checkout, then cancel: repeating Order reuses the cancelled order and checkout resumes it.
  const checkout1 = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId, gateway: 'stripe' });
  assert.equal(checkout1.status, 200, JSON.stringify(checkout1.body));
  assert.ok(checkout1.body.data.url.startsWith('https://checkout.stripe.test/'));
  const session1 = checkout1.body.data.sessionId;

  const cancelled = await request(app)
    .post('/api/v1/payments/cancel')
    .set('Cookie', buyer.cookie)
    .send({ orderId, sessionId: session1, reason: 'Buyer cancelled test checkout' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.data.cancelled, true);

  const afterCancel = await postOrder(app, buyer.cookie, { items: [{ productId: product.id }] });
  assert.equal(afterCancel.status, 200, JSON.stringify(afterCancel.body));
  assert.equal(afterCancel.body.data.reused, true);
  assert.equal(afterCancel.body.data.orderId, orderId);
  assert.equal(afterCancel.body.data.status, 'cancelled');
  assert.equal(afterCancel.body.data.payment.status, 'cancelled');

  const checkout2 = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId, gateway: 'stripe' });
  assert.equal(checkout2.status, 200, JSON.stringify(checkout2.body));
  let doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'pending');
  assert.equal(doc.payment.status, 'unpaid');
  const session2 = checkout2.body.data.sessionId;

  const failed = await request(app)
    .post('/api/v1/payments/fail')
    .set('Cookie', buyer.cookie)
    .send({ orderId, sessionId: session2, reason: 'Card declined in test' });
  assert.equal(failed.status, 200, JSON.stringify(failed.body));
  assert.equal(failed.body.data.failed, true);

  const afterFail = await postOrder(app, buyer.cookie, { items: [{ productId: product.id }] });
  assert.equal(afterFail.status, 200, JSON.stringify(afterFail.body));
  assert.equal(afterFail.body.data.reused, true);
  assert.equal(afterFail.body.data.orderId, orderId);
  assert.equal(afterFail.body.data.status, 'failed');

  // Failed order is still payable through the same order id.
  const checkout3 = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId, gateway: 'stripe' });
  assert.equal(checkout3.status, 200, JSON.stringify(checkout3.body));
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'pending');
  assert.equal(doc.payment.status, 'unpaid');

  // Settle once; later Order clicks return the same paid order (never a new PM-* id).
  const settled = await settleOrderAsPaid(orderId, {
    gateway: 'stripe',
    transactionId: 'pi_idem_test_1',
    amount: 25,
  });
  assert.equal(settled.order.status, 'paid');

  const afterPaid = await postOrder(app, buyer.cookie, { items: [{ productId: product.id }] });
  assert.equal(afterPaid.status, 200, JSON.stringify(afterPaid.body));
  assert.equal(afterPaid.body.data.reused, true);
  assert.equal(afterPaid.body.data.alreadyPaid, true);
  assert.equal(afterPaid.body.data.orderId, orderId);
  assert.equal(afterPaid.body.data.status, 'paid');
  assert.equal(afterPaid.body.data.payment.status, 'paid');
  assert.equal(afterPaid.body.data.payment.transactionId, 'pi_idem_test_1');
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer.user.id }), 1);

  // The other buyer's order remains independent and pending.
  const otherDoc = await db.collection('order').findOne({ orderId: otherBuyer.body.data.orderId });
  assert.equal(otherDoc.status, 'pending');
  assert.equal(otherDoc.payment.status, 'unpaid');
});

test('orders: multi-item reuse, partial-overlap conflicts and concurrent submissions converge on one order', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Multi Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Multi Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Multi Buyer', role: 'buyer' });
  const buyer2 = await makeActor(boot, { name: 'Concurrent Buyer', role: 'buyer' });

  const productA = await approvedProduct(app, admin, seller.cookie, {
    name: 'Multi Alpha Kit',
    category: 'UI Kits',
    regularPrice: '20',
    fileType: 'zip',
  });
  const productB = await approvedProduct(app, admin, seller.cookie, {
    name: 'Multi Beta Kit',
    category: 'UI Kits',
    regularPrice: '30',
    fileType: 'zip',
  });
  const productC = await approvedProduct(app, admin, seller.cookie, {
    name: 'Multi Gamma Kit',
    category: 'UI Kits',
    regularPrice: '10',
    fileType: 'zip',
  });

  const multi = await postOrder(app, buyer.cookie, {
    items: [{ productId: productA.id }, { productId: productB.id }],
  });
  assert.equal(multi.status, 201, JSON.stringify(multi.body));
  assert.equal(multi.body.data.totalAmount, 50);
  assert.equal(multi.body.data.items.length, 2);
  const multiId = multi.body.data.orderId;

  // Exact same multi-item selection reuses the same order.
  const sameMulti = await postOrder(app, buyer.cookie, {
    items: [{ productId: productB.id }, { productId: productA.id }],
  });
  assert.equal(sameMulti.status, 200, JSON.stringify(sameMulti.body));
  assert.equal(sameMulti.body.data.reused, true);
  assert.equal(sameMulti.body.data.orderId, multiId);

  // Single-product request reuses an existing unpaid order containing that product.
  const singleFromMulti = await postOrder(app, buyer.cookie, { items: [{ productId: productA.id }] });
  assert.equal(singleFromMulti.status, 200, JSON.stringify(singleFromMulti.body));
  assert.equal(singleFromMulti.body.data.reused, true);
  assert.equal(singleFromMulti.body.data.orderId, multiId);
  assert.equal(singleFromMulti.body.data.totalAmount, 50);

  // Overlapping but different product set cannot map to the existing order -> conflict, no new order.
  const overlap = await postOrder(app, buyer.cookie, {
    items: [{ productId: productA.id }, { productId: productC.id }],
  });
  assert.equal(overlap.status, 409, JSON.stringify(overlap.body));
  assert.equal(overlap.body.code, 'ORDER_ALREADY_PENDING');
  assert.match(overlap.body.message, new RegExp(multiId));
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer.user.id }), 1);

  // Disjoint product selection creates a second order normally.
  const disjoint = await postOrder(app, buyer.cookie, { items: [{ productId: productC.id }] });
  assert.equal(disjoint.status, 201, JSON.stringify(disjoint.body));
  assert.equal(disjoint.body.data.totalAmount, 10);
  assert.notEqual(disjoint.body.data.orderId, multiId);
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer.user.id }), 2);

  // Once the multi-item order is paid, requesting one of its products returns that paid order.
  await settleOrderAsPaid(multiId, {
    gateway: 'stripe',
    transactionId: 'pi_multi_paid_1',
    amount: 50,
  });
  const owned = await postOrder(app, buyer.cookie, { items: [{ productId: productA.id }] });
  assert.equal(owned.status, 200, JSON.stringify(owned.body));
  assert.equal(owned.body.data.reused, true);
  assert.equal(owned.body.data.alreadyPaid, true);
  assert.equal(owned.body.data.orderId, multiId);
  assert.equal(owned.body.data.status, 'paid');

  // Selecting an already-paid product together with an unowned product is rejected.
  const mixed = await postOrder(app, buyer.cookie, {
    items: [{ productId: productA.id }, { productId: productC.id }],
  });
  assert.equal(mixed.status, 409, JSON.stringify(mixed.body));
  assert.equal(mixed.body.code, 'PRODUCT_ALREADY_OWNED');

  // Two simultaneous Order clicks for the same buyer/product converge on one order id.
  const [concurrent1, concurrent2] = await Promise.all([
    postOrder(app, buyer2.cookie, { items: [{ productId: productA.id }] }),
    postOrder(app, buyer2.cookie, { items: [{ productId: productA.id }] }),
  ]);
  const statuses = [concurrent1.status, concurrent2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 201], JSON.stringify([concurrent1.body, concurrent2.body]));
  assert.equal(concurrent1.body.data.orderId, concurrent2.body.data.orderId);
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer2.user.id }), 1);
  assert.equal(
    await db.collection('notification').countDocuments({ userId: buyer2.user.id, type: 'order.created' }),
    1,
  );

  // Still one order on a subsequent click.
  const thirdClick = await postOrder(app, buyer2.cookie, { items: [{ productId: productA.id }] });
  assert.equal(thirdClick.status, 200, JSON.stringify(thirdClick.body));
  assert.equal(thirdClick.body.data.reused, true);
  assert.equal(thirdClick.body.data.orderId, concurrent1.body.data.orderId);
});

test('orders: buyer purchases dedupe legacy duplicates and paid-elsewhere duplicates cannot be paid again', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Dedupe Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Dedupe Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Dedupe Buyer', role: 'buyer' });

  const product1 = await approvedProduct(app, admin, seller.cookie, {
    name: 'Dedupe Alpha Pack',
    category: 'Graphics & Illustrations',
    regularPrice: '15',
    fileType: 'zip',
  });
  const product2 = await approvedProduct(app, admin, seller.cookie, {
    name: 'Dedupe Beta Pack',
    category: 'Graphics & Illustrations',
    regularPrice: '18',
    fileType: 'zip',
  });

  const paidCreated = await postOrder(app, buyer.cookie, { items: [{ productId: product1.id }] });
  assert.equal(paidCreated.status, 201, JSON.stringify(paidCreated.body));
  const paidOrderId = paidCreated.body.data.orderId;
  await settleOrderAsPaid(paidOrderId, {
    gateway: 'stripe',
    transactionId: 'pi_dedupe_paid_1',
    amount: 15,
  });

  const pendingCreated = await postOrder(app, buyer.cookie, { items: [{ productId: product2.id }] });
  assert.equal(pendingCreated.status, 201, JSON.stringify(pendingCreated.body));
  const pendingOrderId = pendingCreated.body.data.orderId;

  const paidDoc = await db.collection('order').findOne({ orderId: paidOrderId });
  const pendingDoc = await db.collection('order').findOne({ orderId: pendingOrderId });
  const t0 = Date.now();
  // Simulate legacy duplicate orders produced before idempotent order creation existed.
  const legacyPendingForPaid = 'PM-20261222-LEGACY0001';
  await insertLegacyOrder(db, paidDoc, {
    orderId: legacyPendingForPaid,
    status: 'pending',
    paymentStatus: 'unpaid',
    createdAt: new Date(t0 + 1000),
  });
  await insertLegacyOrder(db, paidDoc, {
    orderId: 'PM-20261222-LEGACY0002',
    status: 'cancelled',
    paymentStatus: 'cancelled',
    createdAt: new Date(t0 + 2000),
  });
  await insertLegacyOrder(db, pendingDoc, {
    orderId: 'PM-20261222-LEGACY0003',
    status: 'pending',
    paymentStatus: 'unpaid',
    createdAt: new Date(t0 + 3000),
  });
  await insertLegacyOrder(db, pendingDoc, {
    orderId: 'PM-20261222-LEGACY0004',
    status: 'failed',
    paymentStatus: 'failed',
    createdAt: new Date(t0 + 4000),
  });

  const list = await request(app).get('/api/v1/orders/me?limit=10').set('Cookie', buyer.cookie);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.meta.total, 2);
  assert.equal(list.body.data.length, 2);
  assert.deepEqual(
    list.body.data.map((o) => o.orderId).sort(),
    [paidOrderId, pendingOrderId].sort(),
  );
  assert.ok(list.body.data.every((o) => !o.orderId.includes('LEGACY')));

  const purchases = await request(app)
    .get('/api/v1/dashboard/buyer/purchases?limit=25')
    .set('Cookie', buyer.cookie);
  assert.equal(purchases.status, 200, JSON.stringify(purchases.body));
  assert.equal(purchases.body.meta.total, 2);
  assert.deepEqual(
    purchases.body.data.map((o) => o.orderId).sort(),
    [paidOrderId, pendingOrderId].sort(),
  );

  // Status filter uses the canonical (deduped) orders: legacy pending/cancelled duplicates of
  // an already-paid product never surface as actionable unpaid rows.
  const paidOnly = await request(app).get('/api/v1/orders/me?status=paid').set('Cookie', buyer.cookie);
  assert.equal(paidOnly.body.meta.total, 1);
  assert.equal(paidOnly.body.data[0].orderId, paidOrderId);
  assert.equal(paidOnly.body.data[0].status, 'paid');
  assert.equal(paidOnly.body.data[0].payment.status, 'paid');

  const pendingOnly = await request(app).get('/api/v1/orders/me?status=pending').set('Cookie', buyer.cookie);
  assert.equal(pendingOnly.body.meta.total, 1);
  assert.equal(pendingOnly.body.data[0].orderId, pendingOrderId);
  assert.equal(pendingOnly.body.data[0].status, 'pending');
  assert.equal(pendingOnly.body.data[0].payment.status, 'unpaid');

  const page1 = await request(app).get('/api/v1/orders/me?page=1&limit=1').set('Cookie', buyer.cookie);
  assert.equal(page1.body.meta.total, 2);
  assert.equal(page1.body.meta.totalPages, 2);
  assert.equal(page1.body.meta.hasNext, true);
  assert.equal(page1.body.data.length, 1);
  const page2 = await request(app).get('/api/v1/orders/me?page=2&limit=1').set('Cookie', buyer.cookie);
  assert.equal(page2.body.meta.hasNext, false);
  assert.equal(page2.body.data.length, 1);
  assert.notEqual(page1.body.data[0].orderId, page2.body.data[0].orderId);

  // Attempting to pay a legacy duplicate whose product is already covered by a paid order is blocked.
  const callsBefore = stripeCreateCalls;
  const blocked = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: legacyPendingForPaid, gateway: 'stripe' });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal(blocked.body.code, 'PRODUCT_ALREADY_OWNED');
  assert.match(blocked.body.message, new RegExp(paidOrderId));
  assert.equal(stripeCreateCalls, callsBefore);
  const legacyAfter = await db.collection('order').findOne({ orderId: legacyPendingForPaid });
  assert.equal(legacyAfter.status, 'pending');
  assert.equal(legacyAfter.payment.status, 'unpaid');

  // Once the second order is also paid, the buyer still sees exactly one entry per product with
  // both order and payment statuses marked paid.
  await settleOrderAsPaid(pendingOrderId, {
    gateway: 'stripe',
    transactionId: 'pi_dedupe_paid_2',
    amount: 18,
  });
  const afterBothPaid = await request(app).get('/api/v1/orders/me?limit=10').set('Cookie', buyer.cookie);
  assert.equal(afterBothPaid.status, 200, JSON.stringify(afterBothPaid.body));
  assert.equal(afterBothPaid.body.meta.total, 2);
  assert.equal(afterBothPaid.body.data.length, 2);
  assert.ok(afterBothPaid.body.data.every((o) => o.status === 'paid' && o.payment.status === 'paid'));
  assert.deepEqual(
    afterBothPaid.body.data.map((o) => o.orderId).sort(),
    [paidOrderId, pendingOrderId].sort(),
  );
  assert.equal(stripeRetrieveCalls, 0);
});

test('orders: cart checkout reuse and concurrent coupon checkouts keep one order and release losing reservations', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Cart Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Cart Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Cart Buyer', role: 'buyer' });
  const buyer2 = await makeActor(boot, { name: 'Concurrent Coupon Buyer', role: 'buyer' });

  const productA = await approvedProduct(app, admin, seller.cookie, {
    name: 'Cart Alpha Pack',
    category: 'UI Kits',
    regularPrice: '40',
    fileType: 'zip',
  });
  const productB = await approvedProduct(app, admin, seller.cookie, {
    name: 'Cart Beta Pack',
    category: 'UI Kits',
    regularPrice: '60',
    fileType: 'zip',
  });

  const coupon = await request(app)
    .post('/api/v1/admin/coupons')
    .set('Cookie', admin.cookie)
    .send({
      code: 'IDEM10',
      discountType: 'fixed',
      discountValue: 5,
      minOrderAmount: 1,
      perUserLimit: 5,
      usageLimit: 10,
    });
  assert.equal(coupon.status, 201, JSON.stringify(coupon.body));
  const couponUsage = async () => {
    const doc = await db
      .collection('notification')
      .findOne({ type: 'coupon', 'meta.code': 'IDEM10' });
    const usageByUser = doc?.meta?.usageByUser || {};
    return {
      usedCount: Number(doc?.meta?.usedCount || 0),
      buyerUsage: Number(usageByUser[buyer.user.id] || 0),
      buyer2Usage: Number(usageByUser[buyer2.user.id] || 0),
    };
  };

  const addToCart = async (cookie, productId) => {
    const res = await request(app)
      .post('/api/v1/cart/items')
      .set('Cookie', cookie)
      .send({ productId });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  };

  // Cart checkout creates one order for the exact cart product set with the coupon applied.
  await addToCart(buyer.cookie, productA.id);
  await addToCart(buyer.cookie, productB.id);
  const firstCartOrder = await postOrder(app, buyer.cookie, {
    fromCart: true,
    couponCode: 'IDEM10',
  });
  assert.equal(firstCartOrder.status, 201, JSON.stringify(firstCartOrder.body));
  assert.equal(firstCartOrder.body.data.reused, false);
  assert.equal(firstCartOrder.body.data.items.length, 2);
  assert.equal(firstCartOrder.body.data.totalAmount, 95);
  assert.equal(firstCartOrder.body.data.couponCode, 'IDEM10');
  const cartOrderId = firstCartOrder.body.data.orderId;
  assert.deepEqual(await couponUsage(), { usedCount: 1, buyerUsage: 1, buyer2Usage: 0 });

  // Re-adding the same products and checking out from the cart reuses the same order and does
  // not consume the coupon again.
  await addToCart(buyer.cookie, productA.id);
  await addToCart(buyer.cookie, productB.id);
  const reusedCartOrder = await postOrder(app, buyer.cookie, {
    fromCart: true,
    couponCode: 'IDEM10',
  });
  assert.equal(reusedCartOrder.status, 200, JSON.stringify(reusedCartOrder.body));
  assert.equal(reusedCartOrder.body.data.reused, true);
  assert.equal(reusedCartOrder.body.data.orderId, cartOrderId);
  assert.equal(reusedCartOrder.body.data.totalAmount, 95);
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer.user.id }), 1);
  assert.deepEqual(await couponUsage(), { usedCount: 1, buyerUsage: 1, buyer2Usage: 0 });
  const cartAfterReuse = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(cartAfterReuse.body.data.summary.itemCount, 0);

  // Two simultaneous coupon orders for the same buyer/product: one wins, the loser is discarded
  // and its coupon reservation is released.
  const [c1, c2] = await Promise.all([
    postOrder(app, buyer2.cookie, {
      items: [{ productId: productA.id }],
      couponCode: 'IDEM10',
    }),
    postOrder(app, buyer2.cookie, {
      items: [{ productId: productA.id }],
      couponCode: 'IDEM10',
    }),
  ]);
  assert.deepEqual(
    [c1.status, c2.status].sort((a, b) => a - b),
    [200, 201],
    JSON.stringify([c1.body, c2.body]),
  );
  assert.equal(c1.body.data.orderId, c2.body.data.orderId);
  assert.equal(c1.body.data.totalAmount, 35);
  assert.equal(c2.body.data.totalAmount, 35);
  assert.equal(await db.collection('order').countDocuments({ buyerId: buyer2.user.id }), 1);
  assert.deepEqual(await couponUsage(), { usedCount: 2, buyerUsage: 1, buyer2Usage: 1 });

  // A later click by the same buyer returns the same coupon-discounted order without consuming
  // the coupon again.
  const third = await postOrder(app, buyer2.cookie, {
    items: [{ productId: productA.id }],
    couponCode: 'IDEM10',
  });
  assert.equal(third.status, 200, JSON.stringify(third.body));
  assert.equal(third.body.data.reused, true);
  assert.equal(third.body.data.orderId, c1.body.data.orderId);
  assert.equal(third.body.data.totalAmount, 35);
  assert.deepEqual(await couponUsage(), { usedCount: 2, buyerUsage: 1, buyer2Usage: 1 });
});
