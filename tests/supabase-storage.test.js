import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://test-project.supabase.co';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_key';
process.env.SUPABASE_STORAGE_BUCKET = 'digimart-private-files';
process.env.SUPABASE_SIGNED_DOWNLOAD_TTL_SECONDS = '120';

const SUPA = 'https://test-project.supabase.co';
const KEY = 'sb_secret_test_key';
const BUCKET = 'digimart-private-files';

let boot;
let makeActor;
let createProductRequest;
let settleOrderAsPaid;
let ensureSupabaseBucket;

const originalFetch = globalThis.fetch;
const objects = new Map();
const supabaseRequests = [];
let bucketMeta = null;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installSupabaseMock() {
  globalThis.fetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input?.url || String(input);
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return originalFetch(input, init);
    }
    if (u.origin !== SUPA) return originalFetch(input, init);

    const method = String(init.method || 'GET').toUpperCase();
    const decoded = decodeURIComponent(u.pathname);
    const headers = Object.fromEntries(
      Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    supabaseRequests.push({ method, path: decoded, search: u.search, headers, body: init.body });

    const signedUploadPrefix = `/storage/v1/object/upload/sign/${BUCKET}/`;
    const isSignedUploadPut = method === 'PUT' && decoded.startsWith(signedUploadPrefix);

    if (!isSignedUploadPut) {
      assert.equal(headers.apikey, KEY, `apikey header required for ${method} ${decoded}`);
      assert.equal(headers.authorization, `Bearer ${KEY}`, `bearer secret required for ${method} ${decoded}`);
    }

    // ---- bucket management -------------------------------------------------
    if (decoded === '/storage/v1/bucket' && method === 'POST') {
      bucketMeta = JSON.parse(String(init.body || '{}'));
      return json(bucketMeta);
    }
    if (decoded === `/storage/v1/bucket/${BUCKET}` && method === 'GET') {
      return bucketMeta ? json(bucketMeta) : json({ statusCode: '404', error: 'not_found', message: 'Bucket not found' }, 404);
    }
    if (decoded === `/storage/v1/bucket/${BUCKET}` && method === 'PUT') {
      bucketMeta = { ...(bucketMeta || { id: BUCKET }), ...JSON.parse(String(init.body || '{}')) };
      return json({ message: 'Successfully updated' });
    }

    // ---- signed upload URL -------------------------------------------------
    if (method === 'POST' && decoded.startsWith(signedUploadPrefix)) {
      const objectPath = decoded.slice(signedUploadPrefix.length);
      return json({ url: `/object/upload/sign/${BUCKET}/${objectPath}?token=mock-upload-token` });
    }
    if (isSignedUploadPut) {
      const objectPath = decoded.slice(signedUploadPrefix.length);
      assert.equal(u.searchParams.get('token'), 'mock-upload-token');
      const raw = init.body;
      const size = Buffer.isBuffer(raw) ? raw.length : Buffer.byteLength(String(raw || ''));
      objects.set(objectPath, { size, mimeType: headers['content-type'] || 'application/octet-stream' });
      return json({ Key: `${BUCKET}/${objectPath}`, Id: 'mock-id' });
    }

    // ---- object info / existence ------------------------------------------
    const infoPrefix = `/storage/v1/object/info/${BUCKET}/`;
    if (method === 'GET' && decoded.startsWith(infoPrefix)) {
      const objectPath = decoded.slice(infoPrefix.length);
      const obj = objects.get(objectPath);
      if (!obj) {
        return json({ statusCode: '404', error: 'not_found', code: 'NoSuchKey', message: 'Object not found' }, 404);
      }
      return json({ name: objectPath.split('/').pop(), size: obj.size, mimetype: obj.mimeType });
    }

    // ---- signed download URL ----------------------------------------------
    const signPrefix = `/storage/v1/object/sign/${BUCKET}/`;
    if (method === 'POST' && decoded.startsWith(signPrefix)) {
      const objectPath = decoded.slice(signPrefix.length);
      if (!objects.has(objectPath)) {
        return json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 404);
      }
      const body = JSON.parse(String(init.body || '{}'));
      return json({ signedURL: `/object/sign/${BUCKET}/${objectPath}?token=mock-download-token&ttl=${body.expiresIn}` });
    }

    // ---- direct upload (server-side) --------------------------------------
    const objectPrefix = `/storage/v1/object/${BUCKET}/`;
    if (method === 'POST' && decoded.startsWith(objectPrefix)) {
      const objectPath = decoded.slice(objectPrefix.length);
      const raw = init.body;
      objects.set(objectPath, {
        size: Buffer.isBuffer(raw) ? raw.length : Buffer.byteLength(String(raw || '')),
        mimeType: headers['content-type'] || 'application/octet-stream',
      });
      return json({ Key: `${BUCKET}/${objectPath}`, Id: 'mock-id' });
    }

    // ---- remove objects ----------------------------------------------------
    if (method === 'DELETE' && decoded === `/storage/v1/object/${BUCKET}`) {
      const body = JSON.parse(String(init.body || '{}'));
      const removed = [];
      for (const prefix of body.prefixes || []) {
        if (objects.delete(prefix)) removed.push({ name: prefix });
      }
      return json(removed);
    }

    throw new Error(`Unhandled Supabase mock request: ${method} ${decoded}`);
  };
}

