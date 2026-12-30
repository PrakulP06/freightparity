# FreightParity

**Cloud-hosted, zero-dependency parcel, LTL & 3PL invoice audit SaaS.**  
Upload your carrier and warehouse bills, catch duplicate fees and contract overcharges across 14 deterministic checks, track claim deadlines before they expire, and download ready-to-send dispute packets — for a flat monthly fee (**0% contingency**).

> **Disclaimers:**
> - *Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.*
> - *Provided "as-is" without warranty or uptime SLA. Not legal, tariff, tax, or CPA advice.*

## Key Features
- **14 Deterministic Audit Checks** (zero black-box guesses):
  - Duplicates: `DUP-001`, `DUP-002`
  - Parcel: `PAR-RATE`, `PAR-MBG`, `PAR-DIM`
  - Accessorials: `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH`
  - 3PL Fulfillment: `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`
  - LTL Freight: `LTL-REWT`, `LTL-CLSS`
- **Claim-Window Alerts (`WIN-ALERT`):** Tracks `EXPIRED`, `CRITICAL`, `URGENT`, `SOON`, and `OPEN` claim deadlines.
- **Dirty CSV & UTF-16LE Ready:** Handles BOMs, EU comma decimals, multi-currency symbols (`USD`, `EUR`, `GBP`, `INR`, `CAD`), `TAX/VAT/GST` exclusion, manual column mapping, and X12 EDI-210 (`audit_pack` / `growth`+).
- **Built-In SaaS Auth & Security:** Email/password (`scrypt`), **Continue with Google** (OAuth 2.0), email typo/disposable/MX checks, email verification via **Resend**, zero-dep RFC 6238 **2FA** (TOTP + recovery codes), strict tenant isolation (`db.forOrg(orgId)`), CSRF + CSP (`script-src 'self'`), rate limiting, and 10 MiB upload cap.
- **Billing (Dodo Payments Only):** Supports **UPI & UPI AutoPay** in India (GPay, PhonePe, Paytm, BHIM), RuPay/Visa/Mastercard worldwide, automatic VAT/GST/sales tax, webhook dedupe, 7-day `past_due` grace period, and cancel/expire downgrade.
- **Polished Brand & UI:** Self-hosted humanist typography (**Source Sans 3** + **IBM Plex Mono**, zero external CDNs), 4 WCAG AA themes (`Light`, `Dark`, `Navy`, `Slate`), animated running-fox splash & loader sprite, and sad-fox `404`/`500` error pages.
- **Dispute Packets & Reports:** Export in `csv`, `md`, `html`, and `json`.

## Pricing (`src/config.js`)
| Plan | Monthly | Annual (2 mo free) | Highlights |
| :--- | ---: | ---: | :--- |
| **Free Preview** | `$0` | — | 1 workspace, 2 carriers, 31-day slice, sample demo |
| **Basic** | **`$20/mo`** | **`$200/yr`** | 1 workspace, 3 carriers/3PLs, all 14 checks, unlimited history & exports |
| **Pro** | **`$49/mo`** | **`$490/yr`** | 3 workspaces, unlimited carriers, EDI-210 & alerts |
| **Agency** | **`$99/mo`** | **`$990/yr`** | Unlimited client workspaces, custom branding & multi-client overview |
| **One-Time Audit Pack** | **`$349` once** | — | 12-month (365-day) catch-up audit, unlimited carriers, EDI-210 & exports |

## Stack
- **Runtime:** Node.js `v24.16.0` pure ESM (`"type": "module"`)
- **Dependencies:** **Zero** external runtime or dev npm packages (`node:sqlite`, `node:crypto`, `node:http`, `node:readline`, `node:dns/promises`, `node:test`)
- **Money Model:** Integer cents only (`USD`, `EUR`, `GBP`, `INR`, `CAD`); tax lines separated automatically

## Quickstart (Local Dev & Tests)
```powershell
# 1. Verify Node.js v24.16.0+
node --version

# 2. Run the built-in test suite (21/21 passing)
node --no-warnings=ExperimentalWarning --test tests/*.test.js

# 3. Copy .env.example -> .env and fill your keys (never commit .env!)
#    Then start with Node's built-in --env-file flag:
$env:PORT="4323"
$env:PUBLIC_BASE_URL="http://127.0.0.1:4323"
node --no-warnings=ExperimentalWarning --env-file=.env src/server.js
```

## Cloud Deploy (GitHub → Render)
1. Push to GitHub (`.gitignore` excludes `.env` and `data/`).
2. In Render, create a **Blueprint** from `render.yaml` (Docker runtime, `/api/health` check, **1 GB persistent disk at `/data/sqlite`** — Starter plan required for persistent storage).
3. Paste your env keys (`RESEND_API_KEY`, `NOTIFY_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DODO_API_KEY`, `DODO_WEBHOOK_SECRET`, `DODO_PRODUCT_IDS_JSON`, `PUBLIC_BASE_URL`) into Render's Environment dashboard.
4. See [DEPLOY_AND_KEYS.md](DEPLOY_AND_KEYS.md) for the complete setup checklist.

## Honest Limitations
- **No Excel `.xlsx` or scanned PDF OCR** — save spreadsheets as CSV (or use X12 EDI-210).
- **No carrier portal scrapers or auto-filing** — download dispute packets and submit through official carrier channels.

## Docs
- [Deploy & Free API Keys Checklist](DEPLOY_AND_KEYS.md)
- [Release Report](RELEASE_REPORT.md) · [Project Handoff](PROJECT_HANDOFF.md)
- [Pricing & Revenue Model](docs/PRICING_AND_REVENUE_MODEL.md)
- [Deployment Guide](docs/DEPLOYMENT.md) · [User Guide](docs/USER_GUIDE.md)
- [Outbound Playbook](docs/OUTBOUND_PLAYBOOK.md) · [SEO & Content Plan](docs/SEO_AND_CONTENT_PLAN.md)
- [Legal Templates (Draft)](docs/LEGAL_TEMPLATES.md) · [Brand & Copy](docs/BRAND_AND_COPY.md)
