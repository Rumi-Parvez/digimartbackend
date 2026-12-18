import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../../config/db.js';
import { COLLECTIONS, ROLES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { verifyAdmin, verifyRole, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { round2 } from '../../utils/money.js';
import { logActivity, notifyAdmins, notifyUserById } from '../../utils/notify.js';
import { limitSchema, objectIdSchema, optional, pageSchema, paging } from '../../utils/validators.js';
import { sellerEarningsSummary } from '../dashboard/dashboard.analytics.js';

const WITHDRAWAL_TYPE = 'withdrawal_request';
const MIN_WITHDRAWAL_USD = 10;

const METHODS = ['bank', 'paypal', 'bkash', 'nagad', 'stripe'];
const STATUSES = ['pending', 'approved', 'paid', 'rejected'];

const createWithdrawalSchema = z
  .object({
    amount: z.coerce
      .number()
      .min(MIN_WITHDRAWAL_USD, `Minimum withdrawal amount is $${MIN_WITHDRAWAL_USD}.`)
      .max(100_000, 'Amount exceeds maximum single withdrawal limit.'),
    method: z.enum(METHODS, { message: `Method must be one of: ${METHODS.join(', ')}` }),
    accountDetails: z
      .string()
      .trim()
      .min(5, 'Please provide valid payout account details.')
      .max(300),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

const reviewWithdrawalSchema = z
  .object({
    decision: z.enum(['approve', 'mark_paid', 'reject']),
    note: z.string().trim().max(400).optional(),
    transactionRef: z.string().trim().max(120).optional(),
  })
  .strict();

const adminQuerySchema = z.object({
  status: optional(z.enum(STATUSES)),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 15)),
});

const idParamsSchema = z.object({ id: objectIdSchema });

function withdrawalView(doc) {
  const m = doc.meta || {};
  return {
    id: String(doc._id),
    sellerId: doc.userId,
    sellerName: m.sellerName || 'Seller',
    sellerEmail: m.sellerEmail || '',
    amount: round2(m.amount || 0),
    method: m.method || 'bank',
    accountDetails: m.accountDetails || '',
    note: m.note || null,
    status: m.status || 'pending',
    adminNote: m.adminNote || null,
    transactionRef: m.transactionRef || null,
    reviewedBy: m.reviewedBy || null,
    reviewedAt: m.reviewedAt || null,
    paidAt: m.paidAt || null,
    createdAt: doc.createdAt,
  };
}

async function computeSellerBalance(sellerId) {
  const earnings = await sellerEarningsSummary(sellerId);
  const netEarnings = round2(earnings.summary.estimatedNetEarnings || 0);

  const rows = await col(COLLECTIONS.NOTIFICATION)
    .find({ type: WITHDRAWAL_TYPE, userId: sellerId })
    .toArray();

  let pendingAmount = 0;
  let approvedAmount = 0;
  let paidAmount = 0;
  for (const r of rows) {
    const amt = Number(r.meta?.amount || 0);
    const st = r.meta?.status || 'pending';
    if (st === 'pending') pendingAmount += amt;
    else if (st === 'approved') approvedAmount += amt;
    else if (st === 'paid') paidAmount += amt;
  }

  pendingAmount = round2(pendingAmount);
  approvedAmount = round2(approvedAmount);
  paidAmount = round2(paidAmount);
  const locked = round2(pendingAmount + approvedAmount + paidAmount);
  const availableBalance = round2(Math.max(0, netEarnings - locked));

  return {
    netEarnings,
    pendingAmount,
    approvedAmount,
    paidAmount,
    availableBalance,
    minWithdrawal: MIN_WITHDRAWAL_USD,
    requests: rows
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(withdrawalView),
  };
}

/** Mounted at /api/v1/withdrawals */
export const withdrawalsRouter = Router();
withdrawalsRouter.use(verifyToken, verifyRole(ROLES.SELLER, ROLES.ADMIN));

withdrawalsRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    const data = await computeSellerBalance(req.auth.userId);
    return ok(res, data, { message: 'Withdrawal summary fetched' });
  }),
);

