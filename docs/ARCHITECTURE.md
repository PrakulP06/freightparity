# FreightParity — Systems & API Architecture (`ARCHITECTURE.md`)

**Document Owner:** Agent A12 (Systems Architect)  
**Date:** December 28, 2026  
**Product:** **FreightParity** (`freightparity`) — Niche `N1-FREIGHT-3PL-AUDIT`  
**Status:** Authoritative v1.0 Implementation Contract  
**Source Brief:** [A10_WINNING_BRIEF.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)  
**Target Workspace:** `C:\Users\prash\.gemini\antigravity\scratch\venture-studio-product`

> **Purpose:** This document is the single source of truth for parallel backend, frontend, sample-data, CLI, and QA agents. Every file path, exported function signature, SQLite column, REST `/api/*` endpoint, JSON payload shape, error code, CLI flag, and UI contract MUST conform exactly to this specification.

---

## 1. Non-Negotiable Constraints & Architectural Principles

### 1.1 Locked Tech Stack
| Layer | Requirement | Implementation Choice |
| :--- | :--- | :--- |
| **Runtime** | Node.js `v24.16.0`, pure ESM (`"type": "module"`), **0 external runtime npm dependencies** | Built-ins only: `node:sqlite`, `node:http`, `node:crypto`, `node:fs`, `node:path`, `node:url`, `node:util`, `node:stream`, `node:zlib` (optional), `node:test`, `node:assert/strict` |
| **Database** | Built-in `node:sqlite` (`DatabaseSync`) | Configurable via `DB_PATH` (default `./data/app.sqlite`), `WAL` mode, `foreign_keys = ON`, parameterized SQL only (`?` placeholders) |
| **Auth / Crypto** | Built-in `node:crypto` | `scryptSync` + `randomBytes` + `timingSafeEqual` (passwords), SHA-256 opaque session tokens, `createHmac` + `timingSafeEqual` (webhooks), Ed25519 asymmetric `sign`/`verify` (offline `FP1.*` license keys) |
| **HTTP Server** | Built-in `node:http` | Default `HOST=127.0.0.1`, `PORT=4310`; REST API under `/api/*`; landing page at `/` (`public/index.html`); SPA at `/app` (`public/app.html`) |
| **Frontend** | HTML5 + CSS3 + vanilla ES modules + inline SVG charts | **0 external CDNs, 0 Google Fonts, 0 build step, 100% offline-capable**, WCAG 2.2 AA (`>=4.5:1` text, `>=3:1` UI/graphics, full keyboard nav) |
| **CLI** | `bin/cli.js` | Runnable via `node bin/cli.js ...` and `"bin": { "freightparity": "./bin/cli.js" }`, parsed via `node:util` `parseArgs` |
| **Testing** | Built-in `node:test` + `node:assert/strict` | `node --test` over `tests/*.test.js` (zero test-runner dependencies) |
| **Monetization** | Real entitlement enforcement | Stripe & LemonSqueezy HMAC webhook verification (cleanly returning `503` until secrets are set), offline Ed25519-signed license key generator/verifier, free landing-page preview/ROI calculator |
| **Data Integrity** | Zero fake data | Real deterministic integer-cent computation on uploaded/pasted CSV/TSV/JSON/EDI-210 inputs. Built-in demo data is strictly flagged `is_demo = 1` (`SAMPLE — DEMO DATA`) |

### 1.2 Honest Technical Scope Boundaries
1. **No Native OCR:** Structured portal exports only (CSV, TSV, JSON, EDI-210). Image-only scanned PDF invoices cannot be parsed offline without external OCR.
2. **No Carrier-Portal Auto-Filing Scrapers:** Outputs itemized dispute CSVs, Markdown/HTML credit-memo packets, and email drafts instead of fragile carrier portal bots.
3. **Contract-Aware MBG Guard:** Money-Back Guarantee (MBG) late-delivery refund checks (`PAR-MBG`) are skipped when `vendors.mbg_waived = 1` so unclaimable refunds are never exaggerated.
4. **Rail & Pricing Honesty:** Per A08/A10, **Stripe** is the recommended primary US payment rail (`2.9% + $0.30` + `~0.7%` Billing per A08); **LemonSqueezy** HMAC verification is implemented cleanly behind `LEMONSQUEEZY_WEBHOOK_SECRET` (disabled until set) per the locked stack spec. All pricing tiers, error-rate defaults (`5%–11%` industry audit-platform range cited in A03), and contingency benchmarks (`35%–50%` incumbent fee range cited in A03) are explicitly labeled `[Estimate]` or `[Illustrative Estimate]`.

### 1.3 Core Engineering Invariants
1. **Integer Cents Only:** All monetary storage and arithmetic uses integer cents (`INTEGER` columns suffixed `_cents`, e.g., `billed_cents`, `expected_cents`, `variance_cents`, `credited_cents`). Never store floats for money; never compute `parseFloat(s) * 100`.
2. **Deterministic UTC Dates:** Business dates (`invoice_date`, `ship_date`, `claim_deadline_date`, `as_of_date`) are `YYYY-MM-DD` strings evaluated at UTC midnight (`00:00:00Z`).
3. **Single Source of Truth for Variance Totals (`WIN-ALERT` Non-Double-Count Rule):** Rule 8 (`WIN-ALERT`) enriches every finding produced by Rules 1–7 with `claim_deadline_date`, `days_remaining`, and `window_bucket` (`EXPIRED` | `CRITICAL` | `URGENT` | `SOON` | `OPEN`). It **never** inserts duplicate dollar-bearing rows into `audit_findings`. Dashboard totals sum Rules 1–7 findings only.
4. **Idempotent Ingestion:** Every raw invoice line, WMS order line, storage snapshot, and BOL computes a canonical SHA-256 `line_hash` scoped to `(workspace_id, vendor_id)` (or `(workspace_id)` for non-vendor masters). Re-importing the exact same file skips duplicates instead of multiplying billed spend.
5. **Disposition Preservation Across Re-Audits:** Every finding gets a deterministic `finding_fingerprint = sha256(workspace_id|rule_code|source_type|source_ref|charge_code|sub_key)`. Re-running the audit engine updates live math/deadlines on matching `OPEN` findings and preserves `DISPUTED`, `CREDITED`, `REJECTED`, and `WAIVED` statuses (plus `credited_cents`, `dispute_ref`, `notes`).
6. **Zero Cross-Workspace Leakage:** Every workspace-scoped API route verifies both session authentication AND `workspaces.owner_user_id === req.user.id` (or demo-session ownership). Child records are always queried with `AND workspace_id = ?`.

---

## 2. Exact Repository & File Layout

```text
C:\Users\prash\.gemini\antigravity\scratch\venture-studio-product\
├── package.json                        # ESM manifest, zero runtime deps, bin.freightparity, npm scripts
├── docs\
│   ├── ARCHITECTURE.md                 # This authoritative contract
│   └── research\                       # Existing A01–A10 research dossiers
├── src\
│   ├── config.js                       # Env parsing, defaults, pricing tiers, rule catalog, security constants
│   ├── logger.js                       # Structured JSON/pretty logger with secret redaction
│   ├── db.js                           # node:sqlite DatabaseSync init, PRAGMAs, DDL migrations, txn helper, backup
│   ├── seed.js                         # Idempotent synthetic demo workspace loader (is_demo = 1)
│   ├── auth.js                         # scrypt password hashing, sessions, CSRF, workspace ownership, demo auth
│   ├── billing.js                      # Tier entitlements, Stripe & LemonSqueezy HMAC webhooks, Ed25519 FP1.* licenses
│   ├── engine\
│   │   ├── core.js                     # RFC-4180 CSV/TSV, JSON, EDI-210 parsers, currency/date/address normalizers, 6+ vendor presets, ingest pipeline
│   │   ├── rules.js                    # All 9 deterministic rule modules, audit run orchestrator, stateless preview analyzer
│   │   └── remediation.js              # Disposition FSM, bulk actions, SHA-256 dispute packet builder, dashboard/alerts/ROI rollups
│   ├── exporters\
│   │   └── index.js                    # CSV (formula-injection safe), Markdown, standalone HTML/SVG print-to-PDF, JSON, portable .sqlite export
│   └── server.js                       # node:http server, static assets, CSP/headers, rate limiter, REST /api/* router
├── bin\
│   └── cli.js                          # freightparity CLI (util.parseArgs), exit codes 0/1/2/3/4
├── public\
│   ├── index.html                      # Landing page (value prop, ROI calc, free 1-mo preview uploader, pricing, auth modal)
│   ├── app.html                        # Authenticated / Demo SPA shell (WCAG 2.2 AA landmarks, skip link, modal/toast roots)
│   ├── css\
│   │   ├── tokens.css                  # Color, contrast, type, spacing, elevation, print & focus-visible tokens
│   │   └── app.css                     # Shared layout, components, tables, charts, dropzone, @media print rules
│   └── js\
│       ├── landing.js                  # Landing interactivity: ROI calculator, SVG chart, preview upload, demo launch, auth
│       ├── api.js                      # Fetch wrapper, CSRF header, ApiError class, blob download helper
│       ├── router.js                   # Hash router (#/dashboard, #/workbench, #/onboarding, #/reports, #/settings)
│       ├── app.js                      # SPA bootstrap, auth check, workspace switcher, demo banner, store, shortcuts
│       └── views\
│           ├── dashboard.js            # KPIs, inline SVG charts, claim-cliff bars, vendor scorecard, agency rollup
│           ├── workbench.js            # Filterable findings table, evidence drawer, disposition FSM, bulk packet action
│           ├── onboarding.js           # Guided setup & drag-and-drop CSV/TSV/JSON/EDI-210 mapper + preset saver
│           ├── reports.js              # Dispute packet builder, SHA-256 history, CSV/MD/HTML/JSON exports, ROI ledger
│           └── settings.js             # Workspace/policy config, vendors, custom presets, billing/licenses, SQLite backup
├── samples\
│   ├── README.md                       # Explains all synthetic datasets & expected planted variance classes
│   ├── demo_vendors.json               # 3 synthetic vendors (UPS parcel, Acme 3PL East, Apex LTL Freight)
│   ├── demo_rate_card_ups.csv          # Effective-dated parcel base rates, discount %, min charge, fuel %
│   ├── demo_rate_card_3pl.csv          # 3PL pick/pack/kit/storage/VAS contracted fee schedule
│   ├── demo_sku_master.csv             # SKU dims, weights, kit/bundle BOM child counts
│   ├── demo_address_book.csv           # Commercial dock vs. residential vs. limited access flags
│   ├── demo_wms_orders.csv             # Ground-truth WMS orders (single-item, multi-item, cancelled, kit, VAS WO)
│   ├── demo_storage_snapshots.csv      # Daily/monthly pallet & bin slot snapshots
│   ├── demo_ltl_bols.csv               # Signed BOL weights, dims, NMFC classes, authorized accessorials
│   ├── demo_invoice_ups.csv            # Planted: DUP-001, PAR-RATE, PAR-DIM, ACC-RESI, PAR-MBG
│   ├── demo_invoice_3pl.csv            # Planted: DUP-002, 3PL-PICK, 3PL-KIT, 3PL-STOR, 3PL-VAS
│   ├── demo_invoice_ltl.csv            # Planted: LTL-REWT, LTL-CLSS, ACC-LIFT, ACC-AUTH
│   └── demo_invoice_ltl.edi            # Valid X12 EDI-210 (ISA/GS/ST/B3/N1/LX/L0/L1/L7/SE/GE/IEA)
└── tests\
    ├── helpers.js                      # Ephemeral temp SQLite DB, server fixture, mock Ed25519 keypair
    ├── parsers.test.js                 # RFC-4180 CSV/TSV/JSON/EDI-210, currency parser, address normalizer
    ├── rules.test.js                   # All 9 rules, MBG waiver, tolerance, non-double-count, re-audit preservation
    ├── db_auth.test.js                 # WAL/FKs, scrypt, sessions, workspace isolation, demo reset
    ├── billing.test.js                 # Stripe/LS HMAC verification, replay guard, 503 disabled, FP1.* Ed25519, tier caps
    ├── exporters.test.js               # CSV formula neutralization, MD, offline HTML/SVG, white-label, sqlite snapshot
    ├── api.test.js                     # Full /api/* integration, error shape, CSRF, CSP headers, preview endpoints
    └── cli.test.js                     # Subprocess tests for bin/cli.js commands & exit codes 0/1/2/3/4
```

### 2.1 `package.json` Contract
```json
{
  "name": "freightparity",
  "version": "1.0.0",
  "description": "Local-first, zero-dependency 3PL, LTL, and small-parcel invoice audit engine, claim-window tracker, and dispute packet generator.",
  "type": "module",
  "engines": {
    "node": ">=24.0.0"
  },
  "bin": {
    "freightparity": "./bin/cli.js"
  },
  "main": "./src/server.js",
  "exports": {
    ".": "./src/server.js",
    "./engine": "./src/engine/rules.js",
    "./core": "./src/engine/core.js",
    "./db": "./src/db.js"
  },
  "scripts": {
    "start": "node src/server.js",
    "dev": "node --watch src/server.js",
    "cli": "node bin/cli.js",
    "seed": "node bin/cli.js seed-demo",
    "test": "node --test tests/*.test.js",
    "test:quiet": "node --no-warnings=ExperimentalWarning --test tests/*.test.js",
    "license:gen": "node bin/cli.js license-gen"
  },
  "dependencies": {},
  "devDependencies": {},
  "license": "UNLICENSED"
}
```
> **Note:** `"dependencies"` and `"devDependencies"` MUST both stay `{}`.

