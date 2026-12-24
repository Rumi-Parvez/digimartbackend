import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import {
  COLLECTIONS,
  NOTIFICATION_TYPES,
  ROLES,
} from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { verifyAdmin, verifyRole, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { logActivity, notifyAdmins, notifyUserById } from '../../utils/notify.js';
import { paging, searchRegex } from '../../utils/validators.js';
import {
  adminVerificationsQuerySchema,
  reviewVerificationSchema,
  submitVerificationSchema,
  verificationParamsSchema,
} from './verification.validation.js';

function verificationView(user) {
  const v = user.sellerVerification || null;
  return {
    userId: user.id || String(user._id),
    name: user.name,
    email: user.email,
    image: user.image || null,
    storeName: user.storeName || null,
    sellerVerified: Boolean(user.sellerVerified),
    status: v?.status || 'none',
    legalName: v?.legalName || null,
    businessName: v?.businessName || null,
    documentType: v?.documentType || null,
    documentNumber: v?.documentNumber || null,
    documentUrl: v?.documentUrl || null,
    phone: v?.phone || null,
    website: v?.website || null,
    notes: v?.notes || null,
    submittedAt: v?.submittedAt || null,
    reviewedAt: v?.reviewedAt || null,
    reviewedBy: v?.reviewedBy || null,
    rejectionReason: v?.rejectionReason || null,
  };
}

function userFilterById(userId) {
  const or = [{ id: userId }];
  if (ObjectId.isValid(userId) && /^[a-f0-9]{24}$/i.test(userId)) or.push({ _id: new ObjectId(userId) });
  return { $or: or };
}

/** Seller verification: mounted at /api/v1/seller/verification */
export const sellerVerificationRouter = Router();
sellerVerificationRouter.use(verifyToken, verifyRole('seller'));

sellerVerificationRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = await col(COLLECTIONS.USER).findOne(userFilterById(req.auth.userId));
    if (!user) throw ApiError.notFound('User not found.', 'USER_NOT_FOUND');
    return ok(res, { verification: verificationView(user) }, { message: 'Verification status fetched.' });
  }),
);

sellerVerificationRouter.post(
  '/',
  validate({ body: submitVerificationSchema }),
  asyncHandler(async (req, res) => {
    const user = await col(COLLECTIONS.USER).findOne(userFilterById(req.auth.userId));
    if (!user) throw ApiError.notFound('User not found.', 'USER_NOT_FOUND');
    const current = user.sellerVerification || null;
    if (current?.status === 'pending') {
      throw ApiError.conflict('Your verification request is already under review.', 'VERIFICATION_PENDING');
    }
    if (current?.status === 'approved' || user.sellerVerified === true) {
      throw ApiError.conflict('Your seller account is already verified.', 'ALREADY_VERIFIED');
    }

    const body = req.valid.body;
    const now = new Date();
    const sellerVerification = {
      status: 'pending',
      legalName: body.legalName,
      businessName: body.businessName || null,
      documentType: body.documentType,
      documentNumber: body.documentNumber,
      documentUrl: body.documentUrl,
      phone: body.phone || user.phone || null,
      website: body.website || null,
      notes: body.notes || null,
      submittedAt: now,
      reviewedAt: null,
      reviewedBy: null,
      rejectionReason: null,
    };
    await col(COLLECTIONS.USER).updateOne(
      { _id: user._id },
      { $set: { sellerVerification, sellerVerified: false, updatedAt: now } },
    );
    await notifyAdmins({
      type: NOTIFICATION_TYPES.SELLER_VERIFICATION_SUBMITTED,
      title: 'Seller verification submitted',
      message: `${user.name} (${user.email}) submitted seller verification documents.`,
      link: '/dashboard/admin/verifications',
      meta: { userId: req.auth.userId },
    });
    await logActivity({
      actor: req.auth,
      action: 'seller_verification.submitted',
      targetType: 'user',
      targetId: req.auth.userId,
      title: 'Seller verification submitted',
      message: `${user.name} submitted seller verification documents.`,
    });
    const fresh = await col(COLLECTIONS.USER).findOne({ _id: user._id });
    return ok(res, { verification: verificationView(fresh) }, {
      status: 201,
      message: 'Verification request submitted for review.',
    });
  }),
);

/** Admin verification review: mounted at /api/v1/admin/verifications */
export const adminVerificationsRouter = Router();
adminVerificationsRouter.use(verifyToken, verifyAdmin);

