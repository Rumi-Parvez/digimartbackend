import { z } from 'zod';
import { ObjectId } from 'mongodb';
import { col } from '../../../config/db.js';
import {
  COLLECTIONS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PRODUCT_STATUS,
  ROLES,
} from '../../../config/constants.js';
import { logActivity } from '../../../utils/notify.js';
import { round2 } from '../../../utils/money.js';
import { listPublicProducts, findProductBySlug, formatBytes } from '../../products/product.service.js';
import { productCard, publicProductDetail } from '../../products/product.serializer.js';
import { buildCart } from '../../cart/cart.routes.js';
import {
  adminOverview,
  buyerOverview,
  sellerEarningsSummary,
  sellerOverview,
  sellerSalesRows,
} from '../../dashboard/dashboard.analytics.js';
import { searchKnowledge, getPlatformDocumentation } from '../knowledge/knowledge.service.js';
import { canAccessScope, resolveRole } from '../security/permissions.js';

/**
 * Authorized read-only backend tools.
 *
 * The Google Gemma models exposed via the Gemini API do not support native function
 * calling, so the backend performs deterministic intent routing (`routeIntent`) and
 * executes only tools permitted for the server-verified role. Identity is ALWAYS taken
 * from `ctx.auth` — never from tool arguments or model output.
 */

const MAX_LIST = 10;

const optionalString = (max = 120) =>
  z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().trim().max(max).optional());
const optionalNumber = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? undefined : v),
  z.coerce.number().min(0).max(1_000_000).optional(),
);

const searchProductsArgs = z
  .object({
    query: optionalString(120),
    category: optionalString(80),
    fileType: optionalString(30),
    minPrice: optionalNumber,
    maxPrice: optionalNumber,
    rating: z.preprocess(
      (v) => (v === '' || v === null || v === undefined ? undefined : v),
      z.coerce.number().min(1).max(5).optional(),
    ),
    sort: z.enum(['newest', 'popular', 'price_asc', 'price_desc']).optional(),
    limit: z.coerce.number().int().min(1).max(8).optional().default(6),
  })
  .strict();

const productDetailsArgs = z.object({ slug: z.string().trim().min(1).max(160) }).strict();
const faqArgs = z.object({ query: z.string().trim().min(1).max(200) }).strict();
const docsArgs = z.object({ topic: optionalString(160) }).strict();
const limitOnlyArgs = z
  .object({ limit: z.coerce.number().int().min(1).max(MAX_LIST).optional().default(MAX_LIST) })
  .strict();
const ordersArgs = z
  .object({
    status: z.enum(['pending', 'paid', 'failed', 'cancelled', 'refunded']).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIST).optional().default(MAX_LIST),
  })
  .strict();
const sellerProductsArgs = z
  .object({
    query: optionalString(120),
    status: z.enum(['pending', 'approved', 'rejected', 'archived']).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIST).optional().default(MAX_LIST),
  })
  .strict();
const usersOverviewArgs = z
  .object({
    role: z.enum(['buyer', 'seller', 'admin']).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIST).optional().default(5),
  })
  .strict();
const productsOverviewArgs = z
  .object({
    status: z.enum(['pending', 'approved', 'rejected', 'archived']).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIST).optional().default(5),
  })
  .strict();
const emptyArgs = z.object({}).strict();

