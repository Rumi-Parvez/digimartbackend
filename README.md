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
| `MONGODB_MAX_POOL_SIZE` | no | `10` | Per-instance connection pool size (keep small on serverless) |
| `MONGODB_MIN_POOL_SIZE` | no | `0` | Minimum pooled connections (0 lets serverless instances idle down) |
| `DB_CONNECT_TIMEOUT_MS` | no | `8000` | Server selection timeout — fail fast instead of hanging |
| `DB_INDEX_SYNC` | no | `true` | Create/verify indexes on first connection (conflicts are tolerated) |
| `PORT` | no | `5000` | HTTP port (local server only; Vercel ignores it) |
| `NODE_ENV` | no | `development` | `development` \| `test` \| `production` |
| `API_PUBLIC_URL` | no | derived | Public base URL of this backend (no `/api/v1`). On Vercel it is derived from `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` when omitted |
| `CORS_ORIGINS` | no | `FRONTEND_URL` / `BETTER_AUTH_URL` | Comma-separated allowlist (credentials enabled). Supports `*` wildcards such as `https://app-*.vercel.app`; `BETTER_AUTH_URL` and `FRONTEND_URL` are always included |
| `BETTER_AUTH_URL` | no | `http://localhost:3000` | Frontend origin (informational) |
| `FRONTEND_URL` | no | first CORS origin | Frontend origin used for Stripe success/cancel redirects |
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
| `STRIPE_SECRET_KEY` | no | — | Enables hosted Stripe Checkout (`/api/v1/payments/*`) |
| `STRIPE_PUBLISHABLE_KEY` | no | — | Optional, exposed through `GET /api/v1/payments/config` |
| `STRIPE_WEBHOOK_SECRET` | no | — | Verifies `Stripe-Signature` on `POST /api/v1/payments/webhook` |

Values are trimmed and unquoted automatically, and bare hosts (`my-api.vercel.app`) are normalised to `https://…`, so pasting a URL without a scheme no longer crashes every request at boot.

## Deploying on Vercel

Vercel detects Express automatically from the default export in [`src/app.js`](src/app.js) — this is the
entry Vercel builds into a single Function. [`src/server.js`](src/server.js) re-exports the same app and only
opens an HTTP listener (plus Socket.IO) when executed directly, so whichever entry Vercel resolves it serves
the API without binding a port. No build command, output directory, or `vercel.json` is required.

1. Set the Vercel project's **Root Directory** to `digimartbackend` (Framework Preset: Express).
2. Add the environment variables below for Production (and Preview if used).
3. Deploy, then request `https://<deployment>/health` → `{ "success": true, "data": { "status": "ok", … } }`.

