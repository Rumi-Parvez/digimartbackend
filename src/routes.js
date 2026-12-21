import { Router } from 'express';
import { authRouter } from './modules/auth/auth.routes.js';
import { usersRouter } from './modules/users/users.routes.js';
import { uploadsRouter } from './modules/uploads/uploads.routes.js';
import { sellerApplicationsRouter, adminSellerApplicationsRouter } from './modules/sellerApplications/sellerApplications.routes.js';
import { publicProductsRouter, sellerProductsRouter, adminProductsRouter } from './modules/products/product.routes.js';
import { cartRouter } from './modules/cart/cart.routes.js';
import { wishlistRouter } from './modules/wishlist/wishlist.routes.js';
import { adminOrdersRouter, adminPaymentsRouter, downloadsRouter, ordersRouter } from './modules/orders/orders.routes.js';
import { adminReviewsRouter, reviewsRouter } from './modules/reviews/reviews.routes.js';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { adminCoreRouter } from './modules/admin/admin.routes.js';
import { publicRouter } from './modules/public/public.routes.js';
import { blogsRouter } from './modules/blogs/blogs.routes.js';
import { paymentsRouter } from './modules/payments/payments.routes.js';
import { adminWithdrawalsRouter, withdrawalsRouter } from './modules/withdrawals/withdrawals.routes.js';
import { adminAiRouter, aiRouter } from './modules/ai/ai.routes.js';
import { adminCouponsRouter, couponsRouter } from './modules/coupons/coupons.routes.js';
import { creatorsRouter } from './modules/creators/creators.routes.js';
import { adminVerificationsRouter, sellerVerificationRouter } from './modules/verification/verification.routes.js';
import { filesRouter } from './modules/files/files.routes.js';

/** All API routes are mounted under /api/v1 */
export const apiRouter = Router();

// Public / shared
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/uploads', uploadsRouter);
apiRouter.use('/seller-applications', sellerApplicationsRouter);
apiRouter.use('/products', publicProductsRouter);
apiRouter.use('/files', filesRouter);
apiRouter.use('/reviews', reviewsRouter);
apiRouter.use('/blogs', blogsRouter);
apiRouter.use('/ai', aiRouter);
apiRouter.use('/notifications', notificationsRouter);
apiRouter.use('/creators', creatorsRouter);
apiRouter.use('/', publicRouter);

// Buyer
apiRouter.use('/cart', cartRouter);
apiRouter.use('/coupons', couponsRouter);
apiRouter.use('/wishlist', wishlistRouter);
apiRouter.use('/orders', ordersRouter);
apiRouter.use('/payments', paymentsRouter);
apiRouter.use('/downloads', downloadsRouter);
apiRouter.use('/dashboard', dashboardRouter);

// Seller
apiRouter.use('/seller/products', sellerProductsRouter);
apiRouter.use('/seller/applications', sellerApplicationsRouter);
apiRouter.use('/seller/verification', sellerVerificationRouter);
apiRouter.use('/withdrawals', withdrawalsRouter);

// Admin
apiRouter.use('/admin/products', adminProductsRouter);
apiRouter.use('/admin/seller-applications', adminSellerApplicationsRouter);
apiRouter.use('/admin/reviews', adminReviewsRouter);
apiRouter.use('/admin/payments', adminPaymentsRouter);
apiRouter.use('/admin/withdrawals', adminWithdrawalsRouter);
apiRouter.use('/admin/coupons', adminCouponsRouter);
apiRouter.use('/admin/verifications', adminVerificationsRouter);
apiRouter.use('/admin/ai', adminAiRouter);
apiRouter.use('/admin', adminOrdersRouter);
apiRouter.use('/admin', adminCoreRouter);