withdrawalsRouter.post(
  '/',
  validate({ body: createWithdrawalSchema }),
  asyncHandler(async (req, res) => {
    const body = req.valid.body;
    const balance = await computeSellerBalance(req.auth.userId);
    const amount = round2(body.amount);

    if (amount > balance.availableBalance) {
      throw ApiError.unprocessable(
        `Insufficient available balance ($${balance.availableBalance.toFixed(2)} available, minimum $${MIN_WITHDRAWAL_USD}).`,
        'INSUFFICIENT_BALANCE',
      );
    }

    const now = new Date();
    const doc = {
      userId: req.auth.userId,
      audience: 'admin',
      type: WITHDRAWAL_TYPE,
      title: `Withdrawal request: $${amount.toFixed(2)}`,
      message: `${req.auth.name} requested $${amount.toFixed(2)} via ${body.method}.`,
      link: '/dashboard/admin/withdrawals',
      read: false,
      createdAt: now,
      meta: {
        sellerName: req.auth.name,
        sellerEmail: req.auth.email,
        amount,
        method: body.method,
        accountDetails: body.accountDetails,
        note: body.note || null,
        status: 'pending',
        adminNote: null,
        transactionRef: null,
        reviewedBy: null,
        reviewedAt: null,
        paidAt: null,
      },
    };

    const result = await col(COLLECTIONS.NOTIFICATION).insertOne(doc);

    await notifyAdmins({
      type: 'withdrawal.submitted',
      title: 'New withdrawal request',
      message: `${req.auth.name} requested a $${amount.toFixed(2)} payout via ${body.method}.`,
      link: '/dashboard/admin/withdrawals',
      meta: { withdrawalId: String(result.insertedId), sellerId: req.auth.userId, amount },
    });

    await logActivity({
      actor: req.auth,
      action: 'withdrawal.requested',
      targetType: 'withdrawal',
      targetId: result.insertedId,
      title: 'Seller withdrawal requested',
      message: `${req.auth.name} requested $${amount.toFixed(2)} via ${body.method}.`,
    });

    return ok(res, withdrawalView({ ...doc, _id: result.insertedId }), {
      status: 201,
      message: `Withdrawal request for $${amount.toFixed(2)} submitted.`,
    });
  }),
);

/** Mounted at /api/v1/admin/withdrawals */
export const adminWithdrawalsRouter = Router();
adminWithdrawalsRouter.use(verifyToken, verifyAdmin);

adminWithdrawalsRouter.get(
  '/',
  validate({ query: adminQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.valid.query;
    const { page, limit, skip } = paging(q, 15);
    const filter = { type: WITHDRAWAL_TYPE };
    if (q.status) filter['meta.status'] = q.status;

    const store = col(COLLECTIONS.NOTIFICATION);
    const [docs, total] = await Promise.all([
      store.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
      store.countDocuments(filter),
    ]);

    return ok(res, docs.map(withdrawalView), {
      message: 'Withdrawal requests fetched',
      meta: paginationMeta(total, page, limit),
    });
  }),
);

adminWithdrawalsRouter.patch(
  '/:id/review',
  validate({ params: idParamsSchema, body: reviewWithdrawalSchema }),
  asyncHandler(async (req, res) => {
    const store = col(COLLECTIONS.NOTIFICATION);
    const _id = new ObjectId(req.valid.params.id);
    const doc = await store.findOne({ _id, type: WITHDRAWAL_TYPE });
    if (!doc) throw ApiError.notFound('Withdrawal request not found.', 'WITHDRAWAL_NOT_FOUND');

    const { decision, note, transactionRef } = req.valid.body;
    const currentStatus = doc.meta?.status || 'pending';

    if (currentStatus === 'paid' || currentStatus === 'rejected') {
      throw ApiError.conflict(
        `This withdrawal request is already ${currentStatus}.`,
        'INVALID_WITHDRAWAL_STATE',
      );
    }
    if (decision === 'reject' && (!note || note.trim().length < 3)) {
      throw ApiError.unprocessable('Please provide a rejection reason (min 3 characters).', 'VALIDATION_ERROR');
    }

    const now = new Date();
    let nextStatus = currentStatus;
    if (decision === 'approve') nextStatus = 'approved';
    else if (decision === 'mark_paid') nextStatus = 'paid';
    else if (decision === 'reject') nextStatus = 'rejected';

    const sets = {
      read: true,
      'meta.status': nextStatus,
      'meta.adminNote': note || doc.meta?.adminNote || null,
      'meta.transactionRef': transactionRef || doc.meta?.transactionRef || null,
      'meta.reviewedBy': req.auth.name,
      'meta.reviewedAt': now,
    };
    if (nextStatus === 'paid') sets['meta.paidAt'] = now;

    await store.updateOne({ _id }, { $set: sets });
    const fresh = await store.findOne({ _id });

    await notifyUserById(doc.userId, {
      audience: 'seller',
      type: `withdrawal.${nextStatus}`,
      title: `Withdrawal ${nextStatus.replace('_', ' ')}`,
      message:
        nextStatus === 'paid'
          ? `Your payout of $${round2(doc.meta?.amount || 0).toFixed(2)} has been paid${transactionRef ? ` (Ref: ${transactionRef})` : ''}.`
          : nextStatus === 'approved'
            ? `Your withdrawal request of $${round2(doc.meta?.amount || 0).toFixed(2)} was approved and queued for payout.`
            : `Your withdrawal request of $${round2(doc.meta?.amount || 0).toFixed(2)} was rejected: ${note}`,
      link: '/dashboard/seller/earnings',
      meta: { withdrawalId: String(_id), status: nextStatus },
    });

    await logActivity({
      actor: req.auth,
      action: `withdrawal.${nextStatus}`,
      targetType: 'withdrawal',
      targetId: _id,
      title: `Withdrawal ${nextStatus}`,
      message: `${req.auth.name} marked ${doc.meta?.sellerName || 'seller'}'s $${round2(doc.meta?.amount || 0).toFixed(2)} request as ${nextStatus}.`,
    });

    return ok(res, withdrawalView(fresh), { message: `Withdrawal marked as ${nextStatus}.` });
  }),
);
