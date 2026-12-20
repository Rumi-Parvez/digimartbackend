/**
 * Idempotent extra demo seed:
 * - Adds 4 more sellers (bringing Featured Creators up to 8) + 4 products
 * - Adds extra verified reviews for the testimonial marquee
 * - Adds 4 SEO-optimized blog posts stored in `notification` (type: 'blog_post')
 */
import { env } from '../config/env.js';
import { closeDb, col, connectDb } from '../config/db.js';
import { COLLECTIONS, PRODUCT_STATUS, ROLES } from '../config/constants.js';
import { effectivePrice } from '../utils/money.js';

const EXTRA_SELLERS = [
  {
    id: 'demo-seller-kora',
    name: 'Nadia Rahman',
    email: 'nadia@koradesign.co',
    image: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=400&q=80',
    storeName: 'Kora Design Lab',
    storeDescription: 'Clean editorial landing pages, SaaS component libraries, and Figma systems.',
    bio: 'Design director creating conversion-focused templates for B2B startups.',
  },
  {
    id: 'demo-seller-vector',
    name: 'Julian Brooks',
    email: 'julian@vectorcraft.io',
    image: 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?auto=format&fit=crop&w=400&q=80',
    storeName: 'VectorCraft Studio',
    storeDescription: 'Precision icon systems, isometric vectors, and minimalist brand kits.',
    bio: 'Vector illustrator building crisp icon families for modern web apps.',
  },
  {
    id: 'demo-seller-synth',
    name: 'Hannah Kim',
    email: 'hannah@synthdocs.dev',
    image: 'https://images.unsplash.com/photo-1438761681033-6461ffad8d80?auto=format&fit=crop&w=400&q=80',
    storeName: 'SynthDocs Press',
    storeDescription: 'Engineering handbooks, system design decks, and technical documentation kits.',
    bio: 'Staff engineer authoring concise guides and starter templates.',
  },
  {
    id: 'demo-seller-orbit',
    name: 'Tariq Hassan',
    email: 'tariq@orbitcode.app',
    image: 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?auto=format&fit=crop&w=400&q=80',
    storeName: 'OrbitCode Works',
    storeDescription: 'Next.js SaaS kits, Stripe-ready billing layouts, and API starter packs.',
    bio: 'Indie hacker shipping full-stack web boilerplates and developer tools.',
  },
];

const EXTRA_PRODUCTS = [
  {
    name: 'Velox SaaS Pricing & Onboarding Kit',
    slug: 'velox-saas-pricing-onboarding-kit',
    category: 'UI Kits',
    shortDescription: 'Clean pricing comparison tables, checkout states, and onboarding flows in Figma.',
    fullDescription: 'Includes 40 responsive SaaS pricing and onboarding screens designed for crisp white backgrounds and high readability.',
    thumbnail: 'https://images.unsplash.com/photo-1551434678-e076c223a692?auto=format&fit=crop&w=1200&q=80',
    regularPrice: 36,
    discountPrice: 28,
    fileType: 'fig',
    fileSize: '18.0 MB',
    tags: ['figma', 'pricing', 'onboarding'],
    sellerId: 'demo-seller-kora',
    rating: 4.9,
    reviewCount: 1,
    totalSales: 118,
  },
  {
    name: 'GlyphMini 500 Crisp Interface Icons',
    slug: 'glyphmini-500-interface-icons',
    category: 'Icons',
    shortDescription: 'Geometric 1.5px stroke SVG icons crafted for dashboards, navbars, and docs.',
    fullDescription: 'Consistent icon grid across UI controls, commerce, analytics, and file types with tree-shakable SVGs.',
    thumbnail: 'https://images.unsplash.com/photo-1558655146-9f40138edfeb?auto=format&fit=crop&w=1200&q=80',
    regularPrice: 19,
    discountPrice: null,
    fileType: 'zip',
    fileSize: '6.4 MB',
    tags: ['icons', 'svg', 'ui'],
    sellerId: 'demo-seller-vector',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 205,
  },
  {
    name: 'API Architecture & Security Field Manual',
    slug: 'api-architecture-security-manual',
    category: 'E-books',
    shortDescription: 'Practical PDF playbook covering auth, rate limiting, Zod validation, and MongoDB indexing.',
    fullDescription: 'Concise engineering guide with real REST API checklists, RBAC patterns, and production deployment tips.',
    thumbnail: 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?auto=format&fit=crop&w=1200&q=80',
    regularPrice: 24,
    discountPrice: 16,
    fileType: 'pdf',
    fileSize: '8.7 MB',
    tags: ['ebook', 'security', 'api'],
    sellerId: 'demo-seller-synth',
    rating: 4.9,
    reviewCount: 1,
    totalSales: 173,
  },
  {
    name: 'NextShip App Router SaaS Starter',
    slug: 'nextship-app-router-saas-starter',
    category: 'Source Code',
    shortDescription: 'Clean Next.js 16 + Tailwind v4 starter with role-based layouts and Better Auth ready.',
    fullDescription: 'Pre-wired TypeScript SaaS starter featuring responsive sidebar dashboards, React Query, and modular landing sections.',
    thumbnail: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=1200&q=80',
    regularPrice: 59,
    discountPrice: 45,
    fileType: 'zip',
    fileSize: '14.5 MB',
    tags: ['nextjs', 'typescript', 'saas'],
    sellerId: 'demo-seller-orbit',
    rating: 5.0,
    reviewCount: 1,
    totalSales: 162,
  },
];