---

## 3. Runtime Topology & Data Flow

```text
  Browser (/ and /app)                  CLI (node bin/cli.js / cron)
   ├── public/index.html                 ├── init / seed-demo / preview
   ├── public/app.html                   ├── import-* (CSV/TSV/JSON/EDI-210)
   └── ES Modules + Inline SVG           ├── audit --window-alerts (exit 1 on <=3d)
           │                             ├── report / export-disputes / batch-audit
           ▼ HTTP (127.0.0.1:4310)       └── license-gen / license-verify
    src/server.js (node:http)                        │
      ├── Security Headers / CSP / CSRF              │
      ├── Rate Limiter (auth + preview)              │
      ├── src/auth.js (scrypt + sessions)            │
      ├── src/billing.js (Stripe/LS + Ed25519)       │
      ├── src/engine/core.js (Parse + Map + Hash) ◄──┘
      ├── src/engine/rules.js (9 Rule Modules)
      ├── src/engine/remediation.js (FSM + Packets + ROI)
      └── src/exporters/index.js (CSV/MD/HTML/JSON/SQLite)
                    │
                    ▼ Parameterized SQL (WAL, FK=ON)
        src/db.js (node:sqlite DatabaseSync)
                    │
                    ▼
          ./data/app.sqlite   (or DB_PATH; VACUUM INTO exports isolated <slug>.sqlite)
```

### 3.1 Single-DB Server vs. Isolated Per-Workspace `.sqlite` Files
1. **Default Server Mode:** Uses a single SQLite file at `DB_PATH` (default `./data/app.sqlite`) containing auth/billing tables plus all domain tables partitioned by `workspace_id`.
2. **Consultant / CLI Isolation Mode:**
   - CLI `init ./clients/acme.sqlite` creates a standalone `.sqlite` file initialized with the identical schema and a single local owner + workspace.
   - `GET /api/workspaces/:workspaceId/export-sqlite` (and `exportSqliteWorkspace`) safely exports only that workspace's rows into a portable, standalone `.sqlite` file using a temporary `DatabaseSync` (or `VACUUM INTO` followed by workspace row purge inside the snapshot) — never mutating the live `app.sqlite`.
   - Note: Never use `VACUUM INTO` on a path derived from unsanitized user input; always generate server-controlled temp filenames in `DATA_DIR/tmp/`.

### 3.2 `node:sqlite` Implementation Gotchas (Mandatory)
- `DatabaseSync` has **no** built-in `.transaction()` helper. All multi-statement writes MUST use `withTransaction(db, fn)` in `src/db.js`.
- Always pass positional `?` parameters (`stmt.run(...params)`, `stmt.get(...params)`, `stmt.all(...params)`). Never interpolate user values into SQL strings. Sort columns and directions MUST be mapped through strict `Object.freeze({...})` allowlists.
- Convert `DatabaseSync` null-prototype row objects via `{ ...row }` when returning objects from DB helpers if JSON/prototype helpers (`hasOwnProperty`) are expected.
- Note on stderr: Node v24 may emit `ExperimentalWarning: SQLite is an experimental feature` on stderr. CLI commands writing `--json` MUST write pure JSON to `stdout` only; operational logs go to `stderr`.

---

## 4. Configuration (`src/config.js`) & Logging (`src/logger.js`)

### 4.1 Environment Variables (`src/config.js`)
| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `"development"` | `"production"` \| `"development"` \| `"test"` |
| `HOST` | `"127.0.0.1"` | Loopback bind by default for local privacy |
| `PORT` | `4310` | HTTP server port |
| `DB_PATH` | `"./data/app.sqlite"` | Path to primary SQLite database |
| `DATA_DIR` | `"./data"` | Base directory for exports/tmp snapshots |
| `EXPORT_DIR` | `"./data/exports"` | Generated packet/report directory (path-traversal guarded) |
| `SESSION_TTL_HOURS` | `168` (7 days) | Opaque session lifetime |
| `DEMO_SESSION_TTL_HOURS` | `24` | Ephemeral demo session lifetime |
| `MAX_UPLOAD_BYTES` | `15728640` (15 MB) | Max JSON/CSV/EDI request body size |
| `AUDIT_DEFAULT_TOLERANCE_CENTS` | `5` (`$0.05`) | Default variance threshold |
| `CRITICAL_WINDOW_DAYS` | `3` | Days remaining threshold for `CRITICAL` / CLI exit `1` |
| `LOG_LEVEL` | `"info"` | `"debug"` \| `"info"` \| `"warn"` \| `"error"` \| `"silent"` |
| `LOG_FORMAT` | `"json"` (`"pretty"` in dev) | Structured log output format |
| `TRUST_PROXY` | `"false"` | If `"true"`, reads `X-Forwarded-For` for rate limiting & cookie `Secure` flag |
| `COOKIE_SECURE` | `"auto"` | `"true"` \| `"false"` \| `"auto"` (`true` in production HTTPS) |
| `PUBLIC_BASE_URL` | `"http://127.0.0.1:4310"` | Redirect base for checkout/reports |
| `RATE_LIMIT_ENABLED` | `"true"` (`"false"` in test) | Sliding-window limiter on auth & preview endpoints |
| `ALLOW_LOCAL_AUTO_OWNER` | `"false"` | Reserved flag; v1 defaults to explicit Auth or Demo mode |
| `STRIPE_WEBHOOK_SECRET` | `""` | Empty → Stripe webhook cleanly returns `503 BILLING_PROVIDER_DISABLED` |
| `STRIPE_SECRET_KEY` | `""` | Optional; empty → `/api/billing/checkout` returns `503` |
| `STRIPE_PRICE_IDS_JSON` | `"{}"` | Map `{ "starter_monthly": "price_...", ... }` |
| `LEMONSQUEEZY_WEBHOOK_SECRET` | `""` | Empty → LemonSqueezy webhook cleanly returns `503 BILLING_PROVIDER_DISABLED` |
| `LEMONSQUEEZY_API_KEY` | `""` | Optional; empty → LemonSqueezy checkout disabled |
| `LEMONSQUEEZY_STORE_ID` | `""` | Optional |
| `LEMONSQUEEZY_VARIANT_IDS_JSON` | `"{}"` | Map `{ "starter_monthly": "12345", ... }` |
| `LICENSE_PUBLIC_KEY_PEM` | `DEFAULT_EMBEDDED_PUBKEY` | Ed25519 SPKI public key PEM for offline `FP1.*` verification (must support override for tests!) |
| `LICENSE_PRIVATE_KEY_PEM` | `""` | **CLI/vendor-only** Ed25519 PKCS8 private key PEM for `license-gen` (never exposed by API) |

### 4.2 Exported Symbols — `src/config.js`
```js
export function loadConfig(env = process.env): AppConfig;
export const PRICING_TIERS: Readonly<Record<TierId, TierDefinition>>;
// TierId = 'free_preview' | 'audit_pack' | 'starter' | 'growth' | 'agency'
export const RULE_CATALOG: ReadonlyArray<RuleCatalogEntry>;
// 14 rule codes across Modules 1–7 (DUP-001, DUP-002, PAR-RATE, PAR-MBG, PAR-DIM, ACC-RESI, ACC-LIFT, ACC-AUTH, 3PL-PICK, 3PL-KIT, 3PL-STOR, 3PL-VAS, LTL-REWT, LTL-CLSS) + WIN-ALERT (Module 8 metadata) + REC-TRACK (Module 9 ROI ledger)
export const ERROR_CODES: Readonly<Record<string, { status: number, message: string }>>;
export const DEFAULT_VENDOR_POLICIES: Readonly<Record<VendorType, VendorPolicyDefaults>>;
export const NMFC_DENSITY_CLASS_TABLE: ReadonlyArray<{ minPcf: number, maxPcf: number, nmfcClass: number }>;
export const APP_VERSION: string; // '1.0.0'
```

**Canonical `PRICING_TIERS` Matrix (matching A10 `[Estimate]`):**
| `tierId` | Label | Monthly (`cents`) | Annual (`cents`) | One-Time (`cents`) | `maxWorkspaces` | `maxVendorsPerWorkspace` | `historyDays` | `edi210` | `exports` | `whiteLabel` | `cliCron` | `agencyRollup` |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: | :---: | :---: | :---: |
| `free_preview` | Free | `0` | `0` | `0` | `1` | `2` | `31` | `false` | `false` *(demo watermarked allowed on `is_demo=1`)* | `false` | `false` | `false` |
| `audit_pack` | One-Time Audit Pack | `0` | `0` | `34900` | `1` | `null` (unlimited) | `365` | `true` | `true` | `false` | `false` | `false` |
| `starter` | Basic | `2000` | `20000` | `0` | `1` | `3` | `null` (unlimited) | `false` | `true` | `false` | `false` | `false` |
| `growth` | Pro | `4900` | `49000` | `0` | `3` | `null` (unlimited) | `null` | `true` | `true` | `false` | `true` | `false` |
| `agency` | Agency | `9900` | `99000` | `0` | `null` (unlimited) | `null` (unlimited) | `null` | `true` | `true` | `true` | `true` | `true` |

> **Demo Workspace Policy:** Any workspace with `is_demo = 1` bypasses export paywalls **exclusively for the synthetic demo data**, stamping `SAMPLE — DEMO DATA` visibly across every exported CSV header comment/note, Markdown banner, HTML watermark, and JSON metadata (`isDemo: true`). Non-demo workspaces enforce real tier limits.

### 4.3 Exported Symbols — `src/logger.js`
```js
export function createLogger(opts?: { level?: string, format?: 'json' | 'pretty', stream?: NodeJS.WritableStream }): Logger;
// Logger methods: debug(msg, meta?), info(msg, meta?), warn(msg, meta?), error(msg, meta?), child(bindings)
export function redactSecrets(obj: unknown): unknown;
// Redacts keys matching /secret|password|token|signature|private_?key|authorization|cookie|license_?key/i
```

---

## 5. Authoritative SQLite Schema (`src/db.js`)

### 5.1 PRAGMAs Applied on Every Connection
```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
```

