import { col } from '../../config/db.js';
import { COLLECTIONS, PRODUCT_STATUS, ROLES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { selfUser } from '../../services/auth.service.js';
import { productCard } from '../products/product.serializer.js';
import { logActivity } from '../../utils/notify.js';

export const getMe = asyncHandler(async (req, res) => {
  const user = req.userDoc;
  const [unreadNotifications, cartCount, wishlistCount] = await Promise.all([
    col(COLLECTIONS.NOTIFICATION).countDocuments({ userId: user.id, read: false, type: { $ne: 'activity' } }),
    Promise.resolve((user.cart || []).length),
    Promise.resolve((user.wishlist || []).length),
  ]);
  return ok(
    res,
    {
      user: selfUser(user),
      counts: { unreadNotifications, cart: cartCount, wishlist: wishlistCount },
    },
    { message: 'Profile fetched' },
  );
});

export const updateMe = asyncHandler(async (req, res) => {
  const body = req.valid.body;
  const updates = {};

  if (body.name !== undefined) updates.name = body.name;
  if (body.image !== undefined) updates.image = body.image;
  if (body.phone !== undefined) updates.phone = body.phone;
  if (body.bio !== undefined) updates.bio = body.bio;
  if (body.storeName !== undefined) updates.storeName = body.storeName;
  if (body.storeDescription !== undefined) updates.storeDescription = body.storeDescription;

  if (Object.keys(updates).length === 0) {
    throw ApiError.badRequest('No updatable fields were provided.', 'NO_CHANGES');
  }
  if (
    (updates.storeName !== undefined || updates.storeDescription !== undefined) &&
    req.auth.role !== ROLES.SELLER
  ) {
    throw ApiError.forbidden('Only approved sellers can update store information.', 'SELLER_ONLY_FIELDS');
  }

  updates.updatedAt = new Date();
  await col(COLLECTIONS.USER).updateOne({ id: req.auth.userId }, { $set: updates });
  const user = await col(COLLECTIONS.USER).findOne({ id: req.auth.userId });

  return ok(res, { user: selfUser(user) }, { message: 'Profile updated successfully.' });
});

export const getPublicSeller = asyncHandler(async (req, res) => {
  const seller = await col(COLLECTIONS.USER).findOne({
    id: req.valid.params.id,
    role: ROLES.SELLER,
    blocked: { $ne: true },
  });
  if (!seller) throw ApiError.notFound('Seller profile not found.', 'SELLER_NOT_FOUND');

  const productCol = col(COLLECTIONS.PRODUCT);
  const [products, statsRows, reviewRows, followersCount, following] = await Promise.all([
    productCol
      .find({ sellerId: seller.id, status: PRODUCT_STATUS.APPROVED })
      .sort({ createdAt: -1 })
      .limit(24)
      .toArray(),
    productCol
      .aggregate([
        { $match: { sellerId: seller.id, status: PRODUCT_STATUS.APPROVED } },
        {
          $group: {
            _id: null,
            productsCount: { $sum: 1 },
            totalSales: { $sum: '$totalSales' },
          },
        },
      ])
      .toArray(),
    col(COLLECTIONS.REVIEW)
      .aggregate([
        { $match: { sellerId: seller.id } },
        { $group: { _id: null, avgRating: { $avg: '$rating' }, reviewCount: { $sum: 1 } } },
      ])
      .toArray(),
    col(COLLECTIONS.USER).countDocuments({
      'following.creatorId': { $in: [seller.id, String(seller._id)].filter(Boolean) },
    }),
    req.auth?.userId
      ? col(COLLECTIONS.USER).findOne(
          { id: req.auth.userId, 'following.creatorId': seller.id },
          { projection: { _id: 1 } },
        )
      : null,
  ]);
  const stats = statsRows[0] || { productsCount: 0, totalSales: 0 };
  const reviewStats = reviewRows[0] || { avgRating: 0, reviewCount: 0 };

  return ok(
    res,
    {
      seller: {
        id: seller.id,
        name: seller.name,
        image: seller.image || null,
        bio: seller.bio || null,
        storeName: seller.storeName || null,
        storeDescription: seller.storeDescription || null,
        verified: Boolean(seller.sellerVerified),
        verifiedAt: seller.sellerVerified ? seller.sellerVerification?.reviewedAt || null : null,
        followersCount,
        isFollowing: Boolean(following),
        memberSince: seller.createdAt,
      },
      stats: {
        productsCount: stats.productsCount,
        totalSales: stats.totalSales,
        avgRating: reviewStats.avgRating ? Math.round(reviewStats.avgRating * 10) / 10 : 0,
        reviewCount: reviewStats.reviewCount || 0,
      },
      products: products.map((p) => ({
        ...productCard(p),
        sellerVerified: Boolean(seller.sellerVerified),
        sellerStoreName: seller.storeName || null,
      })),
    },
    { message: 'Seller profile fetched' },
  );
});
