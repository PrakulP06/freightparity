# FreightParity — v1.0 Product Specification (`PRODUCT_SPEC.md`)

| Field | Value |
| :--- | :--- |
| **Product Name** | **FreightParity** *(CLI binary: `freightparity`)* |
| **Niche ID** | `N1-FREIGHT-3PL-AUDIT` (Board Rank #1 — **78/100** in [A10_WINNING_BRIEF.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)) |
| **Spec Version / Author** | v1.0 (Authoritative Build Spec) — Agent A11 |
| **Date** | December 28, 2026 |
| **Status** | Locked for v1.0 Implementation |
| **Locked Tech Stack** | Node.js `v24.16.0` (pure ESM, `"type": "module"`), **zero external runtime npm dependencies**, `node:sqlite` (`DatabaseSync`, WAL mode, parameterized SQL only, `DB_PATH` default `./data/app.sqlite`), `node:crypto` (`scryptSync`, `randomBytes`, `createHmac`, `timingSafeEqual`, Ed25519 signing/verification), `node:http`, `node:fs`, `node:util` (`parseArgs`), pure HTML5 + CSS3 + vanilla ES modules + native inline SVG charts, zero external CDNs/fonts, WCAG 2.2 AA, `node:test` + `node:assert/strict` |
| **Default Port / UI Routes** | `http://localhost:4310` — `/` (`public/index.html`, static landing + free ROI calculator), `/app` (`public/app.html`, authenticated/demo SPA), `/api/*` (JSON REST API) |
| **Portfolio Overlap** | **0%** overlap with `website-privacy-auditor` and `opportunity-radar` |
| **Epistemic Standard** | Market benchmarks cite [A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md), [A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md), [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md), [A09](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md), and [A10](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md). Prices, ACV, churn, conversion targets, demo amounts, and engineering perf targets are tagged `[Estimate]`, `[Assumption]`, `[Illustrative Estimate]`, or `[Engineering Target]`. |

---

## 1. Product Vision, Thesis & Honest Boundaries

### 1.1 Vision & Tagline
> *"Stop paying 35%–50% contingency to audit your own freight. Reconcile 3PL, LTL, and parcel invoices locally—and keep 100% of every recovered dollar."*

**Vision:** Give \$2M–\$30M DTC e-commerce brands, wholesale distributors, and the fractional CFOs/consultants who advise them a single, deterministic, local-first reconciliation appliance that audits **3PL fulfillment/storage invoices, LTL freight bills, and small-parcel carrier invoices** side-by-side against contracted rates, box masters, address books, signed BOLs, and WMS logs—before hard claim windows forfeit cash—without uploading confidential commercial data to a cloud SaaS or surrendering 35%–50% of recoveries forever.

### 1.2 Problem Summary (Grounded in Cited Research)
- **Parcel billing & service errors:** Audit platforms cited in [A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md) report **~5%–11% of commercial parcels** carry a billable error or service failure (DIM miscalculations, residential vs. commercial surcharges, duplicate invoices, unauthorized accessorials, discount-tier drift).
- **LTL post-invoice bleed:** Carriers issue post-delivery re-weighs, NMFC re-classifications, and unverified accessorials (liftgate, residential on commercial docks, limited access, inside delivery, address corrections) weeks after delivery ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)).
- **3PL warehousing & fulfillment leakage:** Monthly 3PL invoices mis-bill single-item orders as multi-picks, double-count kits/bundles (parent + components), bill pallet/bin storage post-exit or above contracted tiers, and attach unverified receiving labor or ghost VAS fees ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)).
- **Hard forfeiture cliffs ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)):**
  - **7–14 days** from 3PL invoice receipt to dispute before net payment.
  - **~15 calendar days** from invoice date for eligible UPS/FedEx Money-Back Guarantee (MBG) late-delivery claims *(only where not waived by contract)*.
  - **~60 days** for domestic loss/damage claims.
  - **Up to 180 days** from invoice date for parcel billing overcharge disputes *(subject to carrier contract terms)*.
- **Entrenched contingency tax ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)):** Share A Refund (~50%), LateShipment.com (~35%), and 71lbs (35%–50%) tax shippers indefinitely on parcel claims while omitting 3PL WMS-to-invoice joins and LTL BOL diffs.
- **Illustrative economics `[Illustrative Estimate]` ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md), [A10](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)):** A shipper spending \$40,000/mo across parcel, LTL, and 3PL with a conservative 2%–4% catchable error rate leaks **\$800–\$1,600/mo**; a 35%–50% contingency auditor extracts \$280–\$800/mo indefinitely, whereas a flat-fee \$199–\$349/mo license lets the shipper keep 100% of recoveries.

### 1.3 Competitive Wedge
| Alternative | What It Charges / Requires | FreightParity v1.0 Advantage |
| :--- | :--- | :--- |
| Parcel contingency auditors (Share A Refund, LateShipment.com, 71lbs, Refund Retriever) | 35%–50% of recoveries forever; cloud portal credentials ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)) | Flat fee (keep 100% of credits) + unifies **3PL + LTL + Parcel** on one local ledger |
| Enterprise FAP suites (ShipSigma, Sifted, Intelligent Audit) | Tiered SaaS / enterprise contracts aimed at >\$1M+ freight spend ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md), [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)) | `<5-minute` local setup on CSV/TSV/JSON/EDI-210 exports; zero cloud rate-card exposure |
| Excel / Google Sheets | Manual `VLOOKUP`/`SUMIFS` hours of \$150–\$300+/hr staff ([A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md)) | SHA-256 idempotent SQLite ledger, repeatable saved presets, deterministic math, claim-cliff alerts, ready-to-send dispute packets |

### 1.4 Honest Technical Boundaries
1. **Structured files only (no native PDF OCR):** Scanned or image-only PDFs from regional 3PLs/LTL carriers must be exported as CSV/TSV/JSON/EDI-210 from the carrier/accounting portal (or converted externally prior to import).
2. **Dispute packets, not portal auto-filing:** Generates evidence-backed dispute CSVs, Markdown/HTML credit-memo drafts, and print-to-PDF reports; does not ship brittle carrier-portal login scrapers or OAuth filing bots.
3. **Contract-accurate MBG waiver handling:** Late-delivery MBG checks are **disabled per vendor unless explicitly enabled** (preventing overstated, unclaimable refund totals on contracts with MBG waivers).
4. **Offline-first privacy:** Audit engine performs zero outbound network requests. Only optional webhook endpoints (when explicitly configured with secrets for self-hosted licensing servers) or user-initiated browser links interact externally.

### 1.5 Brand & Legal Caveat
Informal searches (Dec 28, 2026) found no major commercial logistics audit platform on `FreightParity` / `freightparity.com` ([A10](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)). Because "freight parity" is an established commodity-pricing term, formal USPTO/EUIPO Class 9/42 trademark clearance is required before registration (`WaybillParity` and `PalletParity` are documented fallback candidates).

---

## 2. ICP Personas & Anti-Personas

### P1 — Direct Ops Lead ("Marcus", VP Ops / Supply-Chain Manager)
- **Firmographics:** Mid-size DTC e-commerce brand or wholesale distributor; **\$2M–\$30M** annual revenue; **\$15k–\$150k+/mo** combined parcel + LTL + 3PL spend; 1–3 warehouses/3PLs; Shopify/ShipStation/WMS + UPS/FedEx/LTL carriers.
- **Tech Comfort:** Comfortable downloading portal CSVs and using a browser UI; will **not** debug terminal commands or edit JSON config files.
- **Core Pressure:** Approves 3PL and freight bills on Net-15/Net-30 deadlines while firefighting stockouts; lacks hours to cross-check thousands of tracking numbers, pallet snapshots, and BOL classes in Excel.
- **Buying Trigger:** Hit by a surprise \$1,500–\$8,000 monthly 3PL true-up, repeated LTL re-class bills, or realizing a contingency auditor took 35%–50% on a simple duplicate-billing credit.
- **Primary Tier:** **Starter** (`$199/mo`) or **Audit Pack** (`$349` one-time wedge), upgrading to **Pro** (`$349/mo`) when adding 2nd/3rd warehouse or EDI-210 feeds.

