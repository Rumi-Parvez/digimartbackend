import { effectivePrice, round2 } from '../../utils/money.js';

export function productCard(p) {
  const regularPrice = round2(p.regularPrice);
  const price = p.effectivePrice !== undefined && p.effectivePrice !== null ? round2(p.effectivePrice) : effectivePrice(p);
  const reviewCount = Number(p.reviewCount) || 0;
  return {
    id: String(p._id),
    name: p.name,
    slug: p.slug,
    category: p.category,
    shortDescription: p.shortDescription,
    thumbnail: p.thumbnail,
    regularPrice,
    discountPrice: p.discountPrice ?? null,
    price,
    discountAmount: round2(Math.max(0, regularPrice - price)),
    tags: Array.isArray(p.tags) ? p.tags : [],
    fileType: p.fileType,
    fileSize: p.fileSize,
    sellerId: p.sellerId,
    sellerName: p.sellerName,
    sellerImage: p.sellerImage || null,
    sellerVerified: Boolean(p.sellerVerified),
    sellerStoreName: p.sellerStoreName || null,
    rating: reviewCount > 0 ? round2(p.rating || 0) : 0,
    reviewCount,
    totalSales: p.totalSales || 0,
    latestUpdateAt: p.latestUpdateAt || null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

/** Public list of changelog entries for a product (newest first). */
export function productUpdatesView(p) {
  return (Array.isArray(p.updates) ? p.updates : [])
    .slice()
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    .map((u) => ({
      id: u.id || null,
      title: u.title,
      message: u.message,
      version: u.version || null,
      createdAt: u.createdAt || null,
    }));
}

/** Public product detail — never exposes the private digital file / storage key. */
export function publicProductDetail(p) {
  return {
    ...productCard(p),
    fullDescription: p.fullDescription,
    previewImages: Array.isArray(p.previewImages) ? p.previewImages : [],
    updates: productUpdatesView(p),
    status: p.status,
    approvedAt: p.approvedAt || null,
  };
}

/** Seller / admin product view — includes moderation fields, never the storage key. */
export function sellerProductView(p) {
  return {
    ...publicProductDetail(p),
    rejectionReason: p.rejectionReason ?? null,
    rejectedAt: p.rejectedAt ?? null,
    archivedAt: p.archivedAt ?? null,
    digitalFile: p.digitalFile
      ? {
          fileName: p.digitalFile.fileName || null,
          externalUrl: p.digitalFile.externalUrl || null,
          mimeType: p.digitalFile.mimeType || null,
          size: p.digitalFile.size ?? null,
        }
      : null,
  };
}

export function adminProductView(p) {
  return {
    ...sellerProductView(p),
    sellerEmail: p.sellerEmail || null,
  };
}

/** Minimal creator card for home page. */
export function creatorCard(u, stats = {}) {
  return {
    id: u.id || String(u._id),
    name: u.name,
    image: u.image || null,
    storeName: u.storeName || null,
    bio: u.bio || null,
    verified: Boolean(u.sellerVerified),
    productsCount: stats.productsCount || 0,
    totalSales: stats.totalSales || 0,
    avgRating: round2(stats.avgRating || 0),
    reviewCount: stats.reviewCount || 0,
  };
}