adminVerificationsRouter.get(
  '/',
  validate({ query: adminVerificationsQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.valid.query;
    const { page, limit, skip } = paging(q, 20);
    const filter = { role: ROLES.SELLER };
    if (q.status) filter['sellerVerification.status'] = q.status;
    else filter['sellerVerification.status'] = { $in: ['pending', 'approved', 'rejected'] };
    if (q.search) {
      const rx = searchRegex(q.search);
      filter.$or = [
        { name: rx },
        { email: rx },
        { storeName: rx },
        { 'sellerVerification.legalName': rx },
        { 'sellerVerification.businessName': rx },
      ];
    }
    const users = col(COLLECTIONS.USER);
    const [rows, total] = await Promise.all([
      q.status === 'pending'
        ? users.find(filter).sort({ 'sellerVerification.submittedAt': 1 }).skip(skip).limit(limit).toArray()
        : users.find(filter).sort({ 'sellerVerification.submittedAt': -1 }).skip(skip).limit(limit).toArray(),
      users.countDocuments(filter),
    ]);
    return ok(res, rows.map(verificationView), {
      message: 'Seller verifications fetched',
      meta: paginationMeta(total, page, limit),
    });
  }),
);

adminVerificationsRouter.get(
  '/:userId',
  validate({ params: verificationParamsSchema }),
  asyncHandler(async (req, res) => {
    const user = await col(COLLECTIONS.USER).findOne({
      ...userFilterById(req.valid.params.userId),
      role: ROLES.SELLER,
    });
    if (!user) throw ApiError.notFound('Seller verification not found.', 'VERIFICATION_NOT_FOUND');
    if (!user.sellerVerification) {
      throw ApiError.notFound('Seller verification not found.', 'VERIFICATION_NOT_FOUND');
    }
    return ok(res, verificationView(user), { message: 'Verification fetched.' });
  }),
);

adminVerificationsRouter.patch(
  '/:userId',
  validate({ params: verificationParamsSchema, body: reviewVerificationSchema }),
  asyncHandler(async (req, res) => {
    const user = await col(COLLECTIONS.USER).findOne({
      ...userFilterById(req.valid.params.userId),
      role: ROLES.SELLER,
    });
    if (!user) throw ApiError.notFound('Seller verification not found.', 'VERIFICATION_NOT_FOUND');
    const current = user.sellerVerification;
    if (!current) {
      throw ApiError.notFound('Seller verification not found.', 'VERIFICATION_NOT_FOUND');
    }
    if (current.status !== 'pending') {
      throw ApiError.conflict('Only pending verification requests can be reviewed.', 'INVALID_VERIFICATION_STATE');
    }
    const { action, reason } = req.valid.body;
    const now = new Date();
    const approved = action === 'approve';
    const sellerId = user.id || String(user._id);
    const sellerVerification = {
      ...current,
      status: approved ? 'approved' : 'rejected',
      reviewedAt: now,
      reviewedBy: req.auth.userId,
      rejectionReason: approved ? null : reason,
    };
    await col(COLLECTIONS.USER).updateOne(
      { _id: user._id },
      { $set: { sellerVerification, sellerVerified: approved, updatedAt: now } },
    );
    // Keep the seller verification snapshot on existing order items in sync so order,
    // payment and receipt views show the same server-verified badge state.
    await col(COLLECTIONS.ORDER).updateMany(
      { 'items.sellerId': sellerId },
      { $set: { 'items.$[item].sellerVerified': approved, updatedAt: now } },
      { arrayFilters: [{ 'item.sellerId': sellerId }] },
    );
    await notifyUserById(sellerId, {
      audience: ROLES.SELLER,
      type: approved
        ? NOTIFICATION_TYPES.SELLER_VERIFICATION_APPROVED
        : NOTIFICATION_TYPES.SELLER_VERIFICATION_REJECTED,
      title: approved ? 'Seller verification approved' : 'Seller verification rejected',
      message: approved
        ? 'Your seller account is now verified. A verified badge is shown on your public store.'
        : `Your verification request was rejected. Reason: ${reason}`,
      link: '/dashboard/seller/verification',
      meta: { approved, reason: approved ? null : reason },
    });
    await logActivity({
      actor: req.auth,
      action: approved ? 'seller_verification.approved' : 'seller_verification.rejected',
      targetType: 'user',
      targetId: user.id || String(user._id),
      title: approved ? 'Seller verification approved' : 'Seller verification rejected',
      message: approved
        ? `${req.auth.name} approved seller verification for ${user.name}.`
        : `${req.auth.name} rejected seller verification for ${user.name}. Reason: ${reason}`,
      meta: { approved, reason: approved ? null : reason },
    });
    const fresh = await col(COLLECTIONS.USER).findOne({ _id: user._id });
    return ok(res, verificationView(fresh), {
      message: approved ? 'Seller verified successfully.' : 'Verification request rejected.',
    });
  }),
);
