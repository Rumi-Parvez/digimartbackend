# 🚀 DigiMart Backend

### Powering the DigiMart Digital Asset Marketplace

<p align="center">
  <strong>A scalable, secure and AI-powered REST API for a modern digital product marketplace.</strong>
</p>

<p align="center">
  <a href="https://digimart-silk.vercel.app/">Live Platform</a> •
  <a href="https://serverbackenddigimart.vercel.app/">Live API</a> •
  <a href="https://github.com/Rumi-Parvez/digimartbackend">Backend Repository</a> •
  <a href="https://github.com/Rumi-Parvez/digimartfrontend">Frontend Repository</a>
</p>

---

## 🌐 About DigiMart

**DigiMart** is a modern digital asset marketplace designed to connect digital creators with customers through a secure, user-friendly and feature-rich platform.

Users can discover, purchase, download and manage digital products, while sellers can publish products, manage their stores, track sales and monitor their business performance.

The backend is built with Node.js and Express.js, providing the core infrastructure that powers the complete DigiMart ecosystem.

It manages authentication, authorization, product management, orders, payments, private file storage, reviews, dashboards, notifications, real-time communication and AI-powered assistance.

### 🎯 Platform Goals

- Build a reliable digital marketplace.
- Provide secure digital product purchasing and delivery.
- Support separate buyer, seller and administrator experiences.
- Protect private digital assets through controlled access.
- Provide scalable API infrastructure.
- Integrate AI assistance for platform guidance and user support.
- Maintain secure and efficient communication between frontend and backend.

---

## ✨ Core Features

### 👤 Authentication & User Management

- Secure authentication with Better Auth.
- User registration and login.
- Session-based authentication.
- User profile management.
- Social authentication support.
- Role-based authorization.
- Protected API endpoints.
- Account and user management.

### 🛍️ Product & Marketplace Management

- Create, update and manage digital products.
- Product categories and tags.
- Product thumbnails and preview images.
- Product pricing and discount management.
- Digital asset metadata management.
- Product search and filtering.
- Product status and moderation.
- Creator and seller information.
- Product reviews and ratings.

### 🛒 Buyer Features

- Browse and discover digital products.
- Shopping cart management.
- Wishlist management.
- Secure checkout.
- Order history.
- Purchased product management.
- Private digital file downloads.
- Product reviews and ratings.
- Buyer dashboard and notifications.

### 🏪 Seller Features

- Seller registration and application management.
- Seller profile management.
- Product publishing and management.
- Sales and order tracking.
- Seller dashboard.
- Revenue and performance information.
- Product statistics.
- Seller-related notifications.

### 🛡️ Admin Features

- Administrative dashboard.
- User management.
- Seller application management.
- Product moderation.
- Order and payment monitoring.
- Platform management.
- Administrative reporting.
- Access to authorized administrative data.

### 💳 Payment System

- Stripe payment integration.
- Hosted checkout.
- Payment status verification.
- Order creation and management.
- Payment webhook handling.
- Free product checkout support.
- Secure payment processing.

### ☁️ Private Digital File Storage

DigiMart uses a private storage architecture for digital product files.

Supported storage drivers:

- Local private storage for development.
- S3-compatible object storage.
- Supabase Storage.

Storage functionality includes:

- Private digital asset uploads.
- Signed upload URLs.
- Signed download URLs.
- File ownership verification.
- File size validation.
- Protected download access.
- Temporary download links.

### 🤖 Darwin AI — DigiMart Intelligence

**Darwin Watterson**, commonly known as **Darwin**, is the AI assistant integrated into DigiMart.

Darwin is designed to provide friendly, intelligent and context-aware assistance throughout the platform.

Its planned capabilities include:

- Answering common platform questions.
- Guiding buyers through purchasing and downloading.
- Helping sellers understand product and store management.
- Assisting administrators with authorized platform information.
- Explaining platform features and workflows.
- Providing general knowledge and conversational assistance.
- Using Google AI models.
- Supporting configurable AI providers and fallback models.
- Streaming AI responses.
- Retrieving relevant platform context for better answers.

**Role-based AI access:** Darwin must follow the authenticated user's permissions. Buyers should only receive buyer-authorized information, sellers should only receive seller-authorized information, and administrators may access broader administrative information according to their permissions.

AI responses must never bypass backend authorization or expose private information belonging to other users.

---

## 🧰 Technology Stack

| Technology | Purpose |
|---|---|
| Node.js | JavaScript runtime |
| Express.js | REST API framework |
| MongoDB | Database |
| Better Auth | Authentication and sessions |
| JavaScript (ES Modules) | Backend development |
| Supabase Storage | Private digital file storage |
| AWS S3-compatible storage | Alternative object storage |
| Stripe | Payment integration |
| Google AI | AI-powered assistance |
| Socket.IO / WebSockets | Real-time communication |
| Vercel | Backend deployment |