before(async () => {
  installSupabaseMock();
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  createProductRequest = helpers.createProductRequest;
  boot = await helpers.bootstrap();
  const ordersService = await import('../src/modules/orders/orders.service.js');
  settleOrderAsPaid = ordersService.settleOrderAsPaid;
  const supa = await import('../src/utils/supabaseStorage.js');
  ensureSupabaseBucket = supa.ensureSupabaseBucket;
  assert.equal(boot.env.STORAGE_DRIVER, 'local'); // tests use local driver globally; endpoints are driven by Supabase config
  assert.equal(boot.env.SUPABASE_CONFIGURED, true);
});

after(async () => {
  globalThis.fetch = originalFetch;
  await boot.dbMod.closeDb();
});

function extractPath(uploadUrl) {
  const u = new URL(uploadUrl);
  const prefix = `/storage/v1/object/upload/sign/${BUCKET}/`;
  const decoded = decodeURIComponent(u.pathname);
  return decoded.slice(prefix.length);
}

test('supabase: private bucket is created non-public with a 50 MB limit', async () => {
  bucketMeta = null;
  const res = await ensureSupabaseBucket();
  assert.equal(res.created, true);
  assert.equal(bucketMeta.public, false);
  assert.equal(bucketMeta.file_size_limit, 50 * 1024 * 1024);
  assert.equal(bucketMeta.name, BUCKET);
  // Idempotent second run does not create/update again
  const second = await ensureSupabaseBucket();
  assert.equal(second.created, false);
  assert.equal(second.updated, false);
  // A public bucket is repaired to private
  bucketMeta.public = true;
  const repaired = await ensureSupabaseBucket();
  assert.equal(repaired.updated, true);
  assert.equal(bucketMeta.public, false);
});

