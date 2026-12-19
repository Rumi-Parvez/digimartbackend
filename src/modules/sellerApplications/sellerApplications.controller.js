import { ObjectId } from 'mongodb';
import { col } from '../../config/db.js';
import { APPLICATION_STATUS, COLLECTIONS, NOTIFICATION_TYPES, ROLES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { logActivity, notifyAdmins, notifyUserById } from '../../utils/notify.js';
import { paging, searchRegex } from '../../utils/validators.js';

function applicationView(app) {
  return {
    id: String(app._id),
    userId: app.userId,
    userEmail: app.userEmail,
    userName: app.userName,
    storeName: app.storeName,
    storeDescription: app.storeDescription,
    phone: app.phone || null,
    website: app.website || null,
    status: app.status,
    rejectionReason: app.rejectionReason ?? null,
    reviewedBy: app.reviewedBy ?? null,
    reviewedByName: app.reviewedByName ?? null,
    reviewedAt: app.reviewedAt ?? null,
    submittedAt: app.submittedAt || app.createdAt,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
  };
}

export const applyAsSeller = asyncHandler(async (req, res) => {
  const { storeName, storeDescription, phone, website } = req.valid.body;
  const user = req.userDoc;
  const appCol = col(COLLECTIONS.SELLER_APPLICATION);
  const existing = await appCol.findOne({ userId: user.id });
  const now = new Date();

  if (existing) {
    if (existing.status === APPLICATION_STATUS.PENDING) {
      throw ApiError.conflict('You already have a pending seller application.', 'APPLICATION_PENDING');
    }
    if (existing.status === APPLICATION_STATUS.APPROVED) {
      throw ApiError.conflict('Your seller application has already been approved.', 'ALREADY_SELLER');
    }
    await appCol.updateOne(
      { _id: existing._id },
      {
        $set: {
          storeName,
          storeDescription,
          phone: phone || null,
          website: website || null,
          userEmail: user.email,
          userName: user.name,
          status: APPLICATION_STATUS.PENDING,
          rejectionReason: null,
          reviewedBy: null,
          reviewedByName: null,
          reviewedAt: null,
          submittedAt: now,
          updatedAt: now,
        },
      },
    );
  } else {
    await appCol.insertOne({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      storeName,
      storeDescription,
      phone: phone || null,
      website: website || null,
      status: APPLICATION_STATUS.PENDING,
      rejectionReason: null,
      reviewedBy: null,
      reviewedByName: null,
      reviewedAt: null,
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  const app = await appCol.findOne({ userId: user.id });

  await notifyAdmins({
    type: NOTIFICATION_TYPES.SELLER_APPLICATION_SUBMITTED,
    title: 'New seller application',
    message: `${user.name} (${user.email}) applied to open "${storeName}".`,
    link: '/dashboard/admin/seller-applications',
    meta: { applicationId: String(app._id), userId: user.id },
  });
  await logActivity({
    actor: req.auth,
    action: 'seller_application.submitted',
    targetType: 'sellerApplication',
    targetId: app._id,
    title: 'Seller application submitted',
    message: `${user.name} applied to become a seller with store "${storeName}".`,
  });

  return ok(res, { application: applicationView(app) }, {
    status: 201,
    message: existing ? 'Seller application resubmitted for review.' : 'Seller application submitted for review.',
  });
});

export const getMyApplication = asyncHandler(async (req, res) => {
  const app = await col(COLLECTIONS.SELLER_APPLICATION).findOne({ userId: req.auth.userId });
  return ok(res, { application: app ? applicationView(app) : null }, { message: 'Application status fetched' });
});

export const adminListApplications = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit, skip } = paging(q, 10);
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.search) {
    const rx = searchRegex(q.search);
    filter.$or = [{ storeName: rx }, { userName: rx }, { userEmail: rx }];
  }
  const appCol = col(COLLECTIONS.SELLER_APPLICATION);
  const [apps, total] = await Promise.all([
    appCol.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
    appCol.countDocuments(filter),
  ]);
  return ok(res, apps.map(applicationView), {
    message: 'Seller applications fetched',
    meta: paginationMeta(total, page, limit),
  });
});

