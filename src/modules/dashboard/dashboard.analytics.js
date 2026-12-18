import { col } from '../../config/db.js';
import { COLLECTIONS, ORDER_STATUS, PAYMENT_STATUS, PRODUCT_STATUS } from '../../config/constants.js';
import { commissionOf, round2 } from '../../utils/money.js';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Last N month buckets (UTC) ending with the current month: [{ key: '2026-01', label: 'Jan 2026' }] */
export function monthKeys(count = 12) {
  const now = new Date();
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({ key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`, label: `${MONTH_LABELS[d.getUTCMonth()]} ${d.getUTCFullYear()}` });
  }
  return out;
}

function withSplit(gross) {
  const g = round2(gross);
  const commission = commissionOf(g);
  return { gross: g, commission, net: round2(g - commission) };
}

// ---------------------------------------------------------------------------
// Buyer
// ---------------------------------------------------------------------------

export async function buyerOverview(buyerId) {
  const orders = col(COLLECTIONS.ORDER);
  const [agg] = await orders
    .aggregate([
      { $match: { buyerId, status: ORDER_STATUS.PAID, 'payment.status': PAYMENT_STATUS.PAID } },
      {
        $facet: {
          totals: [
            { $group: { _id: null, totalPurchases: { $sum: 1 }, totalSpent: { $sum: '$totalAmount' } } },
          ],
          distinctProducts: [{ $unwind: '$items' }, { $group: { _id: '$items.productId' } }, { $count: 'count' }],
          recentPurchases: [
            { $sort: { 'payment.paidAt': -1, createdAt: -1 } },
            { $limit: 5 },
            {
              $project: {
                _id: 0,
                orderId: 1,
                totalAmount: 1,
                currency: 1,
                status: 1,
                paymentStatus: '$payment.status',
                paymentGateway: '$payment.gateway',
                paidAt: '$payment.paidAt',
                createdAt: 1,
                items: {
                  $map: {
                    input: '$items',
                    as: 'i',
                    in: {
                      productId: '$$i.productId',
                      name: '$$i.name',
                      thumbnail: '$$i.thumbnail',
                      unitPrice: '$$i.unitPrice',
                    },
                  },
                },
              },
            },
          ],
          recentlyAccessedDownloads: [
            { $match: { downloads: { $exists: true, $ne: [] } } },
            { $unwind: '$downloads' },
            { $sort: { 'downloads.lastDownloadedAt': -1 } },
            { $limit: 5 },
            {
              $project: {
                _id: 0,
                orderId: 1,
                productId: '$downloads.productId',
                downloadCount: '$downloads.count',
                lastDownloadedAt: '$downloads.lastDownloadedAt',
                item: {
                  $arrayElemAt: [
                    {
                      $filter: {
                        input: '$items',
                        as: 'i',
                        cond: { $eq: ['$$i.productId', '$downloads.productId'] },
                      },
                    },
                    0,
                  ],
                },
              },
            },
          ],
        },
      },
    ])
    .toArray();

  const totals = agg?.totals?.[0] || { totalPurchases: 0, totalSpent: 0 };
  const totalReviews = await col(COLLECTIONS.REVIEW).countDocuments({ buyerId });

  return {
    totalPurchases: totals.totalPurchases,
    totalAmountSpent: round2(totals.totalSpent),
    downloadableProducts: agg?.distinctProducts?.[0]?.count || 0,
    totalReviews,
    recentPurchases: (agg?.recentPurchases || []).map((o) => ({
      orderId: o.orderId,
      totalAmount: o.totalAmount,
      currency: o.currency,
      status: o.status,
      paymentStatus: o.paymentStatus,
      paymentGateway: o.paymentGateway || null,
      paidAt: o.paidAt || null,
      createdAt: o.createdAt,
      items: o.items || [],
    })),
    recentlyAccessedDownloads: (agg?.recentlyAccessedDownloads || [])
      .filter((d) => d.item)
      .map((d) => ({
        orderId: d.orderId,
        productId: d.productId,
        name: d.item.name,
        thumbnail: d.item.thumbnail || null,
        slug: d.item.slug || null,
        downloadCount: d.downloadCount,
        lastDownloadedAt: d.lastDownloadedAt,
      })),
  };
}

// ---------------------------------------------------------------------------
// Seller
// ---------------------------------------------------------------------------

const SELLER_PAID_MATCH = {
  status: ORDER_STATUS.PAID,
  'payment.status': PAYMENT_STATUS.PAID,
  'items.sellerId': null,
};

export async function sellerOverview(sellerId) {
  const productCol = col(COLLECTIONS.PRODUCT);
  const [statusRows, ratingRows, salesAgg] = await Promise.all([
    productCol.aggregate([{ $match: { sellerId } }, { $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    productCol
      .aggregate([
        { $match: { sellerId, reviewCount: { $gt: 0 } } },
        { $group: { _id: null, avg: { $avg: '$rating' } } },
      ])
      .toArray(),
    col(COLLECTIONS.ORDER)
      .aggregate([
        { $match: { status: ORDER_STATUS.PAID, 'payment.status': PAYMENT_STATUS.PAID, 'items.sellerId': sellerId } },
        { $unwind: '$items' },
        { $match: { 'items.sellerId': sellerId } },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  units: { $sum: '$items.quantity' },
                  gross: { $sum: '$items.lineTotal' },
                  orders: { $addToSet: '$orderId' },
                },
              },
              { $project: { units: 1, gross: 1, orderCount: { $size: '$orders' } } },
            ],
            monthly: [
              {
                $group: {
                  _id: {
                    $dateToString: {
                      format: '%Y-%m',
                      date: { $ifNull: ['$payment.paidAt', '$createdAt'] },
                    },
                  },
                  units: { $sum: '$items.quantity' },
                  gross: { $sum: '$items.lineTotal' },
                },
              },
              { $sort: { _id: 1 } },
            ],
            bestSelling: [
              {
                $group: {
                  _id: '$items.productId',
                  name: { $first: '$items.name' },
                  thumbnail: { $first: '$items.thumbnail' },
                  units: { $sum: '$items.quantity' },
                  gross: { $sum: '$items.lineTotal' },
                },
              },
              { $sort: { units: -1, gross: -1 } },
              { $limit: 5 },
            ],
          },
        },
      ])
      .toArray(),
  ]);

  const productCounts = { total: 0, pending: 0, approved: 0, rejected: 0, archived: 0 };
  for (const row of statusRows) {
    if (row._id in productCounts) productCounts[row._id] = row.count;
    productCounts.total += row.count;
  }

  const salesFacet = salesAgg?.[0] || {};
  const totals = salesFacet.totals?.[0] || { units: 0, gross: 0, orderCount: 0 };
  const totalSplit = withSplit(totals.gross);
  const months = monthKeys(12);
  const monthRow = new Map((salesFacet.monthly || []).map((m) => [m._id, m]));
  const monthlySales = months.map(({ key, label }) => {
    const row = monthRow.get(key);
    return { month: key, label, salesUnits: row?.units || 0, gross: round2(row?.gross || 0) };
  });
  const monthlyEarnings = months.map(({ key, label }) => {
    const row = monthRow.get(key);
    const split = withSplit(row?.gross || 0);
    return { month: key, label, gross: split.gross, commission: split.commission, net: split.net };
  });

  const bestRaw = salesFacet.bestSelling || [];
  let bestSellingProducts = bestRaw.map((b) => {
    const split = withSplit(b.gross);
    return {
      productId: b._id,
      name: b.name,
      thumbnail: b.thumbnail || null,
      unitsSold: b.units,
      grossSales: split.gross,
      commission: split.commission,
      netEarnings: split.net,
      rating: null,
      status: null,
    };
  });
  if (bestSellingProducts.length > 0) {
    const ids = bestSellingProducts.map((b) => b.productId).filter((id) => /^[a-f\d]{24}$/i.test(id));
    const { ObjectId } = await import('mongodb');
    const products = await productCol
      .find({ _id: { $in: ids.map((id) => new ObjectId(id)) } }, { projection: { _id: 1, rating: 1, status: 1 } })
      .toArray();
    const map = new Map(products.map((p) => [String(p._id), p]));
    bestSellingProducts = bestSellingProducts.map((b) => {
      const p = map.get(b.productId);
      return { ...b, rating: p?.rating ?? 0, status: p?.status ?? 'deleted' };
    });
  }

  return {
    products: productCounts,
    sales: {
      totalSalesUnits: totals.units || 0,
      totalOrders: totals.orderCount || 0,
      grossSales: totalSplit.gross,
      platformCommission: totalSplit.commission,
      estimatedNetEarnings: totalSplit.net,
    },
    averageProductRating: ratingRows[0]?.avg ? Math.round(ratingRows[0].avg * 10) / 10 : 0,
    monthlySales,
    monthlyEarnings,
    bestSellingProducts,
  };
}

/** Paginated seller sales rows (paid orders only). Returns rows with raw gross; caller adds split. */
export async function sellerSalesRows(sellerId, { skip, limit, search }) {
  const match = {
    status: ORDER_STATUS.PAID,
    'payment.status': PAYMENT_STATUS.PAID,
    'items.sellerId': sellerId,
  };
  const pipeline = [
    { $match: match },
    { $unwind: '$items' },
    { $match: { 'items.sellerId': sellerId } },
  ];
  if (search) {
    const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped, 'i');
    pipeline.push({ $match: { $or: [{ orderId: rx }, { 'items.name': rx }] } });
  }
  pipeline.push(
    { $sort: { 'payment.paidAt': -1, createdAt: -1, _id: -1 } },
    {
      $project: {
        _id: 0,
        orderId: 1,
        productId: '$items.productId',
        name: '$items.name',
        thumbnail: '$items.thumbnail',
        fileType: '$items.fileType',
        sellerName: '$items.sellerName',
        quantity: '$items.quantity',
        gross: '$items.lineTotal',
        purchasedAt: { $ifNull: ['$payment.paidAt', '$createdAt'] },
        buyerName: 1,
      },
    },
    {
      $facet: {
        rows: [{ $skip: skip }, { $limit: limit }],
        count: [{ $count: 'total' }],
      },
    },
  );
  const [result] = await col(COLLECTIONS.ORDER).aggregate(pipeline).toArray();
  const rows = (result?.rows || []).map((r) => {
    const split = withSplit(r.gross);
    return { ...r, grossSale: split.gross, commission: split.commission, netEarnings: split.net };
  });
  return { rows, total: result?.count?.[0]?.total || 0 };
}

export async function sellerEarningsSummary(sellerId) {
  const overview = await sellerOverview(sellerId);
  return {
    summary: {
      grossSales: overview.sales.grossSales,
      platformCommission: overview.sales.platformCommission,
      estimatedNetEarnings: overview.sales.estimatedNetEarnings,
      totalSalesUnits: overview.sales.totalSalesUnits,
      paidOrders: overview.sales.totalOrders,
    },
    monthly: overview.monthlyEarnings,
  };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export async function adminOverview() {
  const userCol = col(COLLECTIONS.USER);
  const productCol = col(COLLECTIONS.PRODUCT);
  const orderCol = col(COLLECTIONS.ORDER);
  const appCol = col(COLLECTIONS.SELLER_APPLICATION);

  const [usersAgg, productsAgg, ordersAgg, orderStatusRows, pendingApps, recentOrders] = await Promise.all([
    userCol
      .aggregate([
        {
          $facet: {
            byRole: [{ $group: { _id: { $ifNull: ['$role', 'buyer'] }, count: { $sum: 1 } } }],
            blocked: [{ $match: { blocked: true } }, { $count: 'count' }],
            registrations: [
              {
                $group: {
                  _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
                  users: { $sum: 1 },
                  buyers: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$role', 'buyer'] }, 'buyer'] }, 1, 0] } },
                  sellers: { $sum: { $cond: [{ $eq: ['$role', 'seller'] }, 1, 0] } },
                },
              },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ])
      .toArray(),
    productCol
      .aggregate([
        {
          $facet: {
            byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            byCategory: [
              {
                $group: {
                  _id: '$category',
                  products: { $sum: 1 },
                  approved: { $sum: { $cond: [{ $eq: ['$status', PRODUCT_STATUS.APPROVED] }, 1, 0] } },
                },
              },
              { $sort: { products: -1, _id: 1 } },
            ],
          },
        },
      ])
      .toArray(),
    orderCol
      .aggregate([
        { $match: { status: ORDER_STATUS.PAID, 'payment.status': PAYMENT_STATUS.PAID } },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  paidOrders: { $sum: 1 },
                  revenue: { $sum: '$totalAmount' },
                  units: { $sum: { $sum: '$items.quantity' } },
                },
              },
            ],
            monthly: [
              {
                $group: {
                  _id: {
                    $dateToString: { format: '%Y-%m', date: { $ifNull: ['$payment.paidAt', '$createdAt'] } },
                  },
                  orders: { $sum: 1 },
                  revenue: { $sum: '$totalAmount' },
                  units: { $sum: { $sum: '$items.quantity' } },
                },
              },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ])
      .toArray(),
    orderCol.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    appCol.countDocuments({ status: 'pending' }),
    orderCol
      .find({}, { projection: { _id: 0, orderId: 1, buyerName: 1, buyerEmail: 1, totalAmount: 1, currency: 1, status: 1, 'payment.status': 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray(),
  ]);

  // Users
  const roleCounts = { buyer: 0, seller: 0, admin: 0 };
  for (const row of usersAgg[0]?.byRole || []) {
    if (row._id in roleCounts) roleCounts[row._id] = row.count;
  }
  const totalUsers = Object.values(roleCounts).reduce((a, b) => a + b, 0);
  const regMap = new Map((usersAgg[0]?.registrations || []).filter((r) => r._id).map((r) => [r._id, r]));
  const months = monthKeys(12);
  const userRegistrations = months.map(({ key, label }) => {
    const row = regMap.get(key);
    return { month: key, label, users: row?.users || 0, buyers: row?.buyers || 0, sellers: row?.sellers || 0 };
  });

  // Products
  const productCounts = { total: 0, pending: 0, approved: 0, rejected: 0, archived: 0 };
  for (const row of productsAgg[0]?.byStatus || []) {
    if (row._id in productCounts) productCounts[row._id] = row.count;
    productCounts.total += row.count;
  }
  const categoryDistribution = (productsAgg[0]?.byCategory || []).map((c) => ({
    category: c._id || 'Uncategorized',
    products: c.products,
    approved: c.approved,
  }));

  // Orders
  const orderCounts = { total: 0, pending: 0, paid: 0, failed: 0, cancelled: 0, refunded: 0 };
  for (const row of orderStatusRows) {
    if (row._id in orderCounts) orderCounts[row._id] = row.count;
    orderCounts.total += row.count;
  }
  const orderTotals = ordersAgg[0]?.totals?.[0] || { paidOrders: 0, revenue: 0, units: 0 };
  const verifiedGrossRevenue = round2(orderTotals.revenue);
  const platformCommission = commissionOf(verifiedGrossRevenue);
  const sellerNetPayable = round2(verifiedGrossRevenue - platformCommission);

  const monthlyMap = new Map((ordersAgg[0]?.monthly || []).filter((m) => m._id).map((m) => [m._id, m]));
  const monthly = months.map(({ key, label }) => {
    const row = monthlyMap.get(key);
    const split = withSplit(row?.revenue || 0);
    return {
      month: key,
      label,
      orders: row?.orders || 0,
      salesUnits: row?.units || 0,
      revenue: split.gross,
      commission: split.commission,
      sellerNet: split.net,
    };
  });

  const pendingApprovals = {
    products: productCounts.pending,
    sellerApplications: pendingApps,
    total: productCounts.pending + pendingApps,
  };

  return {
    users: {
      total: totalUsers,
      buyers: roleCounts.buyer,
      sellers: roleCounts.seller,
      admins: roleCounts.admin,
      blocked: usersAgg[0]?.blocked?.[0]?.count || 0,
    },
    products: productCounts,
    pendingApprovals,
    orders: orderCounts,
    revenue: {
      verifiedGrossRevenue,
      platformCommission,
      sellerNetPayable,
      paidOrders: orderTotals.paidOrders || 0,
      totalSalesUnits: orderTotals.units || 0,
    },
    monthlySales: monthly.map((m) => ({ month: m.month, label: m.label, orders: m.orders, salesUnits: m.salesUnits })),
    monthlyRevenue: monthly.map((m) => ({
      month: m.month,
      label: m.label,
      revenue: m.revenue,
      commission: m.commission,
      sellerNet: m.sellerNet,
    })),
    userRegistrations,
    categoryDistribution,
    recentOrders: recentOrders.map((o) => ({
      orderId: o.orderId,
      buyerName: o.buyerName,
      buyerEmail: o.buyerEmail,
      totalAmount: o.totalAmount,
      currency: o.currency,
      status: o.status,
      paymentStatus: o.payment?.status || 'unpaid',
      createdAt: o.createdAt,
    })),
  };
}
