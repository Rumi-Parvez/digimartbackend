import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import { COLLECTIONS, PRODUCT_STATUS, ROLES } from '../../config/constants.js';
import { paging, searchRegex } from '../../utils/validators.js';
import { creatorCard } from './product.serializer.js';

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  price_asc: { effectivePrice: 1, createdAt: -1 },
  price_desc: { effectivePrice: -1, createdAt: -1 },
  popular: { totalSales: -1, rating: -1, createdAt: -1 },
  featured: { rating: -1, totalSales: -1, createdAt: -1 },
};

export function publicSort(sort, fallback = 'newest') {
  return SORTS[sort] || SORTS[fallback];
}

function creatorIdValues(users) {
  return users.flatMap((user) =>
    [user.id, user._id, user._id ? String(user._id) : null].filter(Boolean),
  );
}

/** Builds the MongoDB filter for public product discovery. Only approved products are ever returned. */
export function buildPublicFilter(q = {}) {
  const filter = { status: PRODUCT_STATUS.APPROVED };
  if (q.category) filter.category = q.category;
  if (q.fileType) filter.fileType = q.fileType;
  if (q.rating !== undefined) filter.rating = { $gte: q.rating };
  if (q.minPrice !== undefined || q.maxPrice !== undefined) {
    filter.effectivePrice = {};
    if (q.minPrice !== undefined) filter.effectivePrice.$gte = q.minPrice;
    if (q.maxPrice !== undefined) filter.effectivePrice.$lte = q.maxPrice;
  }
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ name: rx }, { shortDescription: rx }, { fullDescription: rx }, { tags: rx }];
  }
  return filter;
}

