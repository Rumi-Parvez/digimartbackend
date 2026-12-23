import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let setSslCommerzClientForTests;

const API_BASE = 'http://localhost:5000/api/v1/payments/sslcommerz';
const FRONTEND = 'http://localhost:3000';
const TEST_BDT_RATE = 120;

/** Convert a USD order amount to the BDT amount sent to SSLCommerz (matches helpers/api.js rate). */
function bdt(usd) {
  return Math.round(usd * TEST_BDT_RATE * 100) / 100;
}

/** In-memory fake of the SSLCommerz client surface used by the payments module. */
const fakeTransactions = new Map();
const initCalls = [];
const validateCalls = [];
let nextInitOverride = null;

function markPaid(tranId, { amount, currency = 'BDT', bankTranId, valId, status = 'VALID' } = {}) {
  const tx = fakeTransactions.get(tranId);
  assert.ok(tx, `unknown fake transaction ${tranId}`);
  const paidAmount = amount ?? tx.initData.total_amount;
  const validation = {
    status,
    tran_id: tranId,
    val_id: valId || `VAL-${crypto.randomBytes(6).toString('hex')}`,
    amount: String(paidAmount),
    store_amount: (Number(paidAmount) * 0.97).toFixed(2),
    currency: 'BDT',
    currency_type: currency,
    currency_amount: String(paidAmount),
    bank_tran_id: bankTranId || `BANK-${crypto.randomBytes(5).toString('hex')}`,
    card_type: 'VISA-Sandbox',
    card_brand: 'VISA',
    card_issuer: 'Test Bank',
    card_issuer_country: 'Bangladesh',
    risk_level: '0',
    risk_title: 'Safe',
    validated_on: '2026-12-22 10:00:00',
    store_id: 'test_store_id',
  };
  tx.valId = validation.val_id;
  tx.validateResult = validation;
  tx.queryElement = { ...validation };
  return validation;
}

const fakeSslCommerz = {
  async init(data) {
    initCalls.push({ ...data });
    if (nextInitOverride) {
      const override = nextInitOverride;
      nextInitOverride = null;
      return override;
    }
    const sessionkey = `SK-${crypto.randomBytes(6).toString('hex')}`;
    fakeTransactions.set(data.tran_id, { initData: { ...data }, sessionkey });
    return {
      status: 'SUCCESS',
      GatewayPageURL: `https://sandbox.sslcommerz.test/checkout/${data.tran_id}`,
      sessionkey,
    };
  },
  async validate({ val_id }) {
    validateCalls.push(val_id);
    const tx = [...fakeTransactions.values()].find((entry) => entry.valId === val_id);
    if (!tx) return { status: 'INVALID_TRANSACTION' };
    return { ...tx.validateResult };
  },
  async transactionQueryByTransactionId({ tran_id }) {
    const tx = fakeTransactions.get(tran_id);
    if (!tx || !tx.queryElement) {
      return { APIConnect: 'DONE', no_of_trans_found: '0' };
    }
    return { APIConnect: 'DONE', no_of_trans_found: '1', element: [{ ...tx.queryElement }] };
  },
};

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  boot = await helpers.bootstrap();
  const sslMod = await import('../src/modules/payments/sslcommerz.client.js');
  setSslCommerzClientForTests = sslMod.setSslCommerzClientForTests;
  setSslCommerzClientForTests(fakeSslCommerz);
});

beforeEach(() => {
  nextInitOverride = null;
});

after(async () => {
  setSslCommerzClientForTests?.(null);
  await boot.dbMod.closeDb();
});

const BASE_FIELDS = {
  category: 'Website Templates',
  shortDescription: 'A short description for SSLCommerz payment tests.',
  fullDescription: 'A full description for SSLCommerz flow tests that is long enough to pass validation.',
  fileType: 'zip',
  thumbnail: 'https://example.com/thumb.jpg',
  tags: ['sslcommerz-test'],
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

async function checkoutSsl(app, buyerCookie, orderId) {
  return request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyerCookie)
    .send({ orderId, gateway: 'sslcommerz' });
}

async function notificationsFor(db, userId, type) {
  return db.collection('notification').find({ userId, type }).toArray();
}

async function createSellerProduct(app, admin, seller, { name, price, link, slugPrefix = 'ssl' }) {
  const linkUrl = link || `https://drive.example.com/file/${slugPrefix}-${crypto.randomBytes(4).toString('hex')}.zip`;
  return createApprovedLinkProduct(app, seller.cookie, admin.cookie, {
    name,
    regularPrice: String(price),
    digitalFileUrl: linkUrl,
    digitalFileName: `${slugPrefix}.zip`,
    fileSize: 'Cloud Link',
  });
}

