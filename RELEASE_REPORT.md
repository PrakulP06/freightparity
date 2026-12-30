# FreightParity — Release Report (v1.0.0)

**Date:** December 29, 2026 | **Niche:** `N1-FREIGHT-3PL-AUDIT` | **Runtime:** Node.js `v24.16.0` (0 external npm deps)

## 1. Summary
- **Product:** **FreightParity** — local-first, flat-fee **3PL WMS, LTL freight (incl. EDI-210), and small-parcel invoice audit engine**, claim-window cliff tracker, and dispute packet generator.
- **Pricing (`src/config.js`, all `[Assumption]`):** Free 1-mo Preview (`$0`), Historical Audit Pack (`$349` one-time), Ops Starter (`$199/mo` | `$1,790/yr`), Growth Multi-Site (`$349/mo` | `$3,190/yr`), Consultant / Agency White-Label (`$599/mo` | `$5,490/yr`).

## 2. Verified Checks (Real Outputs)
- **Automated Test Suite:** `21 / 21 PASSED, 0 FAILED` (`8.36s`, **clean exit code `0`, no `--test-force-exit` needed**).
- **API Route Parity:** `62/62` frontend `apiFetch`/`downloadArtifact` calls matched `74` registered `src/server.js` routes.
- **Live Browser Walkthrough (`http://127.0.0.1:4310`):** **0 console/CSP errors**!
  - **Landing (`/`):** Live ROI calculator updates all 4 summary cards + 3 CSS meter bars; pricing matches `src/config.js` (`$199 / $349 / $599`); clean provider labels (`Lemon Squeezy, Dodo Payments, Stripe`); footer disclaimers visible.
  - **Dashboard (`#/dashboard`):** 3-column KPI grid (`$5,342.42` billed, `$2,690.83` recoverable, `30` findings, `9` critical `≤3d` / `$908.06`), 21 visible colored CSS progress bars (Variance by Rule + Claim-Window Cliff Countdown), Vendor Scorecard (`$2,245.50`, `$1,218.92`, `$1,878.00`), 30 Urgent Alerts.
  - **Workbench (`#/workbench`):** All 30 findings render, Evidence Drawer opens/closes cleanly, 4 Rate Cards tab renders.
  - **Onboarding (`#/onboarding`):** 3-step workflow + 9 import batches render cleanly.
  - **Reports (`#/reports`):** `POST /packets` returned `HTTP 201` (frozen SHA-256 packet created), email draft copy works.
  - **Settings (`#/settings`):** All 6 tabs render (Policy, Vendors, Presets, Billing/MoR & Ed25519, Branding, Audit Events + SQLite Backup + Purge/Delete).
- **Bugs Caught & Fixed This Pass:**
  1. `src/server.js:2351` — `server.closeIdleConnections()` + `server.closeAllConnections()` fixed Windows `node --test` exit hang.
  2. `src/server.js:127` — CSP `style-src 'self' 'unsafe-inline'` (keeping `script-src 'self'` strict) fixed dynamic progress bar widths.
  3. `public/js/api.js:122` — Added `X-FreightParity-CSRF: '1'` on mutating requests (fixed `403 CSRF_FAILED` across all browser mutations).
  4. `public/js/app.js:560` — Added `getWorkspace()`, `getWorkspaceId()`, and `refreshDashboard()` to `buildContext()` (fixed all 5 `/app` views crashing).
  5. `public/js/landing.js` & `public/index.html` — Aligned ROI response keys, pricing cards (`$199/$349/$599`), tier dropdown (`starter`), and provider labels.
  6. `public/js/views/{workbench,reports,dashboard}.js` — Fixed `.items` vs `.findings`/`.alerts`, Vendor Scorecard `billedCents`, `ENTITLEMENT_REQUIRED` 403 banner check, and packet `snapshotSha256` / `totalClaimedCents`.
  7. `public/css/app.css` — Added `.kpi-strip`, `.bar-track`, `.bar-fill--*`, `.page-actions`, `.stepper`, `.demo-banner`, `.cli-code`.

## 3. Only Manual Items Left Before First Paying Customer
1. Generate your real offline Ed25519 keypair (`LICENSE_PUBLIC_KEY_PEM` in `.env`).
2. Add real **Lemon Squeezy** or **Dodo Payments** checkout URL & webhook secret in `.env` (returns `503` cleanly until set).
3. Optional `NOTIFY_WEBHOOK_URL` (falls back to `./data/outbox.jsonl`; no raw SMTP socket client).
4. Have qualified counsel review draft `docs/LEGAL_TEMPLATES.md`.
5. Test with 1 real messy UPS/FedEx/3PL/LTL CSV export.

## 4. Quick Launch ($0/Month)
```powershell
cd C:\Users\prash\.gemini\antigravity\scratch\venture-studio-product
node src/server.js
# Open http://127.0.0.1:4310
```