### 5.2 Complete DDL (Version `1`, Tracked in `schema_migrations`)
```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,           -- format: scrypt$N$r$p$<salt_hex>$<hash_hex>
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'demo')),
  is_demo_user INTEGER NOT NULL DEFAULT 0 CHECK (is_demo_user IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,       -- SHA-256 hex of raw opaque bearer/cookie token
  csrf_token TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS entitlements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL DEFAULT 'free_preview' CHECK (tier_id IN ('free_preview', 'audit_pack', 'starter', 'growth', 'agency')),
  source TEXT NOT NULL DEFAULT 'default' CHECK (source IN ('default', 'stripe', 'lemonsqueezy', 'license')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled', 'expired')),
  billing_interval TEXT CHECK (billing_interval IN ('monthly', 'annual', 'one_time', NULL)),
  external_customer_id TEXT,
  external_subscription_id TEXT,
  period_start TEXT,
  period_end TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  license_fingerprint TEXT NOT NULL UNIQUE,  -- SHA-256 of raw FP1.* key (never store raw secret if avoidable; last 8 chars masked)
  key_preview TEXT NOT NULL,                 -- e.g. 'FP1...a9c4'
  tier_id TEXT NOT NULL CHECK (tier_id IN ('audit_pack', 'starter', 'growth', 'agency')),
  issued_to_email TEXT NOT NULL,
  max_workspaces INTEGER,
  issued_at TEXT NOT NULL,
  expires_at TEXT,                           -- NULL = perpetual
  payload_json TEXT NOT NULL,
  activated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_licenses_user ON licenses(user_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'lemonsqueezy')),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'ignored', 'failed')),
  payload_sha256 TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE(provider, event_id)
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  default_tolerance_cents INTEGER NOT NULL DEFAULT 5 CHECK (default_tolerance_cents >= 0),
  critical_window_days INTEGER NOT NULL DEFAULT 3 CHECK (critical_window_days >= 0),
  urgent_window_days INTEGER NOT NULL DEFAULT 7 CHECK (urgent_window_days >= 1),
  soon_window_days INTEGER NOT NULL DEFAULT 14 CHECK (soon_window_days >= 1),
  monthly_freight_spend_cents INTEGER NOT NULL DEFAULT 0,   -- user-supplied baseline for ROI %
  benchmark_contingency_pct REAL NOT NULL DEFAULT 40.0,     -- [Estimate] 35-50% A03 comparison slider
  branding_json TEXT NOT NULL DEFAULT '{}',                 -- white-label { companyName, logoDataUrl, accentHex, footerNote }
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(owner_user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_user_id);

CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code TEXT NOT NULL,                                       -- uppercase slug e.g. 'UPS_US', 'ACME_3PL'
  name TEXT NOT NULL,
  vendor_type TEXT NOT NULL CHECK (vendor_type IN ('parcel', 'ltl', '3pl')),
  payment_terms_days INTEGER NOT NULL DEFAULT 30,
  dispute_window_days INTEGER NOT NULL DEFAULT 180,         -- overcharge billing window
  mbg_window_days INTEGER NOT NULL DEFAULT 15,              -- late delivery MBG window
  damage_window_days INTEGER NOT NULL DEFAULT 60,           -- loss/damage window
  prepay_window_days INTEGER NOT NULL DEFAULT 14,           -- 3PL pre-pay invoice dispute window (7-14d)
  mbg_waived INTEGER NOT NULL DEFAULT 0 CHECK (mbg_waived IN (0, 1)),
  dim_divisor INTEGER NOT NULL DEFAULT 139 CHECK (dim_divisor > 0),
  weight_tolerance_lb REAL NOT NULL DEFAULT 10.0,
  weight_tolerance_pct REAL NOT NULL DEFAULT 2.0,
  storage_billing_basis TEXT NOT NULL DEFAULT 'avg' CHECK (storage_billing_basis IN ('avg', 'peak', 'eom')),
  require_accessorial_approval INTEGER NOT NULL DEFAULT 1 CHECK (require_accessorial_approval IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, code)
);
CREATE INDEX IF NOT EXISTS idx_vendors_ws ON vendors(workspace_id);

CREATE TABLE IF NOT EXISTS mapping_presets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE, -- NULL = built-in system preset
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  vendor_type TEXT CHECK (vendor_type IN ('parcel', 'ltl', '3pl', 'reference', NULL)),
  dataset_type TEXT NOT NULL CHECK (dataset_type IN ('invoices', 'rate_cards', 'skus', 'addresses', 'wms_orders', 'storage_snapshots', 'ltl_bols')),
  format TEXT NOT NULL DEFAULT 'csv' CHECK (format IN ('csv', 'tsv', 'json', 'edi210')),
  skip_rows INTEGER NOT NULL DEFAULT 0,
  column_map_json TEXT NOT NULL,                            -- { canonicalField: sourceHeader }
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_presets_ws_code ON mapping_presets(COALESCE(workspace_id, '__SYSTEM__'), code);

CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
  dataset_type TEXT NOT NULL CHECK (dataset_type IN ('invoices', 'rate_cards', 'skus', 'addresses', 'wms_orders', 'storage_snapshots', 'ltl_bols')),
  source_filename TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('csv', 'tsv', 'json', 'edi210')),
  preset_code TEXT,
  file_sha256 TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  inserted_rows INTEGER NOT NULL DEFAULT 0,
  skipped_duplicate_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  column_map_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_batches_ws ON import_batches(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_cards (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  service_code TEXT NOT NULL,                               -- e.g. 'GROUND', '2DAY', '3PL_STD', 'LTL_FAK'
  effective_from TEXT NOT NULL,                             -- YYYY-MM-DD
  effective_to TEXT,                                        -- NULL = open-ended
  discount_pct REAL NOT NULL DEFAULT 0.0,
  min_charge_cents INTEGER NOT NULL DEFAULT 0,
  fuel_surcharge_pct REAL NOT NULL DEFAULT 0.0,
  dim_divisor INTEGER,                                      -- overrides vendor.dim_divisor when set
  accessorial_schedule_json TEXT NOT NULL DEFAULT '{}',     -- { "RES": 495, "LIFT": "EXCLUDED", "INSIDE": 7500 } (cents or 'EXCLUDED')
  fee_schedule_json TEXT NOT NULL DEFAULT '{}',             -- 3PL fees in cents: { "BASE_PICK": 250, "ADDITIONAL_PICK": 65, "KIT_PICK": 325, "PALLET_STORAGE": 1800, "BIN_STORAGE": 250 }
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_cards_lookup ON rate_cards(workspace_id, vendor_id, service_code, effective_from);

CREATE TABLE IF NOT EXISTS rate_card_tiers (
  id TEXT PRIMARY KEY,
  rate_card_id TEXT NOT NULL REFERENCES rate_cards(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  zone TEXT NOT NULL,                                       -- '2'..'8', 'ALL', or LTL class e.g. 'CLASS_70'
  min_weight_lb REAL NOT NULL,
  max_weight_lb REAL NOT NULL,
  base_rate_cents INTEGER NOT NULL,
  per_lb_over_cents INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tiers_card_zone ON rate_card_tiers(rate_card_id, zone, min_weight_lb, max_weight_lb);

CREATE TABLE IF NOT EXISTS sku_master (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  length_in REAL NOT NULL,
  width_in REAL NOT NULL,
  height_in REAL NOT NULL,
  actual_weight_lb REAL NOT NULL,
  is_kit INTEGER NOT NULL DEFAULT 0 CHECK (is_kit IN (0, 1)),
  kit_component_count INTEGER NOT NULL DEFAULT 0,
  kit_bom_json TEXT NOT NULL DEFAULT '[]',                  -- [{ "sku": "COMP-A", "qty": 1 }]
  pallet_slot_factor REAL NOT NULL DEFAULT 0.0,
  effective_from TEXT NOT NULL DEFAULT '2020-01-01',
  effective_to TEXT,
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_sku_ws ON sku_master(workspace_id, sku);

CREATE TABLE IF NOT EXISTS address_book (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  address_hash TEXT NOT NULL,                               -- SHA-256 of normalized street|city|state|postal5|country
  company_name TEXT NOT NULL DEFAULT '',
  street1 TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  postal_code TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'US',
  address_type TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (address_type IN ('COMMERCIAL_DOCK', 'RESIDENTIAL', 'LIMITED_ACCESS', 'UNKNOWN')),
  has_liftgate_required INTEGER NOT NULL DEFAULT 0 CHECK (has_liftgate_required IN (0, 1)),
  verification_source TEXT NOT NULL DEFAULT 'manual',
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, address_hash)
);
CREATE INDEX IF NOT EXISTS idx_addr_ws_hash ON address_book(workspace_id, address_hash);

CREATE TABLE IF NOT EXISTS wms_orders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
  order_id TEXT NOT NULL,
  work_order_ref TEXT,                                      -- matches VAS / receiving work orders
  order_date TEXT NOT NULL,
  ship_date TEXT,
  status TEXT NOT NULL DEFAULT 'SHIPPED' CHECK (status IN ('SHIPPED', 'CANCELLED', 'VOID', 'PENDING', 'VAS_COMPLETE')),
  line_count INTEGER NOT NULL DEFAULT 1,
  unit_count INTEGER NOT NULL DEFAULT 1,
  is_single_sku INTEGER NOT NULL DEFAULT 1 CHECK (is_single_sku IN (0, 1)),
  has_kit INTEGER NOT NULL DEFAULT 0 CHECK (has_kit IN (0, 1)),
  shipped_weight_lb REAL,
  shipped_length_in REAL,
  shipped_width_in REAL,
  shipped_height_in REAL,
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
  line_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_id, order_id, line_hash)
);
CREATE INDEX IF NOT EXISTS idx_wms_orders_lookup ON wms_orders(workspace_id, order_id);
CREATE INDEX IF NOT EXISTS idx_wms_orders_wo ON wms_orders(workspace_id, work_order_ref);

CREATE TABLE IF NOT EXISTS wms_order_lines (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  wms_order_pk TEXT NOT NULL REFERENCES wms_orders(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  is_kit_parent INTEGER NOT NULL DEFAULT 0 CHECK (is_kit_parent IN (0, 1)),
  is_kit_component INTEGER NOT NULL DEFAULT 0 CHECK (is_kit_component IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_wms_lines_order ON wms_order_lines(workspace_id, order_id, sku);

CREATE TABLE IF NOT EXISTS storage_snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
  snapshot_date TEXT NOT NULL,                              -- YYYY-MM-DD
  sku TEXT,
  storage_unit TEXT NOT NULL CHECK (storage_unit IN ('PALLET', 'BIN', 'CUBIC_FT')),
  qty REAL NOT NULL,
  work_order_ref TEXT,
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
  line_hash TEXT NOT NULL,
  UNIQUE(workspace_id, line_hash)
);
CREATE INDEX IF NOT EXISTS idx_storage_ws_date ON storage_snapshots(workspace_id, vendor_id, snapshot_date, storage_unit);

CREATE TABLE IF NOT EXISTS ltl_bols (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
  bol_number TEXT NOT NULL,
  pro_number TEXT,
  ship_date TEXT NOT NULL,
  signed_weight_lb REAL NOT NULL,
  length_in REAL,
  width_in REAL,
  height_in REAL,
  pallet_count INTEGER NOT NULL DEFAULT 1,
  nmfc_code TEXT,
  nmfc_class TEXT,                                          -- e.g. '70', '92.5', '125'
  authorized_accessorials_json TEXT NOT NULL DEFAULT '[]',  -- e.g. ["LIFT"]
  address_hash TEXT,
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
  line_hash TEXT NOT NULL,
  UNIQUE(workspace_id, line_hash)
);
CREATE INDEX IF NOT EXISTS idx_bol_ws_pro ON ltl_bols(workspace_id, pro_number);
CREATE INDEX IF NOT EXISTS idx_bol_ws_bol ON ltl_bols(workspace_id, bol_number);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  invoice_date TEXT NOT NULL,                               -- YYYY-MM-DD
  due_date TEXT,
  period_start TEXT,
  period_end TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  total_billed_cents INTEGER NOT NULL DEFAULT 0,
  line_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_id, vendor_id, invoice_number)
);
CREATE INDEX IF NOT EXISTS idx_invoices_ws_date ON invoices(workspace_id, invoice_date DESC);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL DEFAULT 1,
  line_hash TEXT NOT NULL,                                  -- SHA-256 idempotency hash
  tracking_or_pro TEXT,
  bol_number TEXT,
  order_id TEXT,
  work_order_ref TEXT,
  sku TEXT,
  ship_date TEXT,
  promised_delivery_date TEXT,
  actual_delivery_date TEXT,
  service_code TEXT,
  zone TEXT,
  charge_type TEXT NOT NULL DEFAULT 'FREIGHT' CHECK (charge_type IN ('FREIGHT', 'ACCESSORIAL', 'FUEL', 'PICK_PACK', 'KIT', 'STORAGE', 'VAS', 'OTHER')),
  charge_code TEXT NOT NULL,                                -- normalized uppercase e.g. 'BASE', 'RES', 'LIFT', 'BASE_PICK', 'ADDITIONAL_PICK', 'PALLET_STORAGE', 'LABEL'
  description TEXT NOT NULL DEFAULT '',
  qty REAL NOT NULL DEFAULT 1,
  billed_weight_lb REAL,
  billed_length_in REAL,
  billed_width_in REAL,
  billed_height_in REAL,
  billed_dim_divisor INTEGER,
  billed_nmfc_class TEXT,
  storage_unit TEXT CHECK (storage_unit IN ('PALLET', 'BIN', 'CUBIC_FT', NULL)),
  dest_street1 TEXT,
  dest_city TEXT,
  dest_state TEXT,
  dest_postal_code TEXT,
  dest_country TEXT DEFAULT 'US',
  dest_address_hash TEXT,
  billed_cents INTEGER NOT NULL,
  base_charge_cents INTEGER,
  fuel_charge_cents INTEGER,
  raw_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(workspace_id, line_hash)
);
CREATE INDEX IF NOT EXISTS idx_inv_lines_ws_vendor ON invoice_lines(workspace_id, vendor_id);
CREATE INDEX IF NOT EXISTS idx_inv_lines_tracking ON invoice_lines(workspace_id, tracking_or_pro);
CREATE INDEX IF NOT EXISTS idx_inv_lines_order ON invoice_lines(workspace_id, order_id);
CREATE INDEX IF NOT EXISTS idx_inv_lines_bol ON invoice_lines(workspace_id, bol_number);
CREATE INDEX IF NOT EXISTS idx_inv_lines_addr ON invoice_lines(workspace_id, dest_address_hash);

CREATE TABLE IF NOT EXISTS audit_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  as_of_date TEXT NOT NULL,                                 -- YYYY-MM-DD
  tolerance_cents INTEGER NOT NULL,
  rules_executed_json TEXT NOT NULL,
  lines_evaluated INTEGER NOT NULL DEFAULT 0,
  findings_count INTEGER NOT NULL DEFAULT 0,
  total_variance_cents INTEGER NOT NULL DEFAULT 0,
  critical_count INTEGER NOT NULL DEFAULT 0,
  critical_cents INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT NOT NULL DEFAULT '{}',                  -- per-rule, per-vendor, window_alerts rollup
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_runs_ws ON audit_runs(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_findings (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  audit_run_id TEXT NOT NULL REFERENCES audit_runs(id) ON DELETE CASCADE,
  vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  invoice_line_id TEXT REFERENCES invoice_lines(id) ON DELETE SET NULL,
  finding_fingerprint TEXT NOT NULL,                        -- deterministic key preserving dispositions on re-audit
  rule_code TEXT NOT NULL,                                  -- DUP-001..LTL-CLSS (never WIN-ALERT!)
  rule_module INTEGER NOT NULL CHECK (rule_module BETWEEN 1 AND 7),
  severity TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  title TEXT NOT NULL,
  reference_id TEXT,                                        -- tracking / PRO / BOL / order_id / SKU
  sku TEXT,
  charge_code TEXT,
  expected_cents INTEGER NOT NULL,
  billed_cents INTEGER NOT NULL,
  variance_cents INTEGER NOT NULL,                          -- billed_cents - expected_cents (>0 recoverable)
  credited_cents INTEGER NOT NULL DEFAULT 0,
  pricing_method TEXT NOT NULL DEFAULT 'exact' CHECK (pricing_method IN ('exact', 'rate_card', 'schedule', 'weight_delta_only', 'duplicate_full', 'accessorial_full')),
  invoice_date TEXT NOT NULL,
  claim_deadline_date TEXT NOT NULL,
  days_remaining INTEGER NOT NULL,
  window_bucket TEXT NOT NULL CHECK (window_bucket IN ('EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DISPUTED', 'CREDITED', 'REJECTED', 'WAIVED')),
  dispute_ref TEXT,
  notes TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL,                              -- full structured proof comparing billed vs ground truth
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, finding_fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_findings_ws_status ON audit_findings(workspace_id, status, window_bucket);
CREATE INDEX IF NOT EXISTS idx_findings_ws_rule ON audit_findings(workspace_id, rule_code);
CREATE INDEX IF NOT EXISTS idx_findings_ws_vendor ON audit_findings(workspace_id, vendor_id);
CREATE INDEX IF NOT EXISTS idx_findings_ws_var ON audit_findings(workspace_id, variance_cents DESC);

CREATE TABLE IF NOT EXISTS dispute_packets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
  packet_number TEXT NOT NULL,                              -- e.g. 'PKT-2026-0001'
  title TEXT NOT NULL,
  group_by TEXT NOT NULL CHECK (group_by IN ('invoice', 'rule', 'vendor')),
  finding_ids_json TEXT NOT NULL,
  findings_count INTEGER NOT NULL,
  total_claimed_cents INTEGER NOT NULL,
  total_credited_cents INTEGER NOT NULL DEFAULT 0,
  snapshot_sha256 TEXT NOT NULL,                            -- frozen SHA-256 over canonical sorted findings JSON
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'CLOSED')),
  carrier_ticket_ref TEXT,
  submitted_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, packet_number)
);
CREATE INDEX IF NOT EXISTS idx_packets_ws ON dispute_packets(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,                                     -- e.g. 'finding.status_changed', 'packet.created', 'license.activated'
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ws ON audit_events(workspace_id, created_at DESC);
```