test('sslcommerz: public config lists both gateways without leaking credentials', async () => {
  const { app } = boot;
  const res = await request(app).get('/api/v1/payments/config');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.enabled, true);
  assert.equal(data.provider, 'stripe');
  assert.ok(Array.isArray(data.gateways));
  const stripe = data.gateways.find((g) => g.id === 'stripe');
  const ssl = data.gateways.find((g) => g.id === 'sslcommerz');
  assert.ok(stripe && ssl);
  assert.equal(stripe.enabled, true);
  assert.equal(ssl.enabled, true);
  assert.equal(ssl.name, 'SSLCommerz');
  assert.equal(ssl.mode, 'hosted_checkout');
  assert.equal(ssl.currency, 'BDT');
  assert.deepEqual(ssl.currencies, ['BDT']);
  assert.equal(ssl.baseCurrency, 'USD');
  assert.equal(ssl.exchangeRate, TEST_BDT_RATE);
  assert.equal(ssl.sandbox, true);
  const bodyText = JSON.stringify(res.body);
  assert.ok(!bodyText.includes('test_store_password'));
  assert.ok(!bodyText.includes('test_store_id'));
  assert.ok(!bodyText.includes('sk_test_'));
});

test('sslcommerz: checkout init, validation and success callback settle the order idempotently', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'SSL Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'SSL Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'SSL Buyer', role: 'buyer', email: 'ssl.buyer@test.local' });
  const product = await createSellerProduct(app, admin, seller, { name: 'SSL Alpha Kit', price: 24.99, slugPrefix: 'ssl-alpha' });
  const link = product.digitalFile?.externalUrl || product.digitalFileUrl || `https://drive.example.com/file/${product.slug}.zip`;

  const order = await createOrder(app, buyer.cookie, product.id);
  const orderId = order.orderId;

  // Strict body validation: unknown fields and unknown gateways are rejected.
  const badField = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId, gateway: 'sslcommerz', amount: 1 });
  assert.equal(badField.status, 422);
  const badGateway = await request(app)
    .post('/api/v1/payments/checkout')
    .set('Cookie', buyer.cookie)
    .send({ orderId, gateway: 'paypal' });
  assert.equal(badGateway.status, 422);

  const checkout = await checkoutSsl(app, buyer.cookie, orderId);
  assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
  const { sessionId: tranId, url, gateway } = checkout.body.data;
  assert.equal(gateway, 'sslcommerz');
  assert.ok(tranId.startsWith(`${orderId}-`));
  assert.ok(tranId.length <= 30, `tran_id too long: ${tranId}`);
  assert.equal(url, `https://sandbox.sslcommerz.test/checkout/${tranId}`);

  // Init payload uses server-side order data, backend callback URLs and a BDT-converted total.
  const initData = initCalls.at(-1);
  const expectedBdt = bdt(24.99);
  assert.equal(expectedBdt, 2998.8);
  assert.equal(initData.tran_id, tranId);
  assert.equal(initData.total_amount, expectedBdt);
  assert.equal(initData.currency, 'BDT');
  assert.equal(checkout.body.data.gatewayAmount, expectedBdt);
  assert.equal(checkout.body.data.gatewayCurrency, 'BDT');
  assert.equal(checkout.body.data.exchangeRate, TEST_BDT_RATE);
  assert.equal(checkout.body.data.orderAmount, 24.99);
  assert.equal(checkout.body.data.orderCurrency, 'USD');
  assert.equal(initData.success_url, `${API_BASE}/success`);
  assert.equal(initData.fail_url, `${API_BASE}/fail`);
  assert.equal(initData.cancel_url, `${API_BASE}/cancel`);
  assert.equal(initData.ipn_url, `${API_BASE}/ipn`);
  assert.equal(initData.cus_email, 'ssl.buyer@test.local');
  assert.equal(initData.cus_name, 'SSL Buyer');
  assert.equal(initData.value_a, orderId);
  assert.equal(initData.value_b, buyer.user.id);
  assert.match(initData.product_name, /SSL Alpha Kit/);
  assert.equal(initData.product_profile, 'general');
  assert.equal(initData.store_passwd, undefined);

  const dbAfterCheckout = await db.collection('order').findOne({ orderId });
  assert.equal(dbAfterCheckout.status, 'pending');
  assert.equal(dbAfterCheckout.payment.status, 'unpaid');
  assert.equal(dbAfterCheckout.payment.gateway, 'sslcommerz');
  assert.equal(dbAfterCheckout.payment.checkoutSessionId, tranId);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.tranId, tranId);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.orderAmount, 24.99);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.orderCurrency, 'USD');
  assert.equal(dbAfterCheckout.payment.gatewayMeta.gatewayAmount, expectedBdt);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.gatewayCurrency, 'BDT');
  assert.equal(dbAfterCheckout.payment.gatewayMeta.exchangeRate, TEST_BDT_RATE);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.attempts.length, 1);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.attempts[0].tranId, tranId);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.attempts[0].gatewayAmount, expectedBdt);
  assert.equal(dbAfterCheckout.payment.gatewayMeta.checkoutStatus, 'initiated');
  assert.ok(!JSON.stringify(checkout.body).includes('gatewayMeta'));

  // Verify before payment: transaction query has no result yet -> still unpaid.
  const early = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer.cookie)
    .send({ orderId });
  assert.equal(early.status, 200, JSON.stringify(early.body));
  assert.equal(early.body.data.paid, false);
  assert.equal(early.body.data.gateway, 'sslcommerz');
  assert.equal(early.body.data.gatewayStatus, 'not_found');
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 0);

  // Gateway confirms the payment server-side in BDT.
  const validation = markPaid(tranId, {
    amount: expectedBdt,
    bankTranId: 'BANK-ALPHA-001',
  });

  // Browser is POSTed back to success_url by SSLCommerz with gateway Origin header.
  const successRes = await request(app)
    .post('/api/v1/payments/sslcommerz/success')
    .set('Origin', 'https://sandbox.sslcommerz.com')
    .type('form')
    .send({
      tran_id: tranId,
      val_id: validation.val_id,
      status: 'VALID',
      amount: expectedBdt.toFixed(2),
      currency: 'BDT',
      bank_tran_id: validation.bank_tran_id,
    });
  assert.equal(successRes.status, 303, JSON.stringify(successRes.body));
  const successLocation = new URL(successRes.headers.location);
  assert.equal(`${successLocation.origin}${successLocation.pathname}`, `${FRONTEND}/payment`);
  assert.equal(successLocation.searchParams.get('result'), 'success');
  assert.equal(successLocation.searchParams.get('orderId'), orderId);
  assert.equal(successLocation.searchParams.get('gateway'), 'sslcommerz');
  assert.equal(successLocation.searchParams.get('session_id'), null);
  assert.ok(validateCalls.includes(validation.val_id));

  const paidDoc = await db.collection('order').findOne({ orderId });
  assert.equal(paidDoc.status, 'paid');
  assert.equal(paidDoc.payment.status, 'paid');
  assert.equal(paidDoc.payment.gateway, 'sslcommerz');
  assert.equal(paidDoc.payment.transactionId, 'BANK-ALPHA-001');
  assert.equal(paidDoc.payment.amount, 24.99);
  assert.equal(paidDoc.payment.gatewayMeta.valId, validation.val_id);
  assert.equal(paidDoc.payment.gatewayMeta.tranId, tranId);
  assert.equal(paidDoc.payment.gatewayMeta.amount, 24.99);
  assert.equal(paidDoc.payment.gatewayMeta.currency, 'USD');
  assert.equal(paidDoc.payment.gatewayMeta.orderAmount, 24.99);
  assert.equal(paidDoc.payment.gatewayMeta.orderCurrency, 'USD');
  assert.equal(paidDoc.payment.gatewayMeta.currencyType, 'BDT');
  assert.equal(paidDoc.payment.gatewayMeta.gatewayCurrency, 'BDT');
  assert.equal(paidDoc.payment.gatewayMeta.gatewayAmount, expectedBdt);
  assert.equal(paidDoc.payment.gatewayMeta.expectedGatewayAmount, expectedBdt);
  assert.equal(paidDoc.payment.gatewayMeta.expectedGatewayCurrency, 'BDT');
  assert.equal(paidDoc.payment.gatewayMeta.exchangeRate, TEST_BDT_RATE);
  assert.equal(paidDoc.payment.gatewayMeta.verifiedVia, 'sslcommerz:success');
  assert.equal(paidDoc.payment.gatewayMeta.cardBrand, 'VISA');
  assert.ok(paidDoc.payment.paidAt instanceof Date);
  assert.ok(paidDoc.payment.validatedAt instanceof Date);

  const productDoc = await db.collection('product').findOne({ slug: product.slug });
  assert.equal(productDoc.totalSales, 1);
  const buyerNotes = await notificationsFor(db, buyer.user.id, 'order.paid');
  assert.equal(buyerNotes.length, 1);
  assert.equal(buyerNotes[0].meta.gateway, 'sslcommerz');
  assert.equal(buyerNotes[0].meta.transactionId, 'BANK-ALPHA-001');
  assert.equal(buyerNotes[0].meta.amount, 24.99);
  const sellerNotes = await notificationsFor(db, seller.user.id, 'order.paid');
  assert.equal(sellerNotes.length, 1);

  // IPN replay is idempotent: no double sale, no duplicate notification.
  const ipn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({
      tran_id: tranId,
      val_id: validation.val_id,
      status: 'VALID',
      amount: expectedBdt.toFixed(2),
      currency: 'BDT',
    });
  assert.equal(ipn.status, 200, JSON.stringify(ipn.body));
  assert.equal(ipn.body.received, true);
  assert.equal(ipn.body.alreadyPaid, true);
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 1);
  assert.equal((await notificationsFor(db, buyer.user.id, 'order.paid')).length, 1);

  // Verify endpoint after settlement reports paid without another gateway call.
  const verifyPaid = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer.cookie)
    .send({ orderId });
  assert.equal(verifyPaid.status, 200);
  assert.equal(verifyPaid.body.data.paid, true);
  assert.equal(verifyPaid.body.data.alreadyPaid, true);
  assert.equal(verifyPaid.body.data.order.payment.gateway, 'sslcommerz');
  assert.equal(verifyPaid.body.data.order.payment.transactionId, 'BANK-ALPHA-001');
  assert.equal(verifyPaid.body.data.order.payment.amount, 24.99);
  assert.equal(verifyPaid.body.data.order.payment.gatewayAmount, expectedBdt);
  assert.equal(verifyPaid.body.data.order.payment.gatewayCurrency, 'BDT');
  assert.ok(!JSON.stringify(verifyPaid.body).includes('storageKey'));

  // Buyer can download after paid; other buyer can't.
  const dl = await request(app)
    .post(`/api/v1/orders/${orderId}/items/${product.id}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(dl.status, 200, JSON.stringify(dl.body));
  assert.equal(dl.body.data.url, link);

  // Admin payment records include the SSLCommerz validation details.
  const adminPayment = await request(app)
    .get(`/api/v1/admin/payments/${orderId}`)
    .set('Cookie', admin.cookie);
  assert.equal(adminPayment.status, 200);
  assert.equal(adminPayment.body.data.gateway, 'sslcommerz');
  assert.equal(adminPayment.body.data.transactionId, 'BANK-ALPHA-001');
  assert.equal(adminPayment.body.data.validationDetails.valId, validation.val_id);

  // Checkout on an already-paid order returns alreadyPaid and never starts a new transaction.
  const initCount = initCalls.length;
  const alreadyPaid = await checkoutSsl(app, buyer.cookie, orderId);
  assert.equal(alreadyPaid.status, 200, JSON.stringify(alreadyPaid.body));
  assert.equal(alreadyPaid.body.data.alreadyPaid, true);
  assert.equal(alreadyPaid.body.data.url, null);
  assert.equal(initCalls.length, initCount);
});

test('sslcommerz: rejects tampered amount, retries with a new tran_id, and handles fail/cancel/stale callbacks', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'SSL2 Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'SSL2 Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'SSL2 Buyer', role: 'buyer' });
  const product = await createSellerProduct(app, admin, seller, { name: 'SSL Beta Deck', price: 19.5, slugPrefix: 'ssl-beta' });

  const order = await createOrder(app, buyer.cookie, product.id);
  const orderId = order.orderId;

  // ---- Attempt 1: amount mismatch is refused and recorded as a failed payment ----
  const first = await checkoutSsl(app, buyer.cookie, orderId);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const tran1 = first.body.data.sessionId;
  const validation1 = markPaid(tran1, { amount: 1.0, bankTranId: 'BANK-TAMPER' });
  const tampered = await request(app)
    .post('/api/v1/payments/sslcommerz/success')
    .type('form')
    .send({ tran_id: tran1, val_id: validation1.val_id, status: 'VALID' });
  assert.equal(tampered.status, 303);
  const tamperedLocation = new URL(tampered.headers.location);
  assert.equal(`${tamperedLocation.origin}${tamperedLocation.pathname}`, `${FRONTEND}/payment`);
  assert.equal(tamperedLocation.searchParams.get('result'), 'fail');
  assert.equal(tamperedLocation.searchParams.get('orderId'), orderId);
  let doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'failed');
  assert.equal(doc.payment.status, 'failed');
  assert.match(doc.payment.failureReason, /amount/i);
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 0);
  assert.equal((await notificationsFor(db, buyer.user.id, 'payment.failed')).length, 1);

  // ---- Attempt 2: retry creates a new unique tran_id and keeps the tran_id history ----
  const second = await checkoutSsl(app, buyer.cookie, orderId);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const tran2 = second.body.data.sessionId;
  assert.notEqual(tran2, tran1);
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'pending');
  assert.equal(doc.payment.status, 'unpaid');
  assert.equal(doc.payment.gatewayMeta.tranId, tran2);
  assert.deepEqual(doc.payment.gatewayMeta.tranIds, [tran1, tran2]);
  assert.deepEqual(
    doc.payment.gatewayMeta.attempts.map((a) => [a.tranId, a.gatewayCurrency, a.gatewayAmount]),
    [
      [tran1, 'BDT', bdt(19.5)],
      [tran2, 'BDT', bdt(19.5)],
    ],
  );

  // Stale fail callback from attempt 1 must not fail the active attempt 2.
  const staleFail = await request(app)
    .post('/api/v1/payments/sslcommerz/fail')
    .type('form')
    .send({ tran_id: tran1, status: 'FAILED', error: 'Old attempt failed' });
  assert.equal(staleFail.status, 303);
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'pending');
  assert.equal(doc.payment.status, 'unpaid');
  // The fail page's sync call with the stale session id must also be a no-op.
  const staleSync = await request(app)
    .post('/api/v1/payments/fail')
    .set('Cookie', buyer.cookie)
    .send({ orderId, sessionId: tran1, reason: 'Old attempt failed' });
  assert.equal(staleSync.status, 200, JSON.stringify(staleSync.body));
  assert.equal(staleSync.body.data.failed, false);
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'pending');
  assert.equal(doc.payment.status, 'unpaid');

  // ---- Current attempt 2: buyer cancels on the SSLCommerz page ----
  const cancelRes = await request(app)
    .post('/api/v1/payments/sslcommerz/cancel')
    .type('form')
    .send({ tran_id: tran2, status: 'CANCELLED' });
  assert.equal(cancelRes.status, 303);
  const cancelLocation = new URL(cancelRes.headers.location);
  assert.equal(`${cancelLocation.origin}${cancelLocation.pathname}`, `${FRONTEND}/payment`);
  assert.equal(cancelLocation.searchParams.get('result'), 'cancel');
  assert.equal(cancelLocation.searchParams.get('orderId'), orderId);
  assert.equal(cancelLocation.searchParams.get('gateway'), 'sslcommerz');
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'cancelled');
  assert.equal(doc.payment.status, 'cancelled');
  assert.equal(doc.payment.gateway, 'sslcommerz');
  const cancelNotes = await notificationsFor(db, buyer.user.id, 'payment.cancelled');
  assert.equal(cancelNotes.length, 1);
  assert.equal(cancelNotes[0].meta.gateway, 'sslcommerz');
  // The cancel page sync call is idempotent.
  const cancelSync = await request(app)
    .post('/api/v1/payments/cancel')
    .set('Cookie', buyer.cookie)
    .send({ orderId, sessionId: tran2 });
  assert.equal(cancelSync.status, 200, JSON.stringify(cancelSync.body));
  assert.equal(cancelSync.body.data.cancelled, true);
  assert.equal(cancelSync.body.data.order.payment.gateway, 'sslcommerz');

  // ---- Attempt 3: resume payment then fail on the gateway page ----
  const third = await checkoutSsl(app, buyer.cookie, orderId);
  assert.equal(third.status, 200, JSON.stringify(third.body));
  const tran3 = third.body.data.sessionId;
  assert.notEqual(tran3, tran2);
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'pending');
  assert.equal(doc.payment.status, 'unpaid');

  const failRes = await request(app)
    .post('/api/v1/payments/sslcommerz/fail')
    .type('form')
    .send({ tran_id: tran3, status: 'FAILED', error: 'Insufficient balance' });
  assert.equal(failRes.status, 303);
  const failLocation = new URL(failRes.headers.location);
  assert.equal(`${failLocation.origin}${failLocation.pathname}`, `${FRONTEND}/payment`);
  assert.equal(failLocation.searchParams.get('result'), 'fail');
  assert.equal(failLocation.searchParams.get('orderId'), orderId);
  assert.match(failLocation.searchParams.get('reason') || '', /Insufficient balance/);
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'failed');
  assert.equal(doc.payment.status, 'failed');
  assert.equal(doc.payment.failureReason, 'Insufficient balance');
  const failNotes = await notificationsFor(db, buyer.user.id, 'payment.failed');
  assert.equal(failNotes.length, 2);
  assert.equal(failNotes.at(-1).meta.gateway, 'sslcommerz');
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 0);

  // ---- Attempt 4: settles through the IPN (val_id) and counts the sale once ----
  const fourth = await checkoutSsl(app, buyer.cookie, orderId);
  assert.equal(fourth.status, 200, JSON.stringify(fourth.body));
  const tran4 = fourth.body.data.sessionId;
  const validation4 = markPaid(tran4, { amount: bdt(19.5), bankTranId: 'BANK-BETA-004' });
  const ipn4 = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({
      tran_id: tran4,
      val_id: validation4.val_id,
      status: 'VALID',
      amount: bdt(19.5).toFixed(2),
      currency: 'BDT',
      bank_tran_id: 'BANK-BETA-004',
    });
  assert.equal(ipn4.status, 200, JSON.stringify(ipn4.body));
  assert.equal(ipn4.body.settled, true);
  assert.equal(ipn4.body.paid, true);
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'paid');
  assert.equal(doc.payment.status, 'paid');
  assert.equal(doc.payment.gateway, 'sslcommerz');
  assert.equal(doc.payment.transactionId, 'BANK-BETA-004');
  assert.equal(doc.payment.amount, 19.5);
  assert.equal(doc.payment.gatewayMeta.gatewayAmount, bdt(19.5));
  assert.equal(doc.payment.gatewayMeta.gatewayCurrency, 'BDT');
  assert.equal(doc.payment.gatewayMeta.exchangeRate, TEST_BDT_RATE);
  assert.equal(doc.payment.gatewayMeta.verifiedVia, 'sslcommerz:ipn');
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 1);

  // Late cancel/fail callbacks after payment never downgrade the paid order.
  const lateCancel = await request(app)
    .post('/api/v1/payments/sslcommerz/cancel')
    .type('form')
    .send({ tran_id: tran4, status: 'CANCELLED' });
  assert.equal(lateCancel.status, 303);
  assert.equal(new URL(lateCancel.headers.location).pathname, '/payment');
  assert.equal(new URL(lateCancel.headers.location).searchParams.get('result'), 'success');
  const lateFail = await request(app)
    .post('/api/v1/payments/sslcommerz/fail')
    .type('form')
    .send({ tran_id: tran4, status: 'FAILED' });
  assert.equal(lateFail.status, 303);
  assert.equal(new URL(lateFail.headers.location).pathname, '/payment');
  assert.equal(new URL(lateFail.headers.location).searchParams.get('result'), 'success');
  doc = await db.collection('order').findOne({ orderId });
  assert.equal(doc.status, 'paid');
  assert.equal(doc.payment.status, 'paid');
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 1);
});

test('sslcommerz: verify settles via transaction query, cancelled orders revive on confirmed IPN, and stale success settles', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'SSL3 Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'SSL3 Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'SSL3 Buyer', role: 'buyer' });
  const buyerD = await makeActor(boot, { name: 'SSL3 Buyer D', role: 'buyer' });
  const buyerD2 = await makeActor(boot, { name: 'SSL3 Buyer D2', role: 'buyer' });
  const buyerE = await makeActor(boot, { name: 'SSL3 Buyer E', role: 'buyer' });
  const buyerF = await makeActor(boot, { name: 'SSL3 Buyer F', role: 'buyer' });
  const product = await createSellerProduct(app, admin, seller, { name: 'SSL Gamma Pack', price: 9.99, slugPrefix: 'ssl-gamma' });

  // ---- verify endpoint queries SSLCommerz by tran_id and settles a valid payment ----
  const orderC = await createOrder(app, buyer.cookie, product.id);
  const checkoutC = await checkoutSsl(app, buyer.cookie, orderC.orderId);
  assert.equal(checkoutC.status, 200, JSON.stringify(checkoutC.body));
  const tranC = checkoutC.body.data.sessionId;
  const validationC = markPaid(tranC, { amount: bdt(9.99), bankTranId: 'BANK-GAMMA-C' });

  const verify = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyer.cookie)
    .send({ orderId: orderC.orderId });
  assert.equal(verify.status, 200, JSON.stringify(verify.body));
  assert.equal(verify.body.data.paid, true);
  assert.equal(verify.body.data.alreadyPaid, false);
  assert.equal(verify.body.data.gateway, 'sslcommerz');
  assert.equal(verify.body.data.gatewayStatus, 'valid');
  assert.equal(verify.body.data.order.payment.gateway, 'sslcommerz');
  assert.equal(verify.body.data.order.payment.transactionId, 'BANK-GAMMA-C');
  let docC = await db.collection('order').findOne({ orderId: orderC.orderId });
  assert.equal(docC.payment.status, 'paid');
  assert.equal(docC.payment.amount, 9.99);
  assert.equal(docC.payment.gatewayMeta.gatewayAmount, bdt(9.99));
  assert.equal(docC.payment.gatewayMeta.gatewayCurrency, 'BDT');
  assert.equal(docC.payment.gatewayMeta.valId, validationC.val_id);
  assert.equal(docC.payment.gatewayMeta.verifiedVia, 'verify_endpoint');

  // Foreign session ids are rejected by verify (separate buyer to get a distinct new order).
  const orderForeign = await createOrder(app, buyerD.cookie, product.id);
  const checkoutForeign = await checkoutSsl(app, buyerD.cookie, orderForeign.orderId);
  assert.equal(checkoutForeign.status, 200);
  const mismatch = await request(app)
    .post('/api/v1/payments/verify')
    .set('Cookie', buyerD.cookie)
    .send({ orderId: orderForeign.orderId, sessionId: tranC });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.code, 'SESSION_ORDER_MISMATCH');

  // ---- cancelled order revived when a valid IPN confirms the buyer really paid ----
  const orderD = await createOrder(app, buyerD2.cookie, product.id);
  const checkoutD = await checkoutSsl(app, buyerD2.cookie, orderD.orderId);
  assert.equal(checkoutD.status, 200, JSON.stringify(checkoutD.body));
  const tranD = checkoutD.body.data.sessionId;
  const cancelD = await request(app)
    .post('/api/v1/payments/sslcommerz/cancel')
    .type('form')
    .send({ tran_id: tranD, status: 'CANCELLED' });
  assert.equal(cancelD.status, 303);
  let docD = await db.collection('order').findOne({ orderId: orderD.orderId });
  assert.equal(docD.status, 'cancelled');

  const validationD = markPaid(tranD, { amount: bdt(9.99), bankTranId: 'BANK-GAMMA-D' });
  const ipnD = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({ tran_id: tranD, val_id: validationD.val_id, status: 'VALID' });
  assert.equal(ipnD.status, 200, JSON.stringify(ipnD.body));
  assert.equal(ipnD.body.settled, true);
  docD = await db.collection('order').findOne({ orderId: orderD.orderId });
  assert.equal(docD.status, 'paid');
  assert.equal(docD.payment.status, 'paid');
  assert.equal(docD.payment.cancelReason, null);
  assert.equal(docD.payment.gatewayMeta.verifiedVia, 'sslcommerz:ipn');

  // ---- stale success from an earlier attempt still settles (the buyer really paid it) ----
  const orderE = await createOrder(app, buyerE.cookie, product.id);
  const firstE = await checkoutSsl(app, buyerE.cookie, orderE.orderId);
  assert.equal(firstE.status, 200);
  const tranE1 = firstE.body.data.sessionId;
  const secondE = await checkoutSsl(app, buyerE.cookie, orderE.orderId);
  assert.equal(secondE.status, 200);
  const tranE2 = secondE.body.data.sessionId;
  assert.notEqual(tranE1, tranE2);

  const validationE1 = markPaid(tranE1, { amount: bdt(9.99), bankTranId: 'BANK-GAMMA-E1' });
  const ipnE = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({ tran_id: tranE1, val_id: validationE1.val_id, status: 'VALID' });
  assert.equal(ipnE.status, 200, JSON.stringify(ipnE.body));
  assert.equal(ipnE.body.settled, true);
  const docE = await db.collection('order').findOne({ orderId: orderE.orderId });
  assert.equal(docE.status, 'paid');
  assert.equal(docE.payment.status, 'paid');
  assert.equal(docE.payment.transactionId, 'BANK-GAMMA-E1');
  assert.equal(docE.payment.gatewayMeta.gatewayAmount, bdt(9.99));
  assert.equal(docE.payment.gatewayMeta.gatewayCurrency, 'BDT');
  // The paid document records the successful earlier attempt, and its payment match used the
  // BDT amount stored for that specific tran_id (not the newer attempt's metadata).
  assert.equal(docE.payment.gatewayMeta.tranId, tranE1);
  assert.ok(docE.payment.gatewayMeta.tranIds.includes(tranE1));
  assert.ok(docE.payment.gatewayMeta.tranIds.includes(tranE2));

  // ---- unknown / malformed IPN payloads ----
  const unknownIpn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({ tran_id: 'PM-UNKNOWN-00000000', val_id: 'VAL-UNKNOWN' });
  assert.equal(unknownIpn.status, 200, JSON.stringify(unknownIpn.body));
  assert.equal(unknownIpn.body.ignored, true);
  assert.equal(unknownIpn.body.reason, 'order_not_found');

  const missingTran = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({ val_id: 'VAL-MISSING' });
  assert.equal(missingTran.status, 400);
  assert.equal(missingTran.body.code, 'INVALID_SSLCOMMERZ_CALLBACK');

  // Invalid validation result (forged val_id) fails the order without counting a sale.
  const orderF = await createOrder(app, buyerF.cookie, product.id);
  const checkoutF = await checkoutSsl(app, buyerF.cookie, orderF.orderId);
  assert.equal(checkoutF.status, 200);
  const tranF = checkoutF.body.data.sessionId;
  const forged = await request(app)
    .post('/api/v1/payments/sslcommerz/success')
    .type('form')
    .send({ tran_id: tranF, val_id: 'FORGED-VAL-ID', status: 'VALID' });
  assert.equal(forged.status, 303);
  const forgedLocation = new URL(forged.headers.location);
  assert.equal(forgedLocation.pathname, '/payment');
  assert.equal(forgedLocation.searchParams.get('result'), 'fail');
  assert.equal(forgedLocation.searchParams.get('orderId'), orderF.orderId);
  const docF = await db.collection('order').findOne({ orderId: orderF.orderId });
  assert.equal(docF.status, 'failed');
  assert.equal(docF.payment.status, 'failed');
  assert.equal(docF.payment.gateway, 'sslcommerz');

  // totalSales reflects only the three genuinely paid orders (C, D, E).
  const productDoc = await db.collection('product').findOne({ slug: product.slug });
  assert.equal(productDoc.totalSales, 3);
});

test('sslcommerz: enforces BDT currency and only settles the converted BDT amount', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'SSL5 Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'SSL5 Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'SSL5 Buyer', role: 'buyer' });
  const product = await createSellerProduct(app, admin, seller, { name: 'SSL Epsilon Pack', price: 10, slugPrefix: 'ssl-epsilon' });
  const order = await createOrder(app, buyer.cookie, product.id);

  const first = await checkoutSsl(app, buyer.cookie, order.orderId);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const tran1 = first.body.data.sessionId;
  assert.equal(initCalls.at(-1).total_amount, bdt(10));
  assert.equal(initCalls.at(-1).currency, 'BDT');

  // Same numeric amount but validated as USD instead of BDT must never settle a BDT checkout.
  const wrongCurrency = markPaid(tran1, {
    amount: bdt(10),
    currency: 'USD',
    bankTranId: 'BANK-CUR-USD',
  });
  const rejected = await request(app)
    .post('/api/v1/payments/sslcommerz/success')
    .type('form')
    .send({ tran_id: tran1, val_id: wrongCurrency.val_id, status: 'VALID' });
  assert.equal(rejected.status, 303);
  assert.equal(new URL(rejected.headers.location).pathname, '/payment');
  assert.equal(new URL(rejected.headers.location).searchParams.get('result'), 'fail');
  let doc = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(doc.status, 'failed');
  assert.equal(doc.payment.status, 'failed');
  assert.match(doc.payment.failureReason, /currency/i);
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 0);

  // Retry gets a fresh tran_id and collects the valid BDT amount.
  const retry = await checkoutSsl(app, buyer.cookie, order.orderId);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  const tran2 = retry.body.data.sessionId;
  assert.notEqual(tran2, tran1);
  assert.equal(initCalls.at(-1).total_amount, bdt(10));
  assert.equal(initCalls.at(-1).currency, 'BDT');

  const valid = markPaid(tran2, { amount: bdt(10), currency: 'BDT', bankTranId: 'BANK-CUR-BDT' });
  const ipn = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({
      tran_id: tran2,
      val_id: valid.val_id,
      status: 'VALID',
      amount: bdt(10).toFixed(2),
      currency: 'BDT',
    });
  assert.equal(ipn.status, 200, JSON.stringify(ipn.body));
  assert.equal(ipn.body.settled, true);
  doc = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(doc.status, 'paid');
  assert.equal(doc.payment.status, 'paid');
  assert.equal(doc.payment.amount, 10);
  assert.equal(doc.payment.gatewayMeta.amount, 10);
  assert.equal(doc.payment.gatewayMeta.currency, 'USD');
  assert.equal(doc.payment.gatewayMeta.gatewayAmount, bdt(10));
  assert.equal(doc.payment.gatewayMeta.gatewayCurrency, 'BDT');
  assert.equal(doc.payment.gatewayMeta.exchangeRate, TEST_BDT_RATE);
  assert.equal((await db.collection('product').findOne({ slug: product.slug })).totalSales, 1);
});

test('sslcommerz: init failure surfaces a gateway error and leaves the order payable', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'SSL4 Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'SSL4 Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'SSL4 Buyer', role: 'buyer' });
  const product = await createSellerProduct(app, admin, seller, { name: 'SSL Delta UI', price: 12.0, slugPrefix: 'ssl-delta' });
  const order = await createOrder(app, buyer.cookie, product.id);

  nextInitOverride = { status: 'FAILED', failedreason: 'Store credentials rejected' };
  const failedInit = await checkoutSsl(app, buyer.cookie, order.orderId);
  assert.equal(failedInit.status, 502, JSON.stringify(failedInit.body));
  assert.equal(failedInit.body.code, 'PAYMENT_PROVIDER_ERROR');
  assert.match(failedInit.body.message, /Store credentials rejected/);

  const doc = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(doc.status, 'pending');
  assert.equal(doc.payment.status, 'unpaid');
  assert.equal(doc.payment.checkoutSessionId, null);
  assert.equal(doc.payment.gateway, null);

  // A subsequent retry works normally and still collects in BDT.
  const retry = await checkoutSsl(app, buyer.cookie, order.orderId);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.data.gateway, 'sslcommerz');
  assert.equal(retry.body.data.gatewayCurrency, 'BDT');
  assert.equal(retry.body.data.gatewayAmount, bdt(12));
  assert.equal(initCalls.at(-1).total_amount, bdt(12));
  assert.equal(initCalls.at(-1).currency, 'BDT');
  assert.ok(retry.body.data.url.startsWith('https://sandbox.sslcommerz.test/checkout/'));
});

test('sslcommerz: CORS skips gateway callbacks but still blocks unknown origins on normal API routes', async () => {
  const { app } = boot;

  // Gateway callback with external Origin header is NOT blocked by CORS.
  const cbRes = await request(app)
    .post('/api/v1/payments/sslcommerz/fail')
    .set('Origin', 'https://sandbox.sslcommerz.com')
    .type('form')
    .send({ tran_id: 'PM-UNKNOWN-CORS', status: 'FAILED' });
  assert.equal(cbRes.status, 303);
  assert.equal(new URL(cbRes.headers.location).pathname, '/payment');
  assert.equal(new URL(cbRes.headers.location).searchParams.get('result'), 'fail');

  // IPN with no Origin header is accepted.
  const ipnRes = await request(app)
    .post('/api/v1/payments/sslcommerz/ipn')
    .type('form')
    .send({ tran_id: 'PM-UNKNOWN-IPN', status: 'FAILED' });
  assert.equal(ipnRes.status, 200);

  // Normal API route with an untrusted Origin is still blocked by CORS.
  const blockedRes = await request(app)
    .get('/api/v1/payments/config')
    .set('Origin', 'https://evil.example');
  assert.equal(blockedRes.status, 403);
  assert.equal(blockedRes.body.code, 'CORS_BLOCKED');
});

test('sslcommerz: prevents reusing the same transaction id across different orders', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'SSL Dup Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'SSL Dup Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'SSL Dup Buyer', role: 'buyer' });
  const product = await createSellerProduct(app, admin, seller, { name: 'SSL Dup Asset', price: 15, slugPrefix: 'ssl-dup' });

  const order1 = await createOrder(app, buyer.cookie, product.id);
  const buyer2 = await makeActor(boot, { name: 'SSL Dup Buyer Two', role: 'buyer' });
  const order2 = await createOrder(app, buyer2.cookie, product.id);
  const c1 = await checkoutSsl(app, buyer.cookie, order1.orderId);
  const c2 = await checkoutSsl(app, buyer2.cookie, order2.orderId);
  const tran1 = c1.body.data.sessionId;
  const tran2 = c2.body.data.sessionId;

  const sharedBankTranId = `BANK-SHARED-${crypto.randomBytes(4).toString('hex')}`;
  const v1 = markPaid(tran1, { amount: bdt(15), bankTranId: sharedBankTranId });
  const v2 = markPaid(tran2, { amount: bdt(15), bankTranId: sharedBankTranId });

  const res1 = await request(app)
    .post('/api/v1/payments/sslcommerz/success')
    .type('form')
    .send({ tran_id: tran1, val_id: v1.val_id, status: 'VALID' });
  assert.equal(res1.status, 303);
  assert.equal(new URL(res1.headers.location).pathname, '/payment');
  assert.equal(new URL(res1.headers.location).searchParams.get('result'), 'success');

  const res2 = await request(app)
    .post('/api/v1/payments/sslcommerz/success')
    .type('form')
    .send({ tran_id: tran2, val_id: v2.val_id, status: 'VALID' });
  assert.equal(res2.status, 303);
  assert.equal(new URL(res2.headers.location).pathname, '/payment');
  assert.equal(new URL(res2.headers.location).searchParams.get('result'), 'fail');
  assert.match(new URL(res2.headers.location).searchParams.get('reason') || '', /another order/i);

  const doc2 = await db.collection('order').findOne({ orderId: order2.orderId });
  assert.notEqual(doc2.payment.status, 'paid');
});
