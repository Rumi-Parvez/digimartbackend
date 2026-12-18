/**
 * Idempotent development seed for DigiMart_DB.
 * Populates demo sellers, buyers, approved products across ALL 12 categories
 * (including both FREE $0 and PAID assets), and sample verified reviews.
 *
 * Usage: npm run seed:demo
 */
import { env } from '../config/env.js';
import { closeDb, col, connectDb } from '../config/db.js';
import { COLLECTIONS, PRODUCT_STATUS, ROLES } from '../config/constants.js';
import { effectivePrice } from '../utils/money.js';

const DEMO_SELLERS = [
  {
    id: 'demo-seller-nordic',
    name: 'Elena Vance',
    email: 'elena@nordickit.io',
    image: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=400&q=80',
    role: ROLES.SELLER,
    blocked: false,
    storeName: 'NordicUI Studio',
    storeDescription: 'Clean SaaS design systems, Next.js starter templates, and minimalist UI kits.',
    bio: 'Principal product designer crafting production UI kits and web templates.',
  },
  {
    id: 'demo-seller-apex',
    name: 'Marcus Chen',
    email: 'marcus@apexstack.dev',
    image: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
    role: ROLES.SELLER,
    blocked: false,
    storeName: 'ApexStack Labs',
    storeDescription: 'Full-stack TypeScript boilerplates, APIs, and developer playbooks.',
    bio: 'Full-stack engineer building fast, maintainable SaaS starter kits.',
  },
  {
    id: 'demo-seller-chroma',
    name: 'Sofia Patel',
    email: 'sofia@chromatype.co',
    image: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?auto=format&fit=crop&w=400&q=80',
    role: ROLES.SELLER,
    blocked: false,
    storeName: 'Chroma Foundry',
    storeDescription: 'Editorial typography, vector icon sets, presentation decks, and motion packs.',
    bio: 'Brand & motion designer shipping visual asset libraries for global startups.',
  },
  {
    id: 'demo-seller-pulse',
    name: 'Liam Carter',
    email: 'liam@pulseaudio.studio',
    image: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=400&q=80',
    role: ROLES.SELLER,
    blocked: false,
    storeName: 'Pulse Media Lab',
    storeDescription: 'Royalty-free UI audio packs, product launch video templates, and growth kits.',
    bio: 'Sound and motion director creating digital media packs for SaaS launches.',
  },
];

const DEMO_BUYERS = [
  {
    id: 'demo-buyer-alex',
    name: 'Alex Morgan',
    email: 'alex.morgan@demo.digimart.app',
    image: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=400&q=80',
    role: ROLES.BUYER,
    blocked: false,
  },
  {
    id: 'demo-buyer-daniel',
    name: 'Daniel Park',
    email: 'daniel.park@demo.digimart.app',
    image: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=400&q=80',
    role: ROLES.BUYER,
    blocked: false,
  },
  {
    id: 'demo-buyer-maya',
    name: 'Maya Lin',
    email: 'maya.lin@demo.digimart.app',
    image: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=400&q=80',
    role: ROLES.BUYER,
    blocked: false,
  },
];