### 5.3 Exported Symbols — `src/db.js`
```js
export function openDatabase(dbPath?: string): DatabaseSync;
// Ensures parent dir exists, applies PRAGMAs, runs runMigrations(db), returns live DatabaseSync.
export function runMigrations(db: DatabaseSync): { currentVersion: number, applied: number[] };
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T;
// Nested-safe BEGIN IMMEDIATE / SAVEPOINT wrapper.
export function newId(prefix: string): string;
// Returns `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`.
export function nowIso(): string;
export function todayUtc(): string; // 'YYYY-MM-DD'
export function rowToObj<T>(row: unknown): T | null;
export function rowsToArr<T>(rows: unknown[]): T[];
export function closeDatabase(db: DatabaseSync): void;
export function exportWorkspaceToSqliteFile(db: DatabaseSync, workspaceId: string, outPath: string): { path: string, bytes: number, tablesExported: Record<string, number> };
// Creates a brand-new standalone DatabaseSync at outPath with identical DDL and copies only the single workspace's rows cleanly (zero leakage of other workspaces or users' passwords/sessions!).
```

---

## 6. Seed & Synthetic Sample Data (`src/seed.js` & `samples/*`)

All sample fixtures are **100% synthetic demo data**, labeled `SAMPLE — DEMO DATA` everywhere in UI/exports, and use dates **relative to `asOfDate` (default `todayUtc()`)** when seeded by `src/seed.js` so claim-window cliffs (`CRITICAL <=3d`, `URGENT <=7d`, `SOON <=14d`, `OPEN >14d`) always demonstrate live urgency regardless of when the user launches the demo!

### 6.1 `src/seed.js` Exported Functions
```js
export function seedDemoWorkspace(db: DatabaseSync, userId: string, opts?: {
  workspaceId?: string,
  slug?: string,
  name?: string,
  asOfDate?: string,
  resetExisting?: boolean,
}): { workspaceId: string, slug: string, summary: { vendors: number, invoices: number, invoiceLines: number, findingsCount: number, totalVarianceCents: number, criticalCount: number } };

export function loadSampleFilesFromDisk(samplesDir?: string): Record<string, string>;
```

### 6.2 `samples/*` Planted Discrepancies (Deterministic Rule Coverage)
Every rule module has at least one planted discrepancy across the 3 synthetic vendors (`UPS_US`, `ACME_3PL`, `APEX_LTL`):

| File | Rule(s) Exercised | Planted Discrepancy Type |
| :--- | :--- | :--- |
| `samples/demo_invoice_ups.csv` | `DUP-001`, `PAR-RATE`, `PAR-MBG`, `PAR-DIM`, `ACC-RESI` | Cross-invoice exact duplicate tracking; zone/discount overcharge & fuel % drift; 2-day late delivery (when `mbg_waived = 0`); laser-scan inflated box dims / 139 vs. 166 divisor; residential surcharge billed on verified `COMMERCIAL_DOCK` address |
| `samples/demo_invoice_3pl.csv` | `DUP-002`, `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS` | Split-invoice duplicate pick fee; cancelled order billed as shipped + single-SKU order billed as multi-pick; kit billed as parent + child components; pallets billed post-exit above snapshot count; ghost labeling VAS missing WMS `work_order_ref` |
| `samples/demo_invoice_ltl.csv` | `LTL-REWT`, `LTL-CLSS`, `ACC-LIFT`, `ACC-AUTH` | Post-delivery re-weigh (`+185 lb` over signed BOL); NMFC re-class (`70 -> 100`) vs. cubic density & BOL; unauthorized liftgate surcharge; unapproved accessorial fee over schedule cap |
| `samples/demo_invoice_ltl.edi` | EDI-210 Parser + `LTL-REWT`, `ACC-LIFT` | Valid X12 `ISA`/`GS`/`ST`/`B3`/`N1`/`LX`/`L0`/`L1`/`L7`/`SE`/`GE`/`IEA` interchange matching `demo_ltl_bols.csv` |

> **Target Demo Total:** Planted synthetic discrepancies intentionally total roughly **~$2,500–$3,200** `[Synthetic Demo Target — exact cent total is computed dynamically by src/engine/rules.js on seed and asserted in tests/rules.test.js; never hardcode displayed KPIs in UI!]`.

---

## 7. Exact Backend Module Contracts & Exported Function Signatures

### 7.1 `src/auth.js`
```js
export function hashPassword(password: string): string;
// scryptSync with N=16384, r=8, p=1, 16-byte random salt, 64-byte derived key.
// Output: `scrypt$16384$8$1$<saltHex>$<derivedHex>`.
export function verifyPassword(password: string, storedHash: string): boolean;
// Recomputes scryptSync and compares via crypto.timingSafeEqual.
export function registerUser(db: DatabaseSync, input: { email: string, password: string, name: string }): { user: PublicUser, session: SessionBundle, defaultWorkspace: WorkspaceSummary };
export function loginUser(db: DatabaseSync, input: { email: string, password: string }): { user: PublicUser, session: SessionBundle };
export function createDemoSession(db: DatabaseSync, asOfDate?: string): { user: PublicUser, session: SessionBundle, workspace: WorkspaceSummary };
// Creates isolated is_demo_user=1 user + calls seedDemoWorkspace().
export function createSession(db: DatabaseSync, userId: string, opts?: { isDemo?: boolean, ttlHours?: number }): SessionBundle;
// Returns { rawToken, csrfToken, expiresAt }. Only SHA-256(rawToken) stored in DB!
export function getSessionFromToken(db: DatabaseSync, rawToken: string): { session: SessionRow, user: PublicUser, entitlement: EntitlementSummary } | null;
export function revokeSession(db: DatabaseSync, rawToken: string): boolean;
export function pruneExpiredSessions(db: DatabaseSync): number;
export function parseCookies(cookieHeader?: string): Record<string, string>;
export function extractAuthToken(req: http.IncomingMessage): { token: string | null, source: 'bearer' | 'cookie' | null };
export function requireAuth(db: DatabaseSync, req: http.IncomingMessage): AuthContext; // throws AppError('UNAUTHORIZED', 401)
export function assertWorkspaceAccess(db: DatabaseSync, userId: string, workspaceId: string): WorkspaceRow; // throws AppError('WORKSPACE_NOT_FOUND', 404)
export function verifyCsrf(req: http.IncomingMessage, authSource: 'bearer' | 'cookie', config: AppConfig): void;
// Cookie-authenticated mutating requests require header `X-FreightParity-CSRF: 1` (or matching session csrf_token) AND matching Origin/Host when Origin header is present.
export function buildSessionCookie(rawToken: string, maxAgeSeconds: number, secure: boolean): string;
export function buildClearSessionCookie(secure: boolean): string;
```

### 7.2 `src/engine/core.js` — Parsers, Normalizers, Presets & Ingestion
```js
export const BUILTIN_PRESETS: ReadonlyArray<MappingPresetDef>;
// Includes the 6 required invoice presets + reference presets:
// 1. ups_billing_center     (invoices, parcel, csv)
// 2. fedex_billing_online   (invoices, parcel, csv)
// 3. shopify_fulfillment    (wms_orders, 3pl, csv)
// 4. shipstation_shipments  (wms_orders, parcel, csv)
// 5. generic_3pl_invoice    (invoices, 3pl, csv)
// 6. generic_ltl_invoice    (invoices, ltl, csv)
// + reference/companion: generic_3pl_wms_orders, generic_3pl_storage, generic_ltl_bol,
//   rate_card_csv, sku_master_csv, address_book_csv, edi_210_default

export function parseCurrencyToCents(raw: string | number | null | undefined): number;
// Strict string parser: "$1,234.56" -> 123456, "(45.20)" -> -4520, "-$0.99" -> -99, "12.5" -> 1250.
// Throws AppError('INVALID_NUMBER') on unparseable non-empty input.
export function parseDateToIso(raw: string | number | null | undefined): string | null;
// Accepts YYYY-MM-DD, MM/DD/YYYY, M/D/YY, YYYYMMDD (EDI), ISO timestamps -> 'YYYY-MM-DD'.
export function parseNumber(raw: unknown): number | null;
export function normalizeAddress(addr: { street1?: string, city?: string, state?: string, postalCode?: string, country?: string }): { normalized: string, postal5: string, addressHash: string };
// Uppercases, collapses whitespace, strips punctuation, normalizes USPS suffixes (STREET->ST, AVENUE->AVE, BOULEVARD->BLVD, DRIVE->DR, ROAD->RD, LANE->LN, SUITE->STE, APARTMENT->APT), truncates US ZIP to 5 digits, hashes via SHA-256.
export function normalizeChargeCode(raw: string | null | undefined, vendorType?: string): { chargeCode: string, chargeType: ChargeType };
// Maps vendor aliases (e.g. 'RESIDENTIAL SURCHARGE' -> { chargeCode: 'RES', chargeType: 'ACCESSORIAL' }, 'LIFTGATE DELIVERY' -> 'LIFT', 'FSC' -> 'FUEL', 'PICK FEE' -> 'BASE_PICK', etc.).
export function normalizeNmfcClass(raw: string | number | null | undefined): string | null;
// Standardizes '070' -> '70', 'Class 92.5' -> '92.5'.
export function sha256Hex(input: string): string;
export function computeLineHash(parts: Array<string | number | null | undefined>): string;

export function detectFormat(content: string, filename?: string): 'csv' | 'tsv' | 'json' | 'edi210';
// Detects X12 EDI-210 via /^ISA\*/ (or element sep), JSON via leading [ or {, TSV via extension/tab density, else CSV.
export function parseDelimited(content: string, opts?: { delimiter?: ',' | '\t', skipRows?: number }): { headers: string[], rows: Record<string, string>[] };
// Full RFC-4180 parser: strips UTF-8 BOM (\uFEFF), handles CRLF/LF, quoted fields, escaped "" quotes, embedded newlines/commas, trims duplicate headers safely.
export function parseJsonRecords(content: string): { headers: string[], rows: Record<string, unknown>[] };
// Accepts array of objects or { rows|data|lines|invoices: [...] }.
export function parseEdi210(content: string): { headers: string[], rows: Record<string, string>[], meta: { interchangeControlNo: string, isaDate: string, segmentCount: number, scac: string } };
// Parses X12 210 segments: ISA, GS, ST, B3 (invoice #, ship date, net due, total cents), N1 (SH/CN/BT names/addresses), N3, N4, LX, L0 (weight, qty, volume), L1 (rate, charge cents, charge code), L7 (NMFC code & class), SE, GE, IEA. Handles segment terminators (~ or \n) and element separator from ISA[3].
export function parseDocument(content: string, opts?: { format?: 'auto' | 'csv' | 'tsv' | 'json' | 'edi210', filename?: string, skipRows?: number }): ParsedDocument;

export function suggestPresetAndMap(headers: string[], datasetType?: DatasetType, customPresets?: MappingPresetDef[]): { matchedPreset: string | null, confidence: number, columnMap: Record<string, string> };
export function inspectUpload(db: DatabaseSync, workspaceId: string | null, input: { content: string, filename?: string, format?: string, datasetType?: DatasetType, skipRows?: number }): InspectResult;
// Stateless (read-only lookup of custom presets if workspaceId provided). Returns format, detectedDatasetType, headers, sampleRows (max 10), suggestedPreset, columnMap, warnings.
export function commitImport(db: DatabaseSync, input: {
  workspaceId: string,
  vendorId?: string | null,
  datasetType: DatasetType,
  content: string,
  filename: string,
  format?: 'auto' | 'csv' | 'tsv' | 'json' | 'edi210',
  presetCode?: string | null,
  columnMap?: Record<string, string>,
  skipRows?: number,
}): ImportBatchResult;
// Runs inside withTransaction(db). Enforces idempotent line_hash deduplication, updates invoices header totals, returns { batch, insertedRows, skippedDuplicateRows, errorRows, warnings }.
export function deleteImportBatch(db: DatabaseSync, workspaceId: string, batchId: string): { deletedBatchId: string, removedInvoices: number, removedLines: number };
export function listPresets(db: DatabaseSync, workspaceId: string): MappingPresetDef[];
export function createCustomPreset(db: DatabaseSync, workspaceId: string, input: CreatePresetInput): MappingPresetDef;
export function updateCustomPreset(db: DatabaseSync, workspaceId: string, presetId: string, patch: Partial<CreatePresetInput>): MappingPresetDef;
export function deleteCustomPreset(db: DatabaseSync, workspaceId: string, presetId: string): { deletedPresetId: string };
```

