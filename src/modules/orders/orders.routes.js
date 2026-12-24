import { Router } from 'express';
import { verifyAdmin, verifyBuyer, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import {
  adminGetOrder,
  adminGetPayment,
  adminListOrders,
  adminListPayments,
  cancelOrder,
  createOrder,
  downloadOrderItem,
  getOrder,
  listMyOrders,
  myDownloads,
  serveLocalDownload,
  updateOrderCoupon,
} from './orders.controller.js';
import {
  adminOrdersQuerySchema,
  adminPaymentsQuerySchema,
  applyOrderCouponSchema,
  createOrderSchema,
  downloadParamsSchema,
  myOrdersQuerySchema,
  orderIdParamsSchema,
} from './orders.validation.js';

/** Buyer orders: mounted at /api/v1/orders */
export const ordersRouter = Router();

ordersRouter.post('/', verifyToken, verifyBuyer, validate({ body: createOrderSchema }), createOrder);
ordersRouter.get('/me', verifyToken, validate({ query: myOrdersQuerySchema }), listMyOrders);
ordersRouter.get('/me/downloads', verifyToken, verifyBuyer, myDownloads);
ordersRouter.get('/:orderId', verifyToken, validate({ params: orderIdParamsSchema }), getOrder);
ordersRouter.post(
  '/:orderId/cancel',
  verifyToken,
  verifyBuyer,
  validate({ params: orderIdParamsSchema }),
  cancelOrder,
);
ordersRouter.patch(
  '/:orderId/coupon',
  verifyToken,
  verifyBuyer,
  validate({ params: orderIdParamsSchema, body: applyOrderCouponSchema }),
  updateOrderCoupon,
);
ordersRouter.post(
  '/:orderId/items/:productId/download',
  verifyToken,
  verifyBuyer,
  validate({ params: downloadParamsSchema }),
  downloadOrderItem,
);

/** Signed local file download: mounted at /api/v1/downloads */
export const downloadsRouter = Router();
downloadsRouter.get('/file', serveLocalDownload);

/** Admin orders + payments: mounted at /api/v1/admin */
export const adminOrdersRouter = Router();
adminOrdersRouter.use(verifyToken, verifyAdmin);
adminOrdersRouter.get('/orders', validate({ query: adminOrdersQuerySchema }), adminListOrders);
adminOrdersRouter.get('/orders/:orderId', validate({ params: orderIdParamsSchema }), adminGetOrder);

export const adminPaymentsRouter = Router();
adminPaymentsRouter.use(verifyToken, verifyAdmin);
adminPaymentsRouter.get('/', validate({ query: adminPaymentsQuerySchema }), adminListPayments);
adminPaymentsRouter.get('/:orderId', validate({ params: orderIdParamsSchema }), adminGetPayment);