### P2 — Controller / Finance Approver ("Elena", Controller / Director of Finance)
- **Firmographics:** Same \$2M–\$30M brand/distributor segment; owns AP approval, landed-cost variance, margin reporting, and vendor dispute tracking.
- **Tech Comfort:** Spreadsheet expert; cares deeply about audit trails, reproducibility, idempotency, and data confidentiality (refuses uploading contracted rate cards and customer address books to unvetted startups).
- **Core Pressure:** Must verify every credit memo actually hits the AP ledger (`OPEN → DISPUTED → CREDITED`) and prove ROI of software spend within 30–60 days.
- **Buying Trigger:** Margin compression on shipping COGS, close-process reconciliation bottlenecks, or AP audit finding duplicate vendor charges.
- **Primary Tier:** Approves **Audit Pack**, **Starter**, or **Pro**; values annual discount (24%–25% off `[Estimate]`).

### P3 — Fractional E-Com CFO / Freight Consultant ("Devon", High-Leverage Multi-Workspace Buyer)
- **Firmographics:** Independent supply-chain consultant or fractional e-commerce CFO billing **\$150–\$300+/hr** or **\$3,000–\$8,000+/mo** retainers ([A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md)); audits **5–20 client brands** using Excel today.
- **Tech Comfort:** High with CSVs, SQLite/files, and optional CLI batch scripts; wants strict per-client isolation so Client A's rate card never touches Client B's workspace.
- **Core Pressure:** Needs to uncover concrete cash savings in the first 2 hours of a client engagement and present polished, branded executive dossiers without paying per-client SaaS taxes.
- **Buying Trigger:** Winning a new advisory retainer or repeating manual Excel joins across 5+ client folders every month.
- **Primary Tier:** **Agency** (`$599/mo` or `$5,490/yr` `[Estimate]`).

### Anti-Personas (Explicitly Out of Scope in v1.0)
- **3PL operators auditing their own outbound billing:** Conflict of interest; FreightParity is strictly shipper/advisor-side ([A10](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)).
- **Micro-brands (<\$5k/mo freight spend, <500 shipments/mo):** Low absolute dollar leakage makes flat-fee software harder to justify than zero-upfront contingency ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)).
- **Enterprise global shippers (>\$5M/mo multi-modal spend needing hosted FAP & carrier payment execution):** Served by enterprise suites with ERP AP integration and managed EDI AS2 networks.

---

## 3. Top Jobs-to-Be-Done (JTBD)

| ID | Persona | When (Trigger) | I Want To (Core Job) | So I Can (Outcome) | Replaces |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **JTBD-01** | P1 / P3 | Monthly UPS, FedEx, LTL, or 3PL invoices arrive | Drop CSV/TSV/JSON or EDI-210 exports into a local tool with remembered vendor column maps | Reconcile an entire billing period in `<5 minutes` without double-counting overlapping files | Manual CSV cleanup & broken `VLOOKUP` sheets |
| **JTBD-02** | P1 / P2 | Reviewing a parcel invoice before the 180-day (or 15-day MBG) cutoff | Check every shipment against my contracted zone/weight rate card, discount %, fuel %, minimum floor, DIM divisor, SKU box master, and address type | Catch billing drift, DIM laser inflation, duplicates, and bogus residential fees without paying 35%–50% contingency | Share A Refund / LateShipment.com / 71lbs or ignoring small errors |
| **JTBD-03** | P1 / P2 | A 3PL invoice lands on Net-7/14/30 terms | Join WMS shipped orders, BOM kit counts, and storage snapshots directly against 3PL invoice lines | Dispute single-to-multi-pick errors, kit double-counts, post-exit storage, and ghost VAS fees **before paying** | Blind AP approval or 4-hour spot checks |
| **JTBD-04** | P1 | LTL freight bills show post-delivery adjustments | Compare billed weight/NMFC class and liftgate/accessorial codes against signed original BOLs and cubic density | Challenge invalid re-weighs, re-classes, and unauthorized dock/liftgate fees with formula-backed evidence | Eating surprise LTL adjustments |
| **JTBD-05** | P1 / P2 | Open variances exist across multiple carriers and claim windows | Rank recoverable dollars by remaining dispute window (`<=3d CRITICAL`, `<=7d URGENT`, `<=14d SOON`, `>14d OPEN`) and trigger CLI exit-code alerts | Never forfeit cash past 7–14 / 15 / 60 / 180-day hard cliffs | Calendar reminders and missed deadlines |
| **JTBD-06** | P1 / P2 | Submitting billing disputes to a carrier rep or 3PL account manager | Export grouped itemized CSV annexes, ready-to-paste dispute email text, and print-to-PDF credit-memo packets with a frozen evidence hash | Get credits approved faster with zero manual spreadsheet formatting | Copy-pasting rows into emails |
| **JTBD-07** | P2 | Closing the month / justifying software cost | Track each finding through `OPEN → DISPUTED → CREDITED` (or `REJECTED`/`WAIVED`) against subscription cost | Report exact realized recovery ROI and vendor error-rate trends to leadership | Unverified "estimated savings" decks |
| **JTBD-08** | P3 | Onboarding or delivering quarterly reviews for 5–20 clients | Switch across isolated client `.sqlite` files, run batch CLI audits, and export white-label executive dossiers with a rollup claim-cliff view | Audit more clients faster with zero cross-client data leak and 100% local confidentiality | Separate fragile Excel folders per client |

---

## 4. Complete v1.0 Feature List & Acceptance Criteria

All `FR-*` requirements are mandatory for v1.0 unless tier-gated in Section 5.

### 4.1 Core Runtime, Database, Auth & Security (`FR-CORE`)

| ID | Feature | Acceptance Criteria (Testable via `node:test` / Manual Verification) |
| :--- | :--- | :--- |
| **FR-CORE-01** | **Zero-Dependency Node.js v24 Runtime** | `package.json` specifies `"type": "module"`, `"engines": { "node": ">=24.16.0" }`, and has **zero** `dependencies` (empty or omitted). Works offline with zero `npm install` of runtime packages. All DB, HTTP, crypto, file, and CLI arg logic uses built-in `node:sqlite`, `node:http`, `node:crypto`, `node:fs`, `node:path`, `node:url`, `node:util` (`parseArgs`). |
| **FR-CORE-02** | **SQLite Engine & Workspace Isolation** | Control-plane DB path reads `process.env.DB_PATH` (default `./data/app.sqlite`), creates parent directories if missing, enables `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`, and applies idempotent schema migrations tracked in `schema_migrations`. In multi-workspace Agency mode, each client workspace stores domain tables in an isolated `.sqlite` file under `<dir(DB_PATH)>/workspaces/<slug>.sqlite` so deleting or handing off a workspace never touches other clients. **100% parameterized SQL** (`?` / named bindings); zero string-interpolated user values in SQL. |
| **FR-CORE-03** | **Full Relational Schema** | Implements core tables: `users`, `sessions`, `license_state`, `workspaces`, `mapping_presets`, `vendors`, `rate_cards`, `rate_card_tiers`, `fuel_surcharges`, `accessorial_schedule`, `sku_master`, `address_book`, `wms_orders`, `wms_order_lines`, `storage_snapshots`, `ltl_bols`, `import_batches`, `invoices`, `invoice_lines`, `audit_runs`, `audit_findings`, `dispute_packets`, `dispute_packet_items`, `webhook_events`, `audit_log`. Every monetary value stored as **integer minor units (cents)** in SQLite (or deterministic decimal-safe integer scaling) to prevent IEEE-754 floating-point drift on sums and variances. |
| **FR-CORE-04** | **Authentication & Session Security** | Passwords hashed with `node:crypto.scryptSync` + unique 16-byte `randomBytes` salt (`N=16384, r=8, p=1` minimum). Verification uses `crypto.timingSafeEqual`. Sessions use 32-byte `randomBytes` opaque tokens; only SHA-256 hash stored in `sessions`. Cookies set `HttpOnly; SameSite=Lax; Path=/` (plus `Secure` when behind HTTPS/flag). Mutating `/api/*` endpoints enforce CSRF check (same-origin `Origin`/`Sec-Fetch-Site` check or `X-CSRF-Token` header) and return `401` when unauthenticated. First-run setup flow creates the initial admin user via UI or `freightparity user-create`. |
| **FR-CORE-05** | **CSV Formula-Injection & XSS Protection** | All CSV exports neutralize cells beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` (prefixing `'` when textual, preserving numeric negative amounts safely in dedicated numeric columns). All HTML renders (SPA and exported HTML dispute/executive packets) escape untrusted strings via a strict HTML entity encoder; zero `innerHTML` with raw user CSV strings. Server binds to `127.0.0.1` by default (configurable via `HOST`). |
| **FR-CORE-06** | **Security Headers & Offline Posture** | HTTP responses emit `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self';`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. Zero outbound network calls during normal ingestion, audit, or export. |