const DEMO_PRODUCTS = [
  // 1. Website Templates (Paid + Free)
  {
    name: 'Aura SaaS Next.js Landing & App Template',
    slug: 'aura-saas-nextjs-template',
    category: 'Website Templates',
    shortDescription: 'Minimalist white-first SaaS template built with Next.js, Tailwind v4, and modular sections.',
    fullDescription: 'Aura SaaS is a production-ready Next.js App Router template featuring 14 responsive sections, pricing tables, docs layout, and SEO metadata out of the box.',
    thumbnail: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80',
    previewImages: ['https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=1200&q=80'],
    regularPrice: 49,
    discountPrice: 39,
    fileType: 'zip',
    fileSize: '18.4 MB',
    tags: ['nextjs', 'saas', 'tailwind', 'landing'],
    sellerId: 'demo-seller-nordic',
    rating: 4.9,
    reviewCount: 2,
    totalSales: 142,
  },
  {
    name: 'MonoStarter Free Portfolio Template',
    slug: 'monostarter-free-portfolio-template',
    category: 'Website Templates',
    shortDescription: 'Free responsive personal portfolio and case-study template for designers and engineers.',
    fullDescription: 'Clean typography-driven HTML/Next.js portfolio starter with dark/light tokens, project cards, and fast static export.',
    thumbnail: 'https://images.unsplash.com/photo-1507238691740-187a5b1d37b8?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'zip',
    fileSize: '4.2 MB',
    tags: ['free', 'portfolio', 'template'],
    sellerId: 'demo-seller-nordic',
    rating: 4.7,
    reviewCount: 1,
    totalSales: 310,
  },

  // 2. UI Kits (Paid + Free)
  {
    name: 'Kinetix Dashboard & Analytics UI Kit',
    slug: 'kinetix-dashboard-ui-kit',
    category: 'UI Kits',
    shortDescription: '120+ modular Figma & React dashboard screens, charts, data tables, and navigation patterns.',
    fullDescription: 'Designed for modern B2B SaaS products. Includes auto-layout Figma components, responsive breakpoints, KPI cards, and clean form states.',
    thumbnail: 'https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=1200&q=80',
    previewImages: ['https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1200&q=80'],
    regularPrice: 59,
    discountPrice: 44,
    fileType: 'fig',
    fileSize: '42.0 MB',
    tags: ['figma', 'dashboard', 'ui-kit', 'analytics'],
    sellerId: 'demo-seller-nordic',
    rating: 4.9,
    reviewCount: 2,
    totalSales: 198,
  },
  {
    name: 'BaseForm Free Wireframe UI Kit',
    slug: 'baseform-free-wireframe-ui-kit',
    category: 'UI Kits',
    shortDescription: 'Free Figma wireframe kit with 45 essential SaaS components for rapid product scoping.',
    fullDescription: 'Kickstart product discovery with clean wireframe cards, navigation bars, modals, and auth flows ready to duplicate in Figma.',
    thumbnail: 'https://images.unsplash.com/photo-1581291518857-4e27b48ff24e?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'fig',
    fileSize: '9.5 MB',
    tags: ['free', 'wireframe', 'figma'],
    sellerId: 'demo-seller-nordic',
    rating: 4.6,
    reviewCount: 1,
    totalSales: 420,
  },

  // 3. Source Code (Paid + Free)
  {
    name: 'ForgeAPI Multi-Tenant Node + MongoDB Boilerplate',
    slug: 'forgeapi-node-mongodb-boilerplate',
    category: 'Source Code',
    shortDescription: 'Production Express 5 REST API with Zod validation, RBAC auth middleware, and aggregation pipelines.',
    fullDescription: 'Save weeks of backend setup with pre-configured rate limiting, Helmet security headers, structured Pino logging, and test suites.',
    thumbnail: 'https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 69,
    discountPrice: 54,
    fileType: 'zip',
    fileSize: '12.1 MB',
    tags: ['nodejs', 'express', 'mongodb', 'api'],
    sellerId: 'demo-seller-apex',
    rating: 5.0,
    reviewCount: 2,
    totalSales: 164,
  },
  {
    name: 'ZodForm Free React Hook Form Starter',
    slug: 'zodform-free-react-starter',
    category: 'Source Code',
    shortDescription: 'Free accessible TypeScript form validation utilities and reusable field wrappers.',
    fullDescription: 'Lightweight TypeScript helper collection for React Hook Form + Zod v4 with inline error formatting and keyboard support.',
    thumbnail: 'https://images.unsplash.com/photo-1516116216624-53e697fedbea?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'zip',
    fileSize: '1.8 MB',
    tags: ['free', 'typescript', 'react', 'zod'],
    sellerId: 'demo-seller-apex',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 275,
  },

  // 4. Graphics & Illustrations (Paid + Free)
  {
    name: 'Isometric Cloud & SaaS 3D Illustration Pack',
    slug: 'isometric-saas-3d-illustrations',
    category: 'Graphics & Illustrations',
    shortDescription: '40 high-resolution transparent PNG & vector illustrations tailored for SaaS hero sections.',
    fullDescription: 'Crisp studio-lit SaaS graphics covering analytics, security, cloud storage, and team collaboration in 4K resolution.',
    thumbnail: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 34,
    discountPrice: 24,
    fileType: 'ai',
    fileSize: '86.0 MB',
    tags: ['illustrations', '3d', 'saas', 'vector'],
    sellerId: 'demo-seller-chroma',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 112,
  },
  {
    name: 'Abstract Grid Patterns Free Pack',
    slug: 'abstract-grid-patterns-free',
    category: 'Graphics & Illustrations',
    shortDescription: 'Free pack of 16 seamless geometric grid and dot textures in SVG and PNG.',
    fullDescription: 'Minimalist background accents designed for modern white-surface interfaces, decks, and product cards.',
    thumbnail: 'https://images.unsplash.com/photo-1557683316-973673baf926?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'psd',
    fileSize: '14.0 MB',
    tags: ['free', 'textures', 'patterns'],
    sellerId: 'demo-seller-chroma',
    rating: 4.5,
    reviewCount: 0,
    totalSales: 215,
  },

  // 5. E-books (Paid + Free)
  {
    name: 'Scaling TypeScript Monorepos Handbook',
    slug: 'scaling-typescript-monorepos-ebook',
    category: 'E-books',
    shortDescription: '180-page engineering guide on workspace architecture, caching, CI pipelines, and testing.',
    fullDescription: 'Practical patterns distilled from production Next.js and Node.js teams, complete with architecture diagrams and checklist templates.',
    thumbnail: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 29,
    discountPrice: 19,
    fileType: 'pdf',
    fileSize: '11.4 MB',
    tags: ['ebook', 'typescript', 'architecture'],
    sellerId: 'demo-seller-apex',
    rating: 4.9,
    reviewCount: 1,
    totalSales: 189,
  },
  {
    name: 'SaaS Launch Checklist Free Field Guide',
    slug: 'saas-launch-checklist-free-guide',
    category: 'E-books',
    shortDescription: 'Free 35-page launch readiness guide covering auth, security headers, and onboarding.',
    fullDescription: 'Actionable pre-launch checklist for solo founders and indie engineering teams shipping web apps.',
    thumbnail: 'https://images.unsplash.com/photo-1456324504439-367cee3b3c32?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'epub',
    fileSize: '3.1 MB',
    tags: ['free', 'checklist', 'saas'],
    sellerId: 'demo-seller-apex',
    rating: 4.7,
    reviewCount: 1,
    totalSales: 390,
  },

  // 6. Presentation Templates (Paid + Free)
  {
    name: 'Series-A Investor Pitch Deck Template',
    slug: 'series-a-investor-pitch-deck',
    category: 'Presentation Templates',
    shortDescription: '48 clean editorial slides for SaaS traction, unit economics, market sizing, and product demos.',
    fullDescription: 'Structured investor storytelling deck compatible with PowerPoint and Keynote, featuring editable charts and KPI layouts.',
    thumbnail: 'https://images.unsplash.com/photo-1542744173-8e7e53415bb0?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 32,
    discountPrice: null,
    fileType: 'pptx',
    fileSize: '26.5 MB',
    tags: ['pitch-deck', 'slides', 'startup'],
    sellerId: 'demo-seller-chroma',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 130,
  },
  {
    name: 'Minimal Weekly Sprint Review Free Slides',
    slug: 'minimal-sprint-review-free-slides',
    category: 'Presentation Templates',
    shortDescription: 'Free 15-slide clean deck for product demos, roadmap reviews, and team standups.',
    fullDescription: 'Crisp black-and-white slide layouts with orange highlight blocks for engineering and design teams.',
    thumbnail: 'https://images.unsplash.com/photo-1517245386807-bb43f82c33c4?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'pptx',
    fileSize: '6.8 MB',
    tags: ['free', 'slides', 'product'],
    sellerId: 'demo-seller-chroma',
    rating: 4.6,
    reviewCount: 0,
    totalSales: 204,
  },

  // 7. Fonts (Paid + Free)
  {
    name: 'Sora Grotesk Pro Variable Font Family',
    slug: 'sora-grotesk-pro-font-family',
    category: 'Fonts',
    shortDescription: 'Geometric neo-grotesk typeface with 9 weights, italics, and tabular numerals for UI.',
    fullDescription: 'Engineered for high legibility in dashboards, financial tables, and crisp editorial headlines. Includes OTF and TTF formats.',
    thumbnail: 'https://images.unsplash.com/photo-1561070791-2526d30994b5?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 38,
    discountPrice: 28,
    fileType: 'otf',
    fileSize: '7.4 MB',
    tags: ['font', 'typography', 'ui'],
    sellerId: 'demo-seller-chroma',
    rating: 4.9,
    reviewCount: 1,
    totalSales: 96,
  },
  {
    name: 'JetMono Light Free Coding Font',
    slug: 'jetmono-light-free-font',
    category: 'Fonts',
    shortDescription: 'Free monospaced display & code font with clear zero/O distinction.',
    fullDescription: 'Designed for code snippets, API docs, and developer terminals. Free for personal and commercial use.',
    thumbnail: 'https://images.unsplash.com/photo-1515378791036-0648a3ef77b2?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'ttf',
    fileSize: '2.1 MB',
    tags: ['free', 'monospace', 'font'],
    sellerId: 'demo-seller-chroma',
    rating: 4.7,
    reviewCount: 0,
    totalSales: 260,
  },

  // 8. Icons (Paid + Free)
  {
    name: 'LinearCore 1,200+ SaaS Interface Icons',
    slug: 'linearcore-saas-icons',
    category: 'Icons',
    shortDescription: 'Pixel-perfect 24px grid icons in Figma and SVG across 18 product categories.',
    fullDescription: 'Consistent 1.5px stroke icons for navigation, billing, security, analytics, and commerce interfaces.',
    thumbnail: 'https://images.unsplash.com/photo-1586717791821-3f44a563fa4c?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 24,
    discountPrice: 18,
    fileType: 'fig',
    fileSize: '15.2 MB',
    tags: ['icons', 'svg', 'figma'],
    sellerId: 'demo-seller-nordic',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 155,
  },
  {
    name: 'Essential Micro Icons Free Set',
    slug: 'essential-micro-icons-free',
    category: 'Icons',
    shortDescription: 'Free set of 120 crisp 16px utility icons for buttons, badges, and tables.',
    fullDescription: 'Lightweight SVG and Figma component set ideal for compact SaaS toolbars and dashboard tables.',
    thumbnail: 'https://images.unsplash.com/photo-1611162617474-5b21e879e113?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'zip',
    fileSize: '1.4 MB',
    tags: ['free', 'icons', 'svg'],
    sellerId: 'demo-seller-nordic',
    rating: 4.6,
    reviewCount: 0,
    totalSales: 340,
  },

  // 9. Audio & Music (Paid + Free)
  {
    name: 'Ambient Focus & Product Demo Audio Pack',
    slug: 'ambient-focus-product-audio-pack',
    category: 'Audio & Music',
    shortDescription: '20 royalty-free minimal electronic tracks for SaaS launch videos and product walkthroughs.',
    fullDescription: 'Mastered 320kbps MP3 stems with seamless loop edits tailored for modern software demo reels.',
    thumbnail: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 27,
    discountPrice: null,
    fileType: 'mp3',
    fileSize: '94.0 MB',
    tags: ['audio', 'soundtrack', 'demo'],
    sellerId: 'demo-seller-pulse',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 88,
  },
  {
    name: 'Micro UI Sound Effects Free Kit',
    slug: 'micro-ui-sfx-free-kit',
    category: 'Audio & Music',
    shortDescription: 'Free pack of 35 subtle notification chimes, clicks, and success cues for web apps.',
    fullDescription: 'Clean, non-intrusive tactile UI audio cues ready for interactive web and mobile products.',
    thumbnail: 'https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'mp3',
    fileSize: '8.2 MB',
    tags: ['free', 'sfx', 'ui-audio'],
    sellerId: 'demo-seller-pulse',
    rating: 4.7,
    reviewCount: 0,
    totalSales: 195,
  },

  // 10. Video Assets (Paid + Free)
  {
    name: 'SaaS Product Launch Motion Reel Pack',
    slug: 'saas-product-launch-motion-pack',
    category: 'Video Assets',
    shortDescription: '4K smooth UI scroll mockups, kinetic typography, and clean white transition overlays.',
    fullDescription: 'Showcase your web app features in crisp 60fps MP4 clips with modular frame sequences.',
    thumbnail: 'https://images.unsplash.com/photo-1574717024653-61fd2cf4d44d?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 45,
    discountPrice: 35,
    fileType: 'mp4',
    fileSize: '180 MB',
    tags: ['video', 'motion', 'launch'],
    sellerId: 'demo-seller-pulse',
    rating: 4.9,
    reviewCount: 1,
    totalSales: 104,
  },
  {
    name: 'Minimal Screen Frame Overlay Free Clip',
    slug: 'minimal-screen-frame-free-clip',
    category: 'Video Assets',
    shortDescription: 'Free 1080p browser frame intro and cursor highlight animation for feature demos.',
    fullDescription: 'Drop your screen capture into this clean white browser frame template for quick changelog videos.',
    thumbnail: 'https://images.unsplash.com/photo-1536240478700-b869070f9279?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'mp4',
    fileSize: '22.0 MB',
    tags: ['free', 'video', 'overlay'],
    sellerId: 'demo-seller-pulse',
    rating: 4.5,
    reviewCount: 0,
    totalSales: 170,
  },

  // 11. Marketing Assets (Paid + Free)
  {
    name: 'ProductHunt & Social Launch Banner Kit',
    slug: 'producthunt-social-launch-kit',
    category: 'Marketing Assets',
    shortDescription: '50+ clean announcement cards, OpenGraph templates, and feature comparison graphics.',
    fullDescription: 'Consistent launch visuals sized for ProductHunt, X, LinkedIn, and blog headers in Figma & PSD.',
    thumbnail: 'https://images.unsplash.com/photo-1432888498266-38ffec3eaf0a?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 22,
    discountPrice: 16,
    fileType: 'fig',
    fileSize: '19.0 MB',
    tags: ['marketing', 'social', 'launch'],
    sellerId: 'demo-seller-chroma',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 121,
  },
  {
    name: 'Changelog Newsletter Free Layout Pack',
    slug: 'changelog-newsletter-free-pack',
    category: 'Marketing Assets',
    shortDescription: 'Free responsive HTML & Figma newsletter templates for monthly product updates.',
    fullDescription: 'Minimalist white newsletter blocks built for crisp release notes and feature announcements.',
    thumbnail: 'https://images.unsplash.com/photo-1553877522-43269d4ea984?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'zip',
    fileSize: '3.6 MB',
    tags: ['free', 'newsletter', 'marketing'],
    sellerId: 'demo-seller-chroma',
    rating: 4.6,
    reviewCount: 0,
    totalSales: 230,
  },

  // 12. Other (Paid + Free)
  {
    name: 'SaaS Metrics & Unit Economics Spreadsheet',
    slug: 'saas-metrics-economics-spreadsheet',
    category: 'Other',
    shortDescription: 'Interactive MRR, churn, CAC/LTV, and runway forecasting workbook for founders.',
    fullDescription: 'Pre-built financial formulas and cohort tabs in XLSX format to model 24-month SaaS growth.',
    thumbnail: 'https://images.unsplash.com/photo-1554224155-6726b3ff858f?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 19,
    discountPrice: null,
    fileType: 'xlsx',
    fileSize: '1.9 MB',
    tags: ['finance', 'saas', 'spreadsheet'],
    sellerId: 'demo-seller-apex',
    rating: 4.8,
    reviewCount: 1,
    totalSales: 147,
  },
  {
    name: 'Product PRD & Spec Free Notion/Docx Template',
    slug: 'product-prd-spec-free-template',
    category: 'Other',
    shortDescription: 'Free structured product requirements document template for engineering and design alignment.',
    fullDescription: 'Includes problem statement, scope boundaries, API contract tables, and rollout checklist.',
    thumbnail: 'https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?auto=format&fit=crop&w=1200&q=80',
    previewImages: [],
    regularPrice: 0,
    discountPrice: null,
    fileType: 'docx',
    fileSize: '0.8 MB',
    tags: ['free', 'prd', 'template'],
    sellerId: 'demo-seller-apex',
    rating: 4.7,
    reviewCount: 0,
    totalSales: 280,
  },
];