---

## 🏗️ Backend Project Structure

```text
digimartbackend/
│
├── .vercel/
│
├── node_modules/
│
├── src/
│   │
│   ├── config/
│   │   ├── Database configuration
│   │   ├── Authentication configuration
│   │   ├── Storage configuration
│   │   └── Environment configuration
│   │
│   ├── middleware/
│   │   ├── Authentication middleware
│   │   ├── Authorization middleware
│   │   ├── Role verification
│   │   ├── Validation middleware
│   │   └── Error handling
│   │
│   ├── modules/
│   │   ├── auth/
│   │   ├── users/
│   │   ├── products/
│   │   ├── categories/
│   │   ├── cart/
│   │   ├── wishlist/
│   │   ├── orders/
│   │   ├── payments/
│   │   ├── reviews/
│   │   ├── sellers/
│   │   ├── admin/
│   │   ├── dashboard/
│   │   ├── notifications/
│   │   └── ai/
│   │
│   ├── scripts/
│   │   └── Database and storage setup scripts
│   │
│   ├── services/
│   │   ├── AI services
│   │   ├── Payment services
│   │   ├── Storage services
│   │   ├── Email services
│   │   └── Business logic services
│   │
│   ├── sockets/
│   │   └── Real-time communication
│   │
│   ├── utils/
│   │   ├── API response helpers
│   │   ├── Error utilities
│   │   ├── Validation helpers
│   │   └── Common utilities
│   │
│   ├── app.js
│   ├── routes.js
│   └── server.js
│
├── storage/
│   ├── uploads/
│   └── private/
│
├── tests/
│
├── .env
├── .env.example
├── .gitignore
├── .vercelignore
├── package.json
├── package-lock.json
└── README.md
```

**Architecture overview:**

- `config/` — Application configuration and external service setup.
- `middleware/` — Authentication, authorization, validation and request processing.
- `modules/` — Main application features and API modules.
- `scripts/` — Setup and maintenance scripts.
- `services/` — Reusable business logic and external integrations.
- `sockets/` — Real-time communication functionality.
- `utils/` — Shared helper functions.
- `app.js` — Express application configuration.
- `routes.js` — Main API route registration.
- `server.js` — Backend server entry point.
- `storage/` — Local storage directories for supported development configurations.
- `tests/` — Backend testing.

---

## ⚙️ Installation & Setup

### 1. Clone the Repository

```bash
git clone https://github.com/Rumi-Parvez/digimartbackend.git
```

### 2. Navigate to the Project

```bash
cd digimartbackend
```

### 3. Install Dependencies

```bash
npm install
```

### 4. Configure Environment Variables

Create a `.env` file in the root directory.

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Add your actual database connection, authentication secrets, storage credentials, payment keys and AI configuration.

### 5. Start Development Server

```bash
npm run dev
```

### 6. Start Production Server

```bash
npm start
```

> The development and production commands should match the scripts defined in `package.json`.

---

## 🔐 Environment Variables

The backend uses environment variables to manage application configuration and sensitive credentials.

### 🖥️ Server Configuration

```env
PORT=5000
NODE_ENV=development
API_PUBLIC_URL=http://localhost:5000
LOG_LEVEL=info
```

| Variable | Description |
|---|---|
| PORT | Backend server port |
| NODE_ENV | Application environment |
| API_PUBLIC_URL | Public backend URL |
| LOG_LEVEL | Logging level |

### 🗄️ MongoDB Configuration

```env
DATABASE_NAME=DigiMart_DB
MONGODB_CLIENT_URL=mongodb://127.0.0.1:27017
MONGODB_MAX_POOL_SIZE=10
MONGODB_MIN_POOL_SIZE=0
DB_CONNECT_TIMEOUT_MS=8000
DB_INDEX_SYNC=true
```

MongoDB stores the application's primary data, including users, products, orders, reviews, seller information and other platform records.

### 🔑 Authentication Configuration

```env
BETTER_AUTH_SECRET=your_shared_auth_secret
BETTER_AUTH_URL=http://localhost:3000
AUTH_COOKIE_PREFIX=better-auth
```

The authentication secret must match the frontend configuration.

Keep authentication secrets private and never commit them to GitHub.

### 🌍 CORS Configuration

```env
CORS_ORIGINS=http://localhost:3000
```

Add your authorized frontend origins, separated by commas.

### 🚦 Rate Limiting

```env
RATE_LIMIT_MAX=300
RATE_LIMIT_WRITE_MAX=60
```

These settings control request limits to help protect the API from excessive traffic.

### 📁 Upload Configuration

```env
MAX_DIGITAL_FILE_MB=100
MAX_IMAGE_MB=5
IMGBB_API_KEY=
```