### 4.2 Data Ingestion, Parsers & Preset Mapping Engine (`FR-ING`)

| ID | Feature | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-ING-01** | **RFC-4180 CSV / TSV / JSON Parser** | Pure-ESM parser handles UTF-8 BOM (`\uFEFF`), CRLF/LF/CR endings, quoted fields with embedded commas/newlines/escaped quotes (`""`), tab delimiters (`.tsv`), JSON arrays or `{ rows: [...] }`, currency strings (`"$1,234.56"`, `"(45.00)"` → `-4500` cents), European-optional decimal toggle, and configurable leading-row skip (`skip_rows`) for multi-header carrier reports. Rejects malformed/unclosed quotes with exact line/column error details. |
| **FR-ING-02** | **EDI-210 (X12 Freight Details & Invoice) Parser** | Tier-gated to **Pro / Agency** (previewable in demo). Parses segment terminators/element separators dynamically from `ISA` (106-char fixed header) + `GS`/`ST*210`/`B3`/`N1`/`LX`/`L0`/`L1`/`L7`/`SE`/`GE`/`IEA`. Extracts invoice number, invoice date, SCAC/vendor, PRO/tracking, shipment weight, NMFC class/code (`L7`), accessorial/charge codes (`L1`), billed amount, and origin/destination party blocks (`N1`). Malformed `SE` segment counts or missing `B3` fail cleanly with line-indexed diagnostics without partial DB writes. |
| **FR-ING-03** | **6 Pre-Shipped Mapping Presets** | Ships built-in column mapping presets selectable in UI and CLI (`--preset <id>`): `ups_billing_center`, `fedex_billing_online`, `shopify_orders`, `shipstation_shipments`, `generic_3pl_wms_storage`, `generic_ltl_bol_invoice`. Each preset includes documented expected column aliases (case-insensitive normalized header matching) and unit defaults. |
| **FR-ING-04** | **Custom Column-Mapping Templates** | Users can map arbitrary CSV/TSV/JSON headers to canonical target fields (with unit conversions: `lb↔kg`, `in↔cm`, date format selector, default currency), preview the first 20 normalized rows before commit, and save the template to `mapping_presets` scoped per vendor/workspace. Re-importing a second month with a saved preset executes in `<60 seconds` user time. |
| **FR-ING-05** | **Transactional Idempotent Import** | Each import runs inside a single SQLite transaction (`BEGIN`/`COMMIT`/`ROLLBACK`) with an `import_batches` audit record storing filename, SHA-256 file hash, row counts (`inserted`, `skipped_duplicate`, `errored`), and timestamp. Line-level SHA-256 canonical hash prevents duplicate rows when overlapping date-range exports are uploaded twice (`skipped_duplicate > 0`, zero duplicate DB rows). Row validation errors (up to 500 returned) do not silently drop rows—UI/CLI shows exact error summary and offers strict-mode abort (`--strict`). |
| **FR-ING-06** | **Upload & File-Size Safety** | Default max upload payload `25 MB` (configurable via `MAX_UPLOAD_MB`), streaming/bounded body reader returning `413 Payload Too Large` cleanly if exceeded. File type and UTF-8 sanity checks enforced before parsing. |

### 4.3 Master Data Management (`FR-MDM`)

| ID | Feature | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-MDM-01** | **Vendors & Claim-Window Config** | CRUD for vendors (`vendor_type`: `PARCEL_CARRIER` \| `LTL_CARRIER` \| `THREE_PL` \| `BROKER`). Configurable default windows: `billing_dispute_days` (default `180` parcel / `14` 3PL / `180` LTL), `mbg_days` (default `15`), `loss_damage_days` (default `60`), `net_payment_terms_days`, `mbg_waived` boolean (default **`true` / conservative** until user confirms contract retains MBG), and `default_dim_divisor` (e.g., `139` domestic commercial, `166` retail). |
| **FR-MDM-02** | **Rate Cards, Tiers, Fuel & Accessorial Schedules** | Supports effective-dated rate cards (`effective_from`, `effective_to`), zone/service/weight-break base rate lookup (`weight_lb_max`), contracted discount `%`, minimum charge floor (`min_charge_cents`), effective-dated fuel surcharge `%` table, and approved accessorial fee schedule (`code`, `description`, `approved_amount_cents`, `requires_bol_auth`). Overlapping effective ranges for the same carrier/service/zone/weight are rejected on validation. |
| **FR-MDM-03** | **SKU Box-Master & Kit/BOM Rules** | Stores `sku`, `box_length_in`, `box_width_in`, `box_height_in`, `actual_weight_lb`, `cubic_ft`, `pallet_slot_factor`, `is_kit`, `kit_bom_components_json` (child SKU + qty), and effective dates. Supports CSV import/export and inline editing. |
| **FR-MDM-04** | **Normalized Address Book** | Normalizes addresses (`trim`, uppercase, strip punctuation, USPS-style suffix normalization e.g. `STREET→ST`, `SUITE→STE`, 5-digit ZIP normalization) into a deterministic `addr_hash`. Classifies each destination as `COMMERCIAL_DOCK` \| `RESIDENTIAL` \| `LIMITED_ACCESS` \| `UNKNOWN`, with `has_liftgate_required` boolean and `verification_source` note. |
| **FR-MDM-05** | **WMS Orders, Lines & Storage Snapshots** | Stores ground-truth `wms_orders` (`order_id`, `ship_date`, `order_status`: `SHIPPED`\|`CANCELLED`\|`RETURNED`, `line_count`, `unit_count`, `shipped_dims`, `shipped_weight_lb`, `work_order_ref`), `wms_order_lines`, and `storage_snapshots` (`snapshot_date`, `sku` or `location`, `pallet_qty`, `bin_qty`, `cubic_ft`, `vendor_id`). |
| **FR-MDM-06** | **LTL Signed BOL Registry** | Stores `bol_number`, `pro_number`, `carrier_id`, `ship_date`, `signed_weight_lb`, `nmfc_code`, `nmfc_class`, `pallet_count`, `total_dims_in` (`L,W,H`), and `authorized_accessorials` JSON array (`LIFTGATE`, `RESIDENTIAL`, `LIMITED_ACCESS`, `INSIDE_DELIVERY`). |

### 4.4 Deterministic Audit Rules Engine — 9 Core Modules (`FR-AUD`)

Engine runs deterministically with zero randomness, zero LLM calls, and configurable `tolerance_cents` (default `5` cents = `$0.05`). Every finding writes: `rule_code`, `severity` (`HIGH` \| `MEDIUM` \| `LOW`), `expected_cents`, `billed_cents`, `variance_cents` (`billed - expected`), structured `evidence_json` (showing exact inputs and formula), `claim_deadline_date`, `days_remaining`, `urgency_bucket`, and initial `disposition = 'OPEN'`. Re-running `audit` is **idempotent**: preserves existing user dispositions (`DISPUTED`, `CREDITED`, `REJECTED`, `WAIVED`) on matched finding fingerprints (`finding_key`) and never silently deletes resolved records.