### 7.3 `src/engine/rules.js` — The 9 Deterministic Audit Modules
Every rule function is **pure and deterministic** (zero I/O, zero network, zero randomness), making it callable by both `runAuditEngine` (SQLite-backed) and `runPreviewAnalysis` (stateless landing page lead magnet).

```js
export function addUtcDays(isoDate: string, days: number): string;
export function diffUtcDays(laterIso: string, earlierIso: string): number;
export function classifyWindowBucket(daysRemaining: number, thresholds?: { critical?: number, urgent?: number, soon?: number }): 'EXPIRED' | 'CRITICAL' | 'URGENT' | 'SOON' | 'OPEN';
export function computeDimWeightLb(dims: { lengthIn: number, widthIn: number, heightIn: number }, divisor: number): number;
// Returns Math.ceil((L * W * H) / divisor).
export function computeCubicDensityPcf(weightLb: number, dims: { lengthIn: number, widthIn: number, heightIn: number }): { cubicFeet: number, densityPcf: number, guidelineNmfcClass: number | null };
// cubicFeet = (L * W * H) / 1728; densityPcf = weightLb / cubicFeet.

// --- 9 Rule Module Functions ---
export function ruleDuplicates(ctx: AuditContext): RawFinding[];          // Module 1: DUP-001, DUP-002
export function ruleParcelRateCard(ctx: AuditContext): RawFinding[];      // Module 2: PAR-RATE, PAR-MBG (skips MBG if vendor.mbg_waived === 1)
export function ruleDimWeight(ctx: AuditContext): RawFinding[];           // Module 3: PAR-DIM
export function ruleAddressAndAccessorials(ctx: AuditContext): RawFinding[]; // Module 4: ACC-RESI, ACC-LIFT, ACC-AUTH
export function rule3plPickAndKit(ctx: AuditContext): RawFinding[];       // Module 5: 3PL-PICK, 3PL-KIT
export function rule3plStorageAndVas(ctx: AuditContext): RawFinding[];    // Module 6: 3PL-STOR, 3PL-VAS
export function ruleLtlBolDiff(ctx: AuditContext): RawFinding[];          // Module 7: LTL-REWT, LTL-CLSS
export function applyClaimWindows(findings: RawFinding[], vendorsById: Map<string, VendorRow>, asOfDate: string, thresholds: WindowThresholds): { enrichedFindings: EnrichedFinding[], windowAlerts: WindowAlertSummary }; // Module 8: WIN-ALERT (NO duplicate finding rows!)
export function computeRecoveryRoi(findings: FindingRow[], opts: { monthlySpendCents: number, subscriptionMonthlyCents: number, benchmarkContingencyPct: number }): RecoveryRoiSummary; // Module 9: REC-TRACK

export function runAuditEngine(db: DatabaseSync, workspaceId: string, opts?: {
  asOfDate?: string,           // defaults todayUtc()
  toleranceCents?: number,     // defaults workspace.default_tolerance_cents (5)
  ruleCodes?: string[] | null, // optional subset filter
  vendorIds?: string[] | null, // optional vendor filter
  preserveDispositions?: boolean, // default true
}): AuditRunResult;
// Executes in withTransaction(db). Inserts audit_runs row, upserts audit_findings preserving non-OPEN statuses, removes stale OPEN findings from prior runs no longer triggered, returns full AuditRunResult including summary_json.

export function runPreviewAnalysis(input: {
  content: string,
  filename?: string,
  format?: 'auto' | 'csv' | 'tsv' | 'json' | 'edi210',
  vendorType?: 'parcel' | 'ltl' | '3pl' | 'auto',
  asOfDate?: string,
  monthlySpendCents?: number,
  contingencyPct?: number,
}): PreviewAnalysisResult;
// Runs stateless in-memory duplicate + accessorial + DIM + claim-window + basic rate variance checks (without persisting user CSV).
// Returns AGGREGATE counts, bucket totals, rule summary counts, and contingency-vs-flat-fee ROI — redacting itemized tracking/line exports for the free lead magnet!
```

**Exact `resolveClaimWindowDays(vendor, ruleCode)` Rule:**
- `PAR-MBG` → `vendor.mbg_window_days` (default `15`; rule skipped if `vendor.mbg_waived === 1`)
- `3PL-*` or `DUP-*` on `vendor.vendor_type === '3pl'` → `vendor.prepay_window_days` (default `14`, configurable `7–14`)
- Loss/damage (`CLAIM_DAMAGE` category if present) → `vendor.damage_window_days` (default `60`)
- All other `PAR-*`, `ACC-*`, `LTL-*`, `DUP-*` on parcel/LTL → `vendor.dispute_window_days` (default `180`)

### 7.4 `src/engine/remediation.js` — Dispositions, Packets, Dashboard & Alerts
```js
export const ALLOWED_TRANSITIONS: Readonly<Record<FindingStatus, FindingStatus[]>>;
// OPEN -> ['DISPUTED', 'WAIVED', 'REJECTED']
// DISPUTED -> ['CREDITED', 'REJECTED', 'OPEN']
// CREDITED -> ['DISPUTED']
// REJECTED -> ['OPEN']
// WAIVED -> ['OPEN']

export function queryFindings(db: DatabaseSync, workspaceId: string, filters?: FindingQueryFilters): PaginatedResult<FindingDto>;
export function getFindingDetail(db: DatabaseSync, workspaceId: string, findingId: string): FindingDetailDto;
export function updateFindingDisposition(db: DatabaseSync, workspaceId: string, findingId: string, userId: string, patch: {
  status?: FindingStatus,
  creditedCents?: number,
  disputeRef?: string | null,
  notes?: string,
}): FindingDto;
// Note: Transitioning to 'CREDITED' defaults creditedCents to variance_cents if omitted; enforces 0 <= creditedCents <= variance_cents (unless user explicitly passes overrideNote).
export function bulkUpdateFindingStatus(db: DatabaseSync, workspaceId: string, userId: string, input: {
  findingIds: string[], // max 500
  status: FindingStatus,
  disputeRef?: string | null,
  notes?: string,
}): { updatedCount: number, skippedIds: Array<{ id: string, reason: string }> };

export function createDisputePacket(db: DatabaseSync, workspaceId: string, userId: string, input: {
  title?: string,
  vendorId?: string | null,
  groupBy?: 'invoice' | 'rule' | 'vendor',
  findingIds?: string[],
  filter?: { vendorId?: string, ruleCodes?: string[], status?: FindingStatus, minVarianceCents?: number },
}): DisputePacketDto;
// Freezes canonical sorted findings into snapshot_sha256, assigns sequential PKT-YYYY-NNNN.
export function listDisputePackets(db: DatabaseSync, workspaceId: string): DisputePacketDto[];
export function getDisputePacketDetail(db: DatabaseSync, workspaceId: string, packetId: string): DisputePacketDetailDto;
export function updateDisputePacket(db: DatabaseSync, workspaceId: string, packetId: string, userId: string, patch: {
  status?: 'DRAFT' | 'SUBMITTED' | 'CLOSED',
  carrierTicketRef?: string | null,
  submittedAt?: string | null,
  notes?: string,
  markFindingsDisputed?: boolean, // when status transitions to SUBMITTED
}): DisputePacketDto;

export function getDashboardSummary(db: DatabaseSync, workspaceId: string, opts?: { asOfDate?: string }): DashboardSummaryDto;
export function getClaimAlerts(db: DatabaseSync, workspaceId: string, opts?: { asOfDate?: string, bucket?: string }): ClaimAlertsDto;
export function getAgencyRollup(db: DatabaseSync, userId: string, opts?: { asOfDate?: string }): AgencyRollupDto;
```

### 7.5 `src/exporters/index.js` — Exports & White-Label Print-to-PDF Reports
```js
export function csvEscapeCell(value: unknown, opts?: { numeric?: boolean }): string;
// RFC-4180 quoting + formula-injection neutralization: non-numeric strings starting with =, +, -, @, \t, \r are prefixed with "'".
export function formatCents(cents: number, currency?: string): string;
// Pure integer arithmetic formatter: 123456 -> "$1,234.56", -500 -> "-$5.00".
export function escapeHtml(str: unknown): string;

export function exportDisputePacket(packetDetail: DisputePacketDetailDto, workspace: WorkspaceRow, format: 'csv' | 'md' | 'html' | 'json', opts?: { whiteLabelAllowed?: boolean }): ExportArtifact;
// Returns { content: string, contentType: string, filename: string, sha256: string }.
// html: standalone offline document with @media print CSS, inline SVG rule-breakdown chart, email draft block, white-label header (when agency-entitled), and prominent SAMPLE — DEMO DATA banner when workspace.is_demo === 1.
export function exportReport(db: DatabaseSync, workspaceId: string, opts: {
  type: 'executive' | 'disputes' | 'findings' | 'roi',
  format: 'csv' | 'md' | 'html' | 'json',
  vendorId?: string,
  status?: string,
  from?: string,
  to?: string,
  whiteLabelAllowed?: boolean,
}): ExportArtifact;
export function generateEmailDraft(packetDetail: DisputePacketDetailDto, vendor: VendorRow | null, workspace: WorkspaceRow): { subject: string, body: string };
```

### 7.6 `src/billing.js` — Entitlements, Webhooks & Offline Ed25519 Licenses
```js
export function getEntitlements(db: DatabaseSync, userId: string): EntitlementSummary;
// Computes effective tier (highest active non-expired tier between subscription/entitlement row and active licenses), limits, usage counts, and provider readiness flags.
export function assertEntitlement(db: DatabaseSync, userId: string, capability: 'export' | 'edi210' | 'white_label' | 'cli_cron' | 'agency_rollup' | 'add_workspace' | 'add_vendor', context?: { workspaceId?: string, isDemo?: boolean }): void;
// Throws AppError('ENTITLEMENT_REQUIRED', 403, { capability, currentTier, requiredTier }).
// Bypasses 'export' on isDemo===true so prospects can preview watermarked demo packets!
export function assertHistoryWindow(db: DatabaseSync, userId: string, invoiceDates: string[], opts?: { isDemo?: boolean }): void;
// Throws AppError('HISTORY_WINDOW_EXCEEDED', 403) when tier has finite historyDays (e.g. audit_pack=90) and invoice span exceeds limit.

// --- Offline Signed License Keys (Ed25519 via node:crypto) ---
// Format: FP1.<base64url(JSON_payload)>.<base64url(ed25519_sig)>
// Payload: { v: 1, tierId, email, maxWorkspaces, issuedAt, expiresAt: string | null, lid: string }
export function generateLicenseKey(payload: LicensePayloadInput, privateKeyPem: string): { licenseKey: string, payload: LicensePayload };
export function verifyLicenseKey(licenseKey: string, publicKeyPem: string, opts?: { nowIso?: string }): { valid: boolean, payload?: LicensePayload, reason?: 'MALFORMED' | 'BAD_SIGNATURE' | 'EXPIRED' | 'INVALID_TIER' };
export function activateLicenseKey(db: DatabaseSync, userId: string, licenseKey: string, config: AppConfig): { license: LicenseDto, entitlement: EntitlementSummary };
export function revokeLicense(db: DatabaseSync, userId: string, licenseId: string): void;

// --- Payment Provider HMAC Webhook Verification ---
export function verifyStripeSignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string, opts?: { toleranceSeconds?: number, nowEpochSeconds?: number }): { valid: boolean, reason?: string };
// Parses t=...,v1=...; computes HMAC-SHA256(`${t}.${rawBody}`), compares with timingSafeEqual, checks |now - t| <= toleranceSeconds (default 300).
export function verifyLemonSqueezySignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): { valid: boolean, reason?: string };
// Computes HMAC-SHA256 hex digest of rawBody, compares with timingSafeEqual.
export function handleStripeWebhook(db: DatabaseSync, rawBody: Buffer, signatureHeader: string | undefined, config: AppConfig): { status: 'processed' | 'duplicate' | 'ignored', eventId: string, eventType: string };
// Throws AppError('BILLING_PROVIDER_DISABLED', 503) if !config.stripeWebhookSecret.
// Handles checkout.session.completed, customer.subscription.created/updated/deleted, invoice.payment_failed.
export function handleLemonSqueezyWebhook(db: DatabaseSync, rawBody: Buffer, signatureHeader: string | undefined, config: AppConfig): { status: 'processed' | 'duplicate' | 'ignored', eventId: string, eventType: string };
// Throws AppError('BILLING_PROVIDER_DISABLED', 503) if !config.lemonsqueezyWebhookSecret.
// Handles order_created, subscription_created/updated/cancelled/expired/payment_failed.
export function createCheckoutSession(db: DatabaseSync, userId: string, input: { tierId: TierId, interval: 'monthly' | 'annual' | 'one_time', provider?: 'stripe' | 'lemonsqueezy' }, config: AppConfig): Promise<{ url: string, sessionId: string, provider: string }>;
// Throws AppError('BILLING_PROVIDER_DISABLED', 503) when provider API secrets/price IDs are not configured.
```

