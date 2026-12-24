import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import { COLLECTIONS, NOTIFICATION_TYPES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { logActivity, notifyUserById } from '../../utils/notify.js';
import { searchRegex } from '../../utils/validators.js';
import { paging } from '../../utils/validators.js';
import { REVIEW_SORTS, recalculateProductRating, resolveProduct, reviewView } from './reviews.service.js';

// ---------------------------------------------------------------------------
// Public + buyer review creation (mounted at /products/:productId/reviews)
// ---------------------------------------------------------------------------

export const listProductReviews = asyncHandler(async (req, res) => {
  const product = await resolveProduct(req.valid.params.productId);
  if (!product || product.status !== 'approved') {
    throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  }
  const productId = String(product._id);
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 10);

  const match = { productId };
  if (q.rating !== undefined) match.rating = q.rating;

  const reviewCol = col(COLLECTIONS.REVIEW);
  const [reviews, total, dist] = await Promise.all([
    reviewCol
      .find(match)
      .sort(REVIEW_SORTS[q.sort] || REVIEW_SORTS.newest)
      .skip(skip)
      .limit(limit)
      .toArray(),
    reviewCol.countDocuments(match),
    reviewCol
      .aggregate([
        { $match: { productId } },
        { $group: { _id: '$rating', count: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const row of dist) distribution[row._id] = row.count;
  const summaryCount = Object.values(distribution).reduce((sum, count) => sum + count, 0);
  const summaryTotal = Object.entries(distribution).reduce(
    (sum, [rating, count]) => sum + Number(rating) * count,
    0,
  );
  const summaryAverage = summaryCount ? Math.round((summaryTotal / summaryCount) * 10) / 10 : 0;

  return ok(
    res,
    {
      reviews: reviews.map(reviewView),
      summary: {
        average: summaryAverage,
        count: summaryCount,
        distribution,
      },
    },
    { message: 'Reviews fetched', meta: paginationMeta(total, page, limit) },
  );
});

export const createReview = asyncHandler(async (req, res) => {
  const product = await resolveProduct(req.valid.params.productId);
  if (!product) throw ApiError.notFound('Product not found.', 'PRODUCT_NOT_FOUND');
  if (product.sellerId === req.auth.userId) {
    throw ApiError.forbidden('You cannot review your own product.', 'CANNOT_REVIEW_OWN_PRODUCT');
  }
  const productId = String(product._id);

  const paidOrder = await col(COLLECTIONS.ORDER).findOne({
    buyerId: req.auth.userId,
    status: 'paid',
    'payment.status': 'paid',
    'items.productId': productId,
  });
  if (!paidOrder) {
    throw ApiError.forbidden(
      'Only buyers with a successfully completed purchase can review this product.',
      'REVIEW_NOT_ELIGIBLE',
    );
  }

  const existing = await col(COLLECTIONS.REVIEW).findOne({ productId, buyerId: req.auth.userId });
  if (existing) throw ApiError.conflict('You have already reviewed this product.', 'ALREADY_REVIEWED');

  const user = req.userDoc;
  const now = new Date();
  const doc = {
    productId,
    productName: product.name,
    productSlug: product.slug,
    productThumbnail: product.thumbnail,
    sellerId: product.sellerId,
    buyerId: req.auth.userId,
    buyerName: user.name,
    buyerImage: user.image || null,
    rating: req.valid.body.rating,
    comment: req.valid.body.comment,
    createdAt: now,
    updatedAt: now,
  };

  let insertedId;
  try {
    const result = await col(COLLECTIONS.REVIEW).insertOne(doc);
    insertedId = result.insertedId;
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict('You have already reviewed this product.', 'ALREADY_REVIEWED');
    throw err;
  }

  await recalculateProductRating(productId);
  await notifyUserById(product.sellerId, {
    audience: 'seller',
    type: NOTIFICATION_TYPES.REVIEW_CREATED,
    title: 'New review received',
    message: `${user.name} rated "${product.name}" ${doc.rating}/5.`,
    link: '/dashboard/seller/reviews',
    meta: { productId, reviewId: String(insertedId), rating: doc.rating },
  });
  await logActivity({
    actor: req.auth,
    action: 'review.created',
    targetType: 'review',
    targetId: insertedId,
    title: 'Review submitted',
    message: `${user.name} reviewed "${product.name}" (${doc.rating}/5).`,
    meta: { productId, rating: doc.rating },
  });

  return ok(res, reviewView({ ...doc, _id: insertedId }), {
    status: 201,
    message: 'Review submitted successfully.',
  });
});

// ---------------------------------------------------------------------------
// Buyer's own reviews
// ---------------------------------------------------------------------------

export const listMyReviews = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 10);
  const filter = { buyerId: req.auth.userId };
  if (q.rating !== undefined) filter.rating = q.rating;
  const reviewCol = col(COLLECTIONS.REVIEW);
  const [reviews, total] = await Promise.all([
    reviewCol.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
    reviewCol.countDocuments(filter),
  ]);
  return ok(res, reviews.map(reviewView), {
    message: 'Your reviews fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const updateMyReview = asyncHandler(async (req, res) => {
  const body = req.valid.body;
  if (body.rating === undefined && body.comment === undefined) {
    throw ApiError.badRequest('Provide a rating or comment to update.', 'NO_CHANGES');
  }
  const reviewCol = col(COLLECTIONS.REVIEW);
  const review = await reviewCol.findOne({ _id: new ObjectId(req.valid.params.id), buyerId: req.auth.userId });
  if (!review) throw ApiError.notFound('Review not found.', 'REVIEW_NOT_FOUND');

  const updates = { updatedAt: new Date() };
  if (body.rating !== undefined) updates.rating = body.rating;
  if (body.comment !== undefined) updates.comment = body.comment;
  await reviewCol.updateOne({ _id: review._id }, { $set: updates });
  await recalculateProductRating(review.productId);

  await logActivity({
    actor: req.auth,
    action: 'review.updated',
    targetType: 'review',
    targetId: review._id,
    title: 'Review updated',
    message: `${req.auth.name} updated their review for "${review.productName}".`,
  });
  return ok(res, reviewView({ ...review, ...updates }), { message: 'Review updated successfully.' });
});

export const deleteMyReview = asyncHandler(async (req, res) => {
  const reviewCol = col(COLLECTIONS.REVIEW);
  const review = await reviewCol.findOne({ _id: new ObjectId(req.valid.params.id), buyerId: req.auth.userId });
  if (!review) throw ApiError.notFound('Review not found.', 'REVIEW_NOT_FOUND');
  await reviewCol.deleteOne({ _id: review._id });
  await recalculateProductRating(review.productId);
  await logActivity({
    actor: req.auth,
    action: 'review.deleted',
    targetType: 'review',
    targetId: review._id,
    title: 'Review deleted',
    message: `${req.auth.name} deleted their review for "${review.productName}".`,
    meta: { productId: review.productId },
  });
  return ok(res, { id: String(review._id), deleted: true }, { message: 'Review deleted successfully.' });
});

// ---------------------------------------------------------------------------
// Admin review management
// ---------------------------------------------------------------------------

export const adminListReviews = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 10);
  const filter = {};
  if (q.rating !== undefined) filter.rating = q.rating;
  if (q.productId) filter.productId = q.productId;
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ comment: rx }, { buyerName: rx }, { productName: rx }];
  }
  const reviewCol = col(COLLECTIONS.REVIEW);
  const [reviews, total] = await Promise.all([
    reviewCol
      .find(filter)
      .sort(REVIEW_SORTS[q.sort] || REVIEW_SORTS.newest)
      .skip(skip)
      .limit(limit)
      .toArray(),
    reviewCol.countDocuments(filter),
  ]);
  return ok(res, reviews.map(reviewView), {
    message: 'All reviews fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const adminDeleteReview = asyncHandler(async (req, res) => {
  const { reason } = req.valid.body;
  const reviewCol = col(COLLECTIONS.REVIEW);
  const review = await reviewCol.findOne({ _id: new ObjectId(req.valid.params.id) });
  if (!review) throw ApiError.notFound('Review not found.', 'REVIEW_NOT_FOUND');

  await reviewCol.deleteOne({ _id: review._id });
  await recalculateProductRating(review.productId);

  await notifyUserById(review.buyerId, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.REVIEW_MODERATED,
    title: 'Review removed by moderator',
    message: `Your review for "${review.productName}" was removed. Reason: ${reason}`,
    link: '/dashboard/buyer/reviews',
    meta: { reviewId: String(review._id), productId: review.productId, reason },
  });
  await logActivity({
    actor: req.auth,
    action: 'review.moderated',
    targetType: 'review',
    targetId: review._id,
    title: 'Review removed',
    message: `${req.auth.name} removed ${review.buyerName}'s review for "${review.productName}". Reason: ${reason}`,
    meta: { productId: review.productId, reviewerId: review.buyerId, reason },
  });

  return ok(res, { id: String(review._id), deleted: true }, { message: 'Review removed successfully.' });
});