| ID | Rule Code(s) | Deterministic Logic & Math | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-AUD-01** | `DUP-001` (Exact), `DUP-002` (Fuzzy/Cross-Period) | `DUP-001`: Flags exact composite duplicates across `import_batches` on `(vendor_id, tracking_or_pro, charge_code, billed_cents)` (parcel/LTL) or `(vendor_id, order_id, fee_type, sku, qty)` (3PL) where charge is non-credit (`billed_cents > 0`) and not offset by a matching reversal/credit row (`-billed_cents`). `DUP-002`: Flags same `(vendor_id, tracking_or_pro, charge_code)` billed on different invoices or within ±1 day with matching amount (ignores legitimate distinct shipments lacking tracking). | Test verifies: (a) identical duplicate across two overlapping invoices flags `DUP-001` once with full `billed_cents` variance; (b) original charge + matching negative credit line produces **0** findings; (c) distinct fee codes on same tracking do not false-positive. |
| **FR-AUD-02** | `PAR-RATE` | Looks up effective-dated `rate_cards` + `rate_card_tiers` by `(vendor_id, service, zone, billable_weight_lb, invoice_date)`. Computes `discounted = max(min_charge_cents, round(base_cents * (1 - discount_pct / 100)))`, adds `fuel = round(discounted * fuel_pct / 100)` (where applicable per rate card rule). Flags when `billed_cents - expected_cents > tolerance_cents`. Marks lines missing a matching rate card as `UNMATCHED_RATE_CARD` info (never fabricates expected rate). | Test verifies zone/weight lookup, minimum-charge floor clamping, effective-date cutoff switching mid-month, fuel surcharge stacking, and tolerance boundary (`variance = $0.05` ignored; `$0.06` flagged). |
| **FR-AUD-03** | `PAR-DIM` | Computes `dim_wt = Math.ceil((L * W * H) / divisor)` using `sku_master` (or matched `wms_orders` carton dims) and vendor `default_dim_divisor` (e.g., `139` or `166`). Computes `expected_billable_wt = Math.max(actual_wt_lb, dim_wt)`. Flags if carrier `billed_weight_lb > expected_billable_wt` (quantifying dollar delta via rate card when available, else weight-variance flag with `needs_rate_card: true`). | Test verifies `Math.ceil((12 * 12 * 12) / 139) = 13 lb` vs. actual `8 lb` → billable `13 lb` (no flag if billed 13; flags if carrier laser-scanned 16 lb), and checks `166` retail divisor override. |
| **FR-AUD-04** | `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH` | Joins normalized shipping/receiving address against `address_book`: (a) `ACC-RESI` flags residential surcharge on `COMMERCIAL_DOCK` address; (b) `ACC-LIFT` flags liftgate/limited-access/inside-delivery charge when `has_liftgate_required = false` and absent from `ltl_bols.authorized_accessorials`; (c) `ACC-AUTH` flags accessorial code absent from approved `accessorial_schedule` or billed above approved fee cap (`> tolerance_cents`). `UNKNOWN` addresses never trigger false `ACC-RESI` positives. | Test verifies punctuation/suffix normalization (`"123 Main Street, Ste 4"` matches `"123 MAIN ST STE 4"`), `UNKNOWN` address safe-skip, BOL-authorized liftgate suppression, and over-cap fee delta calculation. |
| **FR-AUD-05** | `3PL-PICK`, `3PL-KIT` | SQL-joins 3PL `invoice_lines` to `wms_orders` on normalized `order_id`: (a) flags cancelled/unshipped orders billed as fulfilled; (b) `3PL-PICK` flags multi-pick fees billed when `wms_orders.line_count = 1` / `unit_count = 1`, or pick count > WMS qty; (c) `3PL-KIT` flags kit/bundle orders billed as **both** parent kit pick fee **and** child BOM component pick fees (requires Pro/Agency BOM mode if multi-level kits enabled; base single-level kit detection runs everywhere per Section 5). | Test verifies single-SKU order billed as 2-pick flags variance, cancelled order billed as shipped flags full fee, and parent + child kit double-count is caught with exact component evidence JSON. |
| **FR-AUD-06** | `3PL-STOR`, `3PL-VAS` | `3PL-STOR`: Reconciles billed pallet/bin/cubic-foot storage lines against `storage_snapshots` for the billing period (catching stock billed post-exit date or above contracted tier / snapshot count × unit rate). `3PL-VAS`: Flags receiving labor, labeling, kitting, or insert VAS charges lacking a matching `wms_orders.work_order_ref` (or exceeding approved rate). | Test verifies pallet removed on day 10 billed for full 30-day cycle flags pro-rata/snapshot delta; VAS charge with valid `work_order_ref` passes; ghost VAS with empty/unknown ref flags full billed amount. |
| **FR-AUD-07** | `LTL-REWT`, `LTL-CLSS` | Computes cubic density `weight_lb / ((L_in * W_in * H_in) / 1728)` (when pallet dims present). Joins `invoice_lines` to `ltl_bols` by `pro_number` or `bol_number`. Flags `LTL-REWT` when billed weight > `signed_weight_lb` (above optional tolerance) and `LTL-CLSS` when billed `nmfc_class` ≠ signed `nmfc_class`. Quantifies exact dollar delta (`billed_freight - original_bol_quoted_or_rated_cents`) when quote/rate card present, else flags adjustment line delta. | Test verifies `600 lb` pallet at `48×40×48 in` yields density `600 / (92160/1728) = 11.25 lb/ft³`, flags class bump from `85 → 125` and re-weigh `600 → 740 lb` with exact evidence diff. |
| **FR-AUD-08** | `WIN-ALERT` | Computes `claim_deadline_date = invoice_date + window_days` (selecting `mbg_days` only if finding is late-delivery AND `vendor.mbg_waived = false`, `loss_damage_days` for loss/damage, `billing_dispute_days` for billing/3PL/LTL). Assigns `urgency_bucket` relative to configurable `as_of_date` (default UTC today): `EXPIRED` (`<0d`), `CRITICAL` (`0..3d`), `URGENT` (`4..7d`), `SOON` (`8..14d`), `OPEN` (`>14d`). Totals recoverable and forfeited dollars. | Test with fixed `as_of_date` verifies exact bucket boundaries (`days_remaining = 3 → CRITICAL`, `4 → URGENT`, `7 → URGENT`, `8 → SOON`, `14 → SOON`, `15 → OPEN`, `-1 → EXPIRED`), and verifies `mbg_waived = true` suppresses MBG alerts. |
| **FR-AUD-09** | `REC-TRACK` | Manages lifecycle state machine: `OPEN → DISPUTED → CREDITED` \| `REJECTED` \| `WAIVED` (with timestamps, notes, external carrier ticket ref, and `recovered_cents` for partial/full credits; invalid transitions rejected with `400`). Aggregates monthly vendor error rate (`flagged_amount / total_billed`), recovered cash vs. flat plan cost ROI multiplier, and avoided forfeitures. | Test verifies allowed transitions, rejection of `CREDITED → OPEN` without explicit reopen audit log, partial-credit recording (`variance = $200`, `recovered = $150` tracked accurately), and ROI math excluding `DEMO` workspaces. |

### 4.5 Claim-Window Enforcement & Dispute Packet Exports (`FR-EXP`)

| ID | Feature | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-EXP-01** | **Dispute Packet Creation & Freeze** | Groups selected `OPEN` findings (by `vendor`, `invoice`, or `rule_code`) into a `dispute_packets` record storing a canonical **SHA-256 packet integrity hash** over sorted line IDs and amounts. Optionally transitions included findings `OPEN → DISPUTED` in one transaction. |
| **FR-EXP-02** | **Itemized Dispute CSV Export** | Downloads clean RFC-4180 CSV with columns: `packet_id`, `vendor`, `invoice_number`, `invoice_date`, `tracking_or_pro_or_order`, `rule_code`, `expected_usd`, `billed_usd`, `variance_usd`, `claim_deadline`, `days_remaining`, `evidence_summary`. Formula-injection neutralized. |
| **FR-EXP-03** | **Markdown & Ready-to-Send Email Draft** | Exports crisp `.md` credit-memo packet containing executive summary, total claim amount, deadline urgency, itemized evidence table, and copy-paste dispute email draft tailored to vendor type (Parcel vs. LTL vs. 3PL). |
| **FR-EXP-04** | **Offline HTML Print-to-PDF Report** | Generates self-contained single-file `.html` executive audit report & dispute dossier with `@media print` CSS (`@page` margins, page-break-safe tables, crisp inline SVG charts, zero external CDN/fonts). Prints cleanly to PDF via browser `Ctrl+P` / Print-to-PDF. |
| **FR-EXP-05** | **White-Label Branding (Agency Tier)** | Agency license unlocks custom `brand_name`, `brand_color`, `logo_data_uri` (PNG/SVG sanitized, max `256 KB`), `footer_text`, and `prepared_by` on exported HTML/Markdown executive & dispute dossiers; non-Agency tiers display `"Generated by FreightParity"`. |

### 4.6 Local Web UI, Landing Page & Visualizations (`FR-UI`)

