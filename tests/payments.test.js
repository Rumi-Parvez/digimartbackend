import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.STRIPE_WEBHOOK_SECRET = '';

let boot;
let makeActor;
let setStripeClientForTests;

/** In-memory fake of the tiny Stripe surface used by the payments module. */
const fakeSessions = new Map();
const fakeStripe = {
  checkout: {
    sessions: {
      async create(params) {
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
          currency: params.line_items[0]?.price_data?.currency || 'usd',
          metadata: params.metadata,
          customer_email: params.customer_email || null,
          payment_intent: null,
          createdParams: params,
        };
        fakeSessions.set(id, session);
        return session;
      },
      async retrieve(id) {
        const session = fakeSessions.get(id);
        if (!session) {
          const err = new Error(`No such checkout session: ${id}`);
          err.type = 'invalid_request_error';
          throw err;
        }
        return session;
      },
    },
  },
  webhooks: {
    constructEvent(rawBody, signature, secret) {
      if (!signature || !secret) throw new Error('Missing signature');
      return JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
    },
  },
};

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  boot = await helpers.bootstrap();
  const stripeClient = await import('../src/modules/payments/stripe.client.js');
  setStripeClientForTests = stripeClient.setStripeClientForTests;
  setStripeClientForTests(fakeStripe);
});

after(async () => {
  setStripeClientForTests?.(null);
  await boot.dbMod.closeDb();
});

const BASE_FIELDS = {
  category: 'Website Templates',
  shortDescription: 'A short description for payment flow tests.',
  fullDescription: 'A full description for payment flow tests that is long enough to pass validation.',
  fileType: 'zip',
  thumbnail: 'https://example.com/thumb.jpg',
  tags: ['payment-test'],
};