const DEMO_REVIEWS = [
  {
    slug: 'aura-saas-nextjs-template',
    buyerId: 'demo-buyer-alex',
    rating: 5,
    comment: 'Super clean code structure and crisp white UI. Saved our team at least two weeks of frontend setup.',
  },
  {
    slug: 'kinetix-dashboard-ui-kit',
    buyerId: 'demo-buyer-daniel',
    rating: 5,
    comment: 'Every chart and table component translates smoothly to React. Best Figma kit we bought this year.',
  },
  {
    slug: 'forgeapi-node-mongodb-boilerplate',
    buyerId: 'demo-buyer-maya',
    rating: 5,
    comment: 'Rock-solid Zod validation and MongoDB aggregation examples. Well documented and easy to extend.',
  },
  {
    slug: 'saas-product-launch-motion-pack',
    buyerId: 'demo-buyer-alex',
    rating: 5,
    comment: 'Used these motion frames for our product announcement—looks like a top-tier studio reel.',
  },
  {
    slug: 'scaling-typescript-monorepos-ebook',
    buyerId: 'demo-buyer-daniel',
    rating: 5,
    comment: 'Concise, practical, and zero fluff. The workspace caching chapter immediately improved our CI.',
  },
  {
    slug: 'monostarter-free-portfolio-template',
    buyerId: 'demo-buyer-maya',
    rating: 5,
    comment: 'Incredible free resource. Responsive out of the box and super easy to customize.',
  },
];