function iso(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

function buildExploreUrl({ search, category, fileType, minPrice, maxPrice, rating, sort } = {}) {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  if (category) params.set('category', category);
  if (fileType) params.set('fileType', fileType);
  if (minPrice !== undefined) params.set('minPrice', String(minPrice));
  if (maxPrice !== undefined) params.set('maxPrice', String(maxPrice));
  if (rating !== undefined) params.set('rating', String(rating));
  if (sort) params.set('sort', sort);
  const qs = params.toString();
  return qs ? `/products?${qs}` : '/products';
}

async function handleSearchProducts(_ctx, args) {
  const queryParams = {
    search: args.query || undefined,
    category: args.category || undefined,
    fileType: args.fileType || undefined,
    minPrice: args.minPrice,
    maxPrice: args.maxPrice,
    rating: args.rating,
    sort: args.sort || 'popular',
  };
  const { items, total } = await listPublicProducts({
    ...queryParams,
    page: 1,
    limit: Math.min(args.limit || 6, 8),
  });
  return {
    total,
    count: items.length,
    exploreUrl: buildExploreUrl(queryParams),
    appliedFilters: Object.fromEntries(
      Object.entries(queryParams).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    ),
    products: items.map((p) => {
      const card = productCard(p);
      return {
        id: card.id,
        name: card.name,
        slug: card.slug,
        category: card.category,
        price: card.price,
        currency: 'USD',
        rating: card.rating,
        reviewCount: card.reviewCount,
        sellerName: card.sellerName,
        fileType: card.fileType,
        url: `/products/${card.slug}`,
      };
    }),
  };
}

async function handleProductDetails(_ctx, args) {
  const product = await findProductBySlug(args.slug);
  if (!product || product.status !== PRODUCT_STATUS.APPROVED) {
    return { found: false, message: 'No approved product with that slug was found.' };
  }
  const detail = publicProductDetail(product);
  return {
    found: true,
    product: {
      id: detail.id,
      name: detail.name,
      slug: detail.slug,
      category: detail.category,
      shortDescription: detail.shortDescription,
      fullDescription: (detail.fullDescription || '').slice(0, 1500),
      price: detail.price,
      regularPrice: detail.regularPrice,
      discountPrice: detail.discountPrice,
      currency: 'USD',
      fileType: detail.fileType,
      fileSize: detail.fileSize,
      rating: detail.rating,
      reviewCount: detail.reviewCount,
      totalSales: detail.totalSales,
      tags: detail.tags,
      sellerName: detail.sellerName,
      sellerId: detail.sellerId,
      url: `/products/${detail.slug}`,
      updates: (product.updates || []).slice(0, 3).map((u) => ({
        title: u.title,
        version: u.version || null,
        createdAt: iso(u.createdAt),
      })),
    },
  };
}

async function handleFaq(_ctx, args) {
  const [faqHits, generalHits] = await Promise.all([
    searchKnowledge(args.query, { limit: 4, categories: ['faq'] }),
    searchKnowledge(args.query, { limit: 4 }),
  ]);
  const seen = new Set();
  const merged = [...faqHits, ...generalHits].filter((h) => {
    if (seen.has(h.id)) return false;
    seen.add(h.id);
    return true;
  });
  return {
    query: args.query,
    results: merged.slice(0, 5).map((h) => ({
      title: h.title,
      category: h.category,
      link: h.link,
      excerpt: h.content.slice(0, 500),
    })),
  };
}

async function handleDocs(_ctx, args) {
  const result = await getPlatformDocumentation(args.topic);
  return {
    topic: result.topic,
    documents: result.documents.map((d) => ({ ...d, excerpt: (d.excerpt || '').slice(0, 600) })),
  };
}

async function handleMyOrders(ctx, args) {
  const filter = { buyerId: ctx.userId };
  if (args.status) filter.status = args.status;
  const orders = await col(COLLECTIONS.ORDER)
    .find(filter, {
      projection: {
        orderId: 1,
        status: 1,
        subtotal: 1,
        discountTotal: 1,
        couponCode: 1,
        couponDiscount: 1,
        totalAmount: 1,
        currency: 1,
        'payment.status': 1,
        'payment.gateway': 1,
        'payment.paidAt': 1,
        items: 1,
        createdAt: 1,
      },
    })
    .sort({ createdAt: -1 })
    .limit(args.limit || MAX_LIST)
    .toArray();
  return {
    count: orders.length,
    orders: orders.map((o) => ({
      orderId: o.orderId,
      status: o.status,
      paymentStatus: o.payment?.status || PAYMENT_STATUS.UNPAID,
      gateway: o.payment?.gateway || null,
      subtotal: round2(o.subtotal || o.totalAmount || 0),
      discountTotal: round2(o.discountTotal || 0),
      couponCode: o.couponCode || null,
      couponDiscount: round2(o.couponDiscount || 0),
      totalAmount: round2(o.totalAmount || 0),
      currency: o.currency || 'USD',
      paidAt: iso(o.payment?.paidAt),
      createdAt: iso(o.createdAt),
      items: (o.items || []).map((i) => ({
        productId: i.productId,
        name: i.name,
        sellerName: i.sellerName || null,
        unitPrice: round2(i.unitPrice || 0),
      })),
    })),
  };
}

async function handleMyPurchases(ctx, args) {
  const orders = await col(COLLECTIONS.ORDER)
    .find(
      { buyerId: ctx.userId, status: ORDER_STATUS.PAID, 'payment.status': PAYMENT_STATUS.PAID },
      { projection: { orderId: 1, items: 1, downloads: 1, 'payment.paidAt': 1, createdAt: 1 } },
    )
    .sort({ 'payment.paidAt': -1, createdAt: -1 })
    .limit(args.limit || MAX_LIST)
    .toArray();
  const items = [];
  for (const order of orders) {
    for (const item of order.items || []) {
      const dl = (order.downloads || []).find((d) => d.productId === item.productId);
      items.push({
        orderId: order.orderId,
        productId: item.productId,
        name: item.name,
        slug: item.slug || null,
        sellerName: item.sellerName || null,
        fileType: item.fileType || null,
        fileSize: item.fileSize || null,
        purchasedAt: iso(order.payment?.paidAt || order.createdAt),
        downloadCount: dl?.count || 0,
        lastDownloadedAt: iso(dl?.lastDownloadedAt),
      });
      if (items.length >= (args.limit || MAX_LIST)) break;
    }
    if (items.length >= (args.limit || MAX_LIST)) break;
  }
  return { count: items.length, purchases: items };
}

async function handleMyDownloads(ctx, args) {
  const orders = await col(COLLECTIONS.ORDER)
    .find(
      { buyerId: ctx.userId, status: ORDER_STATUS.PAID, 'payment.status': PAYMENT_STATUS.PAID },
      { projection: { orderId: 1, items: 1, downloads: 1, 'payment.paidAt': 1, createdAt: 1 } },
    )
    .sort({ 'payment.paidAt': -1, createdAt: -1 })
    .limit(25)
    .toArray();
  const items = [];
  for (const order of orders) {
    for (const item of order.items || []) {
      const dl = (order.downloads || []).find((d) => d.productId === item.productId);
      items.push({
        orderId: order.orderId,
        productId: item.productId,
        name: item.name,
        fileName: item.digitalFile?.fileName || null,
        fileSize: item.fileSize || null,
        downloaded: Boolean(dl?.count),
        downloadCount: dl?.count || 0,
        lastDownloadedAt: iso(dl?.lastDownloadedAt),
        purchasedAt: iso(order.payment?.paidAt || order.createdAt),
      });
    }
  }
  return {
    count: items.length,
    downloads: items.slice(0, args.limit || MAX_LIST),
  };
}

async function handleMyWishlist(ctx, args) {
  const user = await col(COLLECTIONS.USER).findOne({ id: ctx.userId }, { projection: { wishlist: 1 } });
  const entries = Array.isArray(user?.wishlist) ? user.wishlist : [];
  const ids = entries
    .map((e) => e.productId)
    .filter((id) => typeof id === 'string' && ObjectId.isValid(id))
    .slice(0, args.limit || MAX_LIST);
  const products = ids.length
    ? await col(COLLECTIONS.PRODUCT)
        .find({ _id: { $in: ids.map((id) => new ObjectId(id)) } })
        .toArray()
    : [];
  return {
    count: entries.length,
    items: products.map((p) => {
      const c = productCard(p);
      return {
        productId: c.id,
        name: c.name,
        slug: c.slug,
        price: c.price,
        category: c.category,
        available: p.status === PRODUCT_STATUS.APPROVED,
      };
    }),
  };
}

async function handleMyCart(ctx) {
  const cart = await buildCart(ctx.userId);
  const summary = cart.summary || {};
  return {
    count: (cart.items || []).length,
    unpaidItemCount: summary.unpaidItemCount ?? (cart.items || []).filter((i) => !i.alreadyOwned).length,
    ownedCount: summary.ownedCount ?? 0,
    items: (cart.items || []).slice(0, MAX_LIST).map((i) => ({
      productId: i.productId,
      name: i.name,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      alreadyOwned: Boolean(i.alreadyOwned),
      unpaidOrderId: i.unpaidOrderId || null,
      unpaidOrderStatus: i.unpaidOrderStatus || null,
    })),
    subtotal: summary.subtotal ?? 0,
    discountTotal: summary.discountTotal ?? 0,
    total: summary.total ?? 0,
    unpaidTotal: summary.unpaidTotal ?? summary.total ?? 0,
    currency: summary.currency || 'USD',
    unavailable: (cart.unavailable || []).slice(0, 5).map((u) => ({ productId: u.productId, reason: u.reason })),
  };
}

async function handleMyProducts(ctx, args) {
  const filter = { sellerId: ctx.userId };
  if (args.status) filter.status = args.status;
  if (args.query) {
    const escaped = args.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.name = new RegExp(escaped, 'i');
  }
  const products = await col(COLLECTIONS.PRODUCT)
    .find(filter)
    .sort({ createdAt: -1 })
    .limit(args.limit || MAX_LIST)
    .toArray();
  const statusCounts = await col(COLLECTIONS.PRODUCT)
    .aggregate([
      { $match: { sellerId: ctx.userId } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ])
    .toArray();
  return {
    statusCounts: Object.fromEntries(statusCounts.map((s) => [s._id, s.count])),
    products: products.map((p) => ({
      id: String(p._id),
      name: p.name,
      slug: p.slug,
      status: p.status,
      price: round2(p.effectivePrice ?? p.regularPrice ?? 0),
      fileType: p.fileType,
      fileSize: p.fileSize || (p.digitalFile?.size ? formatBytes(p.digitalFile.size) : null),
      hasFile: Boolean(p.digitalFile?.storageKey || p.digitalFile?.path || p.digitalFile?.externalUrl),
      totalSales: p.totalSales || 0,
      rating: round2(p.rating || 0),
      reviewCount: p.reviewCount || 0,
      rejectionReason: p.status === PRODUCT_STATUS.REJECTED ? p.rejectionReason || null : undefined,
      createdAt: iso(p.createdAt),
    })),
  };
}

async function handleMySales(ctx, args) {
  const { rows, total } = await sellerSalesRows(ctx.userId, { skip: 0, limit: args.limit || MAX_LIST });
  return {
    total,
    count: rows.length,
    sales: rows.slice(0, MAX_LIST).map((r) => ({
      orderId: r.orderId,
      productName: r.name || null,
      quantity: r.quantity || 1,
      gross: r.grossSale ?? round2(r.gross || 0),
      commission: r.commission ?? null,
      net: r.netEarnings ?? null,
      currency: 'USD',
      paidAt: r.purchasedAt ? iso(r.purchasedAt) : null,
    })),
  };
}

async function handleMySellerOrders(ctx, args) {
  const orders = await col(COLLECTIONS.ORDER)
    .find(
      {
        'items.sellerId': ctx.userId,
        status: ORDER_STATUS.PAID,
        'payment.status': PAYMENT_STATUS.PAID,
      },
      {
        projection: {
          orderId: 1,
          items: { $elemMatch: { sellerId: ctx.userId } },
          'payment.paidAt': 1,
          createdAt: 1,
          status: 1,
        },
      },
    )
    .sort({ 'payment.paidAt': -1, createdAt: -1 })
    .limit(args.limit || MAX_LIST)
    .toArray();
  return {
    count: orders.length,
    orders: orders.map((o) => {
      const item = (o.items || [])[0] || {};
      return {
        orderId: o.orderId,
        status: o.status,
        productId: item.productId,
        productName: item.name,
        quantity: item.quantity || 1,
        lineTotal: round2(item.lineTotal ?? item.unitPrice ?? 0),
        currency: 'USD',
        paidAt: iso(o.payment?.paidAt),
      };
    }),
  };
}

async function handleMyEarnings(ctx) {
  const summary = await sellerEarningsSummary(ctx.userId);
  return summary;
}

async function handlePlatformOverview() {
  return adminOverview();
}

async function handleUsersOverview(_ctx, args) {
  const match = args.role ? { role: args.role } : {};
  const [byRole, blocked, total, recent] = await Promise.all([
    col(COLLECTIONS.USER).aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]).toArray(),
    col(COLLECTIONS.USER).countDocuments({ blocked: true }),
    col(COLLECTIONS.USER).countDocuments({}),
    col(COLLECTIONS.USER)
      .find(match, { projection: { id: 1, name: 1, email: 1, role: 1, blocked: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(args.limit || 5)
      .toArray(),
  ]);
  return {
    totalUsers: total,
    blockedUsers: blocked,
    byRole: Object.fromEntries(byRole.map((r) => [r._id || 'unknown', r.count])),
    recentUsers: recent.map((u) => ({
      id: u.id || String(u._id),
      name: u.name || null,
      role: u.role || 'buyer',
      blocked: Boolean(u.blocked),
      createdAt: iso(u.createdAt),
    })),
  };
}

async function handleProductsOverview(_ctx, args) {
  const [byStatus, byCategory, pending] = await Promise.all([
    col(COLLECTIONS.PRODUCT).aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    col(COLLECTIONS.PRODUCT)
      .aggregate([
        { $match: { status: PRODUCT_STATUS.APPROVED } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 6 },
      ])
      .toArray(),
    col(COLLECTIONS.PRODUCT)
      .find(args.status ? { status: args.status } : {}, {
        projection: { name: 1, status: 1, sellerName: 1, category: 1, createdAt: 1 },
      })
      .sort({ createdAt: -1 })
      .limit(args.limit || 5)
      .toArray(),
  ]);
  return {
    byStatus: Object.fromEntries(byStatus.map((s) => [s._id || 'unknown', s.count])),
    topCategories: byCategory.map((c) => ({ category: c._id, count: c.count })),
    recent: pending.map((p) => ({
      id: String(p._id),
      name: p.name,
      status: p.status,
      sellerName: p.sellerName || null,
      category: p.category,
      createdAt: iso(p.createdAt),
    })),
  };
}

async function handleOrdersOverview() {
  const [byStatus, byPayment, revenueRows, recent] = await Promise.all([
    col(COLLECTIONS.ORDER).aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    col(COLLECTIONS.ORDER).aggregate([{ $group: { _id: '$payment.status', count: { $sum: 1 } } }]).toArray(),
    col(COLLECTIONS.ORDER)
      .aggregate([
        { $match: { 'payment.status': PAYMENT_STATUS.PAID } },
        { $group: { _id: null, revenue: { $sum: '$totalAmount' }, paidOrders: { $sum: 1 } } },
      ])
      .toArray(),
    col(COLLECTIONS.ORDER)
      .find({}, { projection: { orderId: 1, status: 1, totalAmount: 1, currency: 1, 'payment.status': 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray(),
  ]);
  return {
    byStatus: Object.fromEntries(byStatus.map((s) => [s._id || 'unknown', s.count])),
    byPaymentStatus: Object.fromEntries(byPayment.map((s) => [s._id || 'unknown', s.count])),
    verifiedRevenue: round2(revenueRows[0]?.revenue || 0),
    paidOrders: revenueRows[0]?.paidOrders || 0,
    recentOrders: recent.map((o) => ({
      orderId: o.orderId,
      status: o.status,
      paymentStatus: o.payment?.status || 'unpaid',
      totalAmount: round2(o.totalAmount || 0),
      currency: o.currency || 'USD',
      createdAt: iso(o.createdAt),
    })),
  };
}

async function handleSellerOverview(_ctx, args) {
  const limit = args.limit || 5;
  const [rows, productCounts] = await Promise.all([
    col(COLLECTIONS.ORDER)
      .aggregate([
        { $match: { 'payment.status': PAYMENT_STATUS.PAID } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.sellerId',
            sellerName: { $first: '$items.sellerName' },
            gross: { $sum: '$items.lineTotal' },
            units: { $sum: { $ifNull: ['$items.quantity', 1] } },
          },
        },
        { $sort: { gross: -1 } },
        { $limit: limit },
      ])
      .toArray(),
    col(COLLECTIONS.PRODUCT)
      .aggregate([
        { $group: { _id: '$sellerId', products: { $sum: 1 }, approved: { $sum: { $cond: [{ $eq: ['$status', PRODUCT_STATUS.APPROVED] }, 1, 0] } } } },
      ])
      .toArray(),
  ]);
  const countMap = new Map(productCounts.map((p) => [String(p._id), p]));
  return {
    topSellers: rows.map((r) => ({
      sellerId: r._id,
      sellerName: r.sellerName || null,
      grossSales: round2(r.gross || 0),
      unitsSold: r.units || 0,
      commission: round2((r.gross || 0) * 0.1),
      products: countMap.get(String(r._id))?.products || 0,
      approvedProducts: countMap.get(String(r._id))?.approved || 0,
    })),
  };
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const ROLE_LABEL = { buyer: 'buyer', seller: 'seller', admin: 'admin' };

/**
 * Each tool: { name, scope, description, argsSchema, handler, sensitive }
 * `scope` gates execution using the verified role (see security/permissions.js).
 */
export const TOOL_REGISTRY = Object.freeze({
  searchProducts: {
    name: 'searchProducts',
    scope: 'public',
    description: 'Search approved marketplace products by product name, creator/store name, tag, category, file type or price range.',
    argsSchema: searchProductsArgs,
    handler: handleSearchProducts,
  },
  getPublicProductDetails: {
    name: 'getPublicProductDetails',
    scope: 'public',
    description: 'Get public details of one approved product by slug.',
    argsSchema: productDetailsArgs,
    handler: handleProductDetails,
  },
  searchMarketplaceFAQ: {
    name: 'searchMarketplaceFAQ',
    scope: 'public',
    description: 'Search DigiMart FAQs, guides, policies and troubleshooting documentation.',
    argsSchema: faqArgs,
    handler: handleFaq,
  },
  getPlatformDocumentation: {
    name: 'getPlatformDocumentation',
    scope: 'public',
    description: 'Get DigiMart website and feature documentation by topic.',
    argsSchema: docsArgs,
    handler: handleDocs,
  },

  getMyOrders: {
    name: 'getMyOrders',
    scope: 'buyer',
    description: "List the authenticated buyer's own orders and payment status.",
    argsSchema: ordersArgs,
    handler: handleMyOrders,
    sensitive: true,
  },
  getMyPurchases: {
    name: 'getMyPurchases',
    scope: 'buyer',
    description: "List the authenticated buyer's paid purchases (download-entitled products).",
    argsSchema: limitOnlyArgs,
    handler: handleMyPurchases,
    sensitive: true,
  },
  getMyDownloads: {
    name: 'getMyDownloads',
    scope: 'buyer',
    description: "List the authenticated buyer's purchased downloads and download counts.",
    argsSchema: limitOnlyArgs,
    handler: handleMyDownloads,
    sensitive: true,
  },
  getMyWishlist: {
    name: 'getMyWishlist',
    scope: 'buyer',
    description: "List products in the authenticated buyer's wishlist.",
    argsSchema: limitOnlyArgs,
    handler: handleMyWishlist,
    sensitive: true,
  },
  getMyCart: {
    name: 'getMyCart',
    scope: 'buyer',
    description: "Show the authenticated buyer's cart and totals.",
    argsSchema: emptyArgs,
    handler: handleMyCart,
    sensitive: true,
  },

  getMyProducts: {
    name: 'getMyProducts',
    scope: 'seller',
    description: "List the authenticated seller's own products, statuses and file info.",
    argsSchema: sellerProductsArgs,
    handler: handleMyProducts,
    sensitive: true,
  },
  getMySales: {
    name: 'getMySales',
    scope: 'seller',
    description: "List the authenticated seller's recent paid sales with commission and net.",
    argsSchema: limitOnlyArgs,
    handler: handleMySales,
    sensitive: true,
  },
  getMySellerOrders: {
    name: 'getMySellerOrders',
    scope: 'seller',
    description: "List paid orders containing the authenticated seller's products.",
    argsSchema: limitOnlyArgs,
    handler: handleMySellerOrders,
    sensitive: true,
  },
  getMyEarnings: {
    name: 'getMyEarnings',
    scope: 'seller',
    description: "Get the authenticated seller's earnings summary (gross, commission, net).",
    argsSchema: emptyArgs,
    handler: handleMyEarnings,
    sensitive: true,
  },

  getPlatformOverview: {
    name: 'getPlatformOverview',
    scope: 'admin',
    description: 'Authorized admin: platform-wide overview statistics from MongoDB aggregations.',
    argsSchema: emptyArgs,
    handler: handlePlatformOverview,
    sensitive: true,
  },
  getUsersOverview: {
    name: 'getUsersOverview',
    scope: 'admin',
    description: 'Authorized admin: user counts by role, blocked count and recent users.',
    argsSchema: usersOverviewArgs,
    handler: handleUsersOverview,
    sensitive: true,
  },
  getProductsOverview: {
    name: 'getProductsOverview',
    scope: 'admin',
    description: 'Authorized admin: product counts by status, top categories and recent products.',
    argsSchema: productsOverviewArgs,
    handler: handleProductsOverview,
    sensitive: true,
  },
  getOrdersOverview: {
    name: 'getOrdersOverview',
    scope: 'admin',
    description: 'Authorized admin: order counts by status/payment, verified revenue and recent orders.',
    argsSchema: emptyArgs,
    handler: handleOrdersOverview,
    sensitive: true,
  },
  getSellerOverview: {
    name: 'getSellerOverview',
    scope: 'admin',
    description: 'Authorized admin: top sellers by verified paid sales.',
    argsSchema: limitOnlyArgs,
    handler: handleSellerOverview,
    sensitive: true,
  },
});

export function listToolsForRole(role) {
  return Object.values(TOOL_REGISTRY)
    .filter((tool) => canAccessScope(role, tool.scope))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      scope: tool.scope,
      arguments: Object.keys(tool.argsSchema.shape || {}),
    }));
}

export function isToolAllowedForRole(toolName, role) {
  const tool = TOOL_REGISTRY[toolName];
  return Boolean(tool && canAccessScope(role, tool.scope));
}

/**
 * Validate + authorize + execute one tool for the server-verified identity.
 * Throws an Error with `.code` on authorization/validation failures.
 */
export async function executeTool(toolName, ctx, rawArgs = {}) {
  const tool = TOOL_REGISTRY[toolName];
  if (!tool) {
    const err = new Error(`Unknown tool "${toolName}".`);
    err.code = 'TOOL_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  const role = resolveRole(ctx.auth);
  if (!canAccessScope(role, tool.scope)) {
    const err = new Error('You are not authorized to use this tool.');
    err.code = 'TOOL_FORBIDDEN';
    err.status = 403;
    throw err;
  }

  const parsed = tool.argsSchema.safeParse(rawArgs && typeof rawArgs === 'object' ? rawArgs : {});
  if (!parsed.success) {
    const err = new Error(`Invalid arguments for tool "${toolName}".`);
    err.code = 'TOOL_INVALID_ARGS';
    err.status = 422;
    err.details = parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    throw err;
  }

  const callCtx = {
    auth: ctx.auth,
    role,
    userId: ctx.auth?.userId || null,
    user: ctx.auth || null,
  };
  if (tool.scope !== 'public' && !callCtx.userId) {
    const err = new Error('Authentication is required for this tool.');
    err.code = 'TOOL_UNAUTHENTICATED';
    err.status = 401;
    throw err;
  }

  const result = await tool.handler(callCtx, parsed.data);

  if (tool.scope === 'admin') {
    // Audit privileged AI data access (never logs the user's message content).
    await logActivity({
      actor: { userId: callCtx.userId, role, name: ctx.auth?.name || 'Admin' },
      action: 'ai.tool.admin_access',
      targetType: 'ai_tool',
      targetId: toolName,
      title: 'AI accessed admin data',
      message: `${ctx.auth?.name || 'An admin'} used DigiMart Intelligence tool "${toolName}".`,
      meta: { tool: toolName },
    }).catch(() => {});
  }

  return result;
}

// ---------------------------------------------------------------------------
// Deterministic intent routing (compatible with models lacking native tools)
// ---------------------------------------------------------------------------

const CATEGORY_HINTS = [
  ['UI Kits', ['ui kit', 'ui kits']],
  ['Website Templates', ['website template', 'website templates', 'web template']],
  ['Source Code', ['source code', 'code template', 'script']],
  ['Graphics & Illustrations', ['graphic', 'graphics', 'illustration', 'illustrations', 'icon pack']],
  ['E-books', ['ebook', 'e-book', 'e book']],
  ['Presentation Templates', ['presentation', 'slide deck', 'pitch deck']],
  ['Fonts', ['font', 'fonts', 'typeface']],
  ['Icons', ['icon', 'icons']],
  ['Audio & Music', ['audio', 'music', 'sound']],
  ['Video Assets', ['video', 'footage']],
  ['Marketing Assets', ['marketing']],
];

const PRODUCT_INTENT_WORDS = [
  'find', 'search', 'looking for', 'look for', 'show me', 'browse', 'buy', 'purchase', 'product', 'products',
  'template', 'templates', 'asset', 'assets', 'kit', 'kits', 'under $', 'below $', 'less than', 'cheap', 'free',
  'trending', 'popular', 'newest', 'category', 'best',
];

const FILE_TYPE_HINTS = ['zip', 'rar', '7z', 'pdf', 'psd', 'ai', 'fig', 'sketch', 'xd', 'epub', 'mp3', 'mp4', 'ttf', 'otf', 'docx', 'pptx', 'xlsx'];

function extractRating(message) {
  const m = message.match(/\b([1-5])(?:\.\d)?\s*(?:\+|plus|\s*and\s*up|\s*or\s*higher)?\s*(?:star|stars|rating|★)\b/i);
  return m ? Number(m[1]) : undefined;
}

function extractFileType(message) {
  const m = message.match(new RegExp(`\\b(${FILE_TYPE_HINTS.join('|')})\\b`, 'i'));
  return m ? m[1].toLowerCase() : undefined;
}

function extractPriceCap(message) {
  const m = message.match(/\b(?:under|below|less than|max(?:imum)?|upto|up to|within)\s*\$?\s*(\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) : undefined;
}

function extractMinPrice(message) {
  const m = message.match(/\b(?:over|above|more than|at least|min(?:imum)?)\s*\$?\s*(\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) : undefined;
}

function extractProductQuery(message) {
  const quoted = message.match(/["“'‘]([^"”'’]{2,80})["”'’]/);
  if (quoted) return quoted[1].trim();
  const cleaned = message
    .replace(/\b(please|can you|could you|i want to|i'd like to|i would like to|help me|find me|find|search for|search|look for|looking for|show me|browse|buy|purchase|get me|recommend|suggest)\b/gi, ' ')
    .replace(/\b(under|below|less than|max(?:imum)?|up to|over|above|more than|at least)\s*\$?\s*\d+(?:\.\d+)?/gi, ' ')
    .replace(/\b(products?|assets?|templates?|items?)\b/gi, ' ')
    .replace(/\b(cheap|affordable|free|popular|trending|newest|best)\b/gi, ' ')
    .replace(/[?.!,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 1 ? cleaned.slice(0, 100) : undefined;
}

function firstMatch(message, words) {
  return words.some((w) => message.includes(w));
}

/**
 * Decide which authorized tools are relevant to a user message.
 * Returns [{ name, args }] — execution still re-checks role authorization.
 */
export function routeIntent(rawMessage, role) {
  const message = String(rawMessage || '').toLowerCase();
  if (!message.trim()) return [];
  const plan = [];
  const add = (name, args = {}) => {
    if (plan.length >= 2) return;
    if (plan.some((p) => p.name === name)) return;
    if (!isToolAllowedForRole(name, role)) return;
    plan.push({ name, args });
  };

  const wantsMy = /\b(my|mine|i have|i've|i bought|i purchased|i ordered|i downloaded|i saved|i added)\b/i.test(message);

  if (role === 'buyer') {
    if (/\b(orders?|order status|track|unpaid|pending payment|cancelled order)\b/.test(message) && (wantsMy || /\b(unpaid|pending|cancelled)\b/.test(message))) {
      add('getMyOrders', {});
    } else if (/\b(purchases?|bought|purchased|owned products?|library)\b/.test(message) && wantsMy) {
      add('getMyPurchases', {});
      add('getMyDownloads', {});
    } else if (/\b(downloads?|download history|download count)\b/.test(message) && wantsMy) {
      add('getMyDownloads', {});
    } else if (/\bwishlist|saved products?|favorites?\b/.test(message)) {
      add('getMyWishlist', {});
    } else if (/\b(cart|basket|checkout|pay together|bundle)\b/.test(message)) {
      add('getMyCart', {});
      if (/\b(coupon|promo|discount|pay together|bundle|cancel|unpaid)\b/.test(message)) {
        add('getMyOrders', {});
      }
    }
  }

  if (role === 'seller') {
    if (/\b(earnings?|revenue|payout|balance|income|how much (have i|did i) (earn|make))\b/.test(message)) {
      add('getMyEarnings', {});
      add('getMySales', { limit: 5 });
    } else if (/\b(my )?products?\b|\blistings?\b|\bmy assets?\b/.test(message) && (wantsMy || /\b(my|list|show)\b/.test(message))) {
      add('getMyProducts', {});
    } else if (/\bsales?\b|\bsold\b/.test(message) && (wantsMy || /\bmy\b/.test(message) || /\brecent\b/.test(message))) {
      add('getMySales', {});
    } else if (/\borders?\b/.test(message) && (wantsMy || /\bseller orders?\b/.test(message))) {
      add('getMySellerOrders', {});
    }
  }

  if (role === 'admin') {
    if (/\b(users? overview|user stats|how many users|user counts?|registered users?)\b/.test(message)) {
      add('getUsersOverview', {});
    } else if (/\b(products? overview|product stats|pending approvals?|how many products|pending products?)\b/.test(message)) {
      add('getProductsOverview', {});
    } else if (/\b(orders? overview|order stats|revenue|how many orders|total sales|payments? overview)\b/.test(message)) {
      add('getOrdersOverview', {});
    } else if (/\b(sellers? overview|top sellers?|seller stats|best sellers?)\b/.test(message)) {
      add('getSellerOverview', {});
    } else if (/\b(platform overview|platform stats|marketplace stats|platform health|overview|dashboard summary|statistics|stats)\b/.test(message)) {
      add('getPlatformOverview', {});
    }
  }

  // Public product discovery.
  const hasCategory = CATEGORY_HINTS.some(([, hints]) => hints.some((h) => message.includes(h)));
  const maxPrice = extractPriceCap(message);
  const minPrice = extractMinPrice(message);
  const rating = extractRating(message);
  const fileType = extractFileType(message);
  const wantsFree = /\bfree\b/.test(message);
  const wantsPaid = /\bpaid\b/.test(message) && !wantsFree;
  const productish =
    firstMatch(message, PRODUCT_INTENT_WORDS) ||
    hasCategory ||
    maxPrice !== undefined ||
    minPrice !== undefined ||
    rating !== undefined ||
    Boolean(fileType) ||
    wantsPaid;
  // Admin-only analytics phrasing from a non-admin must not fall through to a public
  // product search (it would look like the assistant acted on a privileged request).
  const adminOnlyIntent =
    /\b(platform overview|platform stats|platform statistics|marketplace stats|marketplace overview|all users|list users|user counts?|how many users|registered users|orders overview|order stats|revenue overview|products overview|product stats|pending approvals?|top sellers?|seller stats)\b/.test(
      message,
    );
  // Avoid treating "my orders/products" or admin-only questions as catalog search.
  const privateLookup = plan.length > 0 || (role !== 'admin' && adminOnlyIntent);
  if (!privateLookup && productish) {
    const category = CATEGORY_HINTS.find(([, hints]) => hints.some((h) => message.includes(h)))?.[0];
    const sort = /\btrending|popular|best\b/.test(message)
      ? 'popular'
      : /\bnewest|latest|recent\b/.test(message)
        ? 'newest'
        : /\bcheapest|lowest price\b/.test(message)
          ? 'price_asc'
          : /\bhighest price|most expensive\b/.test(message)
            ? 'price_desc'
            : undefined;
    add('searchProducts', {
      query: extractProductQuery(rawMessage),
      category,
      fileType,
      rating,
      maxPrice: wantsFree ? 0 : maxPrice,
      minPrice: wantsPaid && minPrice === undefined ? 0.01 : minPrice,
      sort,
      limit: 6,
    });
  }

  // FAQ / documentation for how-to and policy questions (when no private tool matched).
  const faqish = /\b(how (do|can|to)|where (is|are|do|can)|what is|what are|policy|policies|refund|terms|privacy|faq|guide|help|troubleshoot|not working|can'?t|cannot)\b/.test(
    message,
  );
  if (!privateLookup && faqish) {
    add('searchMarketplaceFAQ', { query: rawMessage.slice(0, 200) });
  }

  return plan;
}

/**
 * Run the planned tools for the verified identity.
 * Failures are captured per tool and reported as `{ error }` so the model can respond
 * honestly instead of fabricating data.
 */
export async function runPlannedTools(plan, ctx) {
  const results = [];
  const used = [];
  for (const step of plan.slice(0, 2)) {
    try {
      const data = await executeTool(step.name, ctx, step.args);
      results.push({ tool: step.name, ok: true, data });
      used.push(step.name);
    } catch (err) {
      results.push({
        tool: step.name,
        ok: false,
        error: err.code || 'TOOL_ERROR',
        message: 'This information is temporarily unavailable or not permitted for your account.',
      });
    }
  }
  return { results, used };
}

export const TOOL_SCOPES = Object.freeze({ PUBLIC: 'public', BUYER: 'buyer', SELLER: 'seller', ADMIN: 'admin' });
export { ROLE_LABEL };
