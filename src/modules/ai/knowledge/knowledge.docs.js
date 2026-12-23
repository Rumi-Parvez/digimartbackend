/**
 * Built-in DigiMart documentation used by the RAG knowledge service.
 * Every statement reflects features that actually exist in this codebase.
 * `version` is bumped whenever the content changes so sync can version chunks.
 */

export const KNOWLEDGE_DOCS = Object.freeze([
  {
    id: 'platform-overview',
    title: 'DigiMart Platform Overview',
    category: 'platform',
    link: '/',
    version: 1,
    content: `DigiMart is a multi-vendor digital product marketplace. Creators (sellers) publish digital assets such as website templates, UI kits, source code, graphics & illustrations, e-books, presentation templates, fonts, icons, audio & music, video assets and marketing assets. Buyers discover, purchase and securely download them. Admins moderate the platform.

There are exactly three account roles: buyer, seller and admin.
- Every new registration (email/password) starts as a buyer.
- A buyer can apply to become a seller from /dashboard/buyer/apply-seller (or /become-seller).
- An admin reviews seller applications and approves or rejects them. Approval upgrades the account to seller.

Business model: sellers earn 90% of each paid sale; DigiMart keeps a 10% commission. Only orders verified as paid (via Stripe checkout/webhook or a $0 free claim) count towards sales and earnings.
Payments: Stripe hosted checkout. Free products (price 0) are settled immediately as verified free orders.
About the AI assistant: DigiMart Intelligence lives at /chat and answers using platform documentation, live authorized tools scoped to your verified role, and general knowledge.`,
  },
  {
    id: 'website-pages',
    title: 'DigiMart Website Pages and Navigation',
    category: 'platform',
    link: '/',
    version: 1,
    content: `Public pages:
- / Homepage: hero search (redirects to /products?search=...), featured products, trending/recent, categories, featured creators, reviews, free assets.
- /products Marketplace catalog: search box, category/file type/price/rating filters, sorting (newest, popular, price low-high, price high-low), pagination. Search matches product name, description, tags AND creator/seller name and store name.
- /products/[slug] Product details: description, preview images, price, rating and reviews, seller link, Add to Cart, Buy Now, Add to Wishlist, Add to Compare, Follow creator.
- /creators and /creators/[id] Creators directory and public seller profile with approved products, follower count and verified badge.
- /categories Category browser.
- /blog and /blog/[slug] Guides written by sellers/admins.
- /chat DigiMart Intelligence AI assistant.
- /cart Cart and /checkout Checkout (apply coupon code, pay with Stripe or claim free products).
- /payment Checkout (Stripe in USD or SSLCommerz in BDT) with a result popup over the page for success/fail/cancel (query ?orderId=...&result=success|fail|cancel); already-paid orders show an already-purchased receipt. Legacy /payment/success, /payment/failed, /payment/cancelled redirect to the popup.
- /login, /register, /signin, /signup Authentication pages.
- /about, /contact, /faq, /help, /features, /use-cases, /careers, /press, /partnerships, /licenses, /privacy-policy, /terms, /refund-policy, /cookies, /copyright Information pages.
- /buyer-guide, /seller-guide, /become-seller Guides.

Dashboards (role-protected):
- Buyer: /dashboard/buyer (overview), /downloads, /purchases, /saved (wishlist), /reviews, /notifications, /profile, /apply-seller.
- Seller: /dashboard/seller (overview), /products, /sales, /earnings, /reviews, /blogs, /notifications, /profile.
- Admin: /dashboard/admin (overview), /users, /products, /seller-applications, /orders, /payments, /withdrawals, /reviews, /blogs, /notifications, /activity, /profile.
- /unauthorized shown when a signed-in user opens a page their role cannot access.`,
  },
  {
    id: 'marketplace-search',
    title: 'Product Search and Discovery',
    category: 'platform',
    link: '/products',
    version: 1,
    content: `Open /products (or use the homepage search). You can search in three ways:
1. Product name — type e.g. "dashboard template".
2. Creator / author / store name — type the seller's name or store name; products by matching sellers are returned.
3. Description or tags — keywords match product descriptions and tags.
Combine the search with filters:
- Category (fixed taxonomy: Website Templates, UI Kits, Source Code, Graphics & Illustrations, E-books, Presentation Templates, Fonts, Icons, Audio & Music, Video Assets, Marketing Assets, Other).
- File type (zip, pdf, psd, fig, etc.), minimum/maximum price, minimum rating.
- Sort by newest, most popular, price low-to-high, price high-to-low.
Only approved products are shown publicly. Clear all filters to reset.
Product details are at /products/[slug]. Use the wishlist (heart) to save products and the compare option to compare up to 3 products side by side (price, category, file type, rating, sales, size).`,
  },
  {
    id: 'buyer-guide',
    title: 'Buyer Guide — Purchases, Checkout, Downloads and Wishlist',
    category: 'buyer',
    link: '/buyer-guide',
    version: 1,
    content: `Buying a product:
1. Sign in (a buyer account). Browse /products and open a product.
2. Click "Add to Cart" or "Buy Now". Sellers cannot buy their own products.
3. Open /cart and review items. If you have a coupon code, enter it at checkout. Prices are always recomputed on the server.
4. Continue to checkout. Paid products use Stripe hosted checkout. Free products ($0) unlock instantly.
5. After Stripe confirms payment through its verified webhook/session check, the order becomes "paid" and your downloads unlock. An order that is still pending/unpaid cannot be downloaded.

Downloads:
- Go to /dashboard/buyer/downloads (or Purchases → Download). Clicking download asks the backend for a short-lived signed URL (about 2 minutes by default). If the link expires, simply click download again to get a fresh one.
- Downloads are only available for products in your paid orders. Another buyer's purchases are never accessible.
- Product update notices from creators appear in your purchases/downloads area so you can re-download the latest version.

Wishlist:
- On a product page click the wishlist button (sign-in required for private data). View saved products at /dashboard/buyer/saved. Add the same product twice is ignored; remove any time.

Compare:
- Add up to 3 products to compare from product cards/details. A comparison bar/page lets you compare price, category, file type, rating, sales and size.

Coupons:
- Coupon codes are created by admins. Enter the code at checkout; the backend validates expiry, usage limits and rules, applies the discount, and prevents repeated use by the same buyer.

Reviews:
- After a completed (paid) purchase you can review the product once from the product page or /dashboard/buyer/reviews. You can edit or delete your own review.

Orders:
- /dashboard/buyer/purchases lists your orders and statuses. Pending unpaid orders can be cancelled by you.`,
  },
  {
    id: 'seller-guide',
    title: 'Seller Guide — Application, Products, Secure File Upload, Sales and Earnings',
    category: 'seller',
    link: '/seller-guide',
    version: 1,
    content: `Becoming a seller:
1. From /dashboard/buyer/apply-seller (or /become-seller) submit your store name, description, phone and optional website/socials.
2. An admin reviews the application. If approved your role becomes seller and the seller dashboard unlocks. If rejected you see the reason and can re-apply.
3. Sellers can optionally submit verification details (business name, website, tax/ID reference, phone, notes). When an admin approves it, a verified badge appears on your public profile.

Publishing a product (/dashboard/seller/products → New Product):
- Provide name, category, file type, price (optional discount price lower than regular price), short/full description, thumbnail URL (or upload), preview images and tags.
- Digital file: choose a file (drag & drop or browse). Supported extensions include zip, rar, 7z, pdf, psd, ai, fig, sketch, xd, epub, mp3, wav, mp4, mov, webm, ttf, otf, docx, pptx, xlsx and common code/text files. Maximum size is 50 MB in the hosted private storage (configurable, enforced by the backend).
- Upload flow: the backend authorizes the upload (verifies your seller role, validates extension/MIME/size and generates a private path), the browser uploads directly to the private Supabase bucket with a short-lived signed upload URL, then the backend verifies the stored object (existence and real size) before attaching it to your product. You can remove or replace a file. Product submission waits for a successful upload when you upload a file.
- Every new or edited product goes to "pending" for admin review. The file itself is never public.

Managing products:
- /dashboard/seller/products lists your products with status (pending, approved, rejected, archived), uploaded file name, size/format and upload status. Edit to resubmit, replace the file, or delete. Products with paid sales are archived instead of deleted.
- Publishing a meaningful product update (changelog entry) notifies buyers who purchased the product, and the update appears in their downloads area.

Sales, earnings, payouts:
- /dashboard/seller/sales shows paid sales with gross, 10% platform commission and 90% net.
- /dashboard/seller/earnings summarizes total earnings and history.
- /withdrawals (seller) lets you request a payout from available balance; admin approves/rejects in /dashboard/admin/withdrawals.

Blogs and followers:
- Publish guides from /dashboard/seller/blogs. Buyers can follow creators; when you publish a new product (approved) or a new blog post, your followers receive a notification.`,
  },
  {
    id: 'admin-guide',
    title: 'Admin Guide — Moderation, Users, Orders, Payments, Coupons and Verification',
    category: 'admin',
    link: '/admin-guide',
    version: 1,
    content: `Admins manage the marketplace from /dashboard/admin:
- Overview (/dashboard/admin): platform statistics aggregated from the database (users, sellers, buyers, products, pending approvals, orders, verified revenue, monthly trends, categories).
- Users (/dashboard/admin/users): search users, view details, change role (buyer/seller/admin) and block/unblock. Guards: you cannot block yourself or demote/block the last active admin.
- Products (/dashboard/admin/products): review pending products, approve, reject with a mandatory reason, archive, or delete. Sellers are notified of decisions.
- Seller applications (/dashboard/admin/seller-applications): approve (upgrades user to seller) or reject with reason.
- Orders (/dashboard/admin/orders) and Payments (/dashboard/admin/payments): read-only views of real order/payment records. There is no endpoint to mark an unpaid order paid — payment status changes only through verified Stripe webhooks/session verification or free $0 settlement.
- Withdrawals (/dashboard/admin/withdrawals): review seller payout requests and approve or reject.
- Reviews (/dashboard/admin/reviews): moderate reviews; deleting requires a reason and recalculates product ratings.
- Blogs (/dashboard/admin/blogs): manage guides.
- Seller verification requests: approve or reject submitted verification info (verified sellers show a badge).
- Coupons: create and manage discount codes with discount type/value, minimum order, expiry date, total usage limit and per-buyer usage limit.
- Notifications and Activity (/dashboard/admin/notifications, /dashboard/admin/activity): admin notifications and the activity audit log of privileged actions.
- AI admin: /api/v1/admin/ai/analytics, /api/v1/admin/ai/health and /api/v1/admin/ai/knowledge/sync support monitoring and knowledge syncing for DigiMart Intelligence.`,
  },
  {
    id: 'faq',
    title: 'DigiMart Frequently Asked Questions',
    category: 'faq',
    link: '/faq',
    version: 1,
    content: `Q: How do I become a seller?
A: Apply at /dashboard/buyer/apply-seller. An admin must approve your application before your role changes to seller.

Q: Why can't I download my purchase?
A: Downloads unlock only after payment is verified. Check /dashboard/buyer/purchases — the order must show "paid". Pending/unpaid orders can be cancelled but not downloaded. If your download link expired (they are short-lived, ~2 minutes), click Download again to get a fresh signed link.

Q: How do I find products by a creator?
A: Type the creator or store name in the /products search box. Search matches product name, descriptions, tags, seller name and store name.

Q: Can I buy my own product?
A: No. Sellers cannot purchase their own products.

Q: How much do sellers earn?
A: Sellers keep 90% of each paid sale; DigiMart's commission is 10%. Earnings only count paid orders.

Q: Are product files public?
A: No. Product files are stored in private storage. Buyers only get temporary signed download URLs after a verified purchase.

Q: How do coupons work?
A: Admins create coupon codes. Enter a valid code at checkout — the server checks expiry, usage limits and per-buyer limits, and applies the discount.

Q: What happens after a seller publishes an update?
A: Buyers who purchased that product receive a notification and can see the update in their purchases/downloads area.

Q: How do I follow a creator?
A: Open a creator's public profile at /creators/[id] and click Follow. You will be notified when they publish a new product or blog post.

Q: Is the AI assistant private to me?
A: Your conversations belong to your account only. The assistant only accesses your own data according to your verified role and never exposes other users' records.`,
  },
  {
    id: 'policies',
    title: 'Policies — Payments, Refunds, Privacy and Licenses',
    category: 'policies',
    link: '/terms',
    version: 1,
    content: `Payments: Checkout uses Stripe hosted payment pages. Orders are marked paid only after Stripe's server-side confirmation (verified webhook event or verified checkout session). Free ($0) products are settled immediately as verified free orders.
Cancellations: Unpaid pending orders can be cancelled by the buyer from their purchases page.
Refunds: Digital products are delivered instantly after purchase. Refund requests are handled according to the published Refund Policy page (/refund-policy); contact support with your order ID. Refunded orders cannot be re-paid and no longer grant download access if a refund is processed.
Privacy: Your account data (name, email, profile info, cart, wishlist, orders, conversations with the AI assistant) is used only to operate the marketplace. Passwords are managed by Better Auth and are never returned by the API. Product files are stored privately and never exposed via public URLs.
Licenses: Digital product licenses are described on /licenses. Buyers receive a personal license to use the purchased asset; reselling or redistributing files is not permitted.
Security: Sessions use signed HTTP-only cookies verified by the backend; roles are enforced server-side; private file downloads require a verified paid purchase.`,
  },
  {
    id: 'troubleshooting',
    title: 'Troubleshooting Common Issues',
    category: 'faq',
    link: '/help',
    version: 1,
    content: `Login/session issues:
- If you are redirected to /login, your session may have expired. Sign in again. Blocked accounts receive "account blocked" and cannot perform authenticated actions.

Checkout issues:
- "Your cart is empty" — add products first.
- "Product is not available for purchase" — the product may be pending, rejected, archived or removed. Browse approved products in /products.
- Coupon rejected — check the code, expiry date, minimum order and whether you already used it the maximum number of times.
- Payment not reflected after paying — wait a few seconds and refresh purchases; payment confirmation depends on Stripe's verified webhook. Never rely on the browser redirect alone.

Upload issues (sellers):
- "Invalid file type" — check the supported extension list.
- "File too large" — files must be at most 50 MB in hosted private storage.
- "Storage is not configured" — the backend operator must configure the storage environment variables.
- Upload failed/interrupted — retry the upload; the form will not submit until the file is verified.

Download issues (buyers):
- "Payment required" — the order is not paid yet.
- "Link expired" — click Download again for a new temporary link.
- "File unavailable" — the seller's file is missing; contact support.

AI assistant:
- If the assistant is temporarily unavailable, retry shortly. It may fall back to a secondary model automatically on technical failures.`,
  },
  {
    id: 'account-security',
    title: 'Account, Roles and Security',
    category: 'platform',
    link: '/privacy-policy',
    version: 1,
    content: `Accounts are authenticated with Better Auth (email + password) and verified on the backend from the session cookie. Roles are buyer, seller and admin and are stored in the database — you cannot change your own role from a profile page or by asking the AI assistant.
Profile: update your name, image, phone and bio from /dashboard/*/profile. Sellers can also edit store name and description. Email, role and blocked status cannot be changed through profile endpoints.
Blocking: administrators can block an account; blocked accounts are rejected on every authenticated request.
The AI assistant (DigiMart Intelligence) enforces the same role rules as the rest of the API. It never accepts a role or user ID supplied in a message, only uses authenticated server-side identity, and only runs read-only tools authorized for your role.`,
  },
]);
