/** Role → tool scope mapping. The role always comes from the server-verified `req.auth`. */

export const AI_ROLES = Object.freeze({
  GUEST: 'guest',
  BUYER: 'buyer',
  SELLER: 'seller',
  ADMIN: 'admin',
});

export const ROLE_SCOPES = Object.freeze({
  guest: Object.freeze(['public']),
  buyer: Object.freeze(['public', 'buyer']),
  seller: Object.freeze(['public', 'seller']),
  admin: Object.freeze(['public', 'admin']),
});

/** Resolve the effective AI role from the verified auth context. Never accepts client input. */
export function resolveRole(auth) {
  const role = auth?.role;
  if (role === 'admin' || role === 'seller' || role === 'buyer') return role;
  return AI_ROLES.GUEST;
}

export function scopesForRole(role) {
  return ROLE_SCOPES[role] || ROLE_SCOPES.guest;
}

export function canAccessScope(role, scope) {
  return scopesForRole(role).includes(scope);
}

export function isAuthenticatedRole(role) {
  return role === 'buyer' || role === 'seller' || role === 'admin';
}