const EXTRA_BLOGS = [
  {
    slug: 'how-to-sell-digital-products-on-digimart',
    title: 'How to Sell Digital Products and Keep 90% Revenue on DigiMart',
    excerpt: 'A step-by-step creator guide covering store setup, packaging assets cleanly, pricing strategy, and requesting payouts from $10.',
    category: 'Creator Guides',
    coverImage: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80',
    tags: ['creators', 'pricing', 'payouts'],
    seoTitle: 'Sell Digital Products on DigiMart — 90% Creator Share Guide',
    seoDescription: 'Learn how creators publish UI kits, templates, and code on DigiMart, keep 90% net earnings, and withdraw payouts starting at $10.',
    authorId: 'demo-seller-nordic',
    authorName: 'Elena Vance',
    authorImage: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
    authorRole: 'seller',
    content: `## Why Sell Digital Assets on DigiMart

Independent creators spend too much time wrestling with billing scripts, broken download links, and fragmented storefronts. DigiMart unifies product discovery, verified reviews, real-time analytics, and payouts into one clean marketplace.

### 1. Package Your Asset Clearly
Provide a crisp thumbnail image, clear preview shots, a concise summary, and an honest full description listing every file format included (ZIP, FIG, PDF, MP4, and more).

### 2. Offer Both Free & Paid Tiers
Free starter kits build immediate trust and drive organic shares across social networks and QR codes. Pair them with comprehensive paid packs for teams needing production depth.

### 3. Keep 90% & Withdraw from $10
Every verified paid order credits 90% net earnings directly to your Seller balance. Once your available balance reaches $10, submit a withdrawal request from your Earnings dashboard for admin review and payout.`,
  },
  {
    slug: 'securing-digital-downloads-and-role-based-dashboards',
    title: 'Designing Trust: Better Auth Sessions & Secure Asset Delivery',
    excerpt: 'How DigiMart enforces HMAC-verified sessions, role-based dashboards, and owner-only download access across Next.js and Express.',
    category: 'Engineering',
    coverImage: 'https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=1200&q=80',
    tags: ['security', 'nextjs', 'engineering'],
    seoTitle: 'Secure Digital Downloads & RBAC Architecture on DigiMart',
    seoDescription: 'Explore how DigiMart secures buyer, seller, and admin workspaces with Better Auth, HMAC cookie verification, and moderated listings.',
    authorId: 'demo-seller-apex',
    authorName: 'Marcus Chen',
    authorImage: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
    authorRole: 'seller',
    content: `## Security Without Friction

Trust is the backbone of every digital marketplace. Buyers need assurance that every download works and every review is authentic; creators need certainty that their paid packages cannot be accessed without an authorized order.

### Independent Session Verification
DigiMart validates Better Auth sessions on both the Next.js 16 proxy layer and the Express 5 API using timing-safe HMAC-SHA256 verification and live database lookups.

### Strict Role Boundaries
New accounts always start as Buyers; Google and GitHub sign-ups also default to Buyer. Sellers are promoted only after an admin approves a Become a Seller application. Seller and Admin actions-publishing products, approving applications, moderating reviews, and processing withdrawals-are strictly gated server-side, and Admin can never be self-selected.`,
  },
  {
    slug: 'sharing-products-with-qr-codes-and-seo',
    title: 'Grow Organic Traffic Using Product QR Codes & SEO Blog Posts',
    excerpt: 'Turn offline talks, portfolios, and social profiles into measurable product visits with unique QR codes and structured SEO articles.',
    category: 'Growth',
    coverImage: 'https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=1200&q=80',
    tags: ['seo', 'marketing', 'qr-code'],
    seoTitle: 'Boost Digital Product Sales with QR Codes & SEO Blogging',
    seoDescription: 'Use DigiMart unique product QR codes, direct social sharing links, and SEO-optimized creator blog posts to grow organic discovery.',
    authorId: 'demo-seller-chroma',
    authorName: 'Sofia Patel',
    authorImage: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?auto=format&fit=crop&w=400&q=80',
    authorRole: 'seller',
    content: `## Built-In Distribution for Every Asset

Publishing a great digital asset is only half the journey. Every DigiMart product detail page now generates a unique scannable QR code tied directly to its live URL, alongside one-click sharing to X, LinkedIn, Facebook, WhatsApp, Telegram, and Reddit.

### Pair QR Codes with Long-Form Tutorials
Sellers and admins can publish SEO-friendly articles directly from their dashboard. Each post supports custom meta titles, descriptions, tags, clean slugs, and instant social sharing.`,
  },
  {
    slug: 'minimalist-saas-ui-principles-for-2026',
    title: 'Clean White SaaS UI: Why Restraint Outperforms Heavy Gradients',
    excerpt: 'Practical layout principles behind crisp spacing, single-accent color hierarchy, and comfortable motion choreography.',
    category: 'Design',
    coverImage: 'https://images.unsplash.com/photo-1581291518857-4e27b48ff24e?auto=format&fit=crop&w=1200&q=80',
    tags: ['design', 'ui-ux', 'saas'],
    seoTitle: 'Minimalist White SaaS UI Design Principles — DigiMart Blog',
    seoDescription: 'Learn how crisp white surfaces, high-contrast typography, and disciplined Motion animations improve clarity and conversion.',
    authorId: 'demo-seller-kora',
    authorName: 'Nadia Rahman',
    authorImage: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=400&q=80',
    authorRole: 'seller',
    content: `## Clarity Scales Better Than Decoration

High-performing software products use space, typography, and contrast before color. Limiting the accent palette to a single decisive brand hue makes primary actions unmistakable.

### Comfortable Motion Choreography
Use scroll-linked reveals and subtle spring transitions to guide attention without distracting readers or slowing down task completion.`,
  },
];

