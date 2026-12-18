import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { col } from '../../config/db.js';
import { COLLECTIONS, ROLES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { optionalAuth, verifyRole, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { slugify } from '../../utils/slug.js';
import { logActivity } from '../../utils/notify.js';
import { limitSchema, objectIdSchema, optional, pageSchema, paging, searchRegex } from '../../utils/validators.js';

const BLOG_TYPE = 'blog_post';

const BLOG_STATUS = ['published', 'draft'];

const urlOptional = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? null : v),
  z.union([z.null(), z.string().trim().url('Must be a valid URL').max(600)]).optional(),
);

const tagsPreprocess = z.preprocess((v) => {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    return v.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}, z.array(z.string().trim().min(1).max(32)).max(10));

const createBlogSchema = z
  .object({
    title: z.string().trim().min(5, 'Title must be at least 5 characters').max(140),
    excerpt: z.string().trim().min(10, 'Excerpt must be at least 10 characters').max(320),
    content: z.string().trim().min(40, 'Content must be at least 40 characters').max(30000),
    category: z.string().trim().min(2).max(50).default('Guides'),
    coverImage: urlOptional,
    tags: tagsPreprocess.optional(),
    seoTitle: z.string().trim().max(120).optional(),
    seoDescription: z.string().trim().max(240).optional(),
    status: z.enum(BLOG_STATUS).default('published'),
  })
  .strict();

const updateBlogSchema = z
  .object({
    title: z.string().trim().min(5).max(140).optional(),
    excerpt: z.string().trim().min(10).max(320).optional(),
    content: z.string().trim().min(40).max(30000).optional(),
    category: z.string().trim().min(2).max(50).optional(),
    coverImage: urlOptional,
    tags: tagsPreprocess.optional(),
    seoTitle: z.string().trim().max(120).optional(),
    seoDescription: z.string().trim().max(240).optional(),
    status: z.enum(BLOG_STATUS).optional(),
  })
  .strict();

const listBlogsQuerySchema = z.object({
  search: optional(z.string().trim().min(1).max(100)),
  category: optional(z.string().trim().min(1).max(50)),
  tag: optional(z.string().trim().min(1).max(32)),
  mine: optional(z.enum(['true', 'false'])),
  status: optional(z.enum(BLOG_STATUS)),
  page: optional(pageSchema),
  limit: optional(limitSchema(50, 12)),
});

const slugParamsSchema = z.object({
  slug: z.string().trim().min(1).max(180).regex(/^[a-z0-9-]+$/, 'Invalid blog slug'),
});

const idParamsSchema = z.object({ id: objectIdSchema });

function estimateReadTime(text = '') {
  const words = String(text).trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}

function blogView(doc) {
  const m = doc.meta || {};
  return {
    id: String(doc._id),
    slug: m.slug,
    title: doc.title,
    excerpt: m.excerpt || '',
    content: m.content || '',
    category: m.category || 'Guides',
    coverImage: m.coverImage || null,
    tags: Array.isArray(m.tags) ? m.tags : [],
    seoTitle: m.seoTitle || doc.title,
    seoDescription: m.seoDescription || m.excerpt || '',
    status: m.status || 'published',
    readTimeMinutes: m.readTimeMinutes || estimateReadTime(m.content),
    views: m.views || 0,
    authorId: doc.userId,
    authorName: m.authorName || 'DigiMart Team',
    authorImage: m.authorImage || null,
    authorRole: m.authorRole || 'admin',
    createdAt: doc.createdAt,
    updatedAt: m.updatedAt || doc.createdAt,
  };
}

/** Mounted at /api/v1/blogs */
export const blogsRouter = Router();

blogsRouter.get(
  '/',
  optionalAuth,
  validate({ query: listBlogsQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.valid.query;
    const { page, limit, skip } = paging(q, 12);
    const filter = { type: BLOG_TYPE };

    const isAdmin = req.auth?.role === ROLES.ADMIN;
    if (q.mine === 'true' && req.auth) {
      filter.userId = req.auth.userId;
      if (q.status) filter['meta.status'] = q.status;
    } else if (isAdmin && q.status) {
      filter['meta.status'] = q.status;
    } else if (!isAdmin) {
      filter['meta.status'] = 'published';
    }

    if (q.category) filter['meta.category'] = q.category;
    if (q.tag) filter['meta.tags'] = q.tag;
    if (q.search) {
      const rx = searchRegex(q.search);
      filter.$or = [{ title: rx }, { 'meta.excerpt': rx }, { 'meta.tags': rx }, { 'meta.category': rx }];
    }

    const store = col(COLLECTIONS.NOTIFICATION);
    const [docs, total] = await Promise.all([
      store.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
      store.countDocuments(filter),
    ]);

    return ok(res, docs.map(blogView), {
      message: 'Blogs fetched',
      meta: paginationMeta(total, page, limit),
    });
  }),
);

