import SSLCommerzPayment from 'sslcommerz-lts';
import { env } from '../../config/env.js';

let injectedClient;

/**
 * Test seam: inject a fake SSLCommerz client so automated tests never hit the real API.
 * Pass `null`/nothing to restore the real client.
 */
export function setSslCommerzClientForTests(client) {
  injectedClient = client ?? undefined;
}

export function isSslCommerzConfigured() {
  return Boolean(
    injectedClient || (env.SSLCOMMERZ.storeId && env.SSLCOMMERZ.storePassword),
  );
}

/**
 * Return an SSLCommerz client bound to the configured store, or null when the
 * gateway is not configured. The client is stateless apart from credentials.
 */
export function getSslCommerz() {
  if (injectedClient) return injectedClient;
  if (!isSslCommerzConfigured()) return null;
  return new SSLCommerzPayment(
    env.SSLCOMMERZ.storeId,
    env.SSLCOMMERZ.storePassword,
    env.SSLCOMMERZ.isLive,
  );
}
