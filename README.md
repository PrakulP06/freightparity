# FreightParity

**Cloud-hosted, zero-dependency parcel, LTL & 3PL invoice audit SaaS.**  
Upload your carrier and warehouse bills in your browser, catch duplicate fees and contract overcharges across 14 deterministic checks, track claim deadlines before they expire, and download ready-to-send dispute packets — for a flat fee (**0% contingency**).

> **Disclaimers:**
> - *Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.*
> - *Provided "as-is" without warranty or uptime SLA. Not legal, tariff, tax, or CPA advice.*

## Key Features
- **14 Deterministic Audit Checks:**
  - Duplicates: `DUP-001`, `DUP-002`
  - Parcel: `PAR-RATE`, `PAR-MBG`, `PAR-DIM`
  - Accessorials: `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH`
  - 3PL Fulfillment: `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`
  - LTL Freight: `LTL-REWT`, `LTL-CLSS`
- **Claim-Window Alerts (`WIN-ALERT`):** Tracks `EXPIRED`, `CRITICAL`, `URGENT`, `SOON`, and `OPEN` claim deadlines.
- **Dirty CSV & UTF-16LE Ready:** Handles BOMs, EU comma decimals, multi-currency symbols (`USD`, `EUR`, `GBP`, `INR`, `CAD`), `TAX/VAT/GST` exclusion, manual column mapping, and X12 EDI-210.
- **Cloud Auth & Security:** Email/password (`scrypt`), **Continue with Google** (OAuth 2.0), email typo/disposable/MX checks, email verification via **Resend**, built-in **2FA** (RFC 6238 TOTP + recovery codes), strict tenant isolation (`db.forOrg(orgId)`), CSRF + CSP (`script-src 'self'`), rate limiting, and 10 MiB upload cap.
- **Billing (Dodo Payments):** Supports **UPI & UPI AutoPay** in India (GPay, PhonePe, Paytm, BHIM), RuPay/Visa/Mastercard worldwide, automatic VAT/GST/sales tax, webhook deduplication, 7-day `past_due` grace period, and cancel/expire downgrade.
- **Brand & UI:** Self-hosted **Source Sans 3** + **IBM Plex Mono** fonts (zero external CDNs), 4 WCAG AA themes (`Light`, `Dark`, `Navy`, `Slate`), animated running-fox splash & loader sprite, and sad-fox `404`/`500` error pages.
- **Dispute Packets & Reports:** Export in `csv`, `md`, `html` (custom Agency branding supported), and `json`.

## Pricing (`src/config.js`)
| Plan | Monthly | Annual (2 mo free) | Highlights |
| :--- | ---: | ---: | :--- |
| **Free Preview** | `$0` | — | 1 workspace, 2 carriers, 31-day slice, sample demo |
| **Basic** | **`$20/mo`** | **`$200/yr`** | 1 workspace, 3 carriers/3PLs, all 14 checks, unlimited history & exports |
| **Pro** | **`$49/mo`** | **`$490/yr`** | 3 workspaces, unlimited carriers, EDI-210 & alerts |
| **Agency** | **`$99/mo`** | **`$990/yr`** | Unlimited client workspaces, custom report branding & multi-client overview |
| **One-Time Audit Pack** | **`$349` once** | — | 12-month (365-day) catch-up audit, unlimited carriers, EDI-210 & exports |

## Cloud Deployment (GitHub → Render)
1. In **[dashboard.render.com](https://dashboard.render.com)**, create a **Blueprint** from `render.yaml` (Docker runtime, `/api/health` check, **1 GB persistent disk at `/data/sqlite`** — Starter plan required so SQLite persists across deploys).
2. Add your environment variables in Render's **Environment** dashboard (see `.env.example` — never commit real secrets!):
   - `PUBLIC_BASE_URL` (your live `https://...onrender.com` URL)
   - `RESEND_API_KEY`, `NOTIFY_FROM`
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
   - `DODO_API_KEY`, `DODO_WEBHOOK_SECRET`, `DODO_PRODUCT_IDS_JSON`
3. Update Google Cloud Console (`.../api/auth/google/callback`) and Dodo Payments Webhook (`.../api/webhooks/dodo`) with your live Render URL.

See [DEPLOY_AND_KEYS.md](DEPLOY_AND_KEYS.md) for the complete setup checklist.

## Stack & Verification
- **Runtime:** Node.js `v24.16.0` pure ESM (`"type": "module"`), **zero** external runtime or dev npm dependencies (`node:sqlite`, `node:crypto`, `node:http`, `node:readline`, `node:dns/promises`, `node:test`).
- **Automated Tests:** `node --no-warnings=ExperimentalWarning --test tests/*.test.js` (**21/21 passing**).
- **Container Build:** `docker compose up -d --build` (persists SQLite in `/data/sqlite`).

## Honest Limitations
- **No Excel `.xlsx` or scanned PDF OCR** — save spreadsheets as CSV (or use X12 EDI-210).
- **No carrier portal scrapers or auto-filing** — download dispute packets and submit through official carrier channels.

## Docs
- [Deploy & Free API Keys Checklist](DEPLOY_AND_KEYS.md)
- [Cloud Deployment Guide](docs/DEPLOYMENT.md) · [Security Summary](docs/SECURITY.md)
- [Release Report](RELEASE_REPORT.md) · [Project Handoff](PROJECT_HANDOFF.md)
- [Pricing & Revenue Model](docs/PRICING_AND_REVENUE_MODEL.md)
- [Outbound Playbook](docs/OUTBOUND_PLAYBOOK.md) · [SEO & Content Plan](docs/SEO_AND_CONTENT_PLAN.md)
- [Legal Templates (Draft)](docs/LEGAL_TEMPLATES.md) · [Brand & Copy](docs/BRAND_AND_COPY.md)
