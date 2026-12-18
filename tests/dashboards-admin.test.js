import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let createProductRequest;
let addSession;
let cookieFor;
let settleOrderAsPaid;

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  createProductRequest = helpers.createProductRequest;
  addSession = helpers.addSession;
  cookieFor = helpers.cookieFor;
  boot = await helpers.bootstrap();
  const ordersService = await import('../src/modules/orders/orders.service.js');
  settleOrderAsPaid = ordersService.settleOrderAsPaid;
});

after(async () => {
  await boot.dbMod.closeDb();
});

async function approvedProduct(app, admin, sellerCookie, fields) {
  const res = await createProductRequest(app, sellerCookie, { fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const approve = await request(app).patch(`/api/v1/admin/products/${res.body.data.id}/approve`).set('Cookie', admin.cookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  return approve.body.data;
}

async function paidOrder(app, buyerCookie, productId, txn) {
  const res = await request(app).post('/api/v1/orders').set('Cookie', buyerCookie).send({ items: [{ productId }] });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const settled = await settleOrderAsPaid(res.body.data.orderId, {
    gateway: 'bkash',
    transactionId: txn,
    amount: res.body.data.totalAmount,
  });
  assert.equal(settled.alreadyPaid, false);
  return res.body.data;
}

test('dashboards: aggregated buyer, seller and admin analytics derive from real data', async () => {
  const { app } = boot;
  const admin = await makeActor(boot, { name: 'Dash Admin', role: 'admin', email: 'dash.admin@test.local' });
  const admin2 = await makeActor(boot, { name: 'Second Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Nova Seller', role: 'seller', email: 'nova.seller@test.local', storeName: 'Nova Studio' });
  const seller2 = await makeActor(boot, { name: 'Orbit Seller', role: 'seller', email: 'orbit.seller@test.local' });
  const buyer = await makeActor(boot, { name: 'Bella Buyer', role: 'buyer', email: 'bella.buyer@test.local' });
  const buyer2 = await makeActor(boot, { name: 'Cody Buyer', role: 'buyer', email: 'cody.buyer@test.local' });

  const productA = await approvedProduct(app, admin, seller.cookie, {
    name: 'Dash Alpha UI Kit',
    category: 'UI Kits',
    regularPrice: '100',
    discountPrice: '80',
    fileType: 'sketch',
  });
  const productB = await approvedProduct(app, admin, seller2.cookie, {
    name: 'Dash Beta E-book',
    category: 'E-books',
    regularPrice: '50',
    fileType: 'pdf',
  });
  const pendingProduct = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Dash Pending Item', category: 'Other', regularPrice: '25', fileType: 'zip' },
  });
  assert.equal(pendingProduct.status, 201);

  // Buyer purchases productA (80), buyer2 purchases productB (50)
  const orderA = await paidOrder(app, buyer.cookie, productA.id, 'TXN-DASH-A');
  await paidOrder(app, buyer2.cookie, productB.id, 'TXN-DASH-B');

  // One unpaid pending order for buyer2
  const pendingOrder = await request(app).post('/api/v1/orders').set('Cookie', buyer2.cookie).send({ items: [{ productId: productA.id }] });
  assert.equal(pendingOrder.status, 201);

  // Reviews
  const reviewA = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', buyer.cookie)
    .send({ rating: 4, comment: 'Really solid UI kit with clean components.' });
  assert.equal(reviewA.status, 201);
  const reviewB = await request(app)
    .post(`/api/v1/products/${productB.id}/reviews`)
    .set('Cookie', buyer2.cookie)
    .send({ rating: 5, comment: 'Fantastic read with practical examples.' });
  assert.equal(reviewB.status, 201);

  // Buyer downloads one file (for recentlyAccessedDownloads)
  const dl = await request(app).post(`/api/v1/orders/${orderA.orderId}/items/${productA.id}/download`).set('Cookie', buyer.cookie);
  assert.equal(dl.status, 200);

  // ---------------- Buyer dashboard ----------------
  const buyerOverview = await request(app).get('/api/v1/dashboard/buyer/overview').set('Cookie', buyer.cookie);
  assert.equal(buyerOverview.status, 200, JSON.stringify(buyerOverview.body));
  const bo = buyerOverview.body.data;
  assert.equal(bo.totalPurchases, 1);
  assert.equal(bo.totalAmountSpent, 80);
  assert.equal(bo.downloadableProducts, 1);
  assert.equal(bo.totalReviews, 1);
  assert.equal(bo.recentPurchases.length, 1);
  assert.equal(bo.recentPurchases[0].orderId, orderA.orderId);
  assert.equal(bo.recentPurchases[0].totalAmount, 80);
  assert.equal(bo.recentPurchases[0].paymentStatus, 'paid');
  assert.equal(bo.recentPurchases[0].paymentGateway, 'bkash');
  assert.equal(bo.recentlyAccessedDownloads.length, 1);
  assert.equal(bo.recentlyAccessedDownloads[0].name, 'Dash Alpha UI Kit');
  assert.equal(bo.recentlyAccessedDownloads[0].downloadCount, 1);

  const buyerPurchases = await request(app).get('/api/v1/dashboard/buyer/purchases').set('Cookie', buyer.cookie);
  assert.equal(buyerPurchases.status, 200);
  assert.equal(buyerPurchases.body.meta.total, 1);
  const buyerDownloads = await request(app).get('/api/v1/dashboard/buyer/downloads').set('Cookie', buyer.cookie);
  assert.equal(buyerDownloads.status, 200);
  assert.equal(buyerDownloads.body.data.items.length, 1);
  assert.equal(buyerDownloads.body.data.items[0].downloadCount, 1);

  // Sellers/admin cannot use buyer dashboard; buyers cannot use seller/admin dashboards
  assert.equal((await request(app).get('/api/v1/dashboard/buyer/overview').set('Cookie', seller.cookie)).status, 403);
  assert.equal((await request(app).get('/api/v1/dashboard/seller/overview').set('Cookie', buyer.cookie)).status, 403);
  assert.equal((await request(app).get('/api/v1/admin/overview').set('Cookie', seller.cookie)).status, 403);
  assert.equal((await request(app).get('/api/v1/dashboard/buyer/overview')).status, 401);

  // ---------------- Seller dashboard ----------------
  const sellerOverview = await request(app).get('/api/v1/dashboard/seller/overview').set('Cookie', seller.cookie);
  assert.equal(sellerOverview.status, 200, JSON.stringify(sellerOverview.body));
  const so = sellerOverview.body.data;
  assert.deepEqual(so.products, { total: 2, pending: 1, approved: 1, rejected: 0, archived: 0 });
  assert.equal(so.sales.totalSalesUnits, 1);
  assert.equal(so.sales.totalOrders, 1);
  assert.equal(so.sales.grossSales, 80);
  assert.equal(so.sales.platformCommission, 8);
  assert.equal(so.sales.estimatedNetEarnings, 72);
  assert.equal(so.averageProductRating, 4);
  assert.equal(so.monthlySales.length, 12);
  assert.equal(so.monthlyEarnings.length, 12);
  const currentMonth = so.monthlySales[so.monthlySales.length - 1];
  assert.equal(currentMonth.salesUnits, 1);
  assert.equal(currentMonth.gross, 80);
  assert.equal(so.monthlyEarnings[11].net, 72);
  assert.equal(so.monthlyEarnings[11].commission, 8);
  assert.equal(so.bestSellingProducts.length, 1);
  assert.equal(so.bestSellingProducts[0].productId, productA.id);
  assert.equal(so.bestSellingProducts[0].unitsSold, 1);
  assert.equal(so.bestSellingProducts[0].grossSales, 80);
  assert.equal(so.bestSellingProducts[0].netEarnings, 72);
  assert.equal(so.bestSellingProducts[0].rating, 4);
  assert.equal(so.bestSellingProducts[0].status, 'approved');

  // Seller2 only sees their own data
  const seller2Overview = await request(app).get('/api/v1/dashboard/seller/overview').set('Cookie', seller2.cookie);
  assert.equal(seller2Overview.body.data.sales.grossSales, 50);
  assert.equal(seller2Overview.body.data.sales.platformCommission, 5);
  assert.equal(seller2Overview.body.data.sales.estimatedNetEarnings, 45);

  const sellerSales = await request(app).get('/api/v1/dashboard/seller/sales').set('Cookie', seller.cookie);
  assert.equal(sellerSales.status, 200, JSON.stringify(sellerSales.body));
  assert.equal(sellerSales.body.meta.total, 1);
  assert.equal(sellerSales.body.data.length, 1);
  const sale = sellerSales.body.data[0];
  assert.equal(sale.orderId, orderA.orderId);
  assert.equal(sale.productId, productA.id);
  assert.equal(sale.name, 'Dash Alpha UI Kit');
  assert.equal(sale.quantity, 1);
  assert.equal(sale.grossSale, 80);
  assert.equal(sale.commission, 8);
  assert.equal(sale.netEarnings, 72);
  assert.equal(sale.buyerName, 'Bella Buyer');
  // Pending (unpaid) orders never appear in sales
  assert.ok(sellerSales.body.data.every((r) => r.orderId !== pendingOrder.body.data.orderId));
  // Search filter
  const salesSearch = await request(app).get('/api/v1/dashboard/seller/sales?search=nothingmatches').set('Cookie', seller.cookie);
  assert.equal(salesSearch.body.meta.total, 0);

  const sellerEarnings = await request(app).get('/api/v1/dashboard/seller/earnings').set('Cookie', seller.cookie);
  assert.equal(sellerEarnings.status, 200, JSON.stringify(sellerEarnings.body));
  assert.equal(sellerEarnings.body.data.summary.grossSales, 80);
  assert.equal(sellerEarnings.body.data.summary.platformCommission, 8);
  assert.equal(sellerEarnings.body.data.summary.estimatedNetEarnings, 72);
  assert.equal(sellerEarnings.body.data.summary.paidOrders, 1);
  assert.equal(sellerEarnings.body.data.monthly.length, 12);
  assert.equal(sellerEarnings.body.data.history.length, 1);
  assert.equal(sellerEarnings.body.data.history[0].netEarnings, 72);

  const sellerReviews = await request(app).get(`/api/v1/dashboard/seller/reviews?productId=${productA.id}`).set('Cookie', seller.cookie);
  assert.equal(sellerReviews.body.meta.total, 1);
  assert.equal(sellerReviews.body.data[0].rating, 4);

  // ---------------- Admin overview ----------------
  const adminOverview = await request(app).get('/api/v1/admin/overview').set('Cookie', admin.cookie);
  assert.equal(adminOverview.status, 200, JSON.stringify(adminOverview.body));
  const ao = adminOverview.body.data;
  assert.deepEqual(ao.users, { total: 6, buyers: 2, sellers: 2, admins: 2, blocked: 0 });
  assert.deepEqual(ao.products, { total: 3, pending: 1, approved: 2, rejected: 0, archived: 0 });
  assert.deepEqual(ao.pendingApprovals, { products: 1, sellerApplications: 0, total: 1 });
  assert.deepEqual(ao.orders, { total: 3, pending: 1, paid: 2, failed: 0, cancelled: 0, refunded: 0 });
  assert.equal(ao.revenue.verifiedGrossRevenue, 130);
  assert.equal(ao.revenue.platformCommission, 13);
  assert.equal(ao.revenue.sellerNetPayable, 117);
  assert.equal(ao.revenue.paidOrders, 2);
  assert.equal(ao.revenue.totalSalesUnits, 2);
  assert.equal(ao.monthlySales.length, 12);
  assert.equal(ao.monthlySales[11].orders, 2);
  assert.equal(ao.monthlySales[11].salesUnits, 2);
  assert.equal(ao.monthlyRevenue.length, 12);
  assert.equal(ao.monthlyRevenue[11].revenue, 130);
  assert.equal(ao.monthlyRevenue[11].commission, 13);
  assert.equal(ao.monthlyRevenue[11].sellerNet, 117);
  assert.equal(ao.userRegistrations.length, 12);
  assert.equal(ao.userRegistrations[11].users, 6);
  assert.equal(ao.userRegistrations[11].buyers, 2);
  assert.equal(ao.userRegistrations[11].sellers, 2);
  const catMap = new Map(ao.categoryDistribution.map((c) => [c.category, c]));
  assert.equal(catMap.get('UI Kits').products, 1);
  assert.equal(catMap.get('UI Kits').approved, 1);
  assert.equal(catMap.get('E-books').approved, 1);
  assert.equal(catMap.get('Other').products, 1);
  assert.equal(catMap.get('Other').approved, 0);
  assert.equal(ao.recentOrders.length, 3);
  const recentA = ao.recentOrders.find((o) => o.orderId === orderA.orderId);
  assert.equal(recentA.paymentStatus, 'paid');
  assert.equal(recentA.buyerEmail, 'bella.buyer@test.local');

  // ---------------- Admin user management ----------------
  const usersList = await request(app).get('/api/v1/admin/users?role=buyer&search=bella').set('Cookie', admin.cookie);
  assert.equal(usersList.status, 200);
  assert.equal(usersList.body.meta.total, 1);
  assert.equal(usersList.body.data[0].id, buyer.user.id);

  const userDetail = await request(app).get(`/api/v1/admin/users/${buyer.user.id}`).set('Cookie', admin.cookie);
  assert.equal(userDetail.status, 200);
  assert.equal(userDetail.body.data.stats.totalOrders, 1);
  assert.equal(userDetail.body.data.stats.paidOrders, 1);
  assert.equal(userDetail.body.data.stats.totalSpent, 80);
  assert.equal(userDetail.body.data.stats.reviewsWritten, 1);
  assert.equal(userDetail.body.data.stats.products.total, 0);
  assert.equal(userDetail.body.data.stats.application, null);

  const sellerDetail = await request(app).get(`/api/v1/admin/users/${seller.user.id}`).set('Cookie', admin.cookie);
  assert.equal(sellerDetail.body.data.stats.products.total, 2);
  assert.equal(sellerDetail.body.data.stats.products.pending, 1);
  assert.equal(sellerDetail.body.data.stats.products.approved, 1);
  assert.equal(sellerDetail.body.data.user.storeName, 'Nova Studio');

  assert.equal((await request(app).get('/api/v1/admin/users/does-not-exist').set('Cookie', admin.cookie)).status, 404);

  // Role changes
  const noAuthRole = await request(app).patch(`/api/v1/admin/users/${buyer2.user.id}/role`).set('Cookie', seller.cookie).send({ role: 'admin' });
  assert.equal(noAuthRole.status, 403);
  const invalidRole = await request(app).patch(`/api/v1/admin/users/${buyer2.user.id}/role`).set('Cookie', admin.cookie).send({ role: 'superadmin' });
  assert.equal(invalidRole.status, 422);
  const promote = await request(app).patch(`/api/v1/admin/users/${buyer2.user.id}/role`).set('Cookie', admin.cookie).send({ role: 'seller' });
  assert.equal(promote.status, 200);
  assert.equal(promote.body.data.role, 'seller');
  // Effective immediately on existing session
  const buyer2Me = await request(app).get('/api/v1/auth/me').set('Cookie', buyer2.cookie);
  assert.equal(buyer2Me.body.data.user.role, 'seller');
  const demoteBack = await request(app).patch(`/api/v1/admin/users/${buyer2.user.id}/role`).set('Cookie', admin.cookie).send({ role: 'buyer' });
  assert.equal(demoteBack.status, 200);
  assert.equal(demoteBack.body.data.role, 'buyer');
  const ownRole = await request(app).patch(`/api/v1/admin/users/${admin.user.id}/role`).set('Cookie', admin.cookie).send({ role: 'seller' });
  assert.equal(ownRole.status, 400);
  assert.equal(ownRole.body.code, 'CANNOT_CHANGE_OWN_ROLE');

  // Block / unblock
  const blockSelf = await request(app).patch(`/api/v1/admin/users/${admin.user.id}/block`).set('Cookie', admin.cookie).send({ blocked: true });
  assert.equal(blockSelf.status, 400);
  assert.equal(blockSelf.body.code, 'CANNOT_BLOCK_SELF');
  const blockBuyer = await request(app).patch(`/api/v1/admin/users/${buyer.user.id}/block`).set('Cookie', admin.cookie).send({ blocked: true });
  assert.equal(blockBuyer.status, 200);
  assert.equal(blockBuyer.body.data.blocked, true);
  // Existing sessions are revoked immediately
  const afterBlockOldCookie = await request(app).get('/api/v1/auth/me').set('Cookie', buyer.cookie);
  assert.equal(afterBlockOldCookie.status, 401);
  // Even with a freshly created session, a blocked user is rejected with 403 ACCOUNT_BLOCKED
  const freshBlockedToken = await addSession(boot.db, buyer.user);
  const freshBlocked = await request(app)
    .get('/api/v1/auth/me')
    .set('Cookie', cookieFor(freshBlockedToken, boot.signSessionToken));
  assert.equal(freshBlocked.status, 403);
  assert.equal(freshBlocked.body.code, 'ACCOUNT_BLOCKED');
  // Blocking again is idempotent
  const blockAgain = await request(app).patch(`/api/v1/admin/users/${buyer.user.id}/block`).set('Cookie', admin.cookie).send({ blocked: true });
  assert.equal(blockAgain.status, 200);
  // Unblock restores access
  const unblock = await request(app).patch(`/api/v1/admin/users/${buyer.user.id}/block`).set('Cookie', admin.cookie).send({ blocked: false });
  assert.equal(unblock.status, 200);
  assert.equal(unblock.body.data.blocked, false);
  const restored = await request(app).get('/api/v1/auth/me').set('Cookie', cookieFor(freshBlockedToken, boot.signSessionToken));
  assert.equal(restored.status, 200);

  // Block second admin, leaving a single active admin
  const blockAdmin2 = await request(app).patch(`/api/v1/admin/users/${admin2.user.id}/block`).set('Cookie', admin.cookie).send({ blocked: true });
  assert.equal(blockAdmin2.status, 200);
  const admin2Me = await request(app).get('/api/v1/auth/me').set('Cookie', admin2.cookie);
  assert.equal(admin2Me.status, 401); // session revoked
  // Last active admin cannot be blocked or demoted through any path
  const blockLast = await request(app).patch(`/api/v1/admin/users/${admin.user.id}/block`).set('Cookie', admin.cookie).send({ blocked: true });
  assert.equal(blockLast.status, 400);
  const demoteLast = await request(app).patch(`/api/v1/admin/users/${admin.user.id}/role`).set('Cookie', admin.cookie).send({ role: 'buyer' });
  assert.equal(demoteLast.status, 400);

  // ---------------- Activity log ----------------
  const activity = await request(app).get('/api/v1/admin/activity?limit=50').set('Cookie', admin.cookie);
  assert.equal(activity.status, 200);
  const actions = new Set(activity.body.data.map((a) => a.action));
  for (const expected of ['order.created', 'order.paid', 'download.accessed', 'review.created', 'user.role_changed', 'user.blocked', 'user.unblocked']) {
    assert.ok(actions.has(expected), `missing activity action ${expected}`);
  }
  const first = activity.body.data[0];
  assert.ok(first.actorRole === 'admin' || first.actorRole === 'seller' || first.actorRole === 'buyer' || first.actorRole === 'system');
  const filteredActivity = await request(app).get('/api/v1/admin/activity?action=user.blocked').set('Cookie', admin.cookie);
  assert.ok(filteredActivity.body.meta.total >= 2);
  assert.ok(filteredActivity.body.data.every((a) => a.action === 'user.blocked'));
  // Activity entries are never returned through the user's notification feed
  const adminNotes = await request(app).get('/api/v1/notifications').set('Cookie', admin.cookie);
  assert.equal(adminNotes.status, 200);
  assert.ok(adminNotes.body.data.every((n) => n.type !== 'activity'));
});