### 7.7 `src/server.js`
```js
export function createAppServer(opts?: { config?: AppConfig, db?: DatabaseSync, logger?: Logger }): {
  server: http.Server,
  db: DatabaseSync,
  config: AppConfig,
  start: () => Promise<{ url: string, host: string, port: number }>,
  stop: () => Promise<void>,
};
// When invoked directly (`import.meta.url === pathToFileURL(process.argv[1]).href`), starts server on config.host:config.port and registers SIGINT/SIGTERM graceful shutdown.
```

**Security Headers Attached to Every HTTP Response:**
- `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`

**Static Routes:**
- `GET /` → `public/index.html`
- `GET /app` (and `GET /app/`) → `public/app.html`
- `GET /css/*`, `GET /js/*` → served from `public/` with strict `path.resolve` containment check (404 on traversal) and accurate MIME types (`text/css`, `application/javascript`, `image/svg+xml`, `text/html; charset=utf-8`).

---

## 8. Authoritative REST API Contract (`/api/*`)

### 8.1 Conventions & Standard Error Envelope
- **Base Prefix:** `/api`
- **Content-Type:** `application/json; charset=utf-8` (except export downloads returning `text/csv`, `text/markdown`, `text/html`, or `application/x-sqlite3`).
- **Auth Modes:**
  - `public`: No auth required.
  - `session`: Valid `fp_session` cookie OR `Authorization: Bearer <rawToken>` header.
  - `cookie/csrf`: Mutating methods (`POST`, `PATCH`, `PUT`, `DELETE`) using cookie auth MUST include header `X-FreightParity-CSRF: 1` (exact value `'1'` or session `csrfToken`). Bearer auth is CSRF-exempt.
  - `webhook`: Raw request body HMAC signature verified (no cookie/bearer auth).
- **Money Fields:** Always integer cents suffixed `Cents` in JSON (e.g., `varianceCents: 14250` = `$142.50`).
- **Standard Error Shape (ALL `4xx`/`5xx` JSON responses):**
```json
{
  "error": "Human-readable explanation of what went wrong",
  "code": "MACHINE_READABLE_ERROR_CODE",
  "details": {}
}
```
*(The `details` key is omitted when empty.)*

### 8.2 Canonical `ERROR_CODES`
| Code | HTTP | Meaning |
| :--- | :---: | :--- |
| `VALIDATION_ERROR` | `400` | Invalid JSON, missing required field, bad enum/date/number |
| `BAD_IMPORT_FORMAT` | `400` | Unparseable CSV/TSV/JSON/EDI-210 payload |
| `INVALID_TRANSITION` | `400` | Disallowed finding or packet disposition transition |
| `UNAUTHORIZED` | `401` | Missing, invalid, or expired session |
| `INVALID_CREDENTIALS` | `401` | Wrong email or password |
| `INVALID_WEBHOOK_SIGNATURE` | `401` | Missing/invalid/replayed Stripe or LemonSqueezy HMAC signature |
| `INVALID_LICENSE_KEY` | `400` | Malformed, tampered, or expired `FP1.*` license key |
| `CSRF_FAILED` | `403` | Missing/invalid `X-FreightParity-CSRF` header or Origin mismatch |
| `ENTITLEMENT_REQUIRED` | `403` | Active tier does not unlock requested feature/limit |
| `HISTORY_WINDOW_EXCEEDED` | `403` | Invoice date range exceeds tier history cap (e.g. 90-day Audit Pack) |
| `DEMO_ONLY_ACTION` | `403` | Action (`reset-demo`) attempted on a real workspace |
| `NOT_FOUND` | `404` | Route or resource not found |
| `WORKSPACE_NOT_FOUND` | `404` | Unknown workspace or not owned by requester |
| `CONFLICT` | `409` | Duplicate email, workspace slug, vendor code, or preset code |
| `PAYLOAD_TOO_LARGE` | `413` | Body exceeds `MAX_UPLOAD_BYTES` |
| `RATE_LIMITED` | `429` | Sliding-window rate limit exceeded (returns `Retry-After` header) |
| `INTERNAL_ERROR` | `500` | Unexpected server error (stack never leaked in production) |
| `BILLING_PROVIDER_DISABLED` | `503` | Stripe/LemonSqueezy secrets not configured |

### 8.3 Complete `/api/*` Endpoint Matrix

#### A. Health & Metadata
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/health` | `public` | `200` | Res: `{ status: "ok", version: "1.0.0", db: "connected", uptimeSec: number }` |
| `GET` | `/api/meta` | `public` | `200` | Res: `{ name: "FreightParity", version, ruleCatalog: RuleCatalogEntry[], builtinPresets: PresetSummary[], pricingTiers: TierDefinition[], billing: { stripeEnabled: boolean, lemonsqueezyEnabled: boolean, offlineLicenseEnabled: true }, limits: { maxUploadBytes: number } }` |

#### B. Landing Page Free Preview & ROI Calculator (Zero Auth)
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `POST` | `/api/preview/roi` | `public` | `200` | Req: `{ monthlySpendCents: number, estimatedErrorPct?: number (default 4), contingencyPct?: number (default 40), tierId?: 'starter'\|'growth'\|'agency' }` <br> Res: `{ assumptionsNote: string, monthlySpendCents, estimatedErrorPct, estimatedLeakageMonthlyCents, contingencyFeeMonthlyCents, contingencyFeeAnnualCents, freightParityMonthlyCents, freightParityAnnualCents, netSavingsVsContingencyMonthlyCents, netSavingsVsContingencyAnnualCents, keptByShipperAnnualCents, paybackMultiple: number, isEstimate: true }` |
| `POST` | `/api/preview/analyze` | `public` | `200` | Req: `{ content: string, filename?: string, format?: 'auto'\|'csv'\|'tsv'\|'json'\|'edi210', vendorType?: 'auto'\|'parcel'\|'ltl'\|'3pl', asOfDate?: string, monthlySpendCents?: number, contingencyPct?: number }` <br> Res: `{ format, detectedVendorType, rowsAnalyzed, totalBilledCents, varianceCount, totalEstimatedVarianceCents, windowBuckets: { EXPIRED, CRITICAL, URGENT, SOON, OPEN }, byRuleSummary: Array<{ ruleCode, title, count, varianceCents }>, lockedFieldsNote: "Itemized line-level dispute packets require Audit Pack or active plan.", isEstimate: true }` |

#### C. Authentication & Demo Session
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `POST` | `/api/auth/register` | `public` | `201` | Req: `{ email, password (min 8 chars), name }` <br> Res: `{ user, token, csrfToken, expiresAt, defaultWorkspace, entitlement }` + `Set-Cookie: fp_session=...` |
| `POST` | `/api/auth/login` | `public` | `200` | Req: `{ email, password }` <br> Res: `{ user, token, csrfToken, expiresAt, entitlement, workspaces: WorkspaceSummary[] }` + `Set-Cookie` |
| `POST` | `/api/auth/logout` | `session` | `200` | Req: `{}` <br> Res: `{ ok: true }` + clears `fp_session` cookie |
| `GET` | `/api/auth/me` | `session` | `200` | Res: `{ user, csrfToken, entitlement, workspaces: WorkspaceSummary[], isDemo: boolean }` |
| `POST` | `/api/demo/start` | `public` | `201` | Req: `{ asOfDate?: string }` <br> Res: `{ user, token, csrfToken, expiresAt, workspace, seedSummary, entitlement, isDemo: true }` + `Set-Cookie` |

#### D. Workspaces
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/workspaces` | `session` | `200` | Res: `{ workspaces: WorkspaceSummary[] }` |
| `POST` | `/api/workspaces` | `session` | `201` | *(Checks `add_workspace` entitlement)* Req: `{ name, slug?, currency?, monthlyFreightSpendCents?, benchmarkContingencyPct?, defaultToleranceCents? }` <br> Res: `{ workspace: WorkspaceDto }` |
| `GET` | `/api/workspaces/:workspaceId` | `session` | `200` | Res: `{ workspace: WorkspaceDto, counts: { vendors, invoices, invoiceLines, rateCards, skus, addresses, wmsOrders, storageSnapshots, ltlBols, openFindings, packets } }` |
| `PATCH` | `/api/workspaces/:workspaceId` | `session` | `200` | Req: `{ name?, currency?, defaultToleranceCents?, criticalWindowDays?, urgentWindowDays?, soonWindowDays?, monthlyFreightSpendCents?, benchmarkContingencyPct?, branding?: { companyName?, logoDataUrl?, accentHex?, footerNote? } }` *(branding requires `white_label` entitlement)* <br> Res: `{ workspace: WorkspaceDto }` |
| `DELETE` | `/api/workspaces/:workspaceId` | `session` | `200` | Req: `{ confirmSlug: string }` <br> Res: `{ deletedWorkspaceId: string }` |
| `POST` | `/api/workspaces/:workspaceId/reset-demo` | `session` | `200` | *(Only `is_demo === 1`, else `403 DEMO_ONLY_ACTION`)* Req: `{ asOfDate?: string }` <br> Res: `{ workspace, seedSummary }` |
| `GET` | `/api/workspaces/:workspaceId/export-sqlite` | `session` | `200` | *(Entitlement `export` or `is_demo`)* Res: binary `application/x-sqlite3`, `Content-Disposition: attachment; filename="<slug>-backup.sqlite"`, header `X-FreightParity-SHA256` |

#### E. Vendors & Mapping Presets
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/workspaces/:workspaceId/vendors` | `session` | `200` | Res: `{ vendors: VendorDto[] }` |
| `POST` | `/api/workspaces/:workspaceId/vendors` | `session` | `201` | *(Checks `add_vendor` entitlement)* Req: `{ code, name, vendorType: 'parcel'\|'ltl'\|'3pl', paymentTermsDays?, disputeWindowDays?, mbgWindowDays?, damageWindowDays?, prepayWindowDays?, mbgWaived?, dimDivisor?, weightToleranceLb?, weightTolerancePct?, storageBillingBasis?, requireAccessorialApproval?, notes? }` <br> Res: `{ vendor: VendorDto }` |
| `PATCH` | `/api/workspaces/:workspaceId/vendors/:vendorId` | `session` | `200` | Req: partial vendor fields (`active?`, policies, etc.) <br> Res: `{ vendor: VendorDto }` |
| `DELETE` | `/api/workspaces/:workspaceId/vendors/:vendorId` | `session` | `200` | Res: `{ deletedVendorId: string }` |
| `GET` | `/api/workspaces/:workspaceId/presets` | `session` | `200` | Res: `{ presets: MappingPresetDto[] }` *(system + custom)* |
| `POST` | `/api/workspaces/:workspaceId/presets` | `session` | `201` | Req: `{ code, name, vendorType?, datasetType, format?, skipRows?, columnMap: Record<string,string> }` <br> Res: `{ preset: MappingPresetDto }` |
| `PATCH` | `/api/workspaces/:workspaceId/presets/:presetId` | `session` | `200` | *(Cannot edit `is_system === 1`)* Req: partial preset <br> Res: `{ preset: MappingPresetDto }` |
| `DELETE` | `/api/workspaces/:workspaceId/presets/:presetId` | `session` | `200` | Res: `{ deletedPresetId: string }` |

#### F. Reference Master Data (Rate Cards, SKUs, Addresses, WMS, Storage, BOLs)
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/workspaces/:workspaceId/rate-cards` | `session` | `200` | Query: `?vendorId=` <br> Res: `{ rateCards: RateCardWithTiersDto[] }` |
| `POST` | `/api/workspaces/:workspaceId/rate-cards` | `session` | `201` | Req: `{ vendorId, name, serviceCode, effectiveFrom, effectiveTo?, discountPct?, minChargeCents?, fuelSurchargePct?, dimDivisor?, accessorialSchedule?, feeSchedule?, notes?, tiers?: Array<{ zone, minWeightLb, maxWeightLb, baseRateCents, perLbOverCents? }> }` <br> Res: `{ rateCard: RateCardWithTiersDto }` |
| `PATCH` | `/api/workspaces/:workspaceId/rate-cards/:rateCardId` | `session` | `200` | Req: partial rate card (optional `tiers` replaces existing tiers atomically) <br> Res: `{ rateCard: RateCardWithTiersDto }` |
| `DELETE` | `/api/workspaces/:workspaceId/rate-cards/:rateCardId` | `session` | `200` | Res: `{ deletedRateCardId: string }` |
| `GET` | `/api/workspaces/:workspaceId/skus` | `session` | `200` | Query: `?q=&page=1&pageSize=50` <br> Res: `{ items: SkuDto[], total, page, pageSize }` |
| `POST` | `/api/workspaces/:workspaceId/skus` | `session` | `201` | Req: `{ items: Array<{ sku, description?, lengthIn, widthIn, heightIn, actualWeightLb, isKit?, kitComponentCount?, kitBom?, palletSlotFactor? }> }` (or single object) <br> Res: `{ upsertedCount: number, items: SkuDto[] }` |
| `PATCH` | `/api/workspaces/:workspaceId/skus/:skuId` | `session` | `200` | Res: `{ sku: SkuDto }` |
| `DELETE` | `/api/workspaces/:workspaceId/skus/:skuId` | `session` | `200` | Res: `{ deletedSkuId: string }` |
| `GET` | `/api/workspaces/:workspaceId/addresses` | `session` | `200` | Query: `?q=&addressType=&page=1&pageSize=50` <br> Res: `{ items: AddressDto[], total, page, pageSize }` |
| `POST` | `/api/workspaces/:workspaceId/addresses` | `session` | `201` | Req: `{ items: Array<{ companyName?, street1, city, state, postalCode, country?, addressType, hasLiftgateRequired?, verificationSource? }> }` (or single object) <br> Res: `{ upsertedCount: number, items: AddressDto[] }` |
| `PATCH` | `/api/workspaces/:workspaceId/addresses/:addressId` | `session` | `200` | Res: `{ address: AddressDto }` |
| `DELETE` | `/api/workspaces/:workspaceId/addresses/:addressId` | `session` | `200` | Res: `{ deletedAddressId: string }` |
| `GET` | `/api/workspaces/:workspaceId/wms-orders` | `session` | `200` | Query: `?q=&status=&page=1&pageSize=50` <br> Res: `{ items: WmsOrderDto[], total, page, pageSize }` |
| `GET` | `/api/workspaces/:workspaceId/storage-snapshots` | `session` | `200` | Query: `?vendorId=&from=&to=&page=1&pageSize=50` <br> Res: `{ items: StorageSnapshotDto[], total, page, pageSize }` |
| `GET` | `/api/workspaces/:workspaceId/ltl-bols` | `session` | `200` | Query: `?vendorId=&q=&page=1&pageSize=50` <br> Res: `{ items: LtlBolDto[], total, page, pageSize }` |

