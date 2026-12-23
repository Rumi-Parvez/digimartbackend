import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let createProductRequest;
let settleOrderAsPaid;

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  createProductRequest = helpers.createProductRequest;
  boot = await helpers.bootstrap();
  const ordersService = await import('../src/modules/orders/orders.service.js');
  settleOrderAsPaid = ordersService.settleOrderAsPaid;
});

after(async () => {
  await boot.dbMod.closeDb();
});

async function approvedProduct(app, admin, sellerCookie, fields, content = 'DIGITAL-CONTENT') {
  const res = await createProductRequest(app, sellerCookie, { fields, content, filename: `${fields.fileType || 'zip'}-asset.${fields.fileType || 'zip'}` });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const approve = await request(app).patch(`/api/v1/admin/products/${res.body.data.id}/approve`).set('Cookie', admin.cookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  return approve.body.data;
}

test('orders: checkout from cart, pending payment, cancel, verified settlement and secure download', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Order Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Order Seller', role: 'seller' });
  const seller2 = await makeActor(boot, { name: 'Order Seller Two', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Order Buyer', role: 'buyer', email: 'order.buyer@test.local' });
  const buyer2 = await makeActor(boot, { name: 'Other Buyer', role: 'buyer' });

  const productA = await approvedProduct(app, admin, seller.cookie, {
    name: 'Order Alpha Template',
    category: 'Website Templates',
    regularPrice: '100',
    discountPrice: '80',
    fileType: 'zip',
  }, 'ALPHA-DIGITAL-CONTENT');
  const productB = await approvedProduct(app, admin, seller2.cookie, {
    name: 'Order Beta Source Code',
    category: 'Source Code',
    regularPrice: '50',
    fileType: 'zip',
  }, 'BETA-DIGITAL-CONTENT');
  const productC = await approvedProduct(app, admin, seller2.cookie, {
    name: 'Order Gamma Icon Pack',
    category: 'Icons',
    regularPrice: '50',
    fileType: 'zip',
  }, 'GAMMA-DIGITAL-CONTENT');

  // Cart -> order
  assert.equal((await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: productA.id })).status, 201);
  assert.equal((await request(app).post('/api/v1/cart/items').set('Cookie', buyer.cookie).send({ productId: productB.id })).status, 201);

  const emptyOrder = await request(app).post('/api/v1/orders').set('Cookie', buyer.cookie).send({});
  assert.equal(emptyOrder.status, 422);

  const created = await request(app).post('/api/v1/orders').set('Cookie', buyer.cookie).send({ fromCart: true });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const order = created.body.data;
  assert.match(order.orderId, /^PM-\d{8}-[A-F0-9]{8}$/);
  assert.equal(order.status, 'pending');
  assert.equal(order.payment.status, 'unpaid');
  assert.equal(order.payment.gateway, null);
  assert.equal(order.payment.transactionId, null);
  assert.equal(order.payment.paidAt, null);
  assert.equal(order.items.length, 2);
  const itemA = order.items.find((i) => i.productId === productA.id);
  const itemB = order.items.find((i) => i.productId === productB.id);
  assert.equal(itemA.unitPrice, 80);
  assert.equal(itemA.regularPrice, 100);
  assert.equal(itemA.fileName, 'zip-asset.zip');
  assert.equal(itemB.unitPrice, 50);
  assert.equal(order.subtotal, 150);
  assert.equal(order.discountTotal, 20);
  assert.equal(order.totalAmount, 130);
  assert.equal(order.currency, 'USD');
  // Never leak private storage keys
  assert.ok(!JSON.stringify(created.body).includes('storageKey'));
  assert.ok(!JSON.stringify(created.body).includes('digital/'));

  // Cart cleared for ordered products
  const cartAfter = await request(app).get('/api/v1/cart').set('Cookie', buyer.cookie);
  assert.equal(cartAfter.body.data.summary.itemCount, 0);

  // Access control
  assert.equal((await request(app).get(`/api/v1/orders/${order.orderId}`)).status, 401);
  assert.equal((await request(app).get(`/api/v1/orders/${order.orderId}`).set('Cookie', buyer2.cookie)).status, 404);
  const ownerGet = await request(app).get(`/api/v1/orders/${order.orderId}`).set('Cookie', buyer.cookie);
  assert.equal(ownerGet.status, 200);
  assert.equal(ownerGet.body.data.items.length, 2);
  const adminGet = await request(app).get(`/api/v1/admin/orders/${order.orderId}`).set('Cookie', admin.cookie);
  assert.equal(adminGet.status, 200);
  assert.equal(adminGet.body.data.buyerEmail, 'order.buyer@test.local');

  // Downloads are blocked until payment is verified
  const earlyDownload = await request(app)
    .post(`/api/v1/orders/${order.orderId}/items/${productA.id}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(earlyDownload.status, 403);
  assert.equal(earlyDownload.body.code, 'PAYMENT_REQUIRED');
  const earlyDownloadsList = await request(app).get('/api/v1/orders/me/downloads').set('Cookie', buyer.cookie);
  assert.equal(earlyDownloadsList.status, 200);
  assert.equal(earlyDownloadsList.body.data.items.length, 0);

  // No HTTP route can mark an order as paid (payment gateway is deferred)
  const noPayRoute = await request(app)
    .post(`/api/v1/orders/${order.orderId}/pay`)
    .set('Cookie', buyer.cookie)
    .send({ status: 'paid' });
  assert.equal(noPayRoute.status, 404);
  const noPayAdminRoute = await request(app)
    .patch(`/api/v1/admin/orders/${order.orderId}/payment`)
    .set('Cookie', admin.cookie)
    .send({ status: 'paid' });
  assert.equal(noPayAdminRoute.status, 404);

  // Cancel flow on a separate pending order (a different product, since the buyer's
  // pending multi-item order for productB would be reused for the same selection)
  const secondOrderRes = await request(app).post('/api/v1/orders').set('Cookie', buyer.cookie).send({ items: [{ productId: productC.id }] });
  assert.equal(secondOrderRes.status, 201);
  const secondOrder = secondOrderRes.body.data;
  assert.equal(secondOrder.totalAmount, 50);
  // Foreign buyer cannot cancel
  assert.equal((await request(app).post(`/api/v1/orders/${secondOrder.orderId}/cancel`).set('Cookie', buyer2.cookie)).status, 404);
  const cancelled = await request(app).post(`/api/v1/orders/${secondOrder.orderId}/cancel`).set('Cookie', buyer.cookie);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.data.status, 'cancelled');
  assert.equal(cancelled.body.data.payment.status, 'cancelled');
  const cancelAgain = await request(app).post(`/api/v1/orders/${secondOrder.orderId}/cancel`).set('Cookie', buyer.cookie);
  assert.equal(cancelAgain.status, 409);
  assert.equal(cancelAgain.body.code, 'ORDER_NOT_CANCELLABLE');
  // A cancelled order cannot be settled as paid
  await assert.rejects(() => settleOrderAsPaid(secondOrder.orderId, { gateway: 'test', transactionId: 'X' }), /cancelled/i);

  // No sales before payment
  const beforePaid = await db.collection('product').findOne({ _id: (await db.collection('product').findOne({ name: 'Order Alpha Template' }))._id });
  assert.equal(beforePaid.totalSales, 0);

  // Simulate the future verified payment callback (internal service helper only)
  const settled = await settleOrderAsPaid(order.orderId, {
    gateway: 'bkash',
    transactionId: 'TXN-ALPHA-123',
    amount: 130,
    gatewayMeta: { verifiedBy: 'test' },
  });
  assert.equal(settled.alreadyPaid, false);
  assert.equal(settled.order.status, 'paid');
  assert.equal(settled.order.payment.status, 'paid');
  assert.equal(settled.order.payment.gateway, 'bkash');
  assert.equal(settled.order.payment.transactionId, 'TXN-ALPHA-123');
  assert.ok(settled.order.payment.paidAt instanceof Date);
  assert.ok(settled.order.payment.validatedAt instanceof Date);

  // Sales are counted exactly once (idempotent settlement)
  const again = await settleOrderAsPaid(order.orderId, { gateway: 'bkash', transactionId: 'TXN-ALPHA-123', amount: 130 });
  assert.equal(again.alreadyPaid, true);
  const afterPaidA = await db.collection('product').findOne({ _id: (await db.collection('product').findOne({ name: 'Order Alpha Template' }))._id });
  const afterPaidB = await db.collection('product').findOne({ _id: (await db.collection('product').findOne({ name: 'Order Beta Source Code' }))._id });
  assert.equal(afterPaidA.totalSales, 1);
  assert.equal(afterPaidB.totalSales, 1);

  // Buyer views paid orders and downloads
  const paidOrders = await request(app).get('/api/v1/orders/me?status=paid').set('Cookie', buyer.cookie);
  assert.equal(paidOrders.status, 200);
  assert.equal(paidOrders.body.meta.total, 1);
  assert.equal(paidOrders.body.data[0].payment.status, 'paid');

  const downloadsList = await request(app).get('/api/v1/orders/me/downloads').set('Cookie', buyer.cookie);
  assert.equal(downloadsList.status, 200);
  assert.equal(downloadsList.body.data.items.length, 2);
  assert.equal(downloadsList.body.data.summary.downloadableCount, 2);
  assert.equal(downloadsList.body.data.summary.downloadedCount, 0);

  // Generate a short-lived signed download URL
  const dl = await request(app)
    .post(`/api/v1/orders/${order.orderId}/items/${productA.id}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(dl.status, 200, JSON.stringify(dl.body));
  assert.equal(dl.body.data.expiresIn, 300);
  assert.ok(dl.body.data.expiresAt);
  assert.equal(dl.body.data.fileName, 'zip-asset.zip');
  assert.ok(dl.body.data.url.startsWith('http://localhost:5000/api/v1/downloads/file?token='));
  // Other buyer cannot trigger download
  assert.equal(
    (await request(app).post(`/api/v1/orders/${order.orderId}/items/${productA.id}/download`).set('Cookie', buyer2.cookie)).status,
    404,
  );

  // Fetch the signed file URL through the API (local private storage -> streamed download)
  const parsed = new URL(dl.body.data.url);
  const fileRes = await request(app).get(`${parsed.pathname}${parsed.search}`);
  assert.equal(fileRes.status, 200);
  assert.match(fileRes.headers['content-disposition'], /attachment/i);
  assert.match(fileRes.headers['content-disposition'], /zip-asset\.zip/);
  const downloaded = Buffer.isBuffer(fileRes.body) && fileRes.body.length ? fileRes.body.toString('utf8') : fileRes.text;
  assert.equal(downloaded, 'ALPHA-DIGITAL-CONTENT');

  // Invalid / tampered tokens are rejected
  const badToken = await request(app).get('/api/v1/downloads/file?token=not-a-real-token');
  assert.equal(badToken.status, 403);
  assert.equal(badToken.body.code, 'INVALID_DOWNLOAD_TOKEN');
  const tampered = `${dl.body.data.url.split('token=')[1].slice(0, -2)}xx`;
  const tamperedRes = await request(app).get(`/api/v1/downloads/file?token=${encodeURIComponent(decodeURIComponent(tampered))}`);
  assert.equal(tamperedRes.status, 403);

  // Download is recorded
  const recordedOrder = await db.collection('order').findOne({ orderId: order.orderId });
  assert.equal(recordedOrder.downloads.length, 1);
  assert.equal(recordedOrder.downloads[0].productId, productA.id);
  assert.equal(recordedOrder.downloads[0].count, 1);
  assert.ok(recordedOrder.downloads[0].lastDownloadedAt instanceof Date);
  assert.equal(recordedOrder.downloads[0].history.length, 1);

  // Second download increments the counter
  await request(app).post(`/api/v1/orders/${order.orderId}/items/${productA.id}/download`).set('Cookie', buyer.cookie);
  const downloadsAfter = await request(app).get('/api/v1/orders/me/downloads').set('Cookie', buyer.cookie);
  const dlItemA = downloadsAfter.body.data.items.find((i) => i.productId === productA.id);
  assert.equal(dlItemA.downloadCount, 2);
  assert.equal(downloadsAfter.body.data.summary.downloadedCount, 1);

  // Seller archive rule: deleting a product with paid sales archives instead of deleting
  const sellerDelete = await request(app).delete(`/api/v1/seller/products/${productA.id}`).set('Cookie', seller.cookie);
  assert.equal(sellerDelete.status, 200);
  assert.equal(sellerDelete.body.data.archived, true);
  const archivedDoc = await db.collection('product').findOne({ _id: (await db.collection('product').findOne({ name: 'Order Alpha Template' }))._id });
  assert.equal(archivedDoc.status, 'archived');
  assert.ok(archivedDoc.archivedAt);
  // Already archived -> idempotent response, still not deleted
  const sellerDeleteAgain = await request(app).delete(`/api/v1/seller/products/${productA.id}`).set('Cookie', seller.cookie);
  assert.equal(sellerDeleteAgain.status, 200);
  assert.equal(sellerDeleteAgain.body.data.archived, true);
  // Buyer still has the purchased file (order snapshot)
  const dlAfterArchive = await request(app).post(`/api/v1/orders/${order.orderId}/items/${productA.id}/download`).set('Cookie', buyer.cookie);
  assert.equal(dlAfterArchive.status, 200);

  // Admin orders + payments views
  const adminOrders = await request(app).get(`/api/v1/admin/orders?search=${encodeURIComponent(order.orderId)}`).set('Cookie', admin.cookie);
  assert.equal(adminOrders.status, 200);
  assert.equal(adminOrders.body.meta.total, 1);
  assert.equal(adminOrders.body.data[0].status, 'paid');

  const adminPaid = await request(app).get('/api/v1/admin/orders?status=paid&paymentStatus=paid').set('Cookie', admin.cookie);
  assert.equal(adminPaid.body.meta.total, 1);
  const adminCancelled = await request(app).get('/api/v1/admin/orders?status=cancelled').set('Cookie', admin.cookie);
  assert.equal(adminCancelled.body.meta.total, 1);

  const payments = await request(app).get('/api/v1/admin/payments?transactionId=TXN-ALPHA-123').set('Cookie', admin.cookie);
  assert.equal(payments.status, 200);
  assert.equal(payments.body.meta.total, 1);
  assert.equal(payments.body.data[0].amount, 130);
  assert.equal(payments.body.data[0].gateway, 'bkash');
  assert.equal(payments.body.data[0].status, 'paid');
  assert.equal(payments.body.data[0].orderStatus, 'paid');
  assert.equal(payments.body.data[0].validationDetails.verifiedBy, 'test');
  assert.equal(payments.body.data[0].buyer.email, 'order.buyer@test.local');

  const paymentDetail = await request(app).get(`/api/v1/admin/payments/${order.orderId}`).set('Cookie', admin.cookie);
  assert.equal(paymentDetail.status, 200);
  assert.equal(paymentDetail.body.data.transactionId, 'TXN-ALPHA-123');

  const unpaidPayments = await request(app).get('/api/v1/admin/payments?status=unpaid').set('Cookie', admin.cookie);
  assert.equal(unpaidPayments.body.meta.total, 0); // paid order -> 'paid', cancelled order -> 'cancelled'
  const cancelledPayments = await request(app).get('/api/v1/admin/payments?status=cancelled').set('Cookie', admin.cookie);
  assert.equal(cancelledPayments.body.meta.total, 1);
  assert.equal(cancelledPayments.body.data[0].status, 'cancelled');
  assert.equal(cancelledPayments.body.data[0].orderStatus, 'cancelled');

  // Buyer cannot read admin orders/payments
  assert.equal((await request(app).get('/api/v1/admin/payments').set('Cookie', buyer.cookie)).status, 403);
  assert.equal((await request(app).get('/api/v1/admin/orders').set('Cookie', seller.cookie)).status, 403);

  // Notifications generated for buyer, sellers and admin activity
  const buyerNotes = await db.collection('notification').find({ userId: buyer.user.id }).toArray();
  assert.ok(buyerNotes.some((n) => n.type === 'order.created'));
  assert.ok(buyerNotes.some((n) => n.type === 'order.paid'));
  assert.ok(buyerNotes.some((n) => n.type === 'download.accessed'));
  const sellerNotes = await db.collection('notification').find({ userId: seller.user.id }).toArray();
  assert.ok(sellerNotes.some((n) => n.type === 'order.paid'));
  assert.ok(sellerNotes.some((n) => n.type === 'order.created'));
  assert.ok(!sellerNotes.some((n) => n.type === 'order.cancelled')); // seller2 owns productB
  const seller2Notes = await db.collection('notification').find({ userId: seller2.user.id }).toArray();
  assert.ok(seller2Notes.some((n) => n.type === 'order.cancelled'));
  assert.ok(seller2Notes.some((n) => n.type === 'order.paid'));
});

test('reviews: paid-purchase eligibility, rating aggregation, ownership and admin moderation', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Rev Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Rev Seller', role: 'seller' });
  const seller2 = await makeActor(boot, { name: 'Rev Seller Two', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Rev Buyer', role: 'buyer' });
  const buyer2 = await makeActor(boot, { name: 'Rev Buyer Two', role: 'buyer' });
  const buyer3 = await makeActor(boot, { name: 'Rev Buyer Three', role: 'buyer' });

  const productA = await approvedProduct(app, admin, seller.cookie, {
    name: 'Review Target Alpha',
    category: 'Graphics & Illustrations',
    regularPrice: '40',
    fileType: 'zip',
  });
  const productB = await approvedProduct(app, admin, seller2.cookie, {
    name: 'Review Target Beta',
    category: 'E-books',
    regularPrice: '20',
    fileType: 'pdf',
  });

  // Helpers to buy + settle
  const buy = async (buyerCookie, product) => {
    const res = await request(app).post('/api/v1/orders').set('Cookie', buyerCookie).send({ items: [{ productId: product.id }] });
    assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    await settleOrderAsPaid(res.body.data.orderId, { gateway: 'test', transactionId: `TX-${product.id.slice(-6)}-${Math.random().toString(16).slice(2, 8)}`, amount: res.body.data.totalAmount });
    return res.body.data;
  };
  const buyA = async (buyerCookie) => {
    const res = await request(app).post('/api/v1/orders').set('Cookie', buyerCookie).send({ items: [{ productId: productA.id }] });
    assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    await settleOrderAsPaid(res.body.data.orderId, { gateway: 'test', transactionId: `TXA-${Math.random().toString(16).slice(2, 10)}`, amount: res.body.data.totalAmount });
    return res.body.data;
  };

  // Public reviews listing works without auth
  const emptyList = await request(app).get(`/api/v1/products/${productA.id}/reviews`);
  assert.equal(emptyList.status, 200);
  assert.deepEqual(emptyList.body.data.summary, { average: 0, count: 0, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });

  // Not eligible without a paid order
  const notEligible = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', buyer.cookie)
    .send({ rating: 5, comment: 'Great product!' });
  assert.equal(notEligible.status, 403);
  assert.equal(notEligible.body.code, 'REVIEW_NOT_ELIGIBLE');

  // Pending (unpaid) order does not grant eligibility either. Leave it pending so the later
  // purchase reuses the same order id instead of creating a duplicate.
  const unpaid = await request(app).post('/api/v1/orders').set('Cookie', buyer.cookie).send({ items: [{ productId: productA.id }] });
  assert.equal(unpaid.status, 201);
  const stillNotEligible = await request(app)
    .post(`/api/v1/products/${productA.slug}/reviews`)
    .set('Cookie', buyer.cookie)
    .send({ rating: 5, comment: 'Trying before paying' });
  assert.equal(stillNotEligible.status, 403);

  // Seller/admin roles cannot create reviews
  const adminReview = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', admin.cookie)
    .send({ rating: 5, comment: 'Admin review attempt' });
  assert.equal(adminReview.status, 403);
  const sellerReview = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', seller.cookie)
    .send({ rating: 5, comment: 'Seller review attempt' });
  assert.equal(sellerReview.status, 403);

  // Validation
  const badRating = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', buyer.cookie)
    .send({ rating: 7, comment: 'Out of range' });
  assert.equal(badRating.status, 422);

  await buyA(buyer.cookie);
  const created = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', buyer.cookie)
    .send({ rating: 5, comment: 'Absolutely excellent template, saved us days of work.' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const reviewA = created.body.data;
  assert.equal(reviewA.productId, productA.id);
  assert.equal(reviewA.buyerId, buyer.user.id);
  assert.equal(reviewA.sellerId, seller.user.id);
  assert.equal(reviewA.productName, 'Review Target Alpha');
  assert.equal(reviewA.rating, 5);

  // Duplicate review rejected
  const dup = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', buyer.cookie)
    .send({ rating: 4, comment: 'Second review attempt' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'ALREADY_REVIEWED');

  // Product aggregation updated
  let detail = await request(app).get(`/api/v1/products/${productA.slug}`);
  assert.equal(detail.body.data.rating, 5);
  assert.equal(detail.body.data.reviewCount, 1);

  // Second buyer reviews productA with a lower rating -> average recomputed
  await buyA(buyer2.cookie);
  const second = await request(app)
    .post(`/api/v1/products/${productA.id}/reviews`)
    .set('Cookie', buyer2.cookie)
    .send({ rating: 2, comment: 'Not what I expected, but still useful.' });
  assert.equal(second.status, 201);
  detail = await request(app).get(`/api/v1/products/${productA.slug}`);
  assert.equal(detail.body.data.rating, 3.5);
  assert.equal(detail.body.data.reviewCount, 2);

  const list = await request(app).get(`/api/v1/products/${productA.id}/reviews?limit=1&sort=highest`);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.reviews.length, 1);
  assert.equal(list.body.data.reviews[0].rating, 5);
  assert.equal(list.body.meta.total, 2);
  assert.equal(list.body.data.summary.average, 3.5);
  assert.equal(list.body.data.summary.count, 2);
  assert.deepEqual(list.body.data.summary.distribution, { 1: 0, 2: 1, 3: 0, 4: 0, 5: 1 });

  const filtered = await request(app).get(`/api/v1/products/${productA.id}/reviews?rating=2`);
  assert.equal(filtered.body.data.reviews.length, 1);
  assert.equal(filtered.body.data.reviews[0].buyerName, 'Rev Buyer Two');

  // Pending review list is hidden for unpublished products
  const pendingProduct = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Pending Review Product', category: 'Other', regularPrice: '10', fileType: 'zip' },
  });
  assert.equal((await request(app).get(`/api/v1/products/${pendingProduct.body.data.id}/reviews`)).status, 404);

  // Buyer can edit own review; others get 404
  const otherEdit = await request(app).patch(`/api/v1/reviews/${reviewA.id}`).set('Cookie', buyer2.cookie).send({ rating: 1 });
  assert.equal(otherEdit.status, 404);
  const ownEdit = await request(app).patch(`/api/v1/reviews/${reviewA.id}`).set('Cookie', buyer.cookie).send({ rating: 4, comment: 'Updated: still very good, one minor issue.' });
  assert.equal(ownEdit.status, 200);
  assert.equal(ownEdit.body.data.rating, 4);
  detail = await request(app).get(`/api/v1/products/${productA.slug}`);
  assert.equal(detail.body.data.rating, 3);
  const missingEdit = await request(app).patch(`/api/v1/reviews/${reviewA.id}`).set('Cookie', buyer.cookie).send({});
  assert.equal(missingEdit.status, 400);

  // My reviews
  const mine = await request(app).get('/api/v1/reviews/me').set('Cookie', buyer.cookie);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.meta.total, 1);
  assert.equal(mine.body.data[0].rating, 4);
  const mine2 = await request(app).get('/api/v1/reviews/me').set('Cookie', buyer3.cookie);
  assert.equal(mine2.body.meta.total, 0);

  // Seller dashboard reviews are read-only and seller-scoped
  const sellerReviews = await request(app).get('/api/v1/dashboard/seller/reviews').set('Cookie', seller.cookie);
  assert.equal(sellerReviews.status, 200);
  assert.equal(sellerReviews.body.meta.total, 2);
  const seller2Reviews = await request(app).get('/api/v1/dashboard/seller/reviews').set('Cookie', seller2.cookie);
  assert.equal(seller2Reviews.body.meta.total, 0);

  // Admin reviews list + search
  const adminList = await request(app).get('/api/v1/admin/reviews?search=expected').set('Cookie', admin.cookie);
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.meta.total, 1);
  assert.equal(adminList.body.data[0].id, second.body.data.id);

  // Buy & review productB, then moderate that review away
  await buy(buyer3.cookie, productB);
  const reviewBRes = await request(app)
    .post(`/api/v1/products/${productB.id}/reviews`)
    .set('Cookie', buyer3.cookie)
    .send({ rating: 2, comment: 'This e-book was mostly filler content.' });
  assert.equal(reviewBRes.status, 201);
  const reviewB = reviewBRes.body.data;

  // Moderation requires a reason
  const noReason = await request(app).delete(`/api/v1/admin/reviews/${reviewB.id}`).set('Cookie', admin.cookie).send({});
  assert.equal(noReason.status, 422);
  const buyerCannotModerate = await request(app).delete(`/api/v1/admin/reviews/${reviewB.id}`).set('Cookie', buyer.cookie).send({ reason: 'Nope' });
  assert.equal(buyerCannotModerate.status, 403);

  const moderated = await request(app)
    .delete(`/api/v1/admin/reviews/${reviewB.id}`)
    .set('Cookie', admin.cookie)
    .send({ reason: 'Promotional spam, not a genuine review.' });
  assert.equal(moderated.status, 200);
  assert.equal(moderated.body.data.deleted, true);

  // Product aggregates reset after moderation
  const detailB = await request(app).get(`/api/v1/products/${productB.slug}`);
  assert.equal(detailB.body.data.rating, 0);
  assert.equal(detailB.body.data.reviewCount, 0);
  const moderatedNote = await db.collection('notification').findOne({ userId: buyer3.user.id, type: 'review.moderated' });
  assert.ok(moderatedNote);
  assert.ok(moderatedNote.message.includes('Promotional spam'));

  // The moderated buyer can submit a new review after removal
  const reviewBAgain = await request(app)
    .post(`/api/v1/products/${productB.id}/reviews`)
    .set('Cookie', buyer3.cookie)
    .send({ rating: 3, comment: 'Giving it another chance after moderation.' });
  assert.equal(reviewBAgain.status, 201);
  const detailBAgain = await request(app).get(`/api/v1/products/${productB.slug}`);
  assert.equal(detailBAgain.body.data.rating, 3);
  assert.equal(detailBAgain.body.data.reviewCount, 1);

  // Buyer can delete their own review
  const ownDelete = await request(app).delete(`/api/v1/reviews/${second.body.data.id}`).set('Cookie', buyer2.cookie);
  assert.equal(ownDelete.status, 200);
  detail = await request(app).get(`/api/v1/products/${productA.slug}`);
  assert.equal(detail.body.data.rating, 4);
  assert.equal(detail.body.data.reviewCount, 1);
  const foreignDelete = await request(app).delete(`/api/v1/reviews/${reviewA.id}`).set('Cookie', buyer2.cookie);
  assert.equal(foreignDelete.status, 404);

  // Reviews cascade-delete with the product
  await db.collection('product').updateOne({ _id: (await db.collection('product').findOne({ name: 'Review Target Alpha' }))._id }, { $set: { status: 'archived' } });
  // productA now has paid sales -> seller delete archives, admin delete hard-deletes and cleans reviews
  const adminDelete = await request(app).delete(`/api/v1/admin/products/${productA.id}`).set('Cookie', admin.cookie);
  assert.equal(adminDelete.status, 200);
  assert.equal(await db.collection('review').countDocuments({ productId: productA.id }), 0);
  assert.equal(await db.collection('product').countDocuments({ name: 'Review Target Alpha' }), 0);
});