async function run() {
  await connectDb();
  const userCol = col(COLLECTIONS.USER);
  const productCol = col(COLLECTIONS.PRODUCT);
  const reviewCol = col(COLLECTIONS.REVIEW);
  const now = new Date();

  const sellerMap = new Map();
  for (const s of DEMO_SELLERS) {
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

  const buyerMap = new Map();
  for (const b of DEMO_BUYERS) {
    await userCol.updateOne(
      { id: b.id },
      {
        $setOnInsert: {
          id: b.id,
          name: b.name,
          email: b.email,
          role: b.role,
          blocked: b.blocked,
          emailVerified: true,
          cart: [],
          wishlist: [],
          createdAt: now,
        },
        $set: { updatedAt: now, image: b.image },
      },
      { upsert: true },
    );
    buyerMap.set(b.id, b);
  }

  const productIdBySlug = new Map();
  for (let i = 0; i < DEMO_PRODUCTS.length; i += 1) {
    const p = DEMO_PRODUCTS[i];
    const seller = sellerMap.get(p.sellerId);
    const createdAt = new Date(now.getTime() - (DEMO_PRODUCTS.length - i) * 3600 * 1000 * 6);
    const doc = {
      name: p.name,
      slug: p.slug,
      category: p.category,
      shortDescription: p.shortDescription,
      fullDescription: p.fullDescription,
      thumbnail: p.thumbnail,
      previewImages: p.previewImages,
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
    };

    await productCol.updateOne(
      { slug: p.slug },
      {
        $set: doc,
        $setOnInsert: { createdAt },
      },
      { upsert: true },
    );
    const saved = await productCol.findOne({ slug: p.slug }, { projection: { _id: 1, sellerId: 1 } });
    productIdBySlug.set(p.slug, { id: String(saved._id), sellerId: saved.sellerId });
  }

  for (let i = 0; i < DEMO_REVIEWS.length; i += 1) {
    const r = DEMO_REVIEWS[i];
    const prod = productIdBySlug.get(r.slug);
    const buyer = buyerMap.get(r.buyerId);
    if (!prod || !buyer) continue;
    await reviewCol.updateOne(
      { productId: prod.id, buyerId: buyer.id },
      {
        $set: {
          sellerId: prod.sellerId,
          buyerName: buyer.name,
          buyerImage: buyer.image,
          rating: r.rating,
          comment: r.comment,
          updatedAt: now,
        },
        $setOnInsert: {
          productId: prod.id,
          buyerId: buyer.id,
          createdAt: new Date(now.getTime() - (DEMO_REVIEWS.length - i) * 3600 * 1000 * 12),
        },
      },
      { upsert: true },
    );
  }

  console.log(
    `Seeded ${DEMO_SELLERS.length} sellers, ${DEMO_BUYERS.length} buyers, ${DEMO_PRODUCTS.length} free & paid products across 12 categories, and ${DEMO_REVIEWS.length} reviews in "${env.DB_NAME}".`,
  );
  await closeDb();
  process.exit(0);
}

run().catch(async (err) => {
  console.error('Demo seed failed:', err);
  await closeDb();
  process.exit(1);
});