#### G. Data Ingestion & Invoices
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `POST` | `/api/workspaces/:workspaceId/imports/inspect` | `session` | `200` | Req: `{ content: string, filename?: string, format?: 'auto'\|'csv'\|'tsv'\|'json'\|'edi210', datasetType?: DatasetType, skipRows?: number }` <br> Res: `{ format, headers: string[], totalRows: number, sampleRows: object[], suggestedPreset: string\|null, confidence: number, columnMap: Record<string,string>, canonicalFields: Array<{ key, label, required }>, warnings: string[] }` |
| `POST` | `/api/workspaces/:workspaceId/imports` | `session` | `201` | *(Checks `edi210` entitlement when format=`edi210` & `!isDemo`; checks `historyDays` on invoices)* Req: `{ datasetType, content, filename, vendorId?, format?: 'auto'\|'csv'\|'tsv'\|'json'\|'edi210', presetCode?, columnMap?, skipRows? }` <br> Res: `{ batch: ImportBatchDto, insertedRows, skippedDuplicateRows, errorRows, warnings: string[] }` |
| `GET` | `/api/workspaces/:workspaceId/imports` | `session` | `200` | Res: `{ batches: ImportBatchDto[] }` |
| `GET` | `/api/workspaces/:workspaceId/imports/:batchId` | `session` | `200` | Res: `{ batch: ImportBatchDto }` |
| `DELETE` | `/api/workspaces/:workspaceId/imports/:batchId` | `session` | `200` | Res: `{ deletedBatchId, removedInvoices, removedLines }` |
| `GET` | `/api/workspaces/:workspaceId/invoices` | `session` | `200` | Query: `?vendorId=&from=&to=&q=&page=1&pageSize=50` <br> Res: `{ items: InvoiceDto[], total, page, pageSize }` |
| `GET` | `/api/workspaces/:workspaceId/invoices/:invoiceId` | `session` | `200` | Res: `{ invoice: InvoiceDto, lines: InvoiceLineDto[] }` |

#### H. Audit Engine, Dashboard, Alerts & Agency Rollup
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `POST` | `/api/workspaces/:workspaceId/audit/run` | `session` | `200` | Req: `{ toleranceCents?: number, asOfDate?: string, ruleCodes?: string[], vendorIds?: string[], preserveDispositions?: boolean }` <br> Res: `{ run: AuditRunDto, findingsCount, totalVarianceCents, criticalCount, criticalCents, windowAlerts: WindowAlertSummary, byRule: RuleSummary[], byVendor: VendorSummary[] }` |
| `GET` | `/api/workspaces/:workspaceId/audit/runs` | `session` | `200` | Res: `{ runs: AuditRunDto[] }` |
| `GET` | `/api/workspaces/:workspaceId/audit/runs/:runId` | `session` | `200` | Res: `{ run: AuditRunDto }` |
| `GET` | `/api/workspaces/:workspaceId/dashboard` | `session` | `200` | Query: `?asOfDate=` <br> Res: `{ isDemo: boolean, asOfDate: string, lastRunAt: string\|null, kpis: { totalBilledCents, totalRecoverableCents, openCents, disputedCents, creditedCents, forfeitedCents, criticalExpiringCents, criticalCount, findingsCount, contingencyTaxSavedEstimateCents, subscriptionAnnualizedCents, netRoiCents }, byRule: Array<{ ruleCode, ruleModule, title, count, varianceCents }>, byVendor: Array<{ vendorId, vendorName, vendorType, billedCents, varianceCents, errorRatePct, openCount, criticalCount }>, windowBuckets: Array<{ bucket, count, varianceCents }>, monthlyTrend: Array<{ month, billedCents, varianceCents, creditedCents, errorRatePct }>, roi: RecoveryRoiSummary }` |
| `GET` | `/api/workspaces/:workspaceId/alerts` | `session` | `200` | Query: `?asOfDate=&bucket=CRITICAL\|URGENT\|SOON\|OPEN\|EXPIRED` <br> Res: `{ asOfDate, totalsByBucket: Record<Bucket, { count, varianceCents }>, items: AlertFindingDto[] }` |
| `GET` | `/api/agency/rollup` | `session` | `200` | *(Requires `agency_rollup` entitlement)* Query: `?asOfDate=` <br> Res: `{ workspacesCount, totalOpenCents, totalCriticalCents, totalCreditedCents, workspaces: Array<{ workspaceId, slug, name, isDemo, openCents, criticalCount, criticalCents, creditedCents, lastRunAt }> }` |

#### I. Findings / Discrepancy Workbench
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/workspaces/:workspaceId/findings` | `session` | `200` | Query: `?ruleCode=&vendorId=&status=&windowBucket=&minVarianceCents=&sku=&q=&sort=variance_cents\|days_remaining\|invoice_date\|rule_code\|status&dir=asc\|desc&page=1&pageSize=50` <br> Res: `{ items: FindingDto[], total, page, pageSize, summary: { totalVarianceCents, totalCreditedCents } }` |
| `GET` | `/api/workspaces/:workspaceId/findings/:findingId` | `session` | `200` | Res: `{ finding: FindingDetailDto, invoice: InvoiceDto, invoiceLine: InvoiceLineDto\|null, vendor: VendorDto, allowedNextStatuses: FindingStatus[], history: AuditEventDto[] }` |
| `PATCH` | `/api/workspaces/:workspaceId/findings/:findingId` | `session` | `200` | Req: `{ status?: FindingStatus, creditedCents?: number, disputeRef?: string\|null, notes?: string }` <br> Res: `{ finding: FindingDto }` |
| `POST` | `/api/workspaces/:workspaceId/findings/bulk-status` | `session` | `200` | Req: `{ findingIds: string[], status: FindingStatus, disputeRef?: string\|null, notes?: string }` <br> Res: `{ updatedCount: number, skippedIds: Array<{ id, reason }> }` |

#### J. Dispute Packets & Exports
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/workspaces/:workspaceId/packets` | `session` | `200` | Res: `{ packets: DisputePacketDto[] }` |
| `POST` | `/api/workspaces/:workspaceId/packets` | `session` | `201` | Req: `{ title?, vendorId?, groupBy?: 'invoice'\|'rule'\|'vendor', findingIds?: string[], filter?: { vendorId?, ruleCodes?, status?, minVarianceCents? } }` <br> Res: `{ packet: DisputePacketDto }` |
| `GET` | `/api/workspaces/:workspaceId/packets/:packetId` | `session` | `200` | Res: `{ packet: DisputePacketDetailDto, findings: FindingDto[], emailDraft: { subject, body } }` |
| `PATCH` | `/api/workspaces/:workspaceId/packets/:packetId` | `session` | `200` | Req: `{ status?: 'DRAFT'\|'SUBMITTED'\|'CLOSED', carrierTicketRef?: string\|null, submittedAt?: string\|null, notes?: string, markFindingsDisputed?: boolean }` <br> Res: `{ packet: DisputePacketDto }` |
| `GET` | `/api/workspaces/:workspaceId/packets/:packetId/export` | `session` | `200` | *(Requires `export` entitlement OR `is_demo === 1`)* Query: `?format=csv\|md\|html\|json` <br> Res: Attachment stream with `Content-Type`, `Content-Disposition`, `X-FreightParity-SHA256`, `X-FreightParity-Demo: true\|false` |
| `GET` | `/api/workspaces/:workspaceId/reports/export` | `session` | `200` | *(Requires `export` entitlement OR `is_demo === 1`)* Query: `?type=executive\|disputes\|findings\|roi&format=csv\|md\|html\|json&vendorId=&status=&from=&to=` <br> Res: Attachment stream matching format |