export async function listPublicProducts(q = {}) {
  const { page, limit, skip } = paging(q, 12);
  const creatorIds = q.search
    ? (
        await col(COLLECTIONS.USER)
          .find(
            {
              role: ROLES.SELLER,
              blocked: { $ne: true },
              $or: [
                { name: searchRegex(q.search) },
                { storeName: searchRegex(q.search) },
                { 'sellerProfile.storeName': searchRegex(q.search) },
              ],
            },
            { projection: { _id: 1, id: 1 } },
          )
          .toArray()
      ).flatMap((creator) =>
        [creator.id, creator._id, creator._id ? String(creator._id) : null].filter(Boolean),
      )
    : [];
  const filter = buildPublicFilter(q);
  if (q.search) {
    filter.$or.push(
      { sellerName: searchRegex(q.search) },
      ...(creatorIds.length ? [{ sellerId: { $in: creatorIds } }] : []),
    );
  }
  const products = col(COLLECTIONS.PRODUCT);
  const [items, total] = await Promise.all([
    products.find(filter).sort(publicSort(q.sort)).skip(skip).limit(limit).toArray(),
    products.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

export async function listFeatured(limit = 6) {
  return col(COLLECTIONS.PRODUCT)
    .find({ status: PRODUCT_STATUS.APPROVED })
    .sort(SORTS.featured)
    .limit(limit)
    .toArray();
}

export async function listTrending(limit = 8) {
  return col(COLLECTIONS.PRODUCT)
    .find({ status: PRODUCT_STATUS.APPROVED })
    .sort({ totalSales: -1, rating: -1, createdAt: -1 })
    .limit(limit)
    .toArray();
}

export async function listRecent(limit = 8) {
  return col(COLLECTIONS.PRODUCT)
    .find({ status: PRODUCT_STATUS.APPROVED })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .toArray();
}

export async function listFeaturedCreators(limit = 4, search = '') {
  const matchingUsers = search
    ? await col(COLLECTIONS.USER)
        .find(
          {
            role: ROLES.SELLER,
            blocked: { $ne: true },
            $or: [
              { name: searchRegex(search) },
              { storeName: searchRegex(search) },
              { 'sellerProfile.storeName': searchRegex(search) },
            ],
          },
          { projection: { _id: 1, id: 1, name: 1, image: 1, storeName: 1, bio: 1 } },
        )
        .toArray()
    : null;
  if (matchingUsers && matchingUsers.length === 0) return [];

  const match = { status: PRODUCT_STATUS.APPROVED };
  if (matchingUsers) {
    match.sellerId = { $in: creatorIdValues(matchingUsers) };
  }
  const rows = await col(COLLECTIONS.PRODUCT)
    .aggregate([
      { $match: match },
      {
        $group: {
          _id: '$sellerId',
          productsCount: { $sum: 1 },
          totalSales: { $sum: '$totalSales' },
          avgRating: { $avg: '$rating' },
          latestAt: { $max: '$createdAt' },
        },
      },
      { $sort: { productsCount: -1, totalSales: -1, latestAt: -1 } },
      { $limit: Math.max(limit * 3, 12) },
    ])
    .toArray();
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r._id);
  const users = matchingUsers || await col(COLLECTIONS.USER)
    .find(
      {
        role: ROLES.SELLER,
        blocked: { $ne: true },
        $or: [
          { id: { $in: ids.map(String) } },
          { _id: { $in: ids.filter((id) => id instanceof ObjectId) } },
        ],
      },
      { projection: { _id: 1, id: 1, name: 1, image: 1, storeName: 1, bio: 1 } },
    )
    .toArray();
  const userMap = new Map(
    users.flatMap((user) => [
      [user.id, user],
      ...(user._id ? [[String(user._id), user]] : []),
    ]),
  );
  return rows
    .filter((r) => userMap.has(String(r._id)))
    .slice(0, limit)
    .map((r) => creatorCard(userMap.get(String(r._id)), r));
}

export async function getFilterMeta() {
  const [result] = await col(COLLECTIONS.PRODUCT)
    .aggregate([
      { $match: { status: PRODUCT_STATUS.APPROVED } },
      {
        $facet: {
          categories: [
            { $group: { _id: '$category', count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
          ],
          fileTypes: [
            { $group: { _id: '$fileType', count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
          ],
          price: [
            { $group: { _id: null, min: { $min: '$effectivePrice' }, max: { $max: '$effectivePrice' } } },
          ],
          rating: [{ $group: { _id: null, avg: { $avg: '$rating' }, max: { $max: '$rating' } } }],
        },
      },
    ])
    .toArray();
  const price = result?.price?.[0] || { min: 0, max: 0 };
  return {
    categories: (result?.categories || []).map((c) => ({ value: c._id, label: c._id, count: c.count })),
    fileTypes: (result?.fileTypes || []).map((f) => ({ value: f._id, label: f._id, count: f.count })),
    priceRange: { min: price.min ?? 0, max: price.max ?? 0 },
    ratingRange: { min: 1, max: 5, avg: result?.rating?.[0]?.avg ? Math.round(result.rating[0].avg * 10) / 10 : 0 },
  };
}

export async function findProductById(id) {
  if (!ObjectId.isValid(id)) return null;
  return col(COLLECTIONS.PRODUCT).findOne({ _id: new ObjectId(id) });
}

export async function findProductBySlug(slug) {
  return col(COLLECTIONS.PRODUCT).findOne({ slug });
}

export async function findSellerProduct(id, sellerId) {
  if (!ObjectId.isValid(id)) return null;
  return col(COLLECTIONS.PRODUCT).findOne({ _id: new ObjectId(id), sellerId });
}

export async function listSellerProducts(sellerId, q = {}) {
  const { page, limit, skip } = paging(q, 10);
  const filter = { sellerId };
  if (q.status) filter.status = q.status;
  if (q.category) filter.category = q.category;
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ name: rx }, { shortDescription: rx }, { tags: rx }];
  }
  const products = col(COLLECTIONS.PRODUCT);
  const [items, total] = await Promise.all([
    products.find(filter).sort(publicSort(q.sort, 'newest')).skip(skip).limit(limit).toArray(),
    products.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

export async function listAdminProducts(q = {}) {
  const { page, limit, skip } = paging(q, 10);
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.category) filter.category = q.category;
  if (q.fileType) filter.fileType = q.fileType;
  if (q.sellerId) filter.sellerId = q.sellerId;
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ name: rx }, { sellerName: rx }, { sellerEmail: rx }, { category: rx }, { tags: rx }];
  }
  const products = col(COLLECTIONS.PRODUCT);
  const [items, total] = await Promise.all([
    products.find(filter).sort(publicSort(q.sort, 'newest')).skip(skip).limit(limit).toArray(),
    products.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