export const adminGetApplication = asyncHandler(async (req, res) => {
  const app = await col(COLLECTIONS.SELLER_APPLICATION).findOne({ _id: new ObjectId(req.valid.params.id) });
  if (!app) throw ApiError.notFound('Seller application not found.', 'APPLICATION_NOT_FOUND');
  return ok(res, applicationView(app), { message: 'Seller application fetched' });
});

export const adminReviewApplication = asyncHandler(async (req, res) => {
  const { action, reason } = req.valid.body;
  const appCol = col(COLLECTIONS.SELLER_APPLICATION);
  const userCol = col(COLLECTIONS.USER);
  const app = await appCol.findOne({ _id: new ObjectId(req.valid.params.id) });
  if (!app) throw ApiError.notFound('Seller application not found.', 'APPLICATION_NOT_FOUND');
  if (app.status !== APPLICATION_STATUS.PENDING) {
    throw ApiError.conflict('This application has already been reviewed.', 'ALREADY_REVIEWED');
  }
  const user = await userCol.findOne({ id: app.userId });
  if (!user) throw ApiError.notFound('Applicant account not found.', 'USER_NOT_FOUND');

  const now = new Date();
  if (action === 'approve') {
    const newRole = user.role === ROLES.ADMIN ? ROLES.ADMIN : ROLES.SELLER;
    await userCol.updateOne(
      { id: user.id },
      {
        $set: {
          role: newRole,
          storeName: app.storeName,
          storeDescription: app.storeDescription,
          ...(app.phone ? { phone: app.phone } : {}),
          ...(app.website ? { website: app.website } : {}),
          sellerProfile: {
            storeName: app.storeName,
            storeDescription: app.storeDescription,
            website: app.website || null,
            approvedAt: now,
          },
          updatedAt: now,
        },
      },
    );
    await appCol.updateOne(
      { _id: app._id },
      {
        $set: {
          status: APPLICATION_STATUS.APPROVED,
          rejectionReason: null,
          reviewedBy: req.auth.userId,
          reviewedByName: req.auth.name,
          reviewedAt: now,
          updatedAt: now,
        },
      },
    );
    await notifyUserById(app.userId, {
      audience: 'seller',
      type: NOTIFICATION_TYPES.SELLER_APPLICATION_APPROVED,
      title: 'Seller application approved',
      message: `Congratulations! "${app.storeName}" is approved. You can now publish and sell digital products.`,
      link: '/dashboard/seller',
      meta: { applicationId: String(app._id) },
    });
    await logActivity({
      actor: req.auth,
      action: 'seller_application.approved',
      targetType: 'sellerApplication',
      targetId: app._id,
      title: 'Seller application approved',
      message: `${req.auth.name} approved ${user.name}'s application for "${app.storeName}" and changed role buyer → seller.`,
      meta: { userId: user.id, role: newRole },
    });
    return ok(res, applicationView({ ...app, status: 'approved', reviewedAt: now }), {
      message: 'Application approved. The user is now a seller.',
    });
  }

  await appCol.updateOne(
    { _id: app._id },
    {
      $set: {
        status: APPLICATION_STATUS.REJECTED,
        rejectionReason: reason,
        reviewedBy: req.auth.userId,
        reviewedByName: req.auth.name,
        reviewedAt: now,
        updatedAt: now,
      },
    },
  );
  await notifyUserById(app.userId, {
    audience: 'buyer',
    type: NOTIFICATION_TYPES.SELLER_APPLICATION_REJECTED,
    title: 'Seller application rejected',
    message: `Your seller application for "${app.storeName}" was rejected. Reason: ${reason}`,
    link: '/dashboard/buyer/apply-seller',
    meta: { applicationId: String(app._id), reason },
  });
  await logActivity({
    actor: req.auth,
    action: 'seller_application.rejected',
    targetType: 'sellerApplication',
    targetId: app._id,
    title: 'Seller application rejected',
    message: `${req.auth.name} rejected ${user.name}'s application for "${app.storeName}". Reason: ${reason}`,
    meta: { userId: user.id, reason },
  });
  return ok(res, applicationView({ ...app, status: 'rejected', rejectionReason: reason, reviewedAt: now }), {
    message: 'Application rejected. The user remains a buyer.',
  });
});