#### K. Billing, Entitlements, Offline Licenses & Webhooks
| Method | Path | Auth | Status | Request / Response |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/billing/status` | `session` | `200` | Res: `{ entitlement: EntitlementSummary, usage: { workspacesCount, vendorsByWorkspace: Record<string,number> }, licenses: LicenseDto[], providers: { stripeEnabled: boolean, lemonsqueezyEnabled: boolean }, pricingTiers: TierDefinition[] }` |
| `POST` | `/api/billing/checkout` | `session` | `200` / `503` | Req: `{ tierId: 'audit_pack'\|'starter'\|'growth'\|'agency', interval: 'one_time'\|'monthly'\|'annual', provider?: 'stripe'\|'lemonsqueezy' }` <br> Res `200`: `{ provider, sessionId, url }` \| Res `503`: `{ error, code: "BILLING_PROVIDER_DISABLED", details: { fallback: "Activate an offline FP1.* license key in Settings." } }` |
| `POST` | `/api/billing/license/activate` | `session` | `200` | Req: `{ licenseKey: string }` <br> Res: `{ license: LicenseDto, entitlement: EntitlementSummary }` |
| `DELETE` | `/api/billing/license/:licenseId` | `session` | `200` | Res: `{ removedLicenseId: string, entitlement: EntitlementSummary }` |
| `POST` | `/api/webhooks/stripe` | `webhook` | `200` / `401` / `503` | Raw body + `Stripe-Signature` header. Res `200`: `{ received: true, status: "processed"\|"duplicate"\|"ignored", eventId }` |
| `POST` | `/api/webhooks/lemonsqueezy` | `webhook` | `200` / `401` / `503` | Raw body + `X-Signature` header. Res `200`: `{ received: true, status: "processed"\|"duplicate"\|"ignored", eventId }` |

---

## 9. CLI Contract (`bin/cli.js` / `freightparity`)

Uses `node:util` `parseArgs` with strict option validation. When `--json` is passed, `stdout` contains **strictly valid JSON**; human logs/warnings write to `stderr`.

### 9.1 Subcommands & Flags
| Command | Flags | Description |
| :--- | :--- | :--- |
| `init <workspace>` | `--name <str> --db <path> --email <str> --password <str>` | Initializes isolated SQLite DB & workspace |
| `seed-demo` | `--db <path> --workspace <slug> --as-of <YYYY-MM-DD> --json` | Seeds synthetic demo workspace (`is_demo = 1`) |
| `import-rates <file>` | `--db --workspace --vendor <code> --preset --map <json> --format` | Imports rate card CSV/JSON |
| `import-skus <file>` | `--db --workspace --preset --map <json> --format` | Imports SKU box master |
| `import-addresses <file>` | `--db --workspace --preset --map <json> --format` | Imports & normalizes address book |
| `import-wms <file>` | `--db --workspace --vendor <code> --preset --map <json> --format` | Imports WMS order/pick ground truth |
| `import-storage <file>` | `--db --workspace --vendor <code> --preset --map <json> --format` | Imports pallet/bin storage snapshots |
| `import-bols <file>` | `--db --workspace --vendor <code> --preset --map <json> --format` | Imports signed LTL BOL master |
| `import-invoice <file>` | `--db --workspace --vendor <code> --preset --map <json> --format` | Imports parcel/3PL/LTL CSV/TSV/JSON/EDI-210 invoices |
| `audit` | `--db --workspace --tolerance <dollars> --as-of <YYYY-MM-DD> --window-alerts --critical-days <n> --json` | Runs 9-rule audit; prints summary |
| `report` | `--db --workspace --type executive\|disputes\|findings\|roi --format html\|md\|csv\|json --out <path>` | Exports audit report |
| `export-disputes` | `--db --workspace --vendor <code> --group-by invoice\|rule\|vendor --format csv\|html\|md\|json --out <dir>` | Creates frozen packet & writes artifacts |
| `batch-audit` | `--dir <folder> --window-alerts --format json\|md --out <dir>` | Runs audits across folder of isolated `.sqlite` client DBs |
| `preview <file>` | `--format auto\|csv\|tsv\|json\|edi210 --vendor-type auto\|parcel\|ltl\|3pl --json` | Zero-signup 1-month variance & cliff lead magnet |
| `serve` | `--port 4310 --host 127.0.0.1 --db <path>` | Starts local HTTP server & logs URL |
| `status` | `--db --workspace --json` | Shows DB counts, active tier, critical expiring count |
| `license-gen` | `--tier audit_pack\|starter\|growth\|agency --email <e> --expires <YYYY-MM-DD> --private-key <path> --seats <n>` | Generates offline Ed25519 `FP1.*` key |
| `license-verify <key>` | `--public-key <path> --json` | Verifies offline `FP1.*` key validity |

### 9.2 Exit Codes
| Code | Meaning |
| :---: | :--- |
| `0` | Success (and no `CRITICAL` expiring claims, or `--window-alerts` not set) |
| `1` | `--window-alerts` triggered: `>= 1` `OPEN` finding expires within `criticalDays` (default `3` days) |
| `2` | Invalid command or CLI arguments |
| `3` | Runtime error (missing file, malformed CSV/EDI, DB failure, invalid license) |
| `4` | Entitlement limit exceeded (e.g., `edi210` or `export` locked on non-demo `free_preview` workspace) |

---

## 10. Frontend Architecture (`public/*`)

### 10.1 Zero-CDN, Offline & WCAG 2.2 AA Guarantees
- **Fonts:** System stack only (`system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`; monospace: `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` with `font-variant-numeric: tabular-nums` on every currency/weight/date column).
- **Color Tokens (`public/css/tokens.css`):** Deep slate/navy industrial ledger aesthetic with verified WCAG 2.2 AA contrast (`>= 4.5:1` for body/labels, `>= 3:1` for large text, borders, and SVG chart series). Example palette:
  - `--bg-canvas: #F4F6F9`, `--bg-surface: #FFFFFF`, `--bg-sidebar: #0F172A`
  - `--text-primary: #0F172A` (`17.8:1` on white), `--text-secondary: #475569` (`7.0:1` on white), `--text-on-dark: #F8FAFC`
  - `--accent: #047857` (emerald-700, `5.5:1` on white — recovery accent), `--accent-hover: #065F46`
  - `--critical: #B91C1C` (red-700), `--urgent: #B45309` (amber-700), `--soon: #1D4ED8` (blue-700), `--muted-badge: #475569`
  - `--focus-ring: 2px solid #2563EB; outline-offset: 2px;`
- **Keyboard Navigation:** Skip link (`#main-content`), roving/logical tab order, `Alt+1..5` view jumps, `Escape` closes modals/drawers and returns focus to trigger element, modal focus trap, live regions (`aria-live="polite"` toasts, `aria-live="assertive"` errors).
- **XSS Safety:** **Never** assign untrusted server/CSV data to `innerHTML`! Build DOM with `document.createElement` + `textContent`, or strict `escapeHtml` helper for controlled static templates.

### 10.2 Exact Frontend Module Exports
| File | Exports | Role |
| :--- | :--- | :--- |
| `public/js/api.js` | `apiFetch(path, opts?)`, `ApiError`, `downloadArtifact(path, fallbackFilename)`, `formatMoney(cents, currency?)`, `formatDate(iso)` | Attaches `X-FreightParity-CSRF: 1`, `credentials: 'same-origin'`, throws structured `ApiError { status, code, message, details }`, redirects to `/` on `401` inside `/app` |
| `public/js/router.js` | `createRouter(routes, outletEl, ctx)`, `navigate(hash)` | Hash router: `#/dashboard`, `#/workbench`, `#/onboarding`, `#/reports`, `#/settings`. Calls `unmount()` on previous view before mounting next; updates `document.title` and moves focus to `<h1>` for screen readers |
| `public/js/app.js` | Bootstraps SPA (entry module loaded by `app.html`) | Loads `/api/auth/me`, manages global state `{ user, entitlement, workspaces, activeWorkspaceId, dashboardCache }`, demo banner + reset button, workspace switcher, keyboard shortcuts, toast helper |
| `public/js/landing.js` | Entry module loaded by `index.html` | Interactive ROI Calculator (`POST /api/preview/roi`) with inline SVG comparison bar chart, drag-and-drop free 1-month preview uploader (`POST /api/preview/analyze`), Launch Demo (`POST /api/demo/start`), Sign-In / Register modal (`POST /api/auth/login` \| `register`) |
| `public/js/views/dashboard.js` | `export function mount(container, ctx)` | Calls `GET /dashboard`, `GET /alerts`, optional `GET /agency/rollup`. Renders KPI strip, 3 crisp inline `<svg role="img" aria-label="...">` charts (Variance by Rule Bar Chart, Claim-Window Cliff Countdown Bars, Monthly Error-Rate & Recovery Trendline), Vendor Scorecard table, "Run Audit" CTA |
| `public/js/views/workbench.js` | `export function mount(container, ctx)` | Calls `GET /findings`, `GET /findings/:id`, `PATCH /findings/:id`, `POST /findings/bulk-status`, `POST /packets`. Multi-facet filters, sortable table, Evidence slide-over drawer comparing billed line vs. WMS/BOL/rate-card/address proof, inline status & `creditedCents` updates |
| `public/js/views/onboarding.js` | `export function mount(container, ctx)` | Guided 3-step drag-and-drop importer: Vendors → Reference Masters → Invoices (`POST /imports/inspect` → interactive column mapper + `POST /presets` → `POST /imports`), import batch receipt, "Run 9-Rule Audit Now" button |
| `public/js/views/reports.js` | `export function mount(container, ctx)` | Calls `GET /packets`, `POST /packets`, `PATCH /packets/:id`, `GET /packets/:id/export`, `GET /reports/export`. Frozen SHA-256 packet builder, copyable email/credit-memo preview modal, CSV/MD/HTML(Print-to-PDF)/JSON downloads, Recovery ROI table |
| `public/js/views/settings.js` | `export function mount(container, ctx)` | Calls `PATCH /workspaces/:id`, vendor CRUD, custom presets CRUD, `GET /billing/status`, `POST /billing/checkout` (gracefully displays `503` offline-license note), `POST /billing/license/activate`, `GET /export-sqlite`, workspace delete modal requiring slug confirmation |

### 10.3 Print-to-PDF White-Label Styling (`@media print`)
- Hides sidebar, navigation, toast region, filter toolbars, and action buttons.
- Expands report/packet preview full-width on US Letter / A4 with `break-inside: avoid` on finding cards and table rows.
- Renders inline SVG charts cleanly in print color (`print-color-adjust: exact`).
- Uses `workspace.branding_json` header/accent/footer when `entitlement.whiteLabel === true`; stamps diagonal/banner `SAMPLE — DEMO DATA` on `is_demo === 1`.

---

## 11. Security, Privacy & Threat Model Summary

| Threat | Control |
| :--- | :--- |
| **SQL Injection** | 100% parameterized `node:sqlite` queries (`?`); sort column/dir mapped via strict `Object.freeze` allowlists. |
| **Password Cracking / Timing Attacks** | `scryptSync` (`N=16384, r=8, p=1`, random 16B salt) + `crypto.timingSafeEqual`. |
| **Session Hijacking / Theft** | 32-byte `randomBytes` opaque token; only SHA-256 hash persisted in DB; `HttpOnly; SameSite=Lax`; revoked on logout. |
| **CSRF** | `SameSite=Lax` cookie + `X-FreightParity-CSRF: 1` (or token match) + `Origin`/`Host` validation on cookie-authenticated mutations. |
| **Cross-Tenant / IDOR** | Every route runs `assertWorkspaceAccess()` and includes `AND workspace_id = ?` in every SQL query. |
| **CSV Formula Injection** | `csvEscapeCell()` prefixes leading `=`, `+`, `-`, `@`, `\t`, `\r` on non-numeric strings with `'`. |
| **XSS / Script Injection** | Strict CSP (`script-src 'self'`, zero inline JS), zero `innerHTML` with user/CSV strings. |
| **Path Traversal** | Static file server & exporter paths resolved with `path.resolve` and asserted `startsWith(baseDir + path.sep)`. |
| **Webhook Spoofing & Replay** | Raw-body HMAC-SHA256 + `timingSafeEqual` + Stripe 300s timestamp window + `webhook_events` UNIQUE `(provider, event_id)` idempotency. |
| **Offline License Forgery** | Asymmetric **Ed25519** signatures: only the public key ships in the app; private key stays offline with vendor CLI (`license-gen`). |
| **Confidential Data Exfiltration** | Default `HOST=127.0.0.1`, zero outbound HTTP calls, zero telemetry, zero external CDNs. |
| **DoS / Large Upload** | Streaming body reader enforces `MAX_UPLOAD_BYTES` (default 15 MB → `413`); sliding-window rate limiter on auth & preview routes (`429`). |

---

## 12. Testing Contract (`tests/*` via `node:test`)

| Test File | Mandatory Assertions |
| :--- | :--- |
| `tests/helpers.js` | Temp dir + fresh SQLite DB factory, live HTTP server helper (`port: 0`), ephemeral Ed25519 keypair generator |
| `tests/parsers.test.js` | Quoted commas, embedded newlines, UTF-8 BOM, CRLF, TSV, JSON, valid X12 EDI-210 parsing, currency string edge cases (`"$1,234.56"`, `"(45.20)"`), address suffix normalization & SHA-256 stability |
| `tests/rules.test.js` | Dedicated tests for all 9 modules (`DUP-001/002`, `PAR-RATE`, `PAR-MBG` + `mbg_waived=1`, `PAR-DIM` 139 vs. 166, `ACC-RESI`/`ACC-LIFT`/`ACC-AUTH`, `3PL-PICK`/`3PL-KIT`, `3PL-STOR`/`3PL-VAS`, `LTL-REWT`/`LTL-CLSS` + density, `WIN-ALERT` non-double-count + UTC boundaries, `REC-TRACK`), plus re-audit disposition preservation on `DISPUTED`/`CREDITED` |
| `tests/db_auth.test.js` | WAL mode active, FK cascades, nested `withTransaction` rollback, `scrypt` verification, session expiry/logout, IDOR rejection (`404`) across two users' workspaces, demo reset guard (`403` on real workspace) |
| `tests/billing.test.js` | Stripe HMAC valid/bad/replayed/duplicate + `503` when secret empty; LemonSqueezy HMAC valid/bad/duplicate + `503` when secret empty; Ed25519 `FP1.*` generate/verify/tamper/expired; tier limits on workspaces, vendors, exports, EDI-210, white-label, and 90-day Audit Pack history |
| `tests/exporters.test.js` | CSV formula-injection neutralization (`=CMD()` prefixed `'`), negative numbers intact, Markdown email draft, offline HTML (assert zero `http://`/`https://` CDN refs!), agency white-label rendering, demo watermark, portable `.sqlite` snapshot contains only target workspace & zero user password hashes |
| `tests/api.test.js` | Full HTTP smoke across `/api/health`, `/api/meta`, `/api/preview/*`, `/api/auth/*`, `/api/demo/start`, `/api/workspaces/*`, `/api/imports/*`, `/api/audit/run`, `/api/dashboard`, `/api/alerts`, `/api/findings/*`, `/api/packets/*`, `/api/billing/*`, `/api/webhooks/*`, security headers/CSP, CSRF `403`, standardized `{ error, code }` envelope |
| `tests/cli.test.js` | Spawns `node bin/cli.js`: `init`, `seed-demo`, `import-*`, `audit --window-alerts` returning exit code `1` on critical claims and `0` when none critical, `preview --json` emitting pure parseable JSON on stdout, `report`, `export-disputes`, `license-gen` + `license-verify` |

---

## 13. Parallel Build Synchronization Checklist

To guarantee zero integration mismatch when backend, frontend, sample-data, and QA agents execute simultaneously:
1. **Shared Constants:** Backend imports `PRICING_TIERS`, `RULE_CATALOG`, `ERROR_CODES` from `src/config.js`; Frontend reads them dynamically from `GET /api/meta` (never hardcodes divergent names or prices).
2. **Exact Field Casing:** SQLite columns use `snake_case`; REST JSON payloads use `camelCase` (`varianceCents`, `claimDeadlineDate`, `windowBucket`, `ruleCode`, `vendorId`, `workspaceId`, `isDemo`).
3. **Rule Codes Match 1-to-1:** `DUP-001`, `DUP-002`, `PAR-RATE`, `PAR-MBG`, `PAR-DIM`, `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH`, `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`, `LTL-REWT`, `LTL-CLSS`. (`WIN-ALERT` and `REC-TRACK` are metadata/rollup modules, never duplicated dollar-bearing rows in `audit_findings`.)
4. **Canonical Statuses:** Finding statuses are strictly `OPEN | DISPUTED | CREDITED | REJECTED | WAIVED`. Packet statuses are strictly `DRAFT | SUBMITTED | CLOSED`. Window buckets are strictly `EXPIRED | CRITICAL | URGENT | SOON | OPEN`.
5. **No Stubbed APIs:** Every button in `public/js/views/*.js` maps to a real endpoint in Section 8.3; when billing provider secrets are unset, the UI handles `503 BILLING_PROVIDER_DISABLED` cleanly by guiding the user to offline `FP1.*` license activation.
6. **Sample Truthfulness:** `src/seed.js` invokes the real `commitImport()` and `runAuditEngine()` pipelines on `samples/*` rather than inserting fake pre-baked `audit_findings` rows!
