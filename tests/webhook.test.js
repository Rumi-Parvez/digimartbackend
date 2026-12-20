import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import request from 'supertest';

const webhookSecret = 'whsec_test_deployment_secret';
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = 'sk_test_deployment_secret';
process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;

let boot;
let stripe;

before(async () => {
  const helpers = await import('./helpers/api.js');
  boot = await helpers.bootstrap();
  stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
});

after(async () => {
  await boot.dbMod.closeDb();
});

test('deployment: Stripe webhook verifies the untouched raw request body', async () => {
  const rawBody = JSON.stringify({
    id: 'evt_deployment_smoke',
    type: 'customer.created',
    data: { object: { id: 'cus_deployment_smoke' } },
  });
  const signature = stripe.webhooks.generateTestHeaderString({ payload: rawBody, secret: webhookSecret });

  const valid = await request(boot.app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('stripe-signature', signature)
    .send(rawBody);

  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.equal(valid.body.handled, false);

  // Proxies/platforms may append a charset to Stripe's Content-Type; raw parsing must still apply.
  const withCharset = await request(boot.app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json; charset=utf-8')
    .set('stripe-signature', signature)
    .send(rawBody);
  assert.equal(withCharset.status, 200, JSON.stringify(withCharset.body));
  assert.equal(withCharset.body.handled, false);

  const invalid = await request(boot.app)
    .post('/api/v1/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('stripe-signature', 'invalid')
    .send(rawBody);

  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, 'INVALID_WEBHOOK_SIGNATURE');
});
