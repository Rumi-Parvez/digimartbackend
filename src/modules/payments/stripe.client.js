import Stripe from 'stripe';
import { env } from '../../config/env.js';

let stripeClient = null;
let injectedClient;

/**
 * Test seam: inject a fake Stripe client so automated tests never hit the real Stripe API.
 * Pass `null`/nothing to restore the real client.
 */
export function setStripeClientForTests(client) {
  injectedClient = client ?? undefined;
  stripeClient = null;
}

export function isStripeConfigured() {
  return Boolean(injectedClient || env.STRIPE_SECRET_KEY);
}

/** Lazily create the Stripe SDK client. Returns null when no secret key is configured. */
export function getStripe() {
  if (injectedClient) return injectedClient;
  if (!env.STRIPE_SECRET_KEY) return null;
  if (!stripeClient) {
    stripeClient = new Stripe(env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
}