test('supabase: signed upload flow, product attachment, entitlement-checked signed download, replace and discard', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Storage Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Storage Seller', role: 'seller', storeName: 'Storage Studio' });
  const otherSeller = await makeActor(boot, { name: 'Storage Other Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Storage Buyer', role: 'buyer' });
  const otherBuyer = await makeActor(boot, { name: 'Storage Other Buyer', role: 'buyer' });

  supabaseRequests.length = 0;
  objects.clear();

  // Config endpoint
  const anonConfig = await request(app).get('/api/v1/files/upload-config');
  assert.equal(anonConfig.status, 401);
  const buyerConfig = await request(app).get('/api/v1/files/upload-config').set('Cookie', buyer.cookie);
  assert.equal(buyerConfig.status, 403);
  const config = await request(app).get('/api/v1/files/upload-config').set('Cookie', seller.cookie);
  assert.equal(config.status, 200, JSON.stringify(config.body));
  assert.equal(config.body.data.provider, 'supabase');
  assert.equal(config.body.data.maxFileMb, 50);
  assert.equal(config.body.data.privateBucket, true);
  assert.equal(config.body.data.uploadTtlSeconds, 120);

  // Seller-only upload-url + strict validation (extension, mime, size)
  assert.equal(
    (await request(app).post('/api/v1/files/upload-url').send({ fileName: 'a.zip', mimeType: 'application/zip', size: 10 })).status,
    401,
  );
  assert.equal(
    (await request(app).post('/api/v1/files/upload-url').set('Cookie', buyer.cookie).send({ fileName: 'a.zip', mimeType: 'application/zip', size: 10 })).status,
    403,
  );
  const badExt = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', seller.cookie)
    .send({ fileName: 'malware.exe', mimeType: 'application/octet-stream', size: 1000 });
  assert.equal(badExt.status, 422);
  assert.equal(badExt.body.code, 'INVALID_DIGITAL_FILE_TYPE');
  const badMime = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', seller.cookie)
    .send({ fileName: 'asset.zip', mimeType: 'text/html', size: 1000 });
  assert.equal(badMime.status, 422);
  assert.equal(badMime.body.code, 'INVALID_DIGITAL_FILE_TYPE');
  const tooLarge = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', seller.cookie)
    .send({ fileName: 'asset.zip', mimeType: 'application/zip', size: 51 * 1024 * 1024 });
  assert.equal(tooLarge.status, 422);
  assert.equal(tooLarge.body.code, 'FILE_TOO_LARGE');
  const notOwnProduct = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', seller.cookie)
    .send({ fileName: 'asset.zip', mimeType: 'application/zip', size: 1000, productId: '64b7f0c2a1b2c3d4e5f60718' });
  assert.equal(notOwnProduct.status, 404);

  // Create signed upload URL
  const content = Buffer.alloc(2048, 7);
  const uploadRes = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', seller.cookie)
    .send({ fileName: 'storage-kit.zip', mimeType: 'application/zip', size: content.length });
  assert.equal(uploadRes.status, 201, JSON.stringify(uploadRes.body));
  const up = uploadRes.body.data;
  const objectPath = extractPath(up.uploadUrl);
  assert.ok(objectPath.startsWith(`products/${seller.user.id}/`), objectPath);
  assert.match(objectPath, /^products\/[a-f0-9]+\/[a-f0-9]{24}\/\d+-[a-f0-9]+\.zip$/);
  assert.equal(up.method, 'PUT');
  assert.equal(up.expiresIn, 120);
  assert.equal(up.headers['Content-Type'], 'application/zip');
  // No raw storageKey field in the JSON response (the signed Supabase URL itself carries the path)
  assert.equal(up.storageKey, undefined);
  assert.equal(up.path, undefined);
  assert.equal(up.objectKey, undefined);

  // Completing before the file is uploaded fails
  const tooEarly = await request(app)
    .post('/api/v1/files/upload-complete')
    .set('Cookie', seller.cookie)
    .send({ uploadToken: up.uploadToken });
  assert.equal(tooEarly.status, 422);
  assert.equal(tooEarly.body.code, 'UPLOAD_NOT_FOUND');

  // Client uploads directly to the signed Supabase URL (no secret key needed)
  const putRes = await globalThis.fetch(up.uploadUrl, {
    method: 'PUT',
    headers: up.headers,
    body: content,
  });
  assert.equal(putRes.status, 200);
  assert.ok(objects.has(objectPath));

  // Another seller cannot complete this upload
  const hijack = await request(app)
    .post('/api/v1/files/upload-complete')
    .set('Cookie', otherSeller.cookie)
    .send({ uploadToken: up.uploadToken });
  assert.equal(hijack.status, 403);
  assert.equal(hijack.body.code, 'UPLOAD_OWNERSHIP_MISMATCH');

  // Tampered token rejected
  const tampered = await request(app)
    .post('/api/v1/files/upload-complete')
    .set('Cookie', seller.cookie)
    .send({ uploadToken: `${up.uploadToken.slice(0, -2)}xx` });
  assert.equal(tampered.status, 422);
  assert.equal(tampered.body.code, 'INVALID_UPLOAD_TOKEN');

  // Seller verifies the uploaded object
  const complete = await request(app)
    .post('/api/v1/files/upload-complete')
    .set('Cookie', seller.cookie)
    .send({ uploadToken: up.uploadToken });
  assert.equal(complete.status, 201, JSON.stringify(complete.body));
  const fileId = complete.body.data.fileId;
  assert.ok(fileId && typeof fileId === 'string');
  assert.equal(complete.body.data.fileName, 'storage-kit.zip');
  assert.equal(complete.body.data.size, 2048);
  assert.equal(complete.body.data.verified, true);
  // Opaque file id does not reveal the storage path
  assert.ok(!JSON.stringify(complete.body).includes('products/'));
  assert.ok(!JSON.stringify(complete.body).includes(BUCKET));

  // Another seller cannot attach this file to their product
  const stolenAttach = await request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', otherSeller.cookie)
    .field('name', 'Stolen Storage Template')
    .field('category', 'Website Templates')
    .field('shortDescription', 'Attempting to attach another seller file.')
    .field('fullDescription', 'Attempting to attach another seller file to a new product for security testing.')
    .field('regularPrice', '20')
    .field('fileType', 'zip')
    .field('thumbnail', 'https://example.com/thumb.jpg')
    .field('uploadedFileId', fileId);
  assert.equal(stolenAttach.status, 403);
  assert.equal(stolenAttach.body.code, 'FILE_OWNERSHIP_MISMATCH');

  // Seller creates a product using the verified upload (no multipart file)
  const created = await request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', seller.cookie)
    .field('name', 'Supabase Stored Template')
    .field('category', 'Website Templates')
    .field('shortDescription', 'A product stored in Supabase private storage.')
    .field('fullDescription', 'A product whose digital file lives in the private Supabase bucket and is never publicly addressable.')
    .field('regularPrice', '45')
    .field('fileType', 'zip')
    .field('thumbnail', 'https://example.com/thumb.jpg')
    .field('uploadedFileId', fileId);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body.data;
  assert.equal(product.digitalFile.fileName, 'storage-kit.zip');
  assert.equal(product.digitalFile.storageKey, undefined);
  assert.equal(product.digitalFile.fileId, undefined);

  const storedProduct = await db.collection('product').findOne({ _id: (await db.collection('product').findOne({ slug: product.slug }))._id });
  assert.equal(storedProduct.digitalFile.fileId, fileId);
  assert.equal(storedProduct.digitalFile.storageKey, objectPath);
  assert.equal(storedProduct.digitalFile.storageDriver, 'supabase');

  const approve = await request(app)
    .patch(`/api/v1/admin/products/${product.id}/approve`)
    .set('Cookie', admin.cookie);
  assert.equal(approve.status, 200);

  // Public product detail never exposes storage keys or file ids
  const detail = await request(app).get(`/api/v1/products/${product.slug}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.digitalFile, undefined);
  assert.ok(!JSON.stringify(detail.body).includes(objectPath));
  assert.ok(!JSON.stringify(detail.body).includes(fileId));

  // Buyer places order (unpaid): download must be denied
  const orderRes = await request(app)
    .post('/api/v1/orders')
    .set('Cookie', buyer.cookie)
    .send({ items: [{ productId: product.id }] });
  assert.equal(orderRes.status, 201, JSON.stringify(orderRes.body));
  const orderId = orderRes.body.data.orderId;

  const encodedFileId = encodeURIComponent(fileId);
  const unpaidDownload = await request(app)
    .get(`/api/v1/files/${encodedFileId}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(unpaidDownload.status, 404);
  assert.equal(unpaidDownload.body.code, 'FILE_NOT_FOUND');

  // Settle payment (internal verified flow), then download
  const settled = await settleOrderAsPaid(orderId, {
    gateway: 'test',
    transactionId: `TX-SUPABASE-${orderId}`,
    amount: orderRes.body.data.totalAmount,
  });
  assert.equal(settled.order.payment.status, 'paid');

  // Non-owner buyers (and even the seller) cannot use the file endpoint
  for (const actor of [otherBuyer, seller, admin]) {
    const denied = await request(app)
      .get(`/api/v1/files/${encodedFileId}/download`)
      .set('Cookie', actor.cookie);
    assert.equal(denied.status, 404, `expected 404 for ${actor.user.role}`);
  }
  assert.equal((await request(app).get(`/api/v1/files/${encodedFileId}/download`)).status, 401);

  supabaseRequests.length = 0;
  const download = await request(app)
    .get(`/api/v1/files/${encodedFileId}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(download.status, 200, JSON.stringify(download.body));
  assert.equal(download.headers['cache-control'], 'no-store');
  const link = download.body.data;
  assert.ok(link.url.startsWith(`${SUPA}/storage/v1/object/sign/${BUCKET}/${objectPath}?`));
  assert.ok(link.url.includes('token=mock-download-token'));
  assert.ok(link.url.includes('ttl=120'));
  assert.ok(link.url.includes('download=storage-kit.zip'));
  assert.equal(link.expiresIn, 120);
  assert.equal(link.productId, product.id);
  assert.equal(link.fileId, fileId);
  assert.ok(new Date(link.expiresAt).getTime() > Date.now() + 60 * 1000);
  const signReq = supabaseRequests.find((r) => r.method === 'POST' && r.path.includes('/object/sign/'));
  assert.ok(signReq);
  assert.equal(JSON.parse(String(signReq.body)).expiresIn, 120);

  // Download is recorded against the order
  let orderDoc = await db.collection('order').findOne({ orderId });
  assert.equal(orderDoc.downloads.length, 1);
  assert.equal(orderDoc.downloads[0].productId, product.id);
  assert.equal(orderDoc.downloads[0].count, 1);

  // ProductId fallback: legacy order snapshot without digitalFile.fileId still resolves via productId
  await db.collection('order').updateOne(
    { orderId },
    { $unset: { 'items.0.digitalFile.fileId': '' } },
  );
  const fallback = await request(app)
    .get(`/api/v1/files/${product.id}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(fallback.status, 200, JSON.stringify(fallback.body));
  assert.ok(fallback.body.data.url.startsWith(`${SUPA}/storage/v1/object/sign/${BUCKET}/`));
  orderDoc = await db.collection('order').findOne({ orderId });
  assert.equal(orderDoc.downloads[0].count, 2);

  // Existing order download route also returns a short-lived Supabase signed URL
  const legacyRoute = await request(app)
    .post(`/api/v1/orders/${orderId}/items/${product.id}/download`)
    .set('Cookie', buyer.cookie);
  assert.equal(legacyRoute.status, 200, JSON.stringify(legacyRoute.body));
  assert.ok(legacyRoute.body.data.url.startsWith(`${SUPA}/storage/v1/object/sign/${BUCKET}/`));
  assert.equal(legacyRoute.body.data.expiresIn, 120);

  // Seller replaces the digital file with a new upload -> old object is deleted from the bucket
  const secondContent = Buffer.from('new-version-of-the-digital-file');
  const up2 = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', seller.cookie)
    .send({
      fileName: 'storage-kit-v2.zip',
      mimeType: 'application/zip',
      size: secondContent.length,
      productId: product.id,
    });
  assert.equal(up2.status, 201, JSON.stringify(up2.body));
  const path2 = extractPath(up2.body.data.uploadUrl);
  assert.ok(path2.startsWith(`products/${seller.user.id}/${product.id}/`));
  await globalThis.fetch(up2.body.data.uploadUrl, {
    method: 'PUT',
    headers: up2.body.data.headers,
    body: secondContent,
  });
  const complete2 = await request(app)
    .post('/api/v1/files/upload-complete')
    .set('Cookie', seller.cookie)
    .send({ uploadToken: up2.body.data.uploadToken });
  assert.equal(complete2.status, 201, JSON.stringify(complete2.body));
  const fileId2 = complete2.body.data.fileId;

  const patchRes = await request(app)
    .patch(`/api/v1/seller/products/${product.id}`)
    .set('Cookie', seller.cookie)
    .send({ uploadedFileId: fileId2 });
  assert.equal(patchRes.status, 200, JSON.stringify(patchRes.body));
  assert.equal(objects.has(objectPath), false, 'previous object should be deleted');
  assert.ok(objects.has(path2), 'new object should remain');
  const updatedProduct = await db.collection('product').findOne({ _id: (await db.collection('product').findOne({ slug: product.slug }))._id });
  assert.equal(updatedProduct.digitalFile.fileId, fileId2);
  assert.equal(updatedProduct.digitalFile.storageKey, path2);

  // Discarding an uploaded file: owner succeeds, others get 404, object removed
  const otherDiscard = await request(app)
    .delete(`/api/v1/files/${encodeURIComponent(fileId2)}`)
    .set('Cookie', otherSeller.cookie);
  assert.equal(otherDiscard.status, 404);
  assert.ok(objects.has(path2));
  const discard = await request(app)
    .delete(`/api/v1/files/${encodeURIComponent(fileId2)}`)
    .set('Cookie', seller.cookie);
  assert.equal(discard.status, 200, JSON.stringify(discard.body));
  assert.equal(objects.has(path2), false);

  // Garbage file ids are rejected safely
  const garbage = await request(app).get('/api/v1/files/not-a-real-file/download').set('Cookie', buyer.cookie);
  assert.equal(garbage.status, 404);
});

test('supabase: admin can upload a private file and publish a product with it', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Uploading Admin', role: 'admin' });

  // Admins can read upload config
  const config = await request(app).get('/api/v1/files/upload-config').set('Cookie', admin.cookie);
  assert.equal(config.status, 200, JSON.stringify(config.body));
  assert.equal(config.body.data.provider, 'supabase');

  // Admin requests a signed upload URL
  const content = Buffer.alloc(1024, 3);
  const uploadRes = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', admin.cookie)
    .send({ fileName: 'admin-pack.zip', mimeType: 'application/zip', size: content.length });
  assert.equal(uploadRes.status, 201, JSON.stringify(uploadRes.body));
  const ticket = uploadRes.body.data;
  const objectPath = extractPath(ticket.uploadUrl);
  assert.ok(objectPath.startsWith(`products/${admin.user.id}/`), objectPath);

  // Client uploads directly to Supabase, then backend verifies the object
  const putRes = await globalThis.fetch(ticket.uploadUrl, {
    method: 'PUT',
    headers: ticket.headers,
    body: content,
  });
  assert.equal(putRes.status, 200);
  const complete = await request(app)
    .post('/api/v1/files/upload-complete')
    .set('Cookie', admin.cookie)
    .send({ uploadToken: ticket.uploadToken });
  assert.equal(complete.status, 201, JSON.stringify(complete.body));
  const adminFileId = complete.body.data.fileId;

  // Admin creates a product attached to the verified private upload (JSON payload)
  const created = await request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', admin.cookie)
    .send({
      name: 'Admin Published Asset Pack',
      category: 'UI Kits',
      shortDescription: 'A product uploaded by an admin through private storage.',
      fullDescription: 'Uploaded by an admin account to confirm the shared creation flow stores files in the private Supabase bucket.',
      regularPrice: 35,
      fileType: 'zip',
      thumbnail: 'https://example.com/admin-pack.jpg',
      uploadedFileId: adminFileId,
    });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body.data;
  assert.equal(product.digitalFile.fileName, 'admin-pack.zip');
  assert.equal(product.digitalFile.storageKey, undefined);
  assert.equal(product.digitalFile.fileId, undefined);

  const stored = await db.collection('product').findOne({ slug: product.slug });
  assert.equal(stored.sellerId, admin.user.id);
  assert.equal(stored.digitalFile.fileId, adminFileId);
  assert.equal(stored.digitalFile.storageKey, objectPath);
  assert.equal(stored.digitalFile.storageDriver, 'supabase');
  assert.ok(objects.has(objectPath));

  // The admin's own product list exposes the listing (without leaking storage keys)
  const mine = await request(app).get('/api/v1/seller/products?limit=50').set('Cookie', admin.cookie);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.ok(mine.body.data.some((p) => p.id === product.id));
  assert.ok(!JSON.stringify(mine.body).includes(objectPath));

  // Admin can approve the product and it becomes visible publicly
  const approve = await request(app)
    .patch(`/api/v1/admin/products/${product.id}/approve`)
    .set('Cookie', admin.cookie);
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const detail = await request(app).get(`/api/v1/products/${product.slug}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.data.name, 'Admin Published Asset Pack');

  // Admin can discard an unused upload
  const second = await request(app)
    .post('/api/v1/files/upload-url')
    .set('Cookie', admin.cookie)
    .send({ fileName: 'unused.zip', mimeType: 'application/zip', size: 128 });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const unusedPath = extractPath(second.body.data.uploadUrl);
  await globalThis.fetch(second.body.data.uploadUrl, {
    method: 'PUT',
    headers: second.body.data.headers,
    body: Buffer.alloc(128, 1),
  });
  const secondComplete = await request(app)
    .post('/api/v1/files/upload-complete')
    .set('Cookie', admin.cookie)
    .send({ uploadToken: second.body.data.uploadToken });
  assert.equal(secondComplete.status, 201, JSON.stringify(secondComplete.body));
  assert.ok(objects.has(unusedPath));
  const discard = await request(app)
    .delete(`/api/v1/files/${encodeURIComponent(secondComplete.body.data.fileId)}`)
    .set('Cookie', admin.cookie);
  assert.equal(discard.status, 200, JSON.stringify(discard.body));
  assert.equal(objects.has(unusedPath), false);
});