| ID | Feature | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-UI-01** | **Marketing Landing Page (`/` → `public/index.html`)** | Pure HTML5 + CSS3 + vanilla ES module; zero external CDNs or Google Fonts. Clear positioning against 35%–50% contingency tax, unified 3PL/LTL/parcel value prop, local-first privacy badge, transparent pricing table (all `[Estimate]` labels accurate in docs; clean customer-facing copy), honest boundaries FAQ (no scanned PDF OCR, no portal scrapers), and CTA buttons to launch interactive Demo (`/app?demo=1`) or buy/activate license. |
| **FR-UI-02** | **Free Interactive Preview / Contingency ROI Calculator (`/`)** | Live client-side calculator on landing page: inputs monthly Parcel/LTL/3PL spend (`$5k–$250k`), estimated error rate slider (default conservative `2.5%`, clearly labeled *"Illustrative assumption — industry parcel reports cite 5%–11%"*), contingency fee comparison (`35%`–`50%`, default `40%`), and FreightParity tier selector. Renders live **native inline SVG bar/comparison chart** showing Annual Net Savings Kept (FreightParity vs. Contingency) + break-even invoice error count. Works 100% offline. |
| **FR-UI-03** | **SPA Shell & Navigation (`/app` → `public/app.html`)** | Vanilla ES modules, zero build step, client-side hash/state routing across views: **Overview**, **Import & Presets**, **Master Data** (Vendors, Rate Cards, SKUs, Addresses, WMS, BOLs), **Discrepancy Workbench**, **Claim Windows**, **Dispute Packets**, **Recovery ROI**, **Settings / License / Workspaces**. Clear persistent banner when viewing `DEMO / SAMPLE DATA`. |
| **FR-UI-04** | **Drag-and-Drop Mapper & Preview** | Drop zone accepts CSV/TSV/JSON (and `.edi`/`.x12`/`.txt` for EDI-210 on Pro/Agency). Shows auto-matched preset confidence, interactive column-mapping dropdowns, first-20-row normalized preview table, duplicate-count dry-run indicator, and **"Save as Vendor Preset"** checkbox. |
| **FR-UI-05** | **Discrepancy Workbench & Filtering** | Paginated table (`50` rows/page, sortable) with combined filters: `rule_code`, `vendor`, `urgency_bucket`, `disposition`, `SKU/tracking search`, and `min_variance_usd`. Row drawer expands full deterministic `evidence_json` formula breakdown (e.g., `ceil(12*12*12/139) = 13 lb vs billed 16 lb`), inline status update buttons, and bulk **"Create Dispute Packet"**. |
| **FR-UI-06** | **Claim-Window Countdown & Native Inline SVG Charts** | Visualizes expiring dollars using crisp, accessible **native inline SVG charts** (no Chart.js/D3/CDN): (a) Claim-Cliff Urgency Stacked Bar (`EXPIRED`, `CRITICAL ≤3d`, `URGENT ≤7d`, `SOON ≤14d`, `OPEN >14d`), (b) Monthly Spend vs. Variance & Recovery Trend chart, (c) Variance by Rule Category horizontal bar chart. Every SVG includes `<title>`, `<desc>`, and tabular screen-reader fallback text. |
| **FR-UI-07** | **WCAG 2.2 AA & Responsive Design** | Text contrast ≥ **4.5:1** (`≥3:1` for large text, UI components, chart strokes/focus rings). Complete keyboard operability (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape` closing drawers/modals), visible `:focus-visible` outlines, skip-to-content link, semantic landmarks (`header`, `nav`, `main`, `table` with `scope`), `aria-live="polite"` status toasts, `24×24px+` minimum pointer targets, and clean layout down to `375px` mobile (landing) / `1024px` desktop workbench. Respects `prefers-reduced-motion` and `prefers-color-scheme` (with clean light/dark palette toggle). |

### 4.7 CLI (`bin/cli.js` / `freightparity`) & Launcher (`FR-CLI`)

| ID | Feature | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-CLI-01** | **Subcommands via `node:util` `parseArgs`** | Supports: `init <workspace>`, `user-create --email <e> --password-stdin`, `import-rates\|import-skus\|import-addresses\|import-wms\|import-bols\|import-invoice [--workspace <id>] [--preset <name>] [--strict] <file>`, `audit [--workspace <id>] [--tolerance 0.05] [--as-of YYYY-MM-DD] [--window-alerts] [--critical-days 3] [--json]`, `report --format html\|md\|csv\|json --out <dir>`, `export-disputes --vendor <id> --group-by invoice\|rule --format csv\|html\|md --out <dir>`, `batch --dir <clients_root> --format html\|json` (Agency), `license status\|activate <key>\|generate` (admin dev helper only), `serve [--port 4310] [--host 127.0.0.1]`. |
| **FR-CLI-02** | **Deterministic Exit Codes** | `0` = success (no critical expiring alerts exceeding threshold); `1` = audit succeeded **AND** at least one `OPEN` finding is in `CRITICAL` window (`<= --critical-days`, default `3` days) when `--window-alerts` is passed (enables weekly cron/CI gating!); `2` = invalid arguments, parse error, license/tier denial, or DB failure. |
| **FR-CLI-03** | **Free 1-Month Leakage Lead-Magnet Mode** | Running `audit` on Free tier with `<= 1` billing month (max 31-day invoice date span) outputs aggregate **total variance `$`, count by rule category, and expiring 15/180-day count** (`--json` or readable table) without exposing line-item dispute export CSV/HTML packets—providing zero-signup proof of ROI. |
| **FR-CLI-04** | **Human-Friendly Launcher** | Ships cross-platform startup helpers (`start-freightparity.cmd` for Windows, `start-freightparity.sh` for macOS/Linux) invoking `node bin/cli.js serve --port 4310` and opening the local browser so non-technical ops managers avoid memorizing CLI flags. Includes Node v24 version check with a clear error message if run on older Node. |
| **FR-CLI-05** | **Machine-Readable `--json` & Clean Errors** | Every CLI command supports `--json` on `stdout` with stable schema and writes diagnostics/warnings strictly to `stderr`. Zero stack-trace dumps for expected validation errors. |

### 4.8 Monetization, Licensing, Webhooks & Entitlements (`FR-MON`)

| ID | Feature | Acceptance Criteria |
| :--- | :--- | :--- |
| **FR-MON-01** | **Real Server-Side & CLI Entitlement Engine** | Centralized `entitlements.js` enforces tier limits (Section 5) identically across REST API **and** CLI. Exceeding a limit returns HTTP `402 Payment Required` (or `403` with `{ code: "TIER_LIMIT_EXCEEDED", required_tier, current_tier, limit, used, upgrade_url }`) and CLI exit code `2` with clear upgrade message. Downgrades/expired licenses enter **graceful read-only** for premium features—never delete or lock user data out of SQLite viewing or raw backup. |
| **FR-MON-02** | **Offline Signed License Key Generator & Verifier** | Uses **Ed25519** asymmetric signatures via built-in `node:crypto` (`generateKeyPairSync`, `sign`, `verify`). Key format: `FP1.<base64url(payload_json)>.<base64url(ed25519_sig)>`. Payload: `{ lid, tier, billing_cycle, issued_at, expires_at, max_workspaces, max_vendors, historical_days, customer_email_hash }`. Client runtime embeds **only the Ed25519 public key** (overridable via `LICENSE_PUBLIC_KEY` env var for tests/self-host builds); private key lives exclusively in offline vendor issuer CLI (`tools/license-keygen.js` / `LICENSE_PRIVATE_KEY` env). Rejects tampered payloads, wrong signatures, malformed tokens, or expired `expires_at` (`node:test` covers all failure modes). *Zero outbound phone-home.* |
| **FR-MON-03** | **Stripe Webhook HMAC Verification (Disabled Until Secret Set)** | `POST /api/webhooks/stripe` verifies `Stripe-Signature` header (`t=<ts>,v1=<hex>`) via `node:crypto.createHmac('sha256', STRIPE_WEBHOOK_SECRET)` on the **raw request body** (`${t}.${rawBody}`) using `timingSafeEqual`, enforcing replay tolerance (`<= 300s`). **If `STRIPE_WEBHOOK_SECRET` is unset**, endpoint returns `503` `{ status: "disabled", provider: "stripe" }` cleanly (no crash, no fake acceptance). Idempotently logs `event.id` in `webhook_events` and provisions/updates `license_state` on `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_failed`. |
| **FR-MON-04** | **LemonSqueezy Webhook HMAC Verification (Disabled Until Secret Set)** | `POST /api/webhooks/lemonsqueezy` verifies `X-Signature` header via `createHmac('sha256', LEMONSQUEEZY_WEBHOOK_SECRET)` on the **raw request body** using `timingSafeEqual`. **If unset**, returns `503` `{ status: "disabled", provider: "lemonsqueezy" }` cleanly. Idempotently records `webhook_events` and maps order/subscription events to `license_state`. *(Included per locked stack for legacy compatibility; see Section 5.3 strategic note regarding late-2026 Stripe acquisition.)* |
| **FR-MON-05** | **Billing Mode Disclosure & Dev Bypass Guard** | `/api/system/status` reports `billing_providers: { stripe: enabled|disabled, lemonsqueezy: enabled|disabled, offline_license: enabled }`. Test/demo tier overrides are strictly forbidden in production unless explicit `DEMO_MODE=1` or isolated demo workspace flag is active; real workspace routes always verify signed license state. |
| **FR-MON-06** | **Audit Pack 30-Day Annual Credit Tracking** | Tracks `audit_pack_purchased_at` and `audit_pack_credit_cents` (`34900` = `$349.00`). UI surfaces remaining credit eligibility window (`30 days`) toward annual Starter/Pro/Agency upgrades with exact net balance calculation. |

### 4.9 Built-In Synthetic Demo Dataset (`FR-DEMO-01`)
- Accessible in 1 click from `/` (`Try Live Demo`) and `/app?demo=1`, or via CLI `freightparity demo`.
- Populates an **isolated temporary/flagged demo SQLite workspace** (`is_demo = 1`) with 30 days of synthetic data clearly watermarked `DEMO / SAMPLE DATA — NOT REAL SHIPMENTS` across every screen and export.
- Contains realistic UPS parcel invoices, LTL BOLs + invoices, a generic 3PL invoice + WMS orders + storage snapshot, SKU box master, rate card, and address book with **planted deterministic errors totaling `$2,840.00` `[Illustrative Synthetic Demo]`** spanning all 9 rule modules (`DUP-001`, `PAR-RATE`, `PAR-DIM`, `ACC-RESI`, `ACC-LIFT`, `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`, `LTL-REWT`, `LTL-CLSS`, plus staged `CRITICAL`/`URGENT`/`SOON` claim deadlines and sample `CREDITED` recovery rows).
- Demo mode is sandboxed from real workspaces and can be reset in 1 click.

### 4.10 REST API Surface (`/api/*`)
| Endpoint Group | Key Methods & Routes | Auth / Notes |
| :--- | :--- | :--- |
| Health & Status | `GET /api/health`, `GET /api/system/status` | Public (no sensitive data or secrets leaked) |
| Auth | `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | Session cookie + CSRF |
| Demo | `POST /api/demo/session`, `POST /api/demo/reset` | Isolated `is_demo=1` workspace only |
| Workspaces | `GET/POST /api/workspaces`, `PATCH/DELETE /api/workspaces/:id`, `GET /api/workspaces/rollup` | Agency unlocks >1 workspace & rollup |
| Presets & Import | `GET/POST/DELETE /api/presets`, `POST /api/imports/preview`, `POST /api/imports/commit`, `GET /api/imports` | Streams/bounds upload; dry-run preview |
| Master Data | `GET/POST/PATCH/DELETE /api/{vendors,rate-cards,skus,addresses,wms-orders,storage-snapshots,ltl-bols}` | Parameterized CRUD + validation |
| Audit & Findings | `POST /api/audits/run`, `GET /api/audits`, `GET /api/findings`, `GET /api/findings/:id`, `PATCH /api/findings/:id/disposition`, `GET /api/claim-windows/summary`, `GET /api/roi/summary` | Server-side filtering, pagination, sort |
| Dispute Packets | `GET/POST /api/dispute-packets`, `GET /api/dispute-packets/:id/export?format=csv\|md\|html` | Tier-gated on Free (preview counts only) |
| License & Billing | `GET /api/license`, `POST /api/license/activate`, `POST /api/webhooks/stripe`, `POST /api/webhooks/lemonsqueezy` | Webhooks use raw-body HMAC, disabled if secret unset |

### 4.11 Non-Functional & Quality Requirements (`NFR`)
- **NFR-01 — Performance `[Engineering Target]`:** Import + SHA-256 deduplicate `10,000` CSV invoice lines in `<2.5s`; run all 9 audit rules over `10,000` invoice lines against master tables in `<2.0s` on a modern laptop (indexed SQLite columns on tracking, PRO, order_id, SKU, `addr_hash`, invoice_date).
- **NFR-02 — Memory & Footprint `[Engineering Target]`:** Idle server RSS `<80 MB`; codebase + landing + SPA + SVG assets `<1.5 MB` uncompressed (excluding user DB files).
- **NFR-03 — Reliability & Data Integrity:** All imports, packet freezes, and migrations are atomic transactions. Foreign keys enforced. Zero unhandled promise rejections.
- **NFR-04 — Accessibility:** WCAG 2.2 AA verified (contrast check, keyboard focus trap/return, screen-reader labels on SVG charts and tables).
- **NFR-05 — Automated Testing:** `node --test` suite covers RFC-4180 edge cases, EDI-210 parsing, all 9 audit rules (positive, negative, tolerance, rounding, MBG-waiver, credit-offset, idempotency), SQLite isolation, auth/scrypt/CSRF, CSV formula neutralization, Ed25519 license tampering/expiry, Stripe/LemonSqueezy HMAC valid/invalid/replay/disabled modes, tier-gating enforcement, CLI exit codes `0`/`1`/`2`, and end-to-end API smoke test. Target **100% pass rate** and **zero skipped failing tests** on v1.0 release.
- **NFR-06 — Zero Telemetry:** No analytics beacons, crash reporters, external font requests, or license phone-homes.
- **NFR-07 — Compatibility:** Verified on **Node.js v24.16.0** across Windows, macOS, and Linux (POSIX/Windows path handling via `node:path`).

---

## 5. Tier & Entitlement Gating Matrix

> **Pricing Disclosure:** All prices and annual savings below are **`[Estimate]`** derived from [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md) and [A10](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md), anchored against observed `35%–50%` contingency incumbents ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)). Annual savings: Starter `25%`, Pro `24%`, Agency `24%`.

### 5.1 Feature & Limit Matrix

| Capability / Limit | **Free** *(Lead Magnet)* | **Audit Pack** *(Optional One-Time Wedge)* | **Starter** *(A10 Tier 1: Ops Starter)* | **Pro** *(A10 Tier 2: Growth Multi-Site)* | **Agency** *(A10 Tier 3: Consultant / Fractional CFO)* |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Price `[Estimate]`** | **\$0** *(no signup)* | **\$349 one-time** *(12-month catch-up, no subscription)* | **\$20/mo** or **\$200/yr** | **\$49/mo** or **\$490/yr** | **\$99/mo** or **\$990/yr** |
| **Optional DFY Setup Add-On `[Estimate]`** | — | +\$750 flat CSV-mapping setup | +\$750 flat | +\$750 flat | +\$750 flat |
| **Landing-Page Contingency ROI Calculator** | Yes | Yes | Yes | Yes | Yes |
| **Synthetic Demo Workspace (`$2,840` sample)** | Yes | Yes | Yes | Yes | Yes |
| **Isolated Client `.sqlite` Workspaces** | 1 (eval) | 1 | 1 | 1 *(up to 3 entities / warehouses)* | **Unlimited** |
| **Active Vendors (3PLs / Parcel / LTL)** | 1–3 *(1-mo check)* | Up to 3 | Up to 3 | **Unlimited** | **Unlimited** |
| **Invoice Date Window** | **≤ 31 days** *(1 billing month)* | **≤ 90 days** *(historical pack)* | **Unlimited** | **Unlimited** | **Unlimited** |
| **CSV / TSV / JSON Import + 6 Presets** | Yes | Yes | Yes | Yes | Yes |
| **Saved Custom Column-Mapping Presets** | 1 temp *(session)* | Up to 3 | Up to 3 | **Unlimited** | **Unlimited** *(shared library)* |
| **EDI-210 (X12) Segment Parser** | Demo only | No | No | **Yes** | **Yes** |
| **Deterministic Audit Rules (1–9)** | All run *(aggregate totals & counts only)* | All 9 *(full line detail)* | All 9 *(full line detail)* | All 9 + **multi-level BOM kit rules** | All 9 + **multi-level BOM kit rules** |
| **Line-Item Discrepancy Workbench** | **Locked** *(counts + top-rule summary only)* | Unlocked | Unlocked | Unlocked | Unlocked |
| **Claim-Window Cliff Alerts (UI)** | Totals by bucket | Full line list | Full line list | Full line list | Full + **multi-client rollup** |
| **CLI Cron Exit-Code Alerts (`--window-alerts`)** | Print-only *(exit `0`/`2`)* | No | Manual run | **Yes (`exit 1` on CRITICAL)** | **Yes + batch folder runner** |
| **Dispute Packet Exports (CSV / MD / HTML)** | **Locked** *(watermark preview)* | **Unlocked** | **Unlocked** | **Unlocked** | **Unlocked** |
| **Recovery ROI Ledger (`OPEN→CREDITED`)** | No | Basic status log | Basic status log | **Full trendlines & vendor error-rate analytics** | **Full + per-client ROI** |
| **White-Label Branded HTML/PDF-Print Dossiers** | No | No | No | No *(FreightParity footer)* | **Yes (logo, name, color, footer)** |
| **Support / SLA `[Estimate]`** | Docs | Email (best-effort) | Standard email | Priority email | Priority email + onboarding call |

### 5.2 Enforcement Semantics
- **Single Source of Truth:** Both `/api/*` and `bin/cli.js` invoke `assertEntitlement(license, action, context)` in `src/core/entitlements.js`. Never rely on UI-only hiding.
- **On Free Tier:** Users can upload up to 31 days of invoice dates, run the audit, and view exact aggregate variance (`$X,XXX.XX`), count by rule, and expiring 15/180-day cliff totals. Attempting to fetch line-item details or export CSV/MD/HTML dispute packets returns `402 Payment Required` with an upgrade payload showing how many dollars are ready to unlock.
- **On Limit Hit (e.g., 4th vendor on Starter, 2nd workspace on Pro, EDI-210 on Starter):** Blocked cleanly with `402` / CLI exit `2` naming the exact upgrade tier. Existing data remains untouched.
- **On Expiration / Downgrade:** Existing records stay **readable** and exportable as raw JSON/SQLite backup (zero data hostage-taking); new imports, new audit runs beyond Free caps, EDI-210, white-label exports, and multi-workspace creation are gated until a valid license is activated.

### 5.3 Payment Rail & Webhook Strategy Note
- **Primary Live Rail (Recommended for US SMBs):** **Stripe** (`2.9% + $0.30` base + `~0.7%` Billing per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)). When EU/international sales scale, evaluate **Paddle MoR** (`5% + $0.50`) or **Stripe Managed Payments** (`~+3.5%` MoR layer) so indirect VAT/GST is offloaded.
- **LemonSqueezy Webhook Adapter (Retained per Locked Stack):** Implemented cleanly with HMAC verification (`X-Signature`) and disabled cleanly (`503`) unless `LEMONSQUEEZY_WEBHOOK_SECRET` is configured—supporting legacy accounts without recommending LemonSqueezy for greenfield late-2026 stores (per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md), LemonSqueezy was acquired by Stripe and wound down independent new store sign-ups).

---

## 6. Explicit Non-Goals (v1.0)

1. **No native PDF OCR or image-invoice parsing** (scanned regional 3PL/LTL PDFs require portal CSV export or external pre-conversion).
2. **No automated carrier-portal claim filing / scraping / OAuth bots** (no storing UPS/FedEx portal passwords or chasing breaking DOM selectors).
3. **No hosted multi-tenant SaaS cloud backend** (v1.0 runs locally on buyer hardware or buyer-controlled VM; zero central database holding customer rate cards).
4. **No LLM, AI agent, or probabilistic scoring in the audit path** (100% deterministic math, formulas, and SQL joins).
5. **No ERP / Accounting bi-directional write-back** (no QuickBooks/NetSuite/Xero API push; export CSV/JSON for AP entry).
6. **No AP payment execution / check printing / ACH disbursement** (FreightParity audits invoices; AP pays or holds them externally).
7. **No automated AS2 / SFTP / VAN EDI transport daemon** (accepts EDI-210 files dropped locally or imported via CLI).
8. **No real-time rate shopping, label printing, or parcel tracking webhook ingestion** (post-ship billing audit only, not TMS/WMS replacement).
9. **No external runtime npm dependencies, bundlers, or CDN assets** (zero React/Vue/Tailwind CDN/Google Fonts/Chart.js/Prisma/etc.).
10. **No 3PL operator / billing-generator mode** (never built for 3PLs auditing their own invoices or generating customer bills).
11. **No overlap with `website-privacy-auditor` or `opportunity-radar`** (no public URL crawling, cookie/GDPR scanning, or RFP/job monitoring).
12. **No license phone-home telemetry or DRM bricking** (verification is 100% offline via Ed25519 public key).
13. **No automated outbound email/SMTP chasing** (generates copy-paste email drafts and `.md`/`.html` packets; user sends via their own email client).
14. **No legal, regulatory, or formal trademark advice** (informal brand check ≠ USPTO/EUIPO clearance; dispute packets are commercial evidence summaries, not legal pleadings).

---

## 7. Core User Flows

```mermaid
flowchart LR
  A["Drop CSV/TSV/JSON/EDI-210"] --> B["Map Columns & Preview 20 Rows"]
  B --> C["SHA-256 Idempotent SQLite Import"]
  C --> D["Run 9 Deterministic Audit Rules"]
  D --> E["Claim-Window Urgency Triage"]
  E --> F{"Tier?"}
  F -- "Free (1 mo)" --> G["Aggregate Totals & Cliff Count Only"]
  G --> H["Upgrade / Activate Signed Key"]
  F -- "Audit Pack / Paid" --> I["Inspect Evidence & Freeze Dispute Packet"]
  I --> J["Export CSV / MD / Print-PDF HTML"]
  J --> K["Track OPEN -> DISPUTED -> CREDITED"]
```

### 7.1 Flow 1 — First 5 Minutes (Zero-Signup Evaluation)
1. **Minute 0–1 (Landing `/`):** Prospect lands on `/`, reads anti-35%–50%-contingency headline and local-first privacy promise, adjusts the interactive **Contingency ROI Calculator** (`$40k/mo` spend, `2.5%` illustrative error rate, `40%` contingency vs. `$199/mo` Starter), views inline SVG annual net-savings chart.
2. **Minute 1–2 (Instant Demo `/app?demo=1`):** Clicks **"Launch Live Demo"** → server creates an isolated `is_demo=1` session seeded with 30 days of synthetic 3PL/LTL/UPS data (`$2,840.00` planted errors, persistent `DEMO / SAMPLE DATA` banner). No account or card required.
3. **Minute 2–4 (Explore Value):** Views Claim-Window Cliff dashboard (`CRITICAL ≤3d` highlight), clicks one `PAR-DIM` finding and one `3PL-KIT` finding to inspect exact formula evidence, previews a print-ready Dispute Packet HTML.
4. **Minute 4–5 (Own-Data 1-Month Check):** Clicks **"Run Free 1-Month Check on My CSV"** (or runs `node bin/cli.js audit` locally), drops 1 month of UPS/FedEx/3PL CSV (≤31-day span), maps columns with a pre-shipped preset, and immediately sees exact dollar variance total + rule-count breakdown + expiring 15/180-day alert count.
   - *Error path:* Malformed CSV or date span >31 days returns exact line error / clear prompt to either filter to 1 month or unlock the `$349` Audit Pack (90 days).

### 7.2 Flow 2 — Core Monthly Reconciliation Workflow
1. **Setup (Month 1 only, ~10 min):** Create workspace account (`scryptSync` auth), register 1–3 vendors (`mbg_waived` confirmed!), upload/enter contracted rate card + fuel table, SKU box master (with kit BOM if applicable), and known `COMMERCIAL_DOCK` address book.
2. **Import (<60s from Month 2 onward):** Drag-and-drop invoice CSV/TSV/JSON (or EDI-210 on Pro/Agency) plus WMS order/storage snapshot and LTL BOL files. Select saved vendor preset → preview first 20 rows + dry-run duplicate check → commit inside SQLite transaction.
   - *Edge case:* Overlapping export re-uploaded → SHA-256 hash skips already-imported lines cleanly and reports `inserted: N, skipped_duplicate: M`.
3. **Audit:** Click **"Run Audit"** (or schedule weekly `freightparity audit --window-alerts --critical-days 3` exiting `1` on `CRITICAL`). Engine runs all 9 modules deterministically with `tolerance = $0.05` and persists immutable `audit_runs` + updated `audit_findings` (preserving prior user dispositions).
4. **Triage:** Filter Discrepancy Workbench by `CRITICAL ≤3d` and highest `variance_usd`, inspect `evidence_json`, mark legitimate carrier exceptions `WAIVED` with note, and select valid overcharges for dispute.
5. **Reconcile Credits:** As vendor credit memos arrive in AP, transition findings `DISPUTED → CREDITED` (entering actual `recovered_cents` for full or partial credits) and review monthly **Recovery ROI** dashboard.

### 7.3 Flow 3 — Export & Share (Dispute Packets & Agency White-Label Dossier)
1. User selects findings (single vendor, grouped by invoice or rule code) and clicks **"Create Dispute Packet"**.
2. Server freezes a SHA-256 snapshot in `dispute_packets` and prompts whether to transition selected findings `OPEN → DISPUTED`.
3. User downloads:
   - **CSV Annex** (itemized line evidence, formula-injection safe) to attach to carrier/3PL portal.
   - **Markdown / Email Draft** (copy-paste dispute letter referencing tracking/PRO/BOL/WMS order IDs and deadlines).
   - **Standalone HTML Report** (offline print-to-PDF executive summary + inline SVG charts).
4. **Agency White-Label Variant:** Consultant switches client workspace (or runs `freightparity batch --dir ./clients`), attaches client-facing brand header/logo/color in Workspace Settings, and exports a co-branded executive audit dossier with zero FreightParity footer leak and zero cross-client data leakage.

### 7.4 Flow 4 — Upgrade & License Activation
1. **Trigger:** Free user hits `402` attempting to inspect/export line items, Starter user tries adding a 4th vendor or EDI-210 file, or Pro user tries adding a 2nd isolated client workspace.
2. **Inline Upgrade Prompt:** Modal displays exact dollar value waiting to be unlocked (on Free, e.g., *"You have `$1,420.00` in flagged variances — unlock line-item disputes with the `$349` Audit Pack or `$199/mo` Starter"*).
3. **Path A — Online Checkout (Hosted Billing Server with Stripe Webhook Configured):** Buyer completes Stripe Checkout → `POST /api/webhooks/stripe` verifies HMAC signature on raw body, records `event.id`, issues Ed25519 signed `FP1...` license key, and updates `license_state`. *(Audit Pack buyers see a 30-day banner crediting `$349` toward annual Starter/Pro/Agency.)*
4. **Path B — Offline Air-Gapped Activation:** Buyer pastes received `FP1.<payload>.<sig>` license key into **Settings → License** (or runs `freightparity license activate <key>`). Engine verifies Ed25519 signature locally against embedded public key, updates `license_state`, and unlocks entitlements immediately with zero network calls.
   - *Error path:* Tampered/expired key fails verification with exact reason (`INVALID_SIGNATURE` \| `EXPIRED` \| `MALFORMED`) without wiping existing license or data.

---

## 8. Measurable KPIs & Release Gates

### 8.1 Engineering & v1.0 Release Gates (Pass/Fail)
| Gate | Metric | Target |
| :--- | :--- | :--- |
| Runtime Purity | External production npm `dependencies` count | **0** |
| External Network Assets | CDN/Google Font/analytics requests on `/` & `/app` | **0** |
| Automated Test Suite | `node --test` pass rate (all rules, parsers, crypto, webhooks, gating, CLI) | **100%** (0 failures) |
| Audit Throughput `[Engineering Target]` | 10k-row import + full 9-rule audit runtime | **`< 4.5s`** combined (`<2.5s` import + `<2.0s` audit) |
| Math Accuracy | Known synthetic test fixture (`$2,840.00` demo + unit edge suite) | **\$0.00** drift (exact integer-cent match) |
| Accessibility | WCAG 2.2 AA contrast + full keyboard nav + inline SVG `<title>`/`<desc>` | **100%** views audited |

### 8.2 Product Activation, Retention & Customer Value KPIs `[Target / Estimate]`
| KPI | Definition | v1.0 Target (90-Day Post-Launch) |
| :--- | :--- | :--- |
| Time-to-First-Insight (Demo) | Landing `/` → clicking first finding evidence in `/app?demo=1` | **`< 90 sec`** median |
| Time-to-First-Real-Audit (Month 1) | First real CSV upload → audit complete | **`< 10 min`** median |
| Repeat-Month Import Time | Month 2+ upload with saved vendor preset → audit complete | **`< 60 sec`** median |
| Free-to-Paid Conversion | Free 1-month check runners converting to Audit Pack or Tier 1–3 (anchored to A09 OSS/CLI `3%–7%`, up to `10%–15%` with clean gates) | **`5%–10%`** `[Target / Estimate]` |
| Customer Recovery ROI Multiple | `total_credited_usd / flat_subscription_paid_usd` over 90 days (active users) | **`≥ 3.0×`** `[Target / Estimate]` |
| Forfeited Cliff Reduction | % of `CRITICAL`/`URGENT` findings moved to `DISPUTED` before `EXPIRED` | **`≥ 75%`** of flagged dollars |
| Parser / False-Positive Health | Findings manually marked `WAIVED` as invalid rule trigger (excluding legit exceptions) | **`< 10%`** after master-data setup |

### 8.3 Commercial & Zero-Budget GTM KPIs `[Target / Estimate]`
Anchored to [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md) and [A09](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md) late-2026 baselines (`30–50` emails/domain/day; `3%–5%` hyper-targeted reply; `0.8%–1.5%` positive reply; `30%–45%` positive-to-meeting):

| KPI | Horizon | Target / Benchmark Basis |
| :--- | :--- | :--- |
| First 5 Paying Customers | Weeks 3–6 | **`5 customers`** (`$1,745–$2,995` upfront / `$1,000–$2,500+/mo` recurring per [A10](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)) `[Estimate]` |
| Audit Pack → Annual Upgrade | Within 30 days of pack | **`≥ 30%`** `[Target / Estimate]` |
| Target Blended ACV | Month 6 | **`$2,400–$6,000+`** (per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)) `[Estimate]` |
| Monthly Logo Churn | Months 3–12 | **`2.0%–4.0%`** (per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)) `[Estimate]` |
| Multi-Workspace Agency Share | Month 6 | **`≥ 20%`** of MRR from Fractional CFO / Consultant accounts `[Target / Estimate]` |
| Cold Outbound Reply Rate | Sprint Wks 2–6 | **`3%–5%`** hyper-targeted (`0.8%–1.5%` positive per [A09](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md)) |

---

## 9. Traceability & Research References
- [A10_WINNING_BRIEF.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md) — Board verdict (`78/100`), locked FreightParity scope, 9-rule engine, pricing tiers, brand check, 6-week launch plan.
- [A01_job_market_2026.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md) — Fractional CFO & finance-ops rates (`$150–$300+/hr`, `$3k–$8k+/mo` retainers).
- [A03_niche_freight_audit.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md) — 5%–11% parcel error/failure rate, 35%–50% contingency competitors (Share A Refund, LateShipment.com, 71lbs, Refund Retriever), enterprise FAP suites, 7–14 / 15 / 60 / 180-day claim windows.
- [A08_pricing_wtp_matrix.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md) — Stripe (`2.9% + $0.30` + `~0.7%` Billing) vs. Paddle MoR (`5% + $0.50`) vs. LemonSqueezy wind-down; ACV (`$2.4k–$6k+`), churn (`2%–4%`), TTFD (`3–6 wks`).
- [A09_organic_gtm_channels.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md) — Cold outreach (`30–50/day`, `3%–5%` reply), intermediary-as-buyer wedge, SEO (`6–12 mo`), CLI/OSS conversion baselines.