blogsRouter.get(
  '/:slug',
  optionalAuth,
  validate({ params: slugParamsSchema }),
  asyncHandler(async (req, res) => {
    const store = col(COLLECTIONS.NOTIFICATION);
    const doc = await store.findOne({ type: BLOG_TYPE, 'meta.slug': req.valid.params.slug });
    if (!doc) throw ApiError.notFound('Blog article not found.', 'BLOG_NOT_FOUND');

    const status = doc.meta?.status || 'published';
    const privileged =
      req.auth && (req.auth.role === ROLES.ADMIN || req.auth.userId === doc.userId);
    if (status !== 'published' && !privileged) {
      throw ApiError.notFound('Blog article not found.', 'BLOG_NOT_FOUND');
    }

    // Best-effort view increment
    await store.updateOne({ _id: doc._id }, { $inc: { 'meta.views': 1 } });
    const fresh = { ...doc, meta: { ...(doc.meta || {}), views: (doc.meta?.views || 0) + 1 } };
    return ok(res, blogView(fresh), { message: 'Blog article fetched' });
  }),
);

blogsRouter.post(
  '/',
  verifyToken,
  verifyRole(ROLES.SELLER, ROLES.ADMIN),
  validate({ body: createBlogSchema }),
  asyncHandler(async (req, res) => {
    const b = req.valid.body;
    const now = new Date();
    const baseSlug = slugify(b.title);
    const store = col(COLLECTIONS.NOTIFICATION);

    let slug = baseSlug;
    const exists = await store.findOne({ type: BLOG_TYPE, 'meta.slug': slug });
    if (exists) {
      slug = `${baseSlug}-${Math.random().toString(36).slice(2, 7)}`;
    }

    const doc = {
      userId: req.auth.userId,
      audience: 'public',
      type: BLOG_TYPE,
      title: b.title,
      message: b.excerpt,
      link: `/blog/${slug}`,
      read: true,
      createdAt: now,
      meta: {
        slug,
        excerpt: b.excerpt,
        content: b.content,
        category: b.category || 'Guides',
        coverImage: b.coverImage || null,
        tags: b.tags || [],
        seoTitle: b.seoTitle || b.title,
        seoDescription: b.seoDescription || b.excerpt,
        status: b.status || 'published',
        readTimeMinutes: estimateReadTime(b.content),
        views: 0,
        authorName: req.auth.name,
        authorImage: req.auth.image || null,
        authorRole: req.auth.role,
        updatedAt: now,
      },
    };

    const result = await store.insertOne(doc);
    await logActivity({
      actor: req.auth,
      action: 'blog.created',
      targetType: 'blog',
      targetId: result.insertedId,
      title: 'Blog article published',
      message: `${req.auth.name} created blog "${b.title}".`,
    });

    return ok(res, blogView({ ...doc, _id: result.insertedId }), {
      status: 201,
      message: 'Blog article created successfully.',
    });
  }),
);

blogsRouter.patch(
  '/:id',
  verifyToken,
  verifyRole(ROLES.SELLER, ROLES.ADMIN),
  validate({ params: idParamsSchema, body: updateBlogSchema }),
  asyncHandler(async (req, res) => {
    const store = col(COLLECTIONS.NOTIFICATION);
    const _id = new ObjectId(req.valid.params.id);
    const doc = await store.findOne({ _id, type: BLOG_TYPE });
    if (!doc) throw ApiError.notFound('Blog article not found.', 'BLOG_NOT_FOUND');

    const isOwner = doc.userId === req.auth.userId;
    if (!isOwner && req.auth.role !== ROLES.ADMIN) {
      throw ApiError.notFound('Blog article not found.', 'BLOG_NOT_FOUND');
    }

    const b = req.valid.body;
    const now = new Date();
    const sets = { 'meta.updatedAt': now };
    if (b.title !== undefined) sets.title = b.title;
    if (b.excerpt !== undefined) {
      sets.message = b.excerpt;
      sets['meta.excerpt'] = b.excerpt;
    }
    if (b.content !== undefined) {
      sets['meta.content'] = b.content;
      sets['meta.readTimeMinutes'] = estimateReadTime(b.content);
    }
    if (b.category !== undefined) sets['meta.category'] = b.category;
    if (b.coverImage !== undefined) sets['meta.coverImage'] = b.coverImage;
    if (b.tags !== undefined) sets['meta.tags'] = b.tags;
    if (b.seoTitle !== undefined) sets['meta.seoTitle'] = b.seoTitle;
    if (b.seoDescription !== undefined) sets['meta.seoDescription'] = b.seoDescription;
    if (b.status !== undefined) sets['meta.status'] = b.status;

    await store.updateOne({ _id }, { $set: sets });
    const fresh = await store.findOne({ _id });
    return ok(res, blogView(fresh), { message: 'Blog article updated.' });
  }),
);

blogsRouter.delete(
  '/:id',
  verifyToken,
  verifyRole(ROLES.SELLER, ROLES.ADMIN),
  validate({ params: idParamsSchema }),
  asyncHandler(async (req, res) => {
    const store = col(COLLECTIONS.NOTIFICATION);
    const _id = new ObjectId(req.valid.params.id);
    const doc = await store.findOne({ _id, type: BLOG_TYPE });
    if (!doc) throw ApiError.notFound('Blog article not found.', 'BLOG_NOT_FOUND');

    if (doc.userId !== req.auth.userId && req.auth.role !== ROLES.ADMIN) {
      throw ApiError.notFound('Blog article not found.', 'BLOG_NOT_FOUND');
    }

    await store.deleteOne({ _id });
    await logActivity({
      actor: req.auth,
      action: 'blog.deleted',
      targetType: 'blog',
      targetId: _id,
      title: 'Blog article deleted',
      message: `${req.auth.name} deleted blog "${doc.title}".`,
    });
    return ok(res, { deleted: true, id: String(_id) }, { message: 'Blog article deleted.' });
  }),
);