Image uploads can use ImgBB when configured. Otherwise, the application can use its supported local image storage configuration.

### ☁️ Supabase Private Storage

```env
STORAGE_DRIVER=supabase

SUPABASE_URL=
SUPABASE_SECRET_KEY=
SUPABASE_SERVICE_ROLE_KEY=

SUPABASE_STORAGE_BUCKET=digimart-private-files
SUPABASE_MAX_FILE_MB=50

SUPABASE_SIGNED_UPLOAD_TTL_SECONDS=120
SUPABASE_SIGNED_DOWNLOAD_TTL_SECONDS=120
```

**Important storage notes:**

- Create the `digimart-private-files` bucket in Supabase.
- Keep the bucket private.
- Configure the backend with the correct Supabase URL and secret.
- Never expose the Supabase secret key in frontend environment variables.
- Use signed URLs for authorized uploads and downloads.
- Run the storage setup script when required.

```bash
npm run storage:setup
```

The bucket must remain private because digital products are protected assets.

### 💳 Stripe Payment Configuration

```env
STRIPE_SECRET_KEY=
STRIPE_PUBLISHABLE_KEY=
STRIPE_WEBHOOK_SECRET=

FRONTEND_URL=http://localhost:3000
```

Stripe handles payment processing and checkout.

Keep the secret key and webhook signing secret exclusively on the backend.

### 🤖 Darwin AI Configuration

```env
GOOGLE_AI_API_KEY=

AI_ENABLED=true

AI_PRIMARY_PROVIDER=google
AI_PRIMARY_MODEL=gemini-helium

AI_FALLBACK_ENABLED=true
AI_FALLBACK_PROVIDER=google
AI_FALLBACK_MODEL=gemini-4-neon

AI_WEB_SEARCH_ENABLED=true
AI_STREAMING_ENABLED=true

AI_IMAGE_MODEL=gemini-nano-banana-3
AI_IMAGE_REQUEST_TIMEOUT=90000

AI_TEMPERATURE=0.4
AI_MAX_OUTPUT_TOKENS=2048

AI_REQUEST_TIMEOUT=30000
AI_MAX_RETRIES=1
AI_MAX_HISTORY_MESSAGES=15
AI_MAX_MESSAGE_LENGTH=5000
```

> Configure model identifiers that are currently supported by your Google AI account and API. The names above reflect the project's supplied environment configuration and should be verified against the provider's available models.

Darwin uses the AI service configuration to control model selection, response generation, streaming, fallback behavior and request limits.

---

## 🧠 Role-Based Access Control

DigiMart follows a role-based permission system.

| Role | Access |
|---|---|
| Guest | Public marketplace information |
| Buyer | Buyer dashboard, cart, wishlist, purchases and downloads |
| Seller | Seller dashboard, products, applications and sales |
| Admin | Authorized administrative and platform management |

### 🔒 Access Control Principles

1. Authenticate the user before accessing protected resources.
2. Verify the user's role on the backend.
3. Check resource ownership before returning private data.
4. Validate permissions on every protected request.
5. Never trust frontend role information as proof of authorization.
6. Never allow AI to bypass backend access restrictions.

---

## 🔌 API Architecture

The API uses a versioned REST architecture.

**Base URL:**

```text
/api/v1
```

**Production API:**

```text
https://serverbackenddigimart.vercel.app/api/v1
```

### Main API Modules

| Module | Responsibility |
|---|---|
| Authentication | Login, registration and sessions |
| Users | Profile and user management |
| Products | Digital product operations |
| Categories | Product categorization |
| Cart | Shopping cart operations |
| Wishlist | Saved products |
| Orders | Order management |
| Payments | Checkout and payment verification |
| Reviews | Product reviews and ratings |
| Sellers | Seller profiles and management |
| Dashboard | Role-specific dashboard data |
| Notifications | User notifications |
| AI | Darwin AI assistant |

### API Request Lifecycle

```text
Frontend Request
       │
       ▼
Express Application
       │
       ▼
API Route Registration
       │
       ▼
Authentication Middleware
       │
       ▼
Role & Permission Validation
       │
       ▼
Module Controller
       │
       ▼
Business Logic / Service
       │
       ▼
MongoDB / External Service
       │
       ▼
API Response
       │
       ▼
Frontend
```

---

## 🤖 Darwin AI Architecture

Darwin is integrated as an AI service within the DigiMart backend.

### AI Request Flow

```text
User Message
     │
     ▼
Frontend AI Interface
     │
     ▼
Backend AI API
     │
     ▼
Authenticate User
     │
     ▼
Identify User Role
     │
     ▼
Retrieve Authorized Context
     │
     ▼
Prepare System Instructions
     │
     ▼
Primary AI Provider
     │
     ├── Successful Response
     │
     └── Provider Failure
              │
              ▼
        Fallback Provider
              │
              ▼
        Format AI Response
              │
              ▼
        Return to Frontend
```

