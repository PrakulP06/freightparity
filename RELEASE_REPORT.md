# FreightParity — Release Report (v1.0.0 Cloud SaaS)

**Date:** December 30, 2026 | **Repo:** `https://github.com/PrakulP06/freightparity` | **Runtime:** Node.js `v24.16.0` (0 external npm deps)

## 1. Summary
- **Product:** **FreightParity** — cloud-hosted, flat-fee **parcel, LTL freight (incl. EDI-210), and 3PL invoice audit SaaS** with claim-window tracking and dispute packet exports.
- **Pricing (`src/config.js`):** Free Preview (`$0`), Basic (`$20/mo` | `$200/yr`), Pro (`$49/mo` | `$490/yr`), Agency (`$99/mo` | `$990/yr`), One-Time Audit Pack (`$349` once — 365-day catch-up, unlimited carriers, EDI-210 & exports).
- **Payments:** **Dodo Payments exclusively** (UPI & UPI AutoPay in India, cards worldwide, automatic tax/VAT/GST). Lemon Squeezy and Stripe fully removed.
- **Brand & Typography:** Nano Banana running-fox splash + 4-frame sprite loader + sad-fox `404`/`500` error pages + PNG favicon; self-hosted **Source Sans 3** (Flexport) & **IBM Plex Mono** (Curri) `.woff2` fonts (zero external CDNs).

## 2. Full Code & Live QA Verification
- **Syntax:** `32 / 32` `.js` files passed `node --check` (`0` errors).
- **Dependencies:** `0` external runtime/dev npm dependencies.
- **Security Scan:** `0` `innerHTML`, `0` `eval`/`new Function`, `0` `child_process`, `0` hardcoded secrets, `0` external CDN tags, CSP `script-src 'self'`.
- **CSS & Assets:** Both CSS files balanced (`depth: 0`), `0` undefined CSS variables, `0` missing assets.
- **API & Link Parity:** `69 / 69` frontend API calls matched `80` registered `src/server.js` routes; `0` broken HTML links.
- **Automated Tests:** `21 / 21 PASSED, 0 FAILED` (`3.98s`, clean exit `0`).
- **UI Leftovers Sweep:** `0` visible hits (`lemon squeezy`, `stripe`, `license key`, `FP1.`, `Offline pricing preview`, `Setup Guide`, `Private Local Mode`, `Local Session`).
- **Live Browser Audits (0 console errors):**
  - Full button-by-button QA across Landing, Auth Modal (`Sign In`, `Register`, `Forgot Password`, `Continue with Google` on both), Real Account (`Dashboard`, `Workbench`, `Onboarding`, `Reports`, all 6 `Settings` tabs incl. 2FA setup & backup download), Demo Mode (30 findings, Drawer, Bulk Bar, Reset Demo, Packet Freeze, CSV exports, Demo Billing sign-out → `/#pricing`), and standalone pages (`/reset-password`, `/verify-email`, `/terms`, `/privacy`, `/download`, `404`, `500`).
  - Selected-plan paywall verified end-to-end: clicking `Basic ($20/mo) → Get Started` remembers `starter:monthly` across email signup and Google OAuth, routes directly to `/app#/settings?tab=billing&plan=starter%3Amonthly` with `Payment Required` badge, emerald white-text `Pay for Basic ($20/mo)` & `Continue to Payment` buttons, and `Basic ($20/mo)` pre-selected.

## 3. Key Bugs Caught & Fixed in Final QA
1. **Add Vendor 400 error** (`Settings` & `Onboarding`): `src/server.js` now auto-generates unique vendor `code` from `name` and maps `claimWindowDays` & `storageBasis`.
2. **Company / Legal Name & Tax ID not persisting**: `toWorkspaceDto` + `PATCH /api/workspaces/:id` now persist both on every tier without triggering Agency `403`.
3. **Demo Billing `View Plans & Sign Up` didn't sign out**: `settings.js` now calls `POST /api/auth/logout`, clears `fp.activeWorkspaceId`, and redirects to `/#pricing`.
4. **Paid-plan selection skipped paywall**: `landing.js`, `app.js`, and `settings.js` now persist `fp.selectedPlan` and route straight to `Billing & Plan` paywall.
5. **Rate-Card Baseline raw IDs & `$0.00`**: `workbench.js` now displays real vendor names and contracted rates/discounts.
6. **Removed local-first UI leftovers**: Removed **Activate a License Key** card (`settings.js`), renamed `Billing & License` → `Billing & Plan`, updated `/download` to Cloud Quick Start Guide, removed bottom footer links from `index.html` & `app.html`.
7. **Missing CSS aliases & undefined variables**: Added `.btn--*` / `.badge--*` / `.callout--*` aliases in `app.css` and fixed `--on-brand`, `--brand-hover`, `--brand-solid`, and `--text-xs`.
8. **Splash animation early removal & demo 403 noise**: Guarded `animationend` target/name in `landing.js` & `app.js`; skipped `/api/agency/rollup` in demo mode (`dashboard.js`).

## 4. Remaining Manual Steps Before Public Payments
1. Deploy repo to Render via `render.yaml` (Starter plan ~$7/mo with 1 GB persistent disk at `/data/sqlite`).
2. Add live env keys in Render dashboard: `PUBLIC_BASE_URL`, `RESEND_API_KEY`, `NOTIFY_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DODO_API_KEY`, `DODO_WEBHOOK_SECRET`, `DODO_PRODUCT_IDS_JSON`.
3. Add the Render URL to Google Cloud Console (`.../api/auth/google/callback`) and Dodo Payments webhook (`.../api/webhooks/dodo`).
4. Verify a domain in Resend (until then, `onboarding@resend.dev` sends only to your Resend account email) and have counsel review draft `public/terms.html` / `public/privacy.html`.