| Variable | Deployment value |
| --- | --- |
| `MONGODB_CLIENT_URL` | MongoDB Atlas connection string; allow Vercel in Atlas → Network Access (`0.0.0.0/0` or Vercel's IP ranges) |
| `DATABASE_NAME` | Application database name (normally `DigiMart_DB`) |
| `BETTER_AUTH_SECRET` | Same secret configured in the frontend Better Auth app |
| `BETTER_AUTH_URL` | Deployed frontend origin (e.g. `https://your-app.vercel.app`) |
| `CORS_ORIGINS` | Comma-separated exact frontend origins, without trailing slashes (wildcards allowed for previews) |
| `FRONTEND_URL` | Deployed frontend origin used by Stripe redirect URLs |
| `API_PUBLIC_URL` | Optional — derived from `VERCEL_PROJECT_PRODUCTION_URL` when omitted. Set it if you use a custom domain and signed download URLs should use it |
| `STORAGE_DRIVER=s3` + `S3_*` | Private bucket for digital product files |
| `IMGBB_API_KEY` | Public image hosting |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe Checkout + webhook verification |

Set `NEXT_PUBLIC_API_URL` in the frontend deployment to `<API_PUBLIC_URL>/api/v1`. Keep
`NEXT_PUBLIC_API_URL`, `CORS_ORIGINS`, and Better Auth URLs in sync when using preview deployments.

### How the serverless runtime is handled

- **MongoDB connection reuse:** the client/database is cached on `globalThis` and one in-flight connection
  promise is shared, so concurrent requests in the same warm Function never open extra clients. The pool is
  bounded (`MONGODB_MAX_POOL_SIZE`, default 10) and fails fast (`DB_CONNECT_TIMEOUT_MS`, default 8s).
- **Health check:** `GET /health` never touches MongoDB. `GET /health?db=1` performs a bounded `ping` and
  reports `data.database.status` (`up` / `down` / `not_checked`).
- **Errors:** database connectivity failures return `503 DATABASE_UNAVAILABLE` instead of an opaque `500`,
  and their root cause is logged with `name`/`code`/`message`. Invalid environment variables fail at boot with
  the exact variable names in the log.
- **Indexes:** created once per process in parallel per collection. A pre-existing index with a different
  definition (MongoDB error 85/86/125) is logged and skipped instead of rejecting the connection.
- **Stripe webhooks:** `POST /api/v1/payments/webhook` gets an `express.raw()` parser mounted before
  `express.json()`, so signature verification receives the untouched request body
  (`application/json` and `application/*+json`). Set `STRIPE_SECRET_KEY` and the matching
  `STRIPE_WEBHOOK_SECRET`, then point the Stripe endpoint at the deployed URL.
- **Uploads:** Vercel's filesystem is read-only except `/tmp`, and `/tmp` is temporary and per-instance.
  Configure `STORAGE_DRIVER=s3` + `S3_*` for private digital files and `IMGBB_API_KEY` for public images.
  The local driver still works for development. Vercel's 4.5 MB request-body limit also applies to multipart
  uploads before the API's configured limits; use direct-to-object-storage uploads for larger files.
- **Socket.IO:** Vercel Functions cannot keep persistent WebSocket connections, so Socket.IO is disabled on
  Vercel (`initSocket` becomes a no-op). All notification and activity data remains available through the
  REST endpoints. Run the long-running `src/server.js` process (or a separate Socket.IO host) if live pushes
  are required.
- **Rate limits:** `express-rate-limit` uses its in-memory store, so limits are enforced per warm Function
  instance (and per process locally). `trust proxy` is set to `1` so `req.ip` resolves to the real client
  behind Vercel's proxy instead of triggering express-rate-limit validation errors.

### Troubleshooting 500s on Vercel

| Symptom | Root cause | Fix |
| --- | --- | --- |
| Every route returns `500` / `FUNCTION_INVOCATION_FAILED` | Missing or invalid environment variable (Zod throws at import) | Check the deployment's runtime log for `Invalid environment configuration -> …` and set the named variables |
| API routes hang or return `500`/`503`, `/health` works | MongoDB Atlas blocked the connection or the URI is malformed/unencoded | Allow Vercel in Atlas Network Access; URL-encode special characters in the password; call `/health?db=1` |
| First request after idle is slow or times out | Cold start connects + verifies indexes | Expected once per instance; indexes are now parallel and bounded by `DB_CONNECT_TIMEOUT_MS` |
| `401 INVALID_SESSION` for every user | `BETTER_AUTH_SECRET` differs from the frontend (or has whitespace) | Copy the exact secret; values are trimmed automatically, but both apps must match |
| Browser shows a CORS error | Frontend origin not in `CORS_ORIGINS` | Add the exact frontend origin (no trailing slash) or a `https://app-*.vercel.app` pattern |
| Webhook returns `INVALID_WEBHOOK_SIGNATURE` | Wrong `STRIPE_WEBHOOK_SECRET` or a proxy rewrote the body | Copy the signing secret from the Stripe endpoint; keep the raw-body parser before `express.json()` |
| Uploaded files 404 for other users | Local storage on ephemeral serverless disk | Use `STORAGE_DRIVER=s3` and `IMGBB_API_KEY` |

### Local verification

```bash
npm run dev            # http://localhost:5000  (server + Socket.IO)
npm test               # integration suite, including deployment tests
npx vercel dev         # optional: run through the Vercel CLI runtime
```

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

`tests/` contains 18 integration test files (32 tests) covering auth verification, role guards, CORS, seller application
lifecycle, product moderation and catalog rules, cart/wishlist, orders + settlement + signed download
streaming, reviews + moderation, dashboards/analytics aggregations, admin user safety rules, activity
logs, profile whitelisting, home aggregation, uploads and notifications. Each file bootstraps a clean
`DigiMart_DB_test` database and creates Better Auth-shaped user/session documents with real HMAC-signed
cookies.

```bash
npm test
```
