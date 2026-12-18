import crypto from 'node:crypto';
import { env } from '../config/env.js';

/** Better Auth signed cookie value: `${token}.${base64(HMAC-SHA256(token, secret))}` */
export function signSessionToken(token, secret = env.BETTER_AUTH_SECRET) {
  const signature = crypto.createHmac('sha256', secret).update(token).digest('base64');
  return `${token}.${signature}`;
}

function timingSafeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Verify a Better Auth signed session cookie value and return the raw session token (or null). */
export function verifySignedSessionValue(value, secret = env.BETTER_AUTH_SECRET) {
  if (typeof value !== 'string' || !value) return null;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    /* already decoded */
  }
  const idx = decoded.lastIndexOf('.');
  if (idx <= 0 || idx === decoded.length - 1) return null;
  const token = decoded.slice(0, idx);
  const signature = decoded.slice(idx + 1);
  const expected = crypto.createHmac('sha256', secret).update(token).digest('base64');
  return timingSafeEqualStrings(signature, expected) ? token : null;
}

export function parseCookieHeader(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    let val = part.slice(eq + 1).trim();
    if (!name) continue;
    try {
      val = decodeURIComponent(val);
    } catch {
      /* keep raw */
    }
    if (out[name] === undefined) out[name] = val;
  }
  return out;
}

export function sessionCookieNames(prefix = env.AUTH_COOKIE_PREFIX) {
  return [`${prefix}.session_token`, `__Secure-${prefix}.session_token`];
}

/** Extract raw session token from a cookie header (used by HTTP middleware and Socket.IO handshake). */
export function extractTokenFromCookieHeader(cookieHeader) {
  const cookies = parseCookieHeader(cookieHeader);
  for (const name of sessionCookieNames()) {
    const raw = cookies[name];
    if (!raw) continue;
    const token = verifySignedSessionValue(raw);
    if (token) return token;
  }
  return null;
}

const RAW_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Extract the session token from an Express request.
 * 1) Better Auth signed cookie (preferred, set by Next.js auth handler).
 * 2) Authorization: Bearer <raw-token> or Bearer <signed token>.
 * Unsigned JWTs are intentionally rejected.
 */
export function extractSessionToken(req) {
  const cookies = req.cookies && typeof req.cookies === 'object' ? req.cookies : {};
  for (const name of sessionCookieNames()) {
    const raw = cookies[name];
    if (!raw) continue;
    const token = verifySignedSessionValue(raw);
    if (token) return token;
  }
  const header = req.headers?.authorization || req.headers?.Authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const value = header.slice(7).trim();
    if (!value) return null;
    if (value.includes('.')) {
      const token = verifySignedSessionValue(value);
      if (token) return token;
    }
    // A raw Better Auth session token is an opaque generateId() string (no dots, no JWTs).
    if (RAW_TOKEN_RE.test(value)) return value;
  }
  return null;
}
