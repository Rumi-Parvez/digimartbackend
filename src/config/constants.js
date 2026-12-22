export const ROLES = Object.freeze({ ADMIN: 'admin', SELLER: 'seller', BUYER: 'buyer' });
export const ROLE_VALUES = Object.freeze(Object.values(ROLES));

export const PRODUCT_STATUS = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  ARCHIVED: 'archived',
});
export const PRODUCT_STATUS_VALUES = Object.freeze(Object.values(PRODUCT_STATUS));

export const APPLICATION_STATUS = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});
export const APPLICATION_STATUS_VALUES = Object.freeze(Object.values(APPLICATION_STATUS));

export const ORDER_STATUS = Object.freeze({
  PENDING: 'pending',
  PAID: 'paid',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  REFUNDED: 'refunded',
});
export const ORDER_STATUS_VALUES = Object.freeze(Object.values(ORDER_STATUS));

export const PAYMENT_STATUS = Object.freeze({
  UNPAID: 'unpaid',
  PAID: 'paid',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});
export const PAYMENT_STATUS_VALUES = Object.freeze(Object.values(PAYMENT_STATUS));

export const COMMISSION_RATE = 0.1;
export const SELLER_SHARE_RATE = 0.9;

export const PAYMENT_GATEWAY = Object.freeze({
  STRIPE: 'stripe',
  SSLCOMMERZ: 'sslcommerz',
  FREE: 'free',
});
export const CHECKOUT_GATEWAYS = Object.freeze([PAYMENT_GATEWAY.STRIPE, PAYMENT_GATEWAY.SSLCOMMERZ]);

export const COLLECTIONS = Object.freeze({
  USER: 'user',
  SESSION: 'session',
  PRODUCT: 'product',
  ORDER: 'order',
  REVIEW: 'review',
  SELLER_APPLICATION: 'sellerApplication',
  NOTIFICATION: 'notification',
});

export const CATEGORIES = Object.freeze([
  'Website Templates',
  'UI Kits',
  'Source Code',
  'Graphics & Illustrations',
  'E-books',
  'Presentation Templates',
  'Fonts',
  'Icons',
  'Audio & Music',
  'Video Assets',
  'Marketing Assets',
  'Other',
]);

export const FILE_TYPES = Object.freeze([
  'zip',
  'rar',
  '7z',
  'pdf',
  'psd',
  'ai',
  'fig',
  'sketch',
  'xd',
  'epub',
  'mp3',
  'mp4',
  'ttf',
  'otf',
  'docx',
  'pptx',
  'xlsx',
  'other',
]);

// Extensions accepted for private digital product uploads (mapped to an allowed fileType family)
export const DIGITAL_FILE_EXTENSIONS = Object.freeze([
  'zip', 'rar', '7z', 'pdf', 'psd', 'ai', 'fig', 'sketch', 'xd', 'epub',
  'mp3', 'wav', 'ogg', 'mp4', 'mov', 'webm', 'ttf', 'otf', 'woff', 'woff2',
  'docx', 'pptx', 'xlsx', 'txt', 'md', 'json', 'html', 'css', 'js', 'jsx', 'ts', 'tsx',
]);

export const IMAGE_MIME_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export const NOTIFICATION_TYPES = Object.freeze({
  ORDER_CREATED: 'order.created',
  ORDER_CANCELLED: 'order.cancelled',
  ORDER_PAID: 'order.paid',
  PAYMENT_FAILED: 'payment.failed',
  PAYMENT_CANCELLED: 'payment.cancelled',
  DOWNLOAD_ACCESSED: 'download.accessed',
  PRODUCT_SUBMITTED: 'product.submitted',
  PRODUCT_APPROVED: 'product.approved',
  PRODUCT_REJECTED: 'product.rejected',
  PRODUCT_ARCHIVED: 'product.archived',
  SELLER_APPLICATION_SUBMITTED: 'seller_application.submitted',
  SELLER_APPLICATION_APPROVED: 'seller_application.approved',
  SELLER_APPLICATION_REJECTED: 'seller_application.rejected',
  ROLE_CHANGED: 'user.role_changed',
  USER_BLOCKED: 'user.blocked',
  USER_UNBLOCKED: 'user.unblocked',
  REVIEW_CREATED: 'review.created',
  REVIEW_MODERATED: 'review.moderated',
  WELCOME: 'user.welcome',
  ACTIVITY: 'activity',
  PRODUCT_UPDATE: 'product.update',
  SELLER_VERIFICATION_SUBMITTED: 'seller_verification.submitted',
  SELLER_VERIFICATION_APPROVED: 'seller_verification.approved',
  SELLER_VERIFICATION_REJECTED: 'seller_verification.rejected',
  CREATOR_NEW_PRODUCT: 'creator.new_product',
  CREATOR_NEW_BLOG: 'creator.new_blog',
  NEW_FOLLOWER: 'creator.new_follower',
  COUPON_APPLIED: 'coupon.applied',
});

/** MIME types accepted per digital-file extension (server-side validation, never trust the client). */
export const DIGITAL_FILE_MIME_TYPES = Object.freeze({
  zip: ['application/zip', 'application/x-zip-compressed', 'multipart/x-zip', 'application/octet-stream'],
  rar: ['application/vnd.rar', 'application/x-rar-compressed', 'application/octet-stream'],
  '7z': ['application/x-7z-compressed', 'application/octet-stream'],
  pdf: ['application/pdf', 'application/octet-stream'],
  psd: ['image/vnd.adobe.photoshop', 'application/octet-stream'],
  ai: ['application/postscript', 'application/pdf', 'application/octet-stream'],
  fig: ['application/octet-stream', 'application/zip'],
  sketch: ['application/zip', 'application/octet-stream'],
  xd: ['application/octet-stream', 'application/zip'],
  epub: ['application/epub+zip', 'application/octet-stream'],
  mp3: ['audio/mpeg', 'audio/mp3', 'application/octet-stream'],
  wav: ['audio/wav', 'audio/x-wav', 'application/octet-stream'],
  ogg: ['audio/ogg', 'application/ogg'],
  mp4: ['video/mp4', 'application/octet-stream'],
  mov: ['video/quicktime', 'application/octet-stream'],
  webm: ['video/webm', 'application/octet-stream'],
  ttf: ['font/ttf', 'application/x-font-ttf', 'application/octet-stream'],
  otf: ['font/otf', 'application/x-font-opentype', 'application/octet-stream'],
  woff: ['font/woff', 'application/font-woff'],
  woff2: ['font/woff2', 'application/font-woff2'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/octet-stream'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'],
  txt: ['text/plain'],
  md: ['text/markdown', 'text/plain'],
  json: ['application/json', 'text/plain'],
  html: ['text/html', 'text/plain'],
  css: ['text/css', 'text/plain'],
  js: ['text/javascript', 'application/javascript', 'application/x-javascript', 'text/plain'],
  jsx: ['text/javascript', 'text/plain', 'application/octet-stream'],
  ts: ['text/typescript', 'text/plain', 'application/javascript', 'video/mp2t'],
  tsx: ['text/typescript', 'text/plain', 'application/octet-stream'],
});