### AI Security

- AI must receive only authorized contextual data.
- Buyers must not access seller or admin private records.
- Sellers must not access other sellers' private records.
- Admin access must be validated independently.
- Private database records must not be exposed through unrestricted prompts.
- AI-generated responses must not be treated as authorization decisions.

### AI Communication Experience

Darwin should provide:

- Friendly and natural communication.
- Clear, readable Markdown formatting.
- Relevant headings and bullet points.
- Simple explanations for platform workflows.
- Context-aware answers.
- Helpful follow-up guidance.
- Honest responses when information is unavailable.

---

## 🔄 Real-Time Communication

The backend includes a `sockets/` directory for real-time communication functionality.

This layer can support features such as:

- Real-time notifications.
- Live messaging.
- Instant status updates.
- Communication between connected clients.

Actual socket events and payloads should follow the implementation registered in the backend.

---

## 🛡️ Security & Reliability

Security is an important part of the DigiMart backend architecture.

### Security Practices

- Environment-based secret management.
- Better Auth session verification.
- Role-based authorization.
- Private object storage.
- Signed download URLs.
- File size restrictions.
- CORS configuration.
- API rate limiting.
- Payment webhook verification.
- Input validation.
- Protected administrative routes.
- Database connection management.

### Digital Asset Protection

Digital files should never be publicly accessible through unrestricted storage URLs.

The backend must verify the user's entitlement and ownership before generating a temporary download URL.

### Payment Protection

Payment status should be verified through trusted Stripe responses and webhook handling rather than relying only on frontend redirects.

---

## 🚀 Deployment

DigiMart Backend is deployed using Vercel.

**Production Backend:**

https://serverbackenddigimart.vercel.app/

### Deployment Checklist

1. Push the latest backend changes to GitHub.
2. Import the repository into Vercel.
3. Configure the required environment variables.
4. Configure MongoDB Atlas access.
5. Configure private Supabase storage.
6. Configure Stripe credentials and webhook URL.
7. Configure the frontend URL and CORS origins.
8. Configure Google AI credentials.
9. Deploy the backend.
10. Test API endpoints and important user workflows.

### Production Environment Notes

- Use production database credentials.
- Use a strong authentication secret.
- Keep private storage enabled.
- Never commit `.env`.
- Configure the correct `API_PUBLIC_URL`.
- Ensure the frontend uses the production API URL.
- Verify payment webhook configuration.
- Test file upload and download permissions.

---

## 🧪 Testing & Development

The repository includes a `tests/` directory for backend tests.

Install dependencies:

```bash
npm install
```

Run the project's configured test script, if available:

```bash
npm test
```

Before deployment, verify:

- Authentication and session handling.
- Role-based access.
- Product CRUD operations.
- Cart and wishlist functionality.
- Order creation.
- Payment verification.
- File uploads and downloads.
- AI responses and permissions.
- Error handling and validation.

---

## 🔗 Related Projects & Resources

| Resource | Link |
|---|---|
| 🌐 Live DigiMart Platform | https://digimart-silk.vercel.app/ |
| ⚙️ Production Backend API | https://serverbackenddigimart.vercel.app/ |
| 💻 Frontend Repository | https://github.com/Rumi-Parvez/digimartfrontend |
| 🔧 Backend Repository | https://github.com/Rumi-Parvez/digimartbackend |

---

## 👨‍💻 Developer & Creator

### Rumi Parvez

**Full-Stack Web Developer | Software Engineer**

DigiMart is created and developed by **Rumi Parvez**, a full-stack web developer from Bangladesh with an interest in building modern web applications, digital platforms and AI-powered software solutions.

The project reflects an interest in combining frontend development, backend engineering, database architecture, secure application design and artificial intelligence into a complete marketplace experience.

### Developer Profiles

- 🌐 Portfolio: https://rumiparvez.openyhool.com
- 💻 GitHub: https://github.com/Rumi-Parvez
- 💼 LinkedIn: https://linkedin.com/in/rumi-parvez-dev
- ▶️ YouTube: https://www.youtube.com/@Rumi_Parvez
- 📧 Email: romeparvez@gmail.com

### Project Credits

**Created & Developed by:** Rumi Parvez

**Project:** DigiMart — Digital Asset Marketplace

**Backend:** Node.js, Express.js and MongoDB

**AI Assistant:** Darwin Watterson (Darwin)

**AI Integration:** Google AI

---

## 📄 License

This project is developed as part of the DigiMart platform.

All rights and usage permissions are subject to the project's applicable ownership and licensing terms.

---

<p align="center">
  <strong>🚀 DigiMart — Discover. Create. Sell. Grow.</strong>
  <br />
  Built with passion by Rumi Parvez.
</p>