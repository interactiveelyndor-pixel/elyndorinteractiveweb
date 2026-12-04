# Elyndor Marketplace — Production Readiness & Deployment Guide

## 1. Architecture Overview
- **Frontend (GitHub Pages — `elyndorinteractive.in`):** Preserved studio site + new Marketplace pages (`marketplace.html`, `game.html`, `cart.html`, `library.html`, `account.html`, `store-admin.html`, `store.css`, `store.js`).
- **Backend API (`server/` — Node.js + TypeScript + Express + Prisma):** Deploy to Railway, Render, Fly.io, or Cloud Run at `https://api.elyndorinteractive.in`.
- **Database:** PostgreSQL (`server/prisma/schema.prisma`) with all 21+ relational entities, foreign keys, unique constraints, and ACID checkout transactions.
- **Private Build Storage:** Cloudflare R2 or AWS S3 private bucket (`STORAGE_PROVIDER=r2` or `s3`), delivering short-lived presigned URLs (`DOWNLOAD_URL_TTL_SECONDS=300`) only after `GameEntitlement` verification.
- **Payments (India):** Razorpay Orders + HMAC-SHA256 signature verification (`/api/checkout/verify`) + Webhook verification (`/api/checkout/webhook`).

---

## 2. Database Migration & Admin Provisioning
1. Provision a managed PostgreSQL instance (Supabase, Neon, or Railway).
2. Copy `server/.env.example` to `server/.env` and set `DATABASE_URL`, `JWT_SECRET`, `SEED_ADMIN_EMAIL`, and `SEED_ADMIN_PASSWORD`.
3. Run migrations and seed the real Elyndor Interactive catalog + Super Admin:
   ```bash
   cd server
   npm install
   npx prisma migrate deploy
   npm run seed
   ```
4. Remove `SEED_ADMIN_PASSWORD` from `.env` after seeding.

---

## 3. Payment Gateway Setup (Razorpay)
1. Start in **Razorpay Test Mode** (`rzp_test_...`).
2. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` in your backend environment.
3. Configure a Razorpay Webhook pointing to:
   `https://api.elyndorinteractive.in/api/checkout/webhook`
   Enable events: `payment.captured`, `payment.failed`, `refund.processed`.
4. Do **not** enable live keys until Razorpay KYC/business verification, GST invoicing details, and sandbox end-to-end tests are complete.

---

## 4. Private Storage Setup (Cloudflare R2 / AWS S3)
1. Create a **private** bucket (block all public access).
2. Set `STORAGE_PROVIDER=r2` (or `s3`), `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY`.
3. Upload game builds via `store-admin.html` (`POST /api/admin/games/:id/builds`). Public promotional images stay in `assets/` or public CDN; private builds never get public URLs.

---

## 5. Backup & Security Checklist
- Enable automated daily PostgreSQL snapshots with point-in-time recovery.
- Keep `JWT_SECRET`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and `S3_SECRET_ACCESS_KEY` strictly in server environment variables — never in frontend files.
- Ensure `CORS_ORIGINS` only lists `https://elyndorinteractive.in` in production.
- Monitor `AuditLogs` for all admin actions (`ADMIN_CREATE_GAME`, `ADMIN_UPLOAD_BUILD`, `ADMIN_REFUND_ORDER`, `ADMIN_UPDATE_USER_STATUS`).

---

## 6. Known Limitations (Current Release)
- Email delivery (`server/src/lib/email.ts`) logs verification/reset links to stdout by default; wire `sendTransactionalEmail` to Resend or SMTP before public launch.
- Static fallback in `store.js` reads `data/content.json` if the backend API is offline, allowing guest browsing while purchases/library/auth require the live API.
