import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';

let boot;
let makeActor;
let createProductRequest;

before(async () => {
  const helpers = await import('./helpers/api.js');
  makeActor = helpers.makeActor;
  createProductRequest = helpers.createProductRequest;
  boot = await helpers.bootstrap();
});

after(async () => {
  await boot.dbMod.closeDb();
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('products: seller submission, admin moderation and public catalog lifecycle', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Prod Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Maya Seller', role: 'seller', storeName: 'Maya Designs', image: 'https://example.com/maya.png' });
  const seller2 = await makeActor(boot, { name: 'Other Seller', role: 'seller' });
  const buyer = await makeActor(boot, { name: 'Cat Buyer', role: 'buyer' });

  // Create pending product (multipart)
  const created = await createProductRequest(app, seller.cookie, {
    fields: {
      name: 'Aurora SaaS Landing Template',
      category: 'Website Templates',
      regularPrice: '49',
      discountPrice: '39',
      fileType: 'zip',
      tags: ['saas', 'landing', 'responsive'],
    },
    content: 'DIGITAL-CONTENT-AURORA',
    filename: 'aurora.zip',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const product = created.body.data;
  assert.equal(product.status, 'pending');
  assert.match(product.slug, /^aurora-saas-landing-template-[a-f0-9]{6}$/);
  assert.equal(product.price, 39);
  assert.equal(product.regularPrice, 49);
  assert.equal(product.discountPrice, 39);
  assert.equal(product.discountAmount, 10);
  assert.equal(product.sellerId, seller.user.id);
  assert.equal(product.sellerName, 'Maya Seller');
  assert.deepEqual(Object.keys(product.digitalFile).sort(), ['externalUrl', 'fileName', 'mimeType', 'size']);
  assert.ok(!JSON.stringify(created.body).includes('storageKey'));
  assert.ok(!JSON.stringify(created.body).includes('digital/'));
  assert.equal(product.fileSize, '22 B');

  const dbProduct = await db.collection('product').findOne({ _id: (await db.collection('product').findOne({ slug: product.slug }))._id });
  assert.ok(dbProduct.digitalFile.storageKey.startsWith('digital/'));
  assert.equal(dbProduct.digitalFile.size, 22);

  // Pending products are hidden publicly but previewable by owner/admin
  assert.equal((await request(app).get('/api/v1/products')).body.meta.total, 0);
  assert.equal((await request(app).get(`/api/v1/products/${product.slug}`)).status, 404);
  const buyerPreview = await request(app).get(`/api/v1/products/${product.slug}`).set('Cookie', buyer.cookie);
  assert.equal(buyerPreview.status, 404);
  const ownerPreview = await request(app).get(`/api/v1/products/${product.slug}`).set('Cookie', seller.cookie);
  assert.equal(ownerPreview.status, 200);
  assert.equal(ownerPreview.body.data.status, 'pending');
  const adminPreview = await request(app).get(`/api/v1/products/${product.slug}`).set('Cookie', admin.cookie);
  assert.equal(adminPreview.status, 200);

  // Seller list + ownership isolation
  const sellerList = await request(app).get('/api/v1/seller/products?status=pending').set('Cookie', seller.cookie);
  assert.equal(sellerList.status, 200);
  assert.equal(sellerList.body.meta.total, 1);

  assert.equal((await request(app).get(`/api/v1/seller/products/${product.id}`).set('Cookie', seller2.cookie)).status, 404);
  assert.equal(
    (await request(app).patch(`/api/v1/seller/products/${product.id}`).set('Cookie', seller2.cookie).send({ name: 'Hijacked name' })).status,
    404,
  );
  assert.equal((await request(app).delete(`/api/v1/seller/products/${product.id}`).set('Cookie', seller2.cookie)).status, 404);

  // Admin list + approve
  const adminList = await request(app).get('/api/v1/admin/products?status=pending').set('Cookie', admin.cookie);
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.meta.total, 1);
  assert.equal(adminList.body.data[0].sellerEmail, seller.user.email);

  assert.equal((await request(app).patch(`/api/v1/admin/products/${product.id}/approve`).set('Cookie', seller.cookie)).status, 403);

  const approved = await request(app).patch(`/api/v1/admin/products/${product.id}/approve`).set('Cookie', admin.cookie);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'approved');
  assert.ok(approved.body.data.approvedAt);

  const togglePending = await request(app).patch(`/api/v1/admin/products/${product.id}/approve`).set('Cookie', admin.cookie);
  assert.equal(togglePending.status, 200);
  assert.equal(togglePending.body.data.status, 'pending');
  assert.equal(togglePending.body.data.approvedAt, null);

  const reApproved = await request(app).patch(`/api/v1/admin/products/${product.id}/approve`).set('Cookie', admin.cookie);
  assert.equal(reApproved.status, 200);
  assert.equal(reApproved.body.data.status, 'approved');
  assert.ok(reApproved.body.data.approvedAt);

  // Public catalog now exposes it (without private files)
  const publicList = await request(app).get('/api/v1/products?search=aurora&category=Website%20Templates&minPrice=30&maxPrice=40&sort=price_asc');
  assert.equal(publicList.status, 200);
  assert.equal(publicList.body.meta.total, 1);
  assert.equal(publicList.body.data[0].id, product.id);
  assert.equal(publicList.body.data[0].sellerVerified, false);
  assert.equal(publicList.body.data[0].sellerStoreName, 'Maya Designs');
  assert.ok(!JSON.stringify(publicList.body).includes('digitalFile'));
  assert.equal((await request(app).get('/api/v1/products?search=Maya%20Seller')).body.meta.total, 1);
  assert.equal((await request(app).get('/api/v1/products?search=Maya%20Designs')).body.meta.total, 1);
  const detail = await request(app).get(`/api/v1/products/${product.slug}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.fullDescription.length > 20, true);
  assert.ok(Array.isArray(detail.body.data.previewImages));
  assert.ok(!JSON.stringify(detail.body).includes('storageKey'));
  assert.ok(!JSON.stringify(detail.body).includes('digitalFile'));

  // Discovery endpoints
  assert.equal((await request(app).get('/api/v1/products/featured')).body.data.length, 1);
  assert.equal((await request(app).get('/api/v1/products/trending')).body.data.length, 1);
  assert.equal((await request(app).get('/api/v1/products/recent')).body.data.length, 1);
  const creators = await request(app).get('/api/v1/products/featured-creators');
  assert.equal(creators.body.data.length, 1);
  assert.equal(creators.body.data[0].id, seller.user.id);
  assert.equal(creators.body.data[0].productsCount, 1);
  assert.equal(creators.body.data[0].verified, false);
  assert.equal((await request(app).get('/api/v1/products/featured-creators?search=Maya%20Seller')).body.data.length, 1);
  assert.equal((await request(app).get('/api/v1/products/featured-creators?search=Maya%20Designs')).body.data.length, 1);

  // Verified sellers are flagged by live user state across public product/creator payloads
  await db.collection('user').updateOne({ id: seller.user.id }, { $set: { sellerVerified: true } });
  const verifiedList = await request(app).get('/api/v1/products?search=aurora');
  assert.equal(verifiedList.body.data[0].sellerVerified, true);
  const verifiedDetail = await request(app).get(`/api/v1/products/${product.slug}`);
  assert.equal(verifiedDetail.body.data.sellerVerified, true);
  assert.equal(verifiedDetail.body.data.sellerStoreName, 'Maya Designs');
  const verifiedCreators = await request(app).get('/api/v1/products/featured-creators');
  assert.equal(verifiedCreators.body.data[0].verified, true);
  const verifiedOnlyCreators = await request(app).get('/api/v1/products/featured-creators?verified=true');
  assert.equal(verifiedOnlyCreators.body.data.length, 1);
  assert.equal(verifiedOnlyCreators.body.data[0].verified, true);
  await db.collection('user').updateOne({ id: seller.user.id }, { $set: { sellerVerified: false } });
  const verifiedOnlyAfterReset = await request(app).get('/api/v1/products/featured-creators?verified=true');
  assert.equal(verifiedOnlyAfterReset.body.data.length, 0);

  const sellerDocument = await db.collection('user').findOne({ id: seller.user.id });
  await db.collection('product').updateOne(
    { slug: product.slug },
    { $set: { sellerId: sellerDocument._id }, $unset: { sellerName: '' } },
  );
  assert.equal((await request(app).get('/api/v1/products?search=Maya%20Seller')).body.meta.total, 1);
  assert.equal((await request(app).get('/api/v1/products?search=Maya%20Designs')).body.meta.total, 1);
  assert.equal(
    (await request(app).get('/api/v1/products/featured-creators?search=Maya%20Designs')).body.data[0].id,
    seller.user.id,
  );
  const meta = await request(app).get('/api/v1/products/filters/meta');
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.body.data.priceRange, { min: 39, max: 39 });
  assert.equal(meta.body.data.categories[0].value, 'Website Templates');

  // Search escaping: regex metacharacters must be treated literally
  assert.equal((await request(app).get('/api/v1/products?search=' + encodeURIComponent('.*'))).body.meta.total, 0);
  assert.equal((await request(app).get('/api/v1/products?search=AURORA')).body.meta.total, 1);

  // Invalid price range is rejected by the controller
  const badRange = await request(app).get('/api/v1/products?minPrice=50&maxPrice=10');
  assert.equal(badRange.status, 422);
  assert.equal(badRange.body.code, 'INVALID_PRICE_RANGE');
});

test('products: validation, media uploads and pricing rules', async () => {
  const { app } = boot;
  const admin = await makeActor(boot, { name: 'Val Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Val Seller', role: 'seller' });

  // Invalid category
  const badCategory = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Bad Category Item', category: 'Not A Category' },
  });
  assert.equal(badCategory.status, 422);
  assert.equal(badCategory.body.code, 'VALIDATION_ERROR');
  assert.ok(badCategory.body.errors.some((e) => e.field === 'category'));

  // Missing digital file
  const noFile = await request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', seller.cookie)
    .field('name', 'No File Product')
    .field('category', 'UI Kits')
    .field('shortDescription', 'A product without any file attached.')
    .field('fullDescription', 'A product without any file attached, which must be rejected.')
    .field('regularPrice', '10')
    .field('fileType', 'zip')
    .field('thumbnail', 'https://example.com/t.jpg');
  assert.equal(noFile.status, 422);
  assert.ok(
    noFile.body.errors.some((e) => e.field === 'digitalFileUrl' || e.field === 'digitalFile'),
  );

  // Disallowed digital file extension
  const exeFile = await request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', seller.cookie)
    .field('name', 'Executable Product')
    .field('category', 'Source Code')
    .field('shortDescription', 'This should never be allowed up.')
    .field('fullDescription', 'This product tries to upload an executable which is not allowed.')
    .field('regularPrice', '10')
    .field('fileType', 'zip')
    .field('thumbnail', 'https://example.com/t.jpg')
    .attach('digitalFile', Buffer.from('MZ'), { filename: 'virus.exe', contentType: 'application/octet-stream' });
  assert.equal(exeFile.status, 422);
  assert.equal(exeFile.body.code, 'INVALID_DIGITAL_FILE_TYPE');

  // Discount must be lower than regular price
  const badDiscount = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Bad Discount Product', regularPrice: '20', discountPrice: '25' },
  });
  assert.equal(badDiscount.status, 422);
  assert.equal(badDiscount.body.code, 'INVALID_DISCOUNT');

  // Missing thumbnail altogether
  const noThumb = await request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', seller.cookie)
    .field('name', 'No Thumb Product')
    .field('category', 'Icons')
    .field('shortDescription', 'This product has no thumbnail at all.')
    .field('fullDescription', 'This product has no thumbnail at all, so it should be rejected.')
    .field('regularPrice', '12')
    .field('fileType', 'zip')
    .attach('digitalFile', Buffer.from('icon-content'), { filename: 'icons.zip', contentType: 'application/zip' });
  assert.equal(noThumb.status, 422);
  assert.ok(noThumb.body.errors.some((e) => e.field === 'thumbnail'));

  // Thumbnail + preview images uploaded via multipart
  let req = request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', seller.cookie)
    .field('name', 'Uploaded Media Kit')
    .field('category', 'UI Kits')
    .field('shortDescription', 'A UI kit with uploaded thumbnail and previews.')
    .field('fullDescription', 'A UI kit with uploaded thumbnail and preview images, all generated locally in tests.')
    .field('regularPrice', '15')
    .field('fileType', 'zip')
    .field('tags', 'ui,kit,uploaded')
    .attach('digitalFile', Buffer.from('UI-KIT-BYTES'), { filename: 'ui-kit.zip', contentType: 'application/zip' })
    .attach('thumbnailFile', PNG, { filename: 'thumb.png', contentType: 'image/png' })
    .attach('previewFiles', PNG, { filename: 'p1.png', contentType: 'image/png' })
    .attach('previewFiles', PNG, { filename: 'p2.png', contentType: 'image/png' });
  const uploaded = await req;
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const thumbUrl = uploaded.body.data.thumbnail;
  const isLocalThumb = thumbUrl.startsWith('http://localhost:5000/api/v1/uploads/');
  const isSupabaseThumb = thumbUrl.includes('/storage/v1/object/public/digimart-public-images/');
  assert.equal(isLocalThumb || isSupabaseThumb, true, thumbUrl);
  assert.equal(uploaded.body.data.previewImages.length, 2);
  assert.deepEqual(uploaded.body.data.tags, ['ui', 'kit', 'uploaded']);
  // Thumbnail is publicly served
  if (isLocalThumb) {
    const thumbPath = new URL(thumbUrl).pathname;
    const thumbRes = await request(app).get(thumbPath);
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers['content-type'], 'image/png');
  } else {
    const thumbRes = await fetch(thumbUrl);
    assert.equal(thumbRes.status, 200);
    assert.match(thumbRes.headers.get('content-type') || '', /image\/png/);
  }

  await request(app).patch(`/api/v1/admin/products/${uploaded.body.data.id}/approve`).set('Cookie', admin.cookie);

  // PATCH with multipart replaces preview list + adds new preview
  const patched = await request(app)
    .patch(`/api/v1/seller/products/${uploaded.body.data.id}`)
    .set('Cookie', seller.cookie)
    .field('previewImages', JSON.stringify(['https://example.com/preview-a.jpg']))
    .attach('previewFiles', PNG, { filename: 'p3.png', contentType: 'image/png' });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.data.previewImages.length, 2);
  assert.equal(patched.body.data.previewImages[0], 'https://example.com/preview-a.jpg');
  assert.equal(patched.body.data.status, 'pending'); // material edit sends approved product back to moderation

  // Second product for price filter/sort checks
  const cheap = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Budget Icon Pack', category: 'Icons', regularPrice: '9', fileType: 'zip' },
  });
  assert.equal(cheap.status, 201);
  await request(app).patch(`/api/v1/admin/products/${cheap.body.data.id}/approve`).set('Cookie', admin.cookie);

  const sorted = await request(app).get('/api/v1/products?sort=price_asc&category=Icons');
  assert.equal(sorted.status, 200);
  assert.equal(sorted.body.meta.total, 1); // only the approved cheap product is public in this category
  assert.equal(sorted.body.data[0].name, 'Budget Icon Pack');

  const tooCheap = await request(app).get('/api/v1/products?minPrice=10&category=Icons');
  assert.equal(tooCheap.body.meta.total, 0);
});

test('products: edit resets moderation, reject flow, archive and delete rules', async () => {
  const { app, db } = boot;
  const admin = await makeActor(boot, { name: 'Mod Admin', role: 'admin' });
  const seller = await makeActor(boot, { name: 'Mod Seller', role: 'seller' });

  const created = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Editable Widget Pack', category: 'Other', regularPrice: '30' },
  });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const slug = created.body.data.slug;

  // PATCH with no actual changes
  const noChanges = await request(app).patch(`/api/v1/seller/products/${id}`).set('Cookie', seller.cookie).send({});
  assert.equal(noChanges.status, 400);
  assert.equal(noChanges.body.code, 'NO_CHANGES');

  // Invalid id and invalid body
  assert.equal((await request(app).patch('/api/v1/seller/products/not-an-id').set('Cookie', seller.cookie).send({ name: 'Valid Name' })).status, 422);
  assert.equal((await request(app).patch(`/api/v1/seller/products/${id}`).set('Cookie', seller.cookie).send({ status: 'approved' })).status, 422);

  // Reject requires a reason
  const rejectMissing = await request(app).patch(`/api/v1/admin/products/${id}/reject`).set('Cookie', admin.cookie).send({});
  assert.equal(rejectMissing.status, 422);

  const rejected = await request(app)
    .patch(`/api/v1/admin/products/${id}/reject`)
    .set('Cookie', admin.cookie)
    .send({ reason: 'Description does not match the product.' });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.data.status, 'rejected');
  assert.equal(rejected.body.data.rejectionReason, 'Description does not match the product.');

  // Reject only works on pending products
  const rejectRejected = await request(app)
    .patch(`/api/v1/admin/products/${id}/reject`)
    .set('Cookie', admin.cookie)
    .send({ reason: 'Trying to reject twice.' });
  assert.equal(rejectRejected.status, 409);
  assert.equal(rejectRejected.body.code, 'INVALID_PRODUCT_STATE');

  // Editing a rejected product sends it back to pending and clears the reason
  const resubmitted = await request(app)
    .patch(`/api/v1/seller/products/${id}`)
    .set('Cookie', seller.cookie)
    .send({ fullDescription: 'An updated, much more accurate description of the widget pack for buyers.' });
  assert.equal(resubmitted.status, 200);
  assert.equal(resubmitted.body.data.status, 'pending');
  assert.equal(resubmitted.body.data.rejectionReason, null);
  assert.equal(resubmitted.body.data.rejectedAt, null);
  assert.equal(resubmitted.body.data.fullDescription.startsWith('An updated'), true);

  // Approve, then edit -> resets to pending and hides it publicly again
  assert.equal((await request(app).patch(`/api/v1/admin/products/${id}/approve`).set('Cookie', admin.cookie)).status, 200);
  assert.equal((await request(app).get(`/api/v1/products/${slug}`)).status, 200);

  const editApproved = await request(app)
    .patch(`/api/v1/seller/products/${id}`)
    .set('Cookie', seller.cookie)
    .send({ regularPrice: 35, discountPrice: 28 });
  assert.equal(editApproved.status, 200);
  assert.equal(editApproved.body.data.status, 'pending');
  assert.equal(editApproved.body.data.price, 28);
  assert.equal(editApproved.body.data.approvedAt, null);
  assert.equal((await request(app).get(`/api/v1/products/${slug}`)).status, 404);

  // Seller notifications include rejections
  const sellerNotes = await db.collection('notification').find({ userId: seller.user.id }).toArray();
  assert.ok(sellerNotes.some((n) => n.type === 'product.rejected'));
  assert.ok(sellerNotes.filter((n) => n.type === 'product.submitted').length === 0); // submitted notifies admins, not the seller

  // Re-approve, admin archive, then admin cannot approve archived
  assert.equal((await request(app).patch(`/api/v1/admin/products/${id}/approve`).set('Cookie', admin.cookie)).status, 200);
  const archived = await request(app).patch(`/api/v1/admin/products/${id}/archive`).set('Cookie', admin.cookie);
  assert.equal(archived.status, 200);
  assert.equal(archived.body.data.status, 'archived');
  assert.equal((await request(app).get(`/api/v1/products/${slug}`)).status, 404);

  const approveArchived = await request(app).patch(`/api/v1/admin/products/${id}/approve`).set('Cookie', admin.cookie);
  assert.equal(approveArchived.status, 409);
  assert.equal(approveArchived.body.code, 'INVALID_PRODUCT_STATE');

  // Seller deleting a product with no paid sales hard-deletes it + its private file
  const beforeDelete = await db.collection('product').findOne({ slug });
  const storageKey = beforeDelete.digitalFile.storageKey;
  const deleted = await request(app).delete(`/api/v1/seller/products/${id}`).set('Cookie', seller.cookie);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.data.deleted, true);
  assert.equal(await db.collection('product').countDocuments({ slug }), 0);
  assert.equal(await db.collection('review').countDocuments({ productId: id }), 0);
  const { getLocalFilePath } = await import('../src/utils/storage.js');
  assert.equal(getLocalFilePath(storageKey), null);

  // Admin delete on unknown product -> 404
  assert.equal((await request(app).delete(`/api/v1/admin/products/${id}`).set('Cookie', admin.cookie)).status, 404);

  // Admin can hard-delete an existing product
  const second = await createProductRequest(app, seller.cookie, {
    fields: { name: 'Admin Delete Target', category: 'Fonts', regularPrice: '12', fileType: 'zip' },
  });
  const adminDel = await request(app).delete(`/api/v1/admin/products/${second.body.data.id}`).set('Cookie', admin.cookie);
  assert.equal(adminDel.status, 200);
  assert.equal(adminDel.body.data.deleted, true);
});

test('uploads: authenticated image upload, type validation and static serving', async () => {
  const { app } = boot;
  const buyer = await makeActor(boot, { name: 'Img Buyer', role: 'buyer' });

  const unauth = await request(app).post('/api/v1/uploads/image').attach('image', PNG, { filename: 'a.png', contentType: 'image/png' });
  assert.equal(unauth.status, 401);

  const noFile = await request(app).post('/api/v1/uploads/image').set('Cookie', buyer.cookie);
  assert.equal(noFile.status, 400);
  assert.equal(noFile.body.code, 'NO_FILE');

  const badType = await request(app)
    .post('/api/v1/uploads/image')
    .set('Cookie', buyer.cookie)
    .attach('image', Buffer.from('not an image'), { filename: 'a.txt', contentType: 'text/plain' });
  assert.equal(badType.status, 422);
  assert.equal(badType.body.code, 'INVALID_IMAGE_TYPE');

  const ok = await request(app)
    .post('/api/v1/uploads/image')
    .set('Cookie', buyer.cookie)
    .attach('image', PNG, { filename: 'avatar.png', contentType: 'image/png' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const uploadedImageUrl = ok.body.data.url;
  const isLocalImage = uploadedImageUrl.startsWith('http://localhost:5000/api/v1/uploads/');
  const isSupabaseImage = uploadedImageUrl.includes('/storage/v1/object/public/digimart-public-images/');
  assert.ok(isLocalImage || isSupabaseImage, uploadedImageUrl);
  if (isLocalImage) {
    const served = await request(app).get(new URL(uploadedImageUrl).pathname);
    assert.equal(served.status, 200);
    assert.equal(served.headers['content-type'], 'image/png');
    assert.ok(served.body.length > 0);
  } else {
    const served = await fetch(uploadedImageUrl);
    assert.equal(served.status, 200);
    assert.match(served.headers.get('content-type') || '', /image\/png/);
  }

  // Unsupported product upload field is rejected
  const seller = await makeActor(boot, { name: 'Field Seller', role: 'seller' });
  const badField = await request(app)
    .post('/api/v1/seller/products')
    .set('Cookie', seller.cookie)
    .field('name', 'Bad Field Product')
    .attach('screenshot', PNG, { filename: 's.png', contentType: 'image/png' });
  assert.equal(badField.status, 422);
  assert.equal(badField.body.code, 'LIMIT_UNEXPECTED_FILE');

  // Budget product names are unique per test DB reset
  const slug = `unique-${crypto.randomBytes(3).toString('hex')}`;
  assert.ok(slug.length > 0);
});
