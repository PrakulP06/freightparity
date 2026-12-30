# FreightParity — Complete Project Handoff

> **Project Root:** `C:\Users\prash\.gemini\antigravity\scratch\venture-studio-product`  
> **GitHub Repo:** `https://github.com/PrakulP06/freightparity` (`main` branch, commit `47bf52d`, `.env` & `data/` strictly ignored)

## 1. Goal & Product Snapshot
- **Product:** **FreightParity** (`N1-FREIGHT-3PL-AUDIT`) — cloud-hosted, flat-fee **parcel, LTL freight (incl. EDI-210), and 3PL invoice audit SaaS** (**0% contingency**).
- **Pricing (`src/config.js`):**
  - Free Preview: **`$0`** (1 workspace, 2 carriers, 31-day slice)
  - Basic: **`$20/mo`** or **`$200/yr`** (1 workspace, 3 carriers/3PLs, all 14 checks, unlimited history & exports)
  - Pro: **`$49/mo`** or **`$490/yr`** (3 workspaces, unlimited carriers, EDI-210 & automated alerts)
  - Agency: **`$99/mo`** or **`$990/yr`** (unlimited client workspaces, custom branding & multi-client overview)
  - One-Time Audit Pack: **`$349` once** (365-day catch-up audit, unlimited carriers, EDI-210 & exports)
- **Payments:** **Dodo Payments only** (UPI & UPI AutoPay in India, global cards, automatic VAT/GST/sales tax). Lemon Squeezy & Stripe removed everywhere.
- **Tech Stack:** Node.js `v24.16.0` pure ESM, **0 external npm dependencies** (`node:sqlite`, `node:crypto`, `node:http`, `node:readline`, `node:dns/promises`, `node:test`).
- **Brand & Design:** Nano Banana running-fox logo, 4-frame sprite loader & splash dissolve, sad-fox `404`/`500` pages, self-hosted **Source Sans 3** & **IBM Plex Mono** fonts, 4 WCAG AA themes (`Light`, `Dark`, `Navy`, `Slate`).

## 2. Current Status
- **Codebase & Tests:** Complete. `32/32` JS files syntax-clean, `21/21` automated tests passing (`3.98s`), `0` security sinks, `0` external CDNs, `0` undefined CSS vars, `0` UI leftovers, `69/69` frontend API calls matched `80` server routes.
- **Live Keys Already Saved in Local `.env` (NOT committed to GitHub):**
  - `RESEND_API_KEY` (Resend email sending)
  - `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` (verified `302 → accounts.google.com`)
- **Still Empty / Next To Configure:**
  - `DODO_API_KEY`, `DODO_WEBHOOK_SECRET`, `DODO_PRODUCT_IDS_JSON`
  - Cloud deploy (`render.yaml` → Render Starter ~$7/mo with persistent disk at `/data/sqlite`)
  - Custom domain (optional for testing; needed to send Resend emails to users outside your own Gmail)

## 3. Folder Map
```text
venture-studio-product/
├── README.md                  <-- Public GitHub overview & quickstart
├── DEPLOY_AND_KEYS.md         <-- Free API keys & cloud deploy checklist
├── RELEASE_REPORT.md          <-- Full QA & audit results
├── PROJECT_HANDOFF.md         <-- This handoff summary
├── STATE.json                 <-- Machine-readable checkpoint status
├── .env.example               <-- Template (real .env is git-ignored!)
├── Dockerfile / docker-compose.yml / render.yaml
├── bin/cli.js                 <-- CLI (init, seed-demo, audit, report, preview, backup, purge, license-*)
├── src/
│   ├── contracts.js           <-- Frozen cross-layer contract (BILLING_PROVIDERS = ['dodo'])
│   ├── config.js              <-- Env parsing, pricing ladder, 14 rule catalog, error codes
│   ├── db.js                  <-- WAL, busy_timeout, db.forOrg(orgId), VACUUM INTO backup, migrations
│   ├── migrations/            <-- 001_init.sql, 002_hardening.sql, 003_saas_auth.sql
│   ├── auth.js / totp.js / emailCheck.js / notify.js
│   ├── billing.js             <-- Dodo Payments checkout, webhooks, 7d grace, downgrades
│   ├── engine/                <-- core.js, rules.js, remediation.js
│   ├── exporters/index.js     <-- CSV, Markdown, HTML (CSS meter bars), JSON
│   ├── seed.js / logger.js / server.js (80 routes)
├── public/
│   ├── index.html, app.html, download.html, 404.html, 500.html
│   ├── reset-password.html, verify-email.html, terms.html, privacy.html
│   ├── assets/                <-- fox-logo.png, fox-run-sheet.png, fox-sad.png, fox-favicon.png
│   ├── fonts/                 <-- Source Sans 3 + IBM Plex Mono (.woff2)
│   ├── css/                   <-- tokens.css, app.css
│   └── js/                    <-- api.js, router.js, app.js, landing.js, reset-password.js, verify-email.js, views/*
├── samples/                   <-- 13 clean + 6 dirty adversarial fixtures
├── tests/                     <-- 5 node:test suites (21/21 passing)
└── docs/                      <-- Active docs: DEPLOYMENT, SECURITY, PRICING_AND_REVENUE_MODEL, BRAND_AND_COPY, OUTBOUND_PLAYBOOK, SEO_AND_CONTENT_PLAN, LEGAL_TEMPLATES
```

## 4. Cloud Deployment & Quick Commands
```powershell
# Run all automated tests (21/21 passing)
node --no-warnings=ExperimentalWarning --test tests/*.test.js

# Or build & run in Docker
docker compose up -d --build
```
For production hosting, connect **`PrakulP06/freightparity`** to **Render** using `render.yaml` and paste your env vars into Render's dashboard.

## 5. Next Steps Before Taking Paying Customers
1. **Deploy on Render** via `render.yaml` and copy your `.env` keys into Render's Environment dashboard.
2. **Finish Dodo Payments** (create the 7 products matching `$20/$200`, `$49/$490`, `$99/$990`, `$349`, add API key & webhook pointing to `https://YOUR-APP.onrender.com/api/webhooks/dodo`).
3. **Update Google Cloud Console** with `https://YOUR-APP.onrender.com` and `.../api/auth/google/callback`.
4. **Verify a domain in Resend** before opening email/password signup to the general public, and have counsel review draft `public/terms.html` and `public/privacy.html`.
