# # Digimart API (`digimartbackend`)
 API (`digimartbackend`)

Backend REST API for **# Digimart API (`digimartbackend`)
** — a multi-vendor digital product marketplace where creators sell
templates, UI kits, source code, graphics, e-books and other digital assets.

- **Stack:** Node.js (ESM) · Express 5 · MongoDB native driver · Socket.IO · Zod · Pino · Multer
- **Auth:** verifies [Better Auth](https://www.better-auth.com/) sessions created by the Next.js frontend
  (signed cookie / Bearer token + `session` collection lookup). No separate password store in this API.
- **Database:** MongoDB Atlas (or local) — six application collections: `user`, `product`, `order`,
  `review`, `sellerApplication`, `notification` (plus Better Auth's framework-owned `session`, `account`,
  `verification`).

> Assignment / architecture rules live in [`../AGENTS.md`](../AGENTS.md) and
> [`../docs/ROADMAP.md`](../docs/ROADMAP.md). API, auth and database references are in
> [`../docs/API.md`](../docs/API.md), [`../docs/AUTHENTICATION.md`](../docs/AUTHENTICATION.md) and
> [`../docs/DATABASE.md`](../docs/DATABASE.md).

## Quick start

```bash
cd digimartbackend
npm install
cp .env.example .env      # then fill MONGODB_CLIENT_URL and BETTER_AUTH_SECRET
npm run dev               # http://localhost:5000  (node --watch)
# or
npm start
```

Health check: `GET http://localhost:5000/health`

Promote an already-registered Better Auth user to admin (the user must register through the frontend first):

```bash
npm run seed:admin -- user@example.com
```

Run the integration test suite (uses `DigiMart_DB_test`, never the development database):

```bash
npm test
```

## Environment variables

Validated at boot with Zod — the process exits if required values are missing.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `MONGODB_CLIENT_URL` | yes | — | MongoDB connection string |
| `BETTER_AUTH_SECRET` | yes | — | Must equal the frontend's Better Auth secret (cookie HMAC + download signing) |
| `DATABASE_NAME` | no | `DigiMart_DB` | In `NODE_ENV=test` the API appends `_test` automatically |
| `PORT` | no | `5000` | HTTP port |
| `NODE_ENV` | no | `development` | `development` \| `test` \| `production` |
| `API_PUBLIC_URL` | no | `http://localhost:5000` | Public base URL used in signed download / local image URLs |
| `CORS_ORIGINS` | no | `http://localhost:3000` | Comma-separated allowlist (credentials enabled) |
| `BETTER_AUTH_URL` | no | `http://localhost:3000` | Frontend origin (informational) |
| `AUTH_COOKIE_PREFIX` | no | `better-auth` | Cookie names: `better-auth.session_token`, `__Secure-better-auth.session_token` |
| `LOG_LEVEL` | no | `info` | pino level (`silent` in tests) |
| `STORAGE_DRIVER` | no | `local` | `local` (private disk storage) or `s3` |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | if `s3` | — | Any S3-compatible private bucket |
| `IMGBB_API_KEY` | no | — | When absent, public images are stored under `storage/uploads` and served at `/api/v1/uploads/<file>` |
| `MAX_DIGITAL_FILE_MB` | no | `100` | Max digital product file size |
| `MAX_IMAGE_MB` | no | `5` | Max public image upload size |
| `RATE_LIMIT_MAX` | no | `300` | Global API requests / 15 min / IP (skipped in test) |
| `RATE_LIMIT_WRITE_MAX` | no | `60` | Mutating requests / 15 min / IP (skipped in test) |
| `DOWNLOAD_URL_TTL_SECONDS` | no | `300` | Signed download URL lifetime (30–900s) |

## Deploying on Vercel

Set the Vercel project's **Root Directory** to `digimartbackend`. The package entry points at the default
Express app exported by `src/app.js`, which Vercel serves as a Function; the official integration does not require
a custom build command, output directory, or `vercel.json`. The API routes, body parsing, CORS, error
handler, and lazy MongoDB connection are part of that exported app. The standalone `src/server.js`
continues to start the HTTP and Socket.IO servers for local development.

Configure these values in the Vercel project's Environment Variables for every environment you deploy:

| Variable | Deployment value |
| --- | --- |
| `MONGODB_CLIENT_URL` | Reachable MongoDB Atlas connection string; allow Vercel network access in Atlas |
| `DATABASE_NAME` | Application database name (normally `DigiMart_DB`) |
| `BETTER_AUTH_SECRET` | Same secret configured in the frontend Better Auth app |
| `BETTER_AUTH_URL` | Deployed frontend origin |
| `CORS_ORIGINS` | Comma-separated exact frontend origins, without trailing slashes |
| `API_PUBLIC_URL` | Deployed backend origin, without `/api/v1` |
| `FRONTEND_URL` | Deployed frontend origin used by Stripe redirect URLs |

Set `NEXT_PUBLIC_API_URL` in the frontend deployment to `<API_PUBLIC_URL>/api/v1`. Keep
`NEXT_PUBLIC_API_URL`, `CORS_ORIGINS`, and Better Auth URLs in sync when using preview deployments.
The API's `/health` route does not require MongoDB; database-backed requests connect on demand and
reuse the MongoDB client across warm Function invocations.

For production uploads, set `STORAGE_DRIVER=s3` and all required `S3_*` values for private digital
files, and set `IMGBB_API_KEY` for public images. Vercel's filesystem is temporary, so the local
storage fallback is suitable only for development and disposable uploads. Vercel's request-size limit
also means large multipart uploads may be rejected before the API's configured file-size limit applies;
use direct-to-object-storage uploads for files beyond the platform limit.

Stripe webhooks use `POST /api/v1/payments/webhook`. The raw JSON parser is mounted before JSON parsing;
set `STRIPE_SECRET_KEY` and the matching `STRIPE_WEBHOOK_SECRET` in Vercel, then configure the Stripe
endpoint to use the deployed API URL. Never route this endpoint through middleware that parses or changes
the request body first.

Socket.IO works with the local HTTP server started by `src/server.js`, but Vercel Functions do not keep
the persistent connections it requires. Socket.IO pushes are therefore unavailable on Vercel; use a
separately hosted persistent Socket.IO service or a managed realtime provider if production live events
are required. The REST notification endpoints remain available.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start with `node --watch` |
| `npm start` | Start the server |
| `npm test` | Integration tests (`node --test --test-concurrency=1 "tests/**/*.test.js"`) |
| `npm run seed:admin -- <email>` | Promote a registered user to `admin` |

## Project structure

```
src/
  server.js               entry: connect DB, HTTP server, Socket.IO, graceful shutdown
  app.js                  Express app: helmet, CORS allowlist, pino-http, static uploads, limiters, routes, errors
  routes.js               mounts every router under /api/v1
  config/
    env.js                Zod-validated environment
    constants.js          roles, statuses, categories, file types, commission rate, collection names
    db.js                 Mongo connection + idempotent index creation
  middleware/
    verifyToken.js        verifyToken, optionalAuth, verifyRole/Admin/Seller/Buyer
    validate.js           Zod request validation -> 422 with field errors (req.valid.{body,query,params})
    errorHandler.js       404 + central error handler
    rateLimit.js          global + write rate limiters
    upload.js             multer memory upload (images / product multipart)
  services/
    auth.service.js       Better Auth session resolution, user defaults, safe user views
  sockets/
    index.js              Socket.IO with Better Auth cookie handshake, rooms user:<id> and admin
  utils/                  ApiError, http helpers, validators, tokens, money, slug, storage, notify, logger
  modules/
    auth/                 GET /auth/me, /auth/session
    users/                profile + public seller profile
    uploads/              image upload endpoint
    sellerApplications/   buyer applications + admin approval workflow
    products/             public catalog, seller CRUD, admin moderation
    cart/                 embedded cart (buyer)
    wishlist/             embedded wishlist (any authenticated user)
    orders/               checkout, cancel, paid downloads, signed file streaming, admin orders/payments
    reviews/              purchase-verified reviews + admin moderation
    dashboard/            buyer / seller / admin aggregation analytics
    admin/                overview, user management, activity log
    notifications/        user notification feed
    public/               home, categories, file-types
  scripts/seed-admin.js   promote a registered user to admin
tests/                    Node test runner + supertest integration suite
storage/                  runtime files (git-ignored): private/ digital files, uploads/ public images
```

## Key behaviour

- **Response envelope:** `{ success: true, message, data, meta? }` for success;
  `{ success: false, code, message, errors? }` for errors. Lists return an array in `data` with
  `meta: { page, limit, total, totalPages, hasNext, hasPrev }`.
- **Roles:** exactly `buyer`, `seller`, `admin`. New/invalid roles default to `buyer` (persisted on first
  authenticated request). Role is always read from the database.
- **Identity & money:** client-supplied role, userId, price, status or payment state is never trusted.
  Order prices are recomputed from the `product` collection at checkout.
- **Payments are deferred (Phase 08):** orders are created `pending` / `payment.status: 'unpaid'`. No HTTP
  route can mark an order paid. An internal, idempotent helper `settleOrderAsPaid(orderId, payment)` exists
  in `src/modules/orders/orders.service.js` for the future verified payment callback and for tests. Only
  paid orders increment product `totalSales`, allow downloads, count toward seller/admin revenue and
  unlock reviews.
- **Commission:** 10% platform commission, 90% seller net, computed from paid orders only (`utils/money.js`).
- **Digital files are private:** stored under `storage/private` (git-ignored) or a private S3 bucket.
  Storage keys are never serialized. Buyers of paid orders receive a signed URL valid for ≤ 5 minutes;
  local files are streamed by `GET /api/v1/downloads/file?token=...` and every access is recorded.
- **AI features (Phase 09) are deferred** and not registered.
- **Moderation:** seller product submissions start `pending`; material edits to non-pending products reset
  them to `pending`; rejected products store a reason and can be resubmitted. Deleting a product with paid
  sales archives it instead of deleting it (admin delete cascades).
- **Admin safety:** cannot block self or change own role; the last active admin cannot be blocked or
  demoted; blocking revokes all sessions immediately.
- **Notifications:** in-app notifications plus Socket.IO pushes (`notification:new`, `notification:unread`,
  `activity:new` to admins). Admin activity logs share the `notification` collection
  (`type: 'activity'`, `audience: 'admin'`, `userId: null`) so the six-collection rule holds.

## Socket.IO

Connect to the same HTTP server (`http://localhost:5000`) with `withCredentials: true` so the Better Auth
cookie is sent in the handshake. The handshake resolves the signed cookie with the same verifier as HTTP,
joins `user:<userId>` and, for admins, `admin`. Unauthenticated sockets are rejected.

## Tests

`tests/` contains 17 integration tests covering auth verification, role guards, CORS, seller application
lifecycle, product moderation and catalog rules, cart/wishlist, orders + settlement + signed download
streaming, reviews + moderation, dashboards/analytics aggregations, admin user safety rules, activity
logs, profile whitelisting, home aggregation, uploads and notifications. Each file bootstraps a clean
`DigiMart_DB_test` database and creates Better Auth-shaped user/session documents with real HMAC-signed
cookies.

```bash
npm test
```