async function createApprovedLinkProduct(app, sellerCookie, adminCookie, fields) {
  let req = request(app).post('/api/v1/seller/products').set('Cookie', sellerCookie);
  for (const [key, value] of Object.entries({ ...BASE_FIELDS, ...fields })) {
    if (value === undefined || value === null) continue;
    req = req.field(key, Array.isArray(value) ? JSON.stringify(value) : String(value));
  }
  const created = await req;
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const approve = await request(app)
    .patch(`/api/v1/admin/products/${created.body.data.id}/approve`)
    .set('Cookie', adminCookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  return approve.body.data;
}

async function createOrder(app, buyerCookie, productId) {
  const res = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', buyerCookie)
    .send({ items: [{ productId }] });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

async function notificationsFor(db, userId, type) {
  return db.collection('notification').find({ userId, type }).toArray();
}

test('payments: hosted Stripe checkout, verified settlement, idempotency, access and external download', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Pay Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Pay Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Pay Buyer', role: 'buyer', email: 'pay.buyer@test.local' });
  const buyer2 = await makeActor(boot, { name: 'Other Buyer', role: 'buyer' });

  const link = 'https://drive.example.com/file/pay-alpha.zip';
  const product = await createApprovedLinkProduct(app, seller.cookie, admin.cookie, {
    name: 'Pay Alpha Kit',
    regularPrice: '42.50',
    digitalFileUrl: link,
    digitalFileName: 'pay-alpha.zip',
    fileSize: 'Cloud Link',
  });

  // Public config never leaks the secret key
  const config = await request(app).get('/api/v1/payments/config');
  assert.equal(config.status, 200);
  assert.equal(config.body.data.enabled, true);
  assert.equal(config.body.data.provider, 'stripe');
  assert.ok(!JSON.stringify(config.body).includes('sk_test_'));

  // Access info before purchase
  const anonAccess = await request(app).get(`/api/v1/products/${product.slug}/access`);
  assert.equal(anonAccess.status, 200);
  assert.equal(anonAccess.body.data.isFree, false);
  assert.equal(anonAccess.body.data.owned, false);
  assert.equal(anonAccess.body.data.canBuy, false);
  const buyerAccess = await request(app).get(`/api/v1/products/${product.slug}/access`).set('Cookie', buyer.cookie);
  assert.equal(buyerAccess.body.data.canBuy, true);
  assert.equal(buyerAccess.body.data.owned, false);
  assert.equal(buyerAccess.body.data.price, 42.5);

  // Only buyers can initiate checkout
  const order = await createOrder(app, buyer.cookie, product.id);
  assert.equal(order.status, 'pending');
  assert.equal(order.payment.status, 'unpaid');
  assert.equal(order.totalAmount, 42.5);

  const sellerCheckout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', seller.cookie)
    .send({ orderId: order.orderId });
  assert.equal(sellerCheckout.status, 403);
  const otherBuyerCheckout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer2.cookie)
    .send({ orderId: order.orderId });
  assert.equal(otherBuyerCheckout.status, 404);
  const badBody = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId, amount: 1 });
  assert.equal(badBody.status, 422);
  const anonCheckout = await request(app).post('/api/v1/payments/checkout').send({ orderId: order.orderId });
  assert.equal(anonCheckout.status, 401);

  const checkout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
  const sessionId = checkout.body.data.sessionId;
  assert.equal(checkout.body.data.url, `https://checkout.stripe.test/c/pay/${sessionId}`);

  const fakeSession = fakeSessions.get(sessionId);
  assert.equal(fakeSession.amount_total, 4250);
  assert.equal(fakeSession.metadata.orderId, order.orderId);
  assert.equal(fakeSession.metadata.buyerId, buyer.user.id);
  assert.equal(fakeSession.customer_email, 'pay.buyer@test.local');
  assert.deepEqual(fakeSession.createdParams.managed_payments, { enabled: false });
  const successUrl = new URL(fakeSession.createdParams.success_url);
  assert.equal(`${successUrl.origin}${successUrl.pathname}`, 'http://localhost:3000/payment');
  assert.equal(successUrl.searchParams.get('result'), 'success');
  assert.equal(successUrl.searchParams.get('gateway'), 'stripe');
  assert.ok(fakeSession.createdParams.success_url.includes('{CHECKOUT_SESSION_ID}'));
  const cancelUrl = new URL(fakeSession.createdParams.cancel_url);
  assert.equal(`${cancelUrl.origin}${cancelUrl.pathname}`, 'http://localhost:3000/payment');
  assert.equal(cancelUrl.searchParams.get('result'), 'cancel');
  assert.equal(cancelUrl.searchParams.get('gateway'), 'stripe');

  const dbAfterCheckout = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(dbAfterCheckout.payment.gateway, 'stripe');
  assert.equal(dbAfterCheckout.payment.checkoutSessionId, sessionId);
  assert.equal(dbAfterCheckout.status, 'pending');
  assert.equal(dbAfterCheckout.payment.status, 'unpaid');

  // Verify while still unpaid: no state change, no settlement
  const verifyEarly = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId, sessionId });
  assert.equal(verifyEarly.status, 200, JSON.stringify(verifyEarly.body));
  assert.equal(verifyEarly.body.data.paid, false);
  assert.equal(verifyEarly.body.data.stripePaymentStatus, 'unpaid');
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 0);

  // Session mismatch is rejected
  const otherOrder = await createOrder(app, buyer2.cookie, product.id);
  const mismatch = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer2.cookie)
    .send({ orderId: otherOrder.orderId, sessionId });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.code, 'SESSION_ORDER_MISMATCH');

  // Stripe marks the session paid; backend verification settles the order
  fakeSession.payment_status = 'paid';
  fakeSession.status = 'complete';
  fakeSession.payment_intent = 'pi_test_alpha_123';
  fakeSession.customer_details = { email: 'pay.buyer@test.local' };

  const verify = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId, sessionId });
  assert.equal(verify.status, 200, JSON.stringify(verify.body));
  assert.equal(verify.body.data.paid, true);
  assert.equal(verify.body.data.paymentStatus, 'paid');
  assert.equal(verify.body.data.order.status, 'paid');
  assert.equal(verify.body.data.order.payment.gateway, 'stripe');
  assert.equal(verify.body.data.order.payment.transactionId, 'pi_test_alpha_123');
  assert.equal(verify.body.data.order.payment.amount, 42.5);
  // Never expose private fields in order views
  assert.ok(!JSON.stringify(verify.body).includes('storageKey'));
  assert.ok(!JSON.stringify(verify.body).includes('checkoutSessionId'));

  // Idempotent: verifying again does not double-count sales
  const verifyAgain = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(verifyAgain.status, 200);
  assert.equal(verifyAgain.body.data.paid, true);
  assert.equal(verifyAgain.body.data.alreadyPaid, true);
  const productDoc = await db.collection('product').findOne({ slug: product.slug });
  assert.equal(productDoc.totalSales, 1);

  const dbPaid = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(dbPaid.status, 'paid');
  assert.equal(dbPaid.payment.status, 'paid');
  assert.equal(dbPaid.payment.transactionId, 'pi_test_alpha_123');
  assert.equal(dbPaid.payment.gatewayMeta.stripeSessionId, sessionId);
  assert.equal(dbPaid.payment.gatewayMeta.paymentStatus, 'paid');
  assert.equal(dbPaid.payment.gatewayMeta.verifiedVia, 'verify_endpoint');
  assert.ok(dbPaid.payment.paidAt instanceof Date);
  assert.ok(dbPaid.payment.validatedAt instanceof Date);

  // Returning to /payment for an already-paid order must not create another gateway session.
  const sessionsBeforeRepeat = fakeSessions.size;
  const repeatCheckout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId, gateway: 'stripe' });
  assert.equal(repeatCheckout.status, 200, JSON.stringify(repeatCheckout.body));
  assert.equal(repeatCheckout.body.data.alreadyPaid, true);
  assert.equal(repeatCheckout.body.data.url, null);
  assert.equal(repeatCheckout.body.data.free, false);
  assert.equal(repeatCheckout.body.data.gateway, 'stripe');
  assert.equal(repeatCheckout.body.data.order.status, 'paid');
  assert.equal(fakeSessions.size, sessionsBeforeRepeat);

  // Buyer and seller notifications carry payment details
  const buyerNotes = await notificationsFor(db, buyer.user.id, 'order.paid');
  assert.equal(buyerNotes.length, 1);
  assert.match(buyerNotes[0].title, /Payment successful/i);
  assert.equal(buyerNotes[0].meta.orderId, order.orderId);
  assert.equal(buyerNotes[0].meta.amount, 42.5);
  assert.equal(buyerNotes[0].meta.currency, 'USD');
  assert.equal(buyerNotes[0].meta.gateway, 'stripe');
  assert.equal(buyerNotes[0].meta.transactionId, 'pi_test_alpha_123');
  assert.equal(buyerNotes[0].meta.status, 'paid');
  assert.equal(buyerNotes[0].link, '/dashboard/buyer/downloads');
  const sellerNotes = await notificationsFor(db, seller.user.id, 'order.paid');
  assert.equal(sellerNotes.length, 1);
  assert.equal(sellerNotes[0].meta.orderId, order.orderId);

  // Access endpoint now reports ownership + entitlement
  const access = await request(app).get(`/api/v1/products/${product.slug}/access`).set('Cookie', buyer.cookie);
  assert.equal(access.body.data.owned, true);
  assert.equal(access.body.data.entitlement.orderId, order.orderId);
  assert.equal(access.body.data.entitlement.source, 'purchase');
  assert.equal(access.body.data.entitlement.gateway, 'stripe');
  assert.equal(access.body.data.entitlement.hasFile, true);
  const noAccess = await request(app).get(`/api/v1/products/${product.slug}/access`).set('Cookie', buyer2.cookie);
  assert.equal(noAccess.body.data.owned, false);

  // Download resolves to the seller/admin-provided link and records the download
  const dl = await request(app)
    .post(`/api/v1/orders/${order.orderId}/items/${product.id}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(dl.status, 200, JSON.stringify(dl.body));
  assert.equal(dl.body.data.url, link);
  assert.equal(dl.body.data.productId, product.id);
  const dlOther = await request(app)
    .post(`/api/v1/orders/${order.orderId}/items/${product.id}/download`)
    .set('Cookie', buyer2.cookie);
  assert.equal(dlOther.status, 404);
  const paidRecord = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(paidRecord.downloads[0].count, 1);
  assert.equal(paidRecord.downloads[0].productId, product.id);

  // Admin payment records show real gateway + transaction data
  const adminPayments = await request(app)
    .get(`/api/v1/admin/payments?orderId=${encodeURIComponent(order.orderId)}`)
    .set('Cookie', admin.cookie);
  assert.equal(adminPayments.status, 200);
  assert.equal(adminPayments.body.data.length, 1);
  assert.equal(adminPayments.body.data[0].gateway, 'stripe');
  assert.equal(adminPayments.body.data[0].transactionId, 'pi_test_alpha_123');
  const adminPayment = await request(app)
    .get(`/api/v1/admin/payments/${order.orderId}`)
    .set('Cookie', admin.cookie);
  assert.equal(adminPayment.status, 200);
  assert.equal(adminPayment.body.data.validationDetails.stripeSessionId, sessionId);
  const buyerAdmin = await request(app).get(`/api/v1/admin/payments/${order.orderId}`).set('Cookie', buyer.cookie);
  assert.equal(buyerAdmin.status, 403);
});

test('payments: cancel and fail flows notify buyer/seller, allow retry, and webhooks settle or fail orders', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Flow Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Flow Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Flow Buyer', role: 'buyer' });
  const product = await createApprovedLinkProduct(app, seller.cookie, admin.cookie, {
    name: 'Flow Beta Deck',
    regularPrice: '19.99',
    digitalFileUrl: 'https://drive.example.com/file/flow-beta.zip',
    digitalFileName: 'flow-beta.zip',
  });

  // ---- Cancel flow ----
  const order = await createOrder(app, buyer.cookie, product.id);
  const checkout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(checkout.status, 200);
  const sessionId = checkout.body.data.sessionId;

  const cancelled = await request(app)
    .post('/api/v1/payments/cancel')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId, sessionId, reason: 'Changed my mind at checkout' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.data.cancelled, true);
  assert.equal(cancelled.body.data.order.status, 'cancelled');
  assert.equal(cancelled.body.data.order.payment.status, 'cancelled');
  assert.equal(cancelled.body.data.order.payment.cancelReason, 'Changed my mind at checkout');

  const cancelAgain = await request(app)
    .post('/api/v1/payments/cancel')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(cancelAgain.status, 200);
  assert.equal(cancelAgain.body.data.cancelled, true);
  const buyerCancelNotes = await notificationsFor(db, buyer.user.id, 'payment.cancelled');
  assert.equal(buyerCancelNotes.length, 1);
  assert.equal(buyerCancelNotes[0].meta.orderId, order.orderId);
  assert.equal(buyerCancelNotes[0].meta.amount, 19.99);
  assert.equal(buyerCancelNotes[0].meta.status, 'cancelled');
  assert.equal(buyerCancelNotes[0].meta.reason, 'Changed my mind at checkout');
  assert.equal(buyerCancelNotes[0].meta.gateway, 'stripe');
  assert.match(buyerCancelNotes[0].message, /No charge was made/);
  const sellerCancelNotes = await notificationsFor(db, seller.user.id, 'payment.cancelled');
  assert.equal(sellerCancelNotes.length, 1);
  assert.equal(sellerCancelNotes[0].meta.orderId, order.orderId);
  const activityCancel = await db
    .collection('notification')
    .find({ action: 'payment.cancelled', audience: 'admin' })
    .toArray();
  assert.equal(activityCancel.length, 1);
  assert.equal(activityCancel[0].meta.orderId, order.orderId);

  // Cancelled checkout can be retried: a fresh session reopens the same order as pending/unpaid
  const retryCheckout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(retryCheckout.status, 200, JSON.stringify(retryCheckout.body));
  assert.notEqual(retryCheckout.body.data.sessionId, sessionId);
  assert.equal(retryCheckout.body.data.order.status, 'pending');
  assert.equal(retryCheckout.body.data.order.payment.status, 'unpaid');
  const retrySessionId = retryCheckout.body.data.sessionId;

  // ---- Fail flow ----
  const failed = await request(app)
    .post('/api/v1/payments/fail')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId, sessionId: retrySessionId, reason: 'Card declined (insufficient funds)' });
  assert.equal(failed.status, 200, JSON.stringify(failed.body));
  assert.equal(failed.body.data.failed, true);
  assert.equal(failed.body.data.order.status, 'failed');
  assert.equal(failed.body.data.order.payment.status, 'failed');
  assert.equal(failed.body.data.order.payment.failureReason, 'Card declined (insufficient funds)');
  const failAgain = await request(app)
    .post('/api/v1/payments/fail')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(failAgain.status, 200);
  assert.equal(failAgain.body.data.failed, true);
  const buyerFailNotes = await notificationsFor(db, buyer.user.id, 'payment.failed');
  assert.equal(buyerFailNotes.length, 1);
  assert.equal(buyerFailNotes[0].meta.orderId, order.orderId);
  assert.equal(buyerFailNotes[0].meta.status, 'failed');
  assert.equal(buyerFailNotes[0].meta.reason, 'Card declined (insufficient funds)');
  assert.equal(buyerFailNotes[0].meta.amount, 19.99);
  assert.match(buyerFailNotes[0].message, /failed/i);
  const sellerFailNotes = await notificationsFor(db, seller.user.id, 'payment.failed');
  assert.equal(sellerFailNotes.length, 1);
  assert.equal(sellerFailNotes[0].meta.orderId, order.orderId);
  const activityFail = await db
    .collection('notification')
    .find({ action: 'payment.failed', audience: 'admin' })
    .toArray();
  assert.equal(activityFail.length, 1);

  // Failed payment can be retried and then completed via Stripe webhook
  const finalCheckout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(finalCheckout.status, 200, JSON.stringify(finalCheckout.body));
  assert.equal(finalCheckout.body.data.order.status, 'pending');
  assert.equal(finalCheckout.body.data.order.payment.status, 'unpaid');
  const finalSessionId = finalCheckout.body.data.sessionId;
  const finalSession = fakeSessions.get(finalSessionId);
  finalSession.payment_status = 'paid';
  finalSession.status = 'complete';
  finalSession.payment_intent = 'pi_test_flow_999';

  // Unhandled event types are acknowledged without side effects
  const ignoredEvent = await request(app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ id: 'evt_ignored', type: 'customer.created', data: { object: { id: 'cus_1' } } }));
  assert.equal(ignoredEvent.status, 200);
  assert.equal(ignoredEvent.body.handled, false);

  const badWebhook = await request(app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ type: 'checkout.session.completed', data: { object: {} } }));
  assert.equal(badWebhook.status, 400);
  assert.equal(badWebhook.body.code, 'INVALID_WEBHOOK_PAYLOAD');

  const webhookPaid = await request(app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .send(
      JSON.stringify({
        id: 'evt_paid_1',
        type: 'checkout.session.completed',
        data: { object: { id: finalSessionId } },
      }),
    );
  assert.equal(webhookPaid.status, 200, JSON.stringify(webhookPaid.body));
  assert.equal(webhookPaid.body.settled, true);
  const paidDoc = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(paidDoc.status, 'paid');
  assert.equal(paidDoc.payment.status, 'paid');
  assert.equal(paidDoc.payment.transactionId, 'pi_test_flow_999');
  assert.equal(paidDoc.payment.gatewayMeta.verifiedVia, 'webhook:checkout.session.completed');

  // Stale failure event for an already-paid order must not downgrade it
  const staleFailure = await request(app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .send(
      JSON.stringify({
        id: 'evt_failed_stale',
        type: 'checkout.session.async_payment_failed',
        data: { object: { id: finalSessionId } },
      }),
    );
  assert.equal(staleFailure.status, 200);
  assert.equal(staleFailure.body.failed, false);
  const stillPaid = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(stillPaid.payment.status, 'paid');

  // Failure webhook + cancel attempts after payment must not overwrite the paid state
  const failAfterPaid = await request(app)
    .post('/api/v1/payments/fail')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId, reason: 'late failure' });
  assert.equal(failAfterPaid.status, 200);
  assert.equal(failAfterPaid.body.data.alreadyPaid, true);
  assert.equal(failAfterPaid.body.data.failed, false);
  const cancelAfterPaid = await request(app)
    .post('/api/v1/payments/cancel')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(cancelAfterPaid.status, 200);
  assert.equal(cancelAfterPaid.body.data.alreadyPaid, true);
  assert.equal(cancelAfterPaid.body.data.cancelled, false);
  const paidAgain = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(paidAgain.payment.status, 'paid');
  assert.equal(paidAgain.status, 'paid');
  // Final sale counted exactly once for this order product
  const productDoc = await db.collection('product').findOne({ slug: product.slug });
  assert.equal(productDoc.totalSales, 1);

  // ---- Expired session webhook marks an unpaid order failed + notifies ----
  const buyer3 = await makeActor(boot, { name: 'Expired Buyer', role: 'buyer' });
  const expiringOrder = await createOrder(app, buyer3.cookie, product.id);
  const expiringCheckout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer3.cookie)
    .send({ orderId: expiringOrder.orderId });
  assert.equal(expiringCheckout.status, 200);
  const expiringSessionId = expiringCheckout.body.data.sessionId;
  const expiringSession = fakeSessions.get(expiringSessionId);
  expiringSession.status = 'expired';
  const expiredEvent = await request(app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .send(
      JSON.stringify({
        id: 'evt_expired_1',
        type: 'checkout.session.expired',
        data: { object: { id: expiringSessionId } },
      }),
    );
  assert.equal(expiredEvent.status, 200, JSON.stringify(expiredEvent.body));
  assert.equal(expiredEvent.body.failed, true);
  const expiredDoc = await db.collection('order').findOne({ orderId: expiringOrder.orderId });
  assert.equal(expiredDoc.status, 'failed');
  assert.equal(expiredDoc.payment.status, 'failed');
  const expiredNotes = await notificationsFor(db, buyer3.user.id, 'payment.failed');
  assert.equal(expiredNotes.length, 1);
  assert.match(expiredNotes[0].meta.reason, /expired/i);
});

test('payments: free products skip Stripe, settle immediately and unlock external download', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Free Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Free Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Free Buyer', role: 'buyer' });
  const seller2 = await makeActor(boot, { name: 'Free Seller Two', role: 'seller' });

  const freeLink = 'https://drive.example.com/file/free-starter.zip';
  const freeProduct = await createApprovedLinkProduct(app, seller.cookie, admin.cookie, {
    name: 'Free Starter Pack',
    regularPrice: '0',
    digitalFileUrl: freeLink,
    digitalFileName: 'free-starter.zip',
  });

  const freeAccess = await request(app).get(`/api/v1/products/${freeProduct.slug}/access`).set('Cookie', buyer.cookie);
  assert.equal(freeAccess.status, 200);
  assert.equal(freeAccess.body.data.isFree, true);
  assert.equal(freeAccess.body.data.owned, false);
  assert.equal(freeAccess.body.data.price, 0);

  const order = await createOrder(app, buyer.cookie, freeProduct.id);
  assert.equal(order.status, 'paid');
  assert.equal(order.payment.status, 'paid');
  assert.equal(order.payment.gateway, 'free');
  assert.equal(order.payment.amount, 0);
  assert.equal(order.totalAmount, 0);
  assert.equal(order.payment.transactionId, `FREE-${order.orderId}`);
  assert.ok(order.payment.paidAt);

  // No Stripe session was created for the free order
  assert.equal(order.payment.checkoutSessionId, undefined);

  // Product sales count and notifications
  const productDoc = await db.collection('product').findOne({ slug: freeProduct.slug });
  assert.equal(productDoc.totalSales, 1);
  const buyerNotes = await notificationsFor(db, buyer.user.id, 'order.paid');
  assert.equal(buyerNotes.length, 1);
  assert.match(buyerNotes[0].title, /Free product unlocked/i);
  assert.equal(buyerNotes[0].meta.gateway, 'free');
  assert.equal(buyerNotes[0].meta.amount, 0);
  const sellerNotes = await notificationsFor(db, seller.user.id, 'order.paid');
  assert.equal(sellerNotes.length, 1);
  assert.match(sellerNotes[0].title, /Free product claimed/i);

  // Access now owned from a free claim, and download goes to the provided external link
  const accessAfter = await request(app).get(`/api/v1/products/${freeProduct.slug}/access`).set('Cookie', buyer.cookie);
  assert.equal(accessAfter.body.data.owned, true);
  assert.equal(accessAfter.body.data.entitlement.source, 'free');
  assert.equal(accessAfter.body.data.entitlement.orderId, order.orderId);
  const dl = await request(app)
    .post(`/api/v1/orders/${order.orderId}/items/${freeProduct.id}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(dl.status, 200, JSON.stringify(dl.body));
  assert.equal(dl.body.data.url, freeLink);

  // Checkout endpoint on an already-paid callback returns alreadyPaid (never double settles)
  const paidCheckout = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(paidCheckout.status, 200);
  assert.equal(paidCheckout.body.data.alreadyPaid, true);
  assert.equal((await db.collection('product').findOne({ slug: freeProduct.slug })).totalSales, 1);

  // A legacy pending $0 order (e.g. created before this flow) is auto-settled by /checkout, no Stripe call
  const legacyRes = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', seller2.cookie)
    .send({ items: [{ productId: freeProduct.id }] });
  // Sellers cannot create orders (buyer-only)
  assert.equal(legacyRes.status, 403);

  // Direct /payments/verify without any session on a free paid order returns paid: true
  const verifyFree = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer.cookie)
    .send({ orderId: order.orderId });
  assert.equal(verifyFree.status, 200);
  assert.equal(verifyFree.body.data.paid, true);
  assert.equal(verifyFree.body.data.order.payment.gateway, 'free');
});
