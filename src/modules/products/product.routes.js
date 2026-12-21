import { Router } from 'express';
import {
  adminDeleteProduct,
  adminGetProduct,
  adminListProducts,
  approveProduct,
  archiveProduct,
  createSellerProduct,
  deleteSellerProduct,
  featured,
  featuredCreators,
  filterMeta,
  getBySlug,
  getProductAccess,
  getSellerProduct,
  listPublic,
  listSellerProductsHandler,
  postProductUpdate,
  recent,
  rejectProduct,
  trending,
  updateSellerProduct,
} from './product.controller.js';
import {
  adminListQuerySchema,
  createProductBodySchema,
  featuredCreatorsQuerySchema,
  featuredQuerySchema,
  listLimitQuerySchema,
  productIdParams,
  productSlugParams,
  productUpdateBodySchema,
  publicListQuerySchema,
  rejectProductBodySchema,
  sellerListQuerySchema,
  updateProductBodySchema,
} from './product.validation.js';
import { optionalAuth, verifyAdmin, verifyRole, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { productUpload } from '../../middleware/upload.js';
import { productReviewsRouter } from '../reviews/reviews.routes.js';

/** Public product catalog: mounted at /api/v1/products */
export const publicProductsRouter = Router();

publicProductsRouter.use('/:productId/reviews', productReviewsRouter);

publicProductsRouter.get('/', validate({ query: publicListQuerySchema }), listPublic);
publicProductsRouter.get('/featured', validate({ query: featuredQuerySchema }), featured);
publicProductsRouter.get('/trending', validate({ query: listLimitQuerySchema }), trending);
publicProductsRouter.get('/recent', validate({ query: listLimitQuerySchema }), recent);
publicProductsRouter.get('/featured-creators', validate({ query: featuredCreatorsQuerySchema }), featuredCreators);
publicProductsRouter.get('/filters/meta', filterMeta);
publicProductsRouter.get(
  '/:slug/access',
  optionalAuth,
  validate({ params: productSlugParams }),
  getProductAccess,
);
publicProductsRouter.get('/:slug', optionalAuth, validate({ params: productSlugParams }), getBySlug);

/** Seller product management: mounted at /api/v1/seller/products */
export const sellerProductsRouter = Router();
sellerProductsRouter.use(verifyToken, verifyRole('seller', 'admin'));

sellerProductsRouter.post(
  '/',
  productUpload,
  validate({ body: createProductBodySchema }),
  createSellerProduct,
);
sellerProductsRouter.get('/', validate({ query: sellerListQuerySchema }), listSellerProductsHandler);
sellerProductsRouter.get('/:id', validate({ params: productIdParams }), getSellerProduct);
sellerProductsRouter.patch(
  '/:id',
  productUpload,
  validate({ params: productIdParams, body: updateProductBodySchema }),
  updateSellerProduct,
);
sellerProductsRouter.post(
  '/:id/updates',
  validate({ params: productIdParams, body: productUpdateBodySchema }),
  postProductUpdate,
);
sellerProductsRouter.delete('/:id', validate({ params: productIdParams }), deleteSellerProduct);

/** Admin product management: mounted at /api/v1/admin/products */
export const adminProductsRouter = Router();
adminProductsRouter.use(verifyToken, verifyAdmin);

adminProductsRouter.get('/', validate({ query: adminListQuerySchema }), adminListProducts);
adminProductsRouter.get('/:id', validate({ params: productIdParams }), adminGetProduct);
adminProductsRouter.patch('/:id/approve', validate({ params: productIdParams }), approveProduct);
adminProductsRouter.patch(
  '/:id/reject',
  validate({ params: productIdParams, body: rejectProductBodySchema }),
  rejectProduct,
);
adminProductsRouter.patch('/:id/archive', validate({ params: productIdParams }), archiveProduct);
adminProductsRouter.delete('/:id', validate({ params: productIdParams }), adminDeleteProduct);