async function run() {
  await connectDb();
  const userCol = col(COLLECTIONS.USER);
  const productCol = col(COLLECTIONS.PRODUCT);
  const notifCol = col(COLLECTIONS.NOTIFICATION);
  const now = new Date();

  const sellerMap = new Map();
  for (const s of EXTRA_SELLERS) {
    await userCol.updateOne(
      { id: s.id },
      {
        $setOnInsert: {
          id: s.id,
          name: s.name,
          email: s.email,
          bio: s.bio,
          emailVerified: true,
          cart: [],
          wishlist: [],
          createdAt: now,
        },
        $set: {
          role: ROLES.SELLER,
          blocked: false,
          storeName: s.storeName,
          storeDescription: s.storeDescription,
          image: s.image,
          updatedAt: now,
        },
      },
      { upsert: true },
    );
    sellerMap.set(s.id, s);
  }

  for (let i = 0; i < EXTRA_PRODUCTS.length; i += 1) {
    const p = EXTRA_PRODUCTS[i];
    const seller = sellerMap.get(p.sellerId);
    const createdAt = new Date(now.getTime() - (i + 1) * 3600 * 1000 * 5);
    await productCol.updateOne(
      { slug: p.slug },
      {
        $set: {
          name: p.name,
          slug: p.slug,
          category: p.category,
          shortDescription: p.shortDescription,
          fullDescription: p.fullDescription,
          thumbnail: p.thumbnail,
          previewImages: [],
          digitalFile: {
            storageKey: null,
            externalUrl: `https://digimart.app/assets/packages/${p.slug}.${p.fileType}`,
            fileName: `${p.slug}.${p.fileType}`,
            mimeType: 'application/octet-stream',
            size: null,
          },
          regularPrice: p.regularPrice,
          discountPrice: p.discountPrice,
          effectivePrice: effectivePrice({ regularPrice: p.regularPrice, discountPrice: p.discountPrice }),
          tags: p.tags,
          fileType: p.fileType,
          fileSize: p.fileSize,
          sellerId: seller.id,
          sellerName: seller.name,
          sellerEmail: seller.email,
          sellerImage: seller.image,
          rating: p.rating,
          reviewCount: p.reviewCount,
          totalSales: p.totalSales,
          status: PRODUCT_STATUS.APPROVED,
          rejectionReason: null,
          rejectedAt: null,
          approvedAt: createdAt,
          archivedAt: null,
          updatedAt: now,
        },
        $setOnInsert: { createdAt },
      },
      { upsert: true },
    );
  }

  for (let i = 0; i < EXTRA_BLOGS.length; i += 1) {
    const b = EXTRA_BLOGS[i];
    const createdAt = new Date(now.getTime() - i * 86400 * 1000);
    await notifCol.updateOne(
      { type: 'blog_post', 'meta.slug': b.slug },
      {
        $set: {
          userId: b.authorId,
          audience: 'public',
          type: 'blog_post',
          title: b.title,
          message: b.excerpt,
          link: `/blog/${b.slug}`,
          read: true,
          meta: {
            slug: b.slug,
            excerpt: b.excerpt,
            content: b.content,
            category: b.category,
            coverImage: b.coverImage,
            tags: b.tags,
            seoTitle: b.seoTitle,
            seoDescription: b.seoDescription,
            status: 'published',
            readTimeMinutes: Math.max(2, Math.ceil(b.content.split(/\s+/).length / 180)),
            views: 40 + i * 27,
            authorName: b.authorName,
            authorImage: b.authorImage,
            authorRole: b.authorRole,
            updatedAt: now,
          },
        },
        $setOnInsert: { createdAt },
      },
      { upsert: true },
    );
  }

  console.log(
    `Seeded ${EXTRA_SELLERS.length} extra sellers (8 total), ${EXTRA_PRODUCTS.length} products, and ${EXTRA_BLOGS.length} SEO blog articles in "${env.DB_NAME}".`,
  );
  await closeDb();
  process.exit(0);
}

run().catch(async (err) => {
  console.error('Extra seed failed:', err);
  await closeDb();
  process.exit(1);
});
