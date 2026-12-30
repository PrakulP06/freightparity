# FreightParity — Authoritative SQLite Database Schema (`DB_SCHEMA.md`)

**Document Owner:** Agent A13 (Database Architect)  
**Date:** December 28, 2026  
**Product:** **FreightParity** (`N1-FREIGHT-3PL-AUDIT`, CLI binary: `freightparity`)  
**Source Brief:** [A10_WINNING_BRIEF.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md) · [A03_niche_freight_audit.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md) · [A08_pricing_wtp_matrix.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)  
**Verified Runtime:** Node.js **v24.16.0** · built-in `node:sqlite` (`DatabaseSync`) · bundled **SQLite 3.53.0** · **zero external runtime npm dependencies**  
**Schema Version:** `1` (`schema_migrations.version = 1`, `rules_version = '1.0.0'`)

> **Verification Statement:** All **36 `STRICT` tables**, **42 explicit indexes** (including 2 partial unique indexes), **23 triggers**, and **3 views** in this specification were executed verbatim against Node.js v24.16.0 `node:sqlite` (`DatabaseSync`, SQLite 3.53.0) with `PRAGMA foreign_keys = ON`, `PRAGMA foreign_key_check` returning `[]`, cross-workspace FK rejection verified, append-only / freeze / active-workspace-delete triggers verified, and full workspace cascade deletion verified.

---

## 1. Runtime Contract & Conventions

### 1.1 Database Location & Opening Modes
| Mode | Env / CLI | Path | Use Case |
| :--- | :--- | :--- | :--- |
| **Default Shared Multi-Workspace DB** | `DB_PATH` (default `./data/app.sqlite`) | Single WAL SQLite file hosting 1..N isolated workspaces | Local Web UI (`localhost:4310`), Tier 1/2 single brand, Tier 3 consultant managing multiple clients in one app |
| **Isolated Per-Workspace File** | `freightparity init <workspace>` / `DB_PATH=<file>` | One standalone `.sqlite` file containing exactly 1 row in `workspaces` (`db_mode = 'isolated_file'`) | Tier 3 fractional CFOs handing off or archiving a single client's inspectable ledger |
| **In-Memory Test DB** | `DB_PATH=:memory:` | Transient RAM DB | Automated `node:test` + `node:assert/strict` suites |

### 1.2 Mandatory Connection Pragmas (Execute on Every `DatabaseSync` Open)
```js
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dbPath = process.env.DB_PATH || './data/app.sqlite') {
  const db = new DatabaseSync(dbPath, {
    enableForeignKeyConstraints: true,
    timeout: 5000,
    readBigInts: false,
  });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -64000;
    PRAGMA wal_autocheckpoint = 1000;
    PRAGMA trusted_schema = OFF;
  `);
  return db;
}
```
- **SQLite Safety Rule:** Use **parameterized statements only** (`db.prepare(sql).run/get/all(...)`). Never interpolate user values, filenames, column names, or JSON strings into SQL.
- **`STRICT` Tables:** Every table uses SQLite `STRICT` typing (`TEXT`, `INTEGER`, `REAL`, `BLOB`, `ANY`) so string-typed integers or accidental type coercion are rejected at write time.
- **No Unbundled Extensions:** Uses only core SQLite 3.53.0 built-ins (`json_valid`, `json_type`, `strftime`, `length`, `substr`, `instr`, `ROUND`). No FTS5, RTREE, or loadable `.so`/`.dll` extensions required.

### 1.3 Data Representation Conventions
| Concept | SQLite Type | Convention | Example |
| :--- | :--- | :--- | :--- |
| **Primary Keys (`id`)** | `TEXT` | Lowercase UUID v4 (`crypto.randomUUID()`) or deterministic prefixed slug for demo seeds | `'7f3c...'` / `'ws-demo-harborpeak'` |
| **Money (`*_cents`)** | `INTEGER` | Minor currency units (integer cents). **Never `REAL`** for money. All math stays integer-exact (`Math.round` only once at discount/fuel rate derivation). | `$1,234.56` → `123456` |
| **Percentages (`*_bps`)** | `INTEGER` | Basis points (`100 bps = 1.00%`, `10000 bps = 100.00%`) | `14.25%` → `1425`, `28%` → `2800` |
| **Booleans (`is_*`, `has_*`, `auth_*`, `*_enabled`)** | `INTEGER` | `0` (false) or `1` (true) with `CHECK (col IN (0, 1))` | `1` |
| **Weights / Dims / Qty** | `REAL` | Positive/non-negative decimals in US customary base units (`lb`, `in`, `cubic_ft`, `pcf`). Metric CSV inputs convert at ingest via preset `value_transforms_json` (`kg × 2.20462262`, `cm / 2.54`). | `14.5` lb, `20.0` in |
| **DIM Weight Rounding** | App logic | `Math.ceil((L * W * H) / divisor - 1e-9)` when `dim_rounding_mode = 'ceil_int'` (epsilon prevents `2780.0000000000005/139` over-rounding). | `20×14×10 / 139 = 20.14` → `21` lb |
| **Timestamps (`*_at`)** | `TEXT` | UTC ISO-8601 millisecond string (`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`) | `'2026-12-28T12:23:11.045Z'` |
| **Calendar Dates (`*_date`, `effective_*`, `due_date`)** | `TEXT` | ISO-8601 date `YYYY-MM-DD` (lexicographically sortable) | `'2026-12-31'` |
| **Accounting Period (`period_ym`)** | `TEXT` | `YYYY-MM` | `'2026-12'` |
| **Currency (`currency_code`)** | `TEXT` | Uppercase 3-letter ISO-4217 code | `'USD'` |
| **Country (`country_code`)** | `TEXT` | Uppercase 2-letter ISO-3166-1 alpha-2 code | `'US'` |
| **Hashes (`*_sha256`, `*_hash`, `*_key`, `*_fingerprint`)** | `TEXT` | Lowercase 64-char hex SHA-256 (`CHECK (length(col) = 64)`) | `'e3b0c442...'` |
| **JSON Columns (`*_json`)** | `TEXT` | Validated by `CHECK (json_valid(col) AND json_type(col) = 'object' \| 'array')` | `'{}'` or `'[]'` |

### 1.4 Currency Sign Convention
- `invoice_lines.billed_amount_cents`: positive for charges; negative only for `is_credit_line = 1` credits/adjustments.
- `audit_findings.variance_amount_cents`: always **`billed_amount_cents - expected_amount_cents`** (positive = overcharge recoverable by shipper).
- `audit_findings.recovered_amount_cents`: non-negative cumulative credits actually verified against this finding.
- `recovery_ledger.amount_cents`: always non-negative (`>= 0`); direction is determined strictly by `entry_type` (`CREDIT_MEMO`/`INVOICE_OFFSET`/`CHECK_REFUND`/`ACH_REFUND` = inflows; `SUBSCRIPTION_COST` = software cost; `WRITE_OFF_REJECTED`/`FORFEITED_EXPIRED` = lost value).

---

## 2. Entity-Relationship Overview

```mermaid
erDiagram
    workspaces ||--o{ workspace_members : has
    users ||--o{ workspace_members : joins
    users ||--o{ sessions : owns
    users ||--o{ api_keys : owns
    workspaces ||--o{ api_keys : scopes
    workspaces ||--o{ licenses : binds
    workspaces ||--o{ billing_events : attributes
    licenses ||--o{ billing_events : triggers
    workspaces ||--o{ entitlement_usage : tracks
    workspaces ||--o{ entities : owns
    workspaces ||--o{ vendors : owns
    vendors ||--o{ rate_cards : defines
    rate_cards ||--o{ rate_card_tiers : contains
    vendors ||--o{ fuel_surcharge_tables : publishes
    vendors ||--o{ accessorial_rules : governs
    workspaces ||--o{ sku_master : catalogs
    sku_master ||--o{ sku_kit_components : expands_bom
    workspaces ||--o{ address_book : normalizes
    workspaces ||--o{ import_batches : logs
    mapping_presets ||--o{ import_batches : parses
    import_batches ||--o{ wms_orders : loads
    wms_orders ||--o{ wms_order_lines : contains
    import_batches ||--o{ wms_work_orders : loads
    import_batches ||--o{ storage_snapshots : loads
    import_batches ||--o{ ltl_bols : loads
    vendors ||--o{ invoices : bills
    invoices ||--o{ invoice_lines : itemizes
    invoices ||--o{ edi_210_segments : traces
    workspaces ||--o{ audit_runs : executes
    audit_runs ||--o{ audit_findings : produces
    audit_runs ||--o{ audit_run_rule_stats : summarizes
    invoice_lines ||--o{ audit_findings : flags
    vendors ||--o{ dispute_packets : receives
    dispute_packets ||--o{ dispute_packet_items : freezes
    audit_findings ||--o{ dispute_packet_items : included_in
    audit_findings ||--o{ finding_actions : logs
    audit_findings ||--o{ recovery_ledger : settles
    dispute_packets ||--o{ recovery_ledger : reconciles
```

---

## 3. Multi-Workspace Isolation & RBAC Model

### 3.1 Engine-Enforced Tenant Isolation
Every workspace-owned table carries **`workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`** AND parent tables declare **`UNIQUE (workspace_id, id)`**. Child tables enforce **composite foreign keys**:

```sql
FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id)
```

Because SQLite evaluates `MATCH SIMPLE`, optional nullable FKs (e.g., `entity_id`, `sku_id`, `ltl_bol_id`, `wms_order_id`, `dispute_packet_id`) may safely be `NULL`, but **any non-NULL reference pointing to a row in a different `workspace_id` fails immediately at the database engine level** with `FOREIGN KEY constraint failed`.

> **Application Layer Requirement:** Every REST handler and CLI command MUST also include `WHERE workspace_id = ?` on every `SELECT`/`UPDATE`/`DELETE` (bound from the authenticated session's verified `workspace_members` membership, API key's `workspace_id`, or explicit CLI `--workspace`). Never trust a client-supplied `workspace_id` without checking membership.

### 3.2 Table Scope Classification
| Scope Class | Tables | Isolation Rule |
| :--- | :--- | :--- |
| **Instance-Global (7)** | `schema_migrations`, `workspaces`, `users`, `sessions`, `licenses`, `billing_events`, `app_audit_log` | `workspace_id` nullable on `licenses`, `billing_events`, `app_audit_log`, `api_keys` (supports multi-workspace Agency licenses & global Stripe/LemonSqueezy webhook receipts). `sessions.active_workspace_id` points to current tab context. |
| **Hybrid System / Workspace (1)** | `mapping_presets` | `CHECK ((is_system = 1 AND workspace_id IS NULL) OR (is_system = 0 AND workspace_id IS NOT NULL))`. Partial unique indexes enforce unique `preset_slug` globally for system presets and per-workspace for custom presets. |
| **Workspace-Scoped Strict (28)** | `workspace_members`, `entitlement_usage`, `entities`, `vendors`, `rate_cards`, `rate_card_tiers`, `fuel_surcharge_tables`, `accessorial_rules`, `sku_master`, `sku_kit_components`, `address_book`, `import_batches`, `wms_orders`, `wms_order_lines`, `wms_work_orders`, `storage_snapshots`, `ltl_bols`, `invoices`, `invoice_lines`, `edi_210_segments`, `audit_runs`, `audit_findings`, `audit_run_rule_stats`, `dispute_packets`, `dispute_packet_items`, `finding_actions`, `recovery_ledger` + `api_keys` (nullable only if `scope_all_workspaces = 1`) | Every row belongs strictly to one `workspace_id`. All intra-workspace cross-table links use composite FKs `(workspace_id, parent_id)`. |

### 3.3 Workspace Deletion & `ON DELETE` Policy
- **Why composite FKs use `ON DELETE NO ACTION` (never `ON DELETE SET NULL`):** On a composite FK `(workspace_id, child_fk)` where `workspace_id` is `NOT NULL`, `SET NULL` would attempt to null `workspace_id` and fail. Using `NO ACTION` protects operational evidence from accidental mid-workspace deletion while allowing whole-workspace cascade deletion cleanly.
- **Active Non-Demo Guard:** `trg_workspaces_block_active_delete` rejects `DELETE FROM workspaces` when `status = 'active' AND is_demo = 0`. To delete a real workspace:
  ```sql
  UPDATE workspaces SET status = 'archived' WHERE id = ?;
  DELETE FROM workspaces WHERE id = ?;
  ```
- **Demo Reset:** Demo workspaces (`is_demo = 1`) delete cleanly in a single statement, cascading through all child rows (including `finding_actions`, because the parent `workspaces` row is already removed during cascade).

---

## 4. Authoritative SQLite DDL (Migration `0001_initial.sql`)

```sql
-- ============================================================================
-- FreightParity Migration 0001: Initial Schema (SQLite 3.53.0 / Node v24.16.0)
-- ============================================================================

-- ============================================================================
-- DOMAIN A: PLATFORM, AUTH, MULTI-WORKSPACE TENANCY & MONETIZATION (10 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  version           INTEGER PRIMARY KEY CHECK (version >= 1),
  name              TEXT    NOT NULL UNIQUE,
  checksum_sha256   TEXT    NOT NULL CHECK (length(checksum_sha256) = 64),
  applied_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS workspaces (
  id                      TEXT    PRIMARY KEY,
  slug                    TEXT    NOT NULL UNIQUE CHECK (length(slug) BETWEEN 2 AND 80),
  name                    TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  entity_type             TEXT    NOT NULL DEFAULT 'brand'
                                  CHECK (entity_type IN ('brand', 'distributor', 'client_brand', 'demo')),
  currency_code           TEXT    NOT NULL DEFAULT 'USD'
                                  CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  timezone                TEXT    NOT NULL DEFAULT 'UTC',
  default_tolerance_cents INTEGER NOT NULL DEFAULT 5 CHECK (default_tolerance_cents >= 0),
  default_dim_divisor     INTEGER NOT NULL DEFAULT 139 CHECK (default_dim_divisor > 0),
  max_vendors             INTEGER NOT NULL DEFAULT 3 CHECK (max_vendors >= 1),
  max_entities            INTEGER NOT NULL DEFAULT 1 CHECK (max_entities >= 1),
  brand_display_name      TEXT,
  brand_logo_svg_or_path  TEXT,
  brand_accent_hex        TEXT    CHECK (brand_accent_hex IS NULL OR (length(brand_accent_hex) = 7 AND substr(brand_accent_hex, 1, 1) = '#')),
  brand_footer_text       TEXT,
  db_mode                 TEXT    NOT NULL DEFAULT 'shared'
                                  CHECK (db_mode IN ('shared', 'isolated_file')),
  status                  TEXT    NOT NULL DEFAULT 'active'
                                  CHECK (status IN ('active', 'archived', 'suspended')),
  is_demo                 INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  metadata_json           TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  created_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS users (
  id              TEXT    PRIMARY KEY,
  email           TEXT    NOT NULL UNIQUE COLLATE NOCASE CHECK (instr(email, '@') > 1),
  full_name       TEXT    NOT NULL CHECK (length(full_name) BETWEEN 1 AND 160),
  password_hash   TEXT    NOT NULL CHECK (length(password_hash) >= 32),
  global_role     TEXT    NOT NULL DEFAULT 'member'
                          CHECK (global_role IN ('owner', 'admin', 'member', 'demo')),
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_demo         INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  last_login_at   TEXT,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id    TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id         TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role     TEXT    NOT NULL DEFAULT 'analyst'
                          CHECK (member_role IN ('owner', 'admin', 'analyst', 'viewer')),
  invited_by      TEXT    REFERENCES users(id) ON DELETE SET NULL,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (workspace_id, user_id)
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
  id                  TEXT    PRIMARY KEY,
  user_id             TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_workspace_id TEXT    REFERENCES workspaces(id) ON DELETE SET NULL,
  token_hash          TEXT    NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  csrf_token_hash     TEXT    NOT NULL CHECK (length(csrf_token_hash) = 64),
  ip_hint             TEXT,
  user_agent          TEXT,
  expires_at          TEXT    NOT NULL,
  revoked_at          TEXT,
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS api_keys (
  id                   TEXT    PRIMARY KEY,
  workspace_id         TEXT    REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id              TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                 TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  key_prefix           TEXT    NOT NULL CHECK (length(key_prefix) BETWEEN 6 AND 24),
  key_hash             TEXT    NOT NULL UNIQUE CHECK (length(key_hash) = 64),
  scope_all_workspaces INTEGER NOT NULL DEFAULT 0 CHECK (scope_all_workspaces IN (0, 1)),
  scopes_json          TEXT    NOT NULL DEFAULT '["read","audit","export"]'
                               CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array'),
  last_used_at         TEXT,
  expires_at           TEXT,
  revoked_at           TEXT,
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (scope_all_workspaces = 1 OR workspace_id IS NOT NULL)
) STRICT;

CREATE TABLE IF NOT EXISTS licenses (
  id                        TEXT    PRIMARY KEY,
  workspace_id              TEXT    REFERENCES workspaces(id) ON DELETE SET NULL,
  license_key_id            TEXT    NOT NULL UNIQUE,
  tier                      TEXT    NOT NULL
                                    CHECK (tier IN ('free_preview', 'audit_pack_90d', 'starter', 'growth', 'agency')),
  billing_cycle             TEXT    NOT NULL DEFAULT 'none'
                                    CHECK (billing_cycle IN ('none', 'one_time', 'monthly', 'annual')),
  holder_email              TEXT    CHECK (holder_email IS NULL OR instr(holder_email, '@') > 1),
  holder_org                TEXT,
  max_workspaces            INTEGER NOT NULL DEFAULT 1 CHECK (max_workspaces >= 1),
  max_vendors_per_workspace INTEGER CHECK (max_vendors_per_workspace IS NULL OR max_vendors_per_workspace >= 1),
  max_entities              INTEGER CHECK (max_entities IS NULL OR max_entities >= 1),
  audit_window_days         INTEGER CHECK (audit_window_days IS NULL OR audit_window_days >= 1),
  white_label_enabled       INTEGER NOT NULL DEFAULT 0 CHECK (white_label_enabled IN (0, 1)),
  edi210_enabled            INTEGER NOT NULL DEFAULT 0 CHECK (edi210_enabled IN (0, 1)),
  features_json             TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(features_json) AND json_type(features_json) = 'object'),
  license_payload_json      TEXT    NOT NULL CHECK (json_valid(license_payload_json) AND json_type(license_payload_json) = 'object'),
  signature_alg             TEXT    NOT NULL DEFAULT 'hmac-sha256'
                                    CHECK (signature_alg IN ('hmac-sha256', 'ed25519')),
  signature_b64             TEXT    NOT NULL,
  source                    TEXT    NOT NULL DEFAULT 'offline_signed'
                                    CHECK (source IN ('offline_signed', 'stripe', 'lemonsqueezy', 'paddle', 'manual', 'demo')),
  external_customer_id      TEXT,
  external_subscription_id  TEXT,
  status                    TEXT    NOT NULL DEFAULT 'active'
                                    CHECK (status IN ('active', 'trial', 'grace', 'expired', 'revoked')),
  issued_at                 TEXT    NOT NULL,
  valid_from                TEXT    NOT NULL,
  expires_at                TEXT,
  credit_eligible_until     TEXT,
  credit_amount_cents       INTEGER NOT NULL DEFAULT 0 CHECK (credit_amount_cents >= 0),
  created_at                TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at                TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS billing_events (
  id                  TEXT    PRIMARY KEY,
  workspace_id        TEXT    REFERENCES workspaces(id) ON DELETE SET NULL,
  license_id          TEXT    REFERENCES licenses(id) ON DELETE SET NULL,
  provider            TEXT    NOT NULL
                              CHECK (provider IN ('stripe', 'lemonsqueezy', 'paddle', 'manual')),
  provider_event_id   TEXT    NOT NULL,
  event_type          TEXT    NOT NULL,
  signature_verified  INTEGER NOT NULL DEFAULT 0 CHECK (signature_verified IN (0, 1)),
  verification_header TEXT,
  payload_sha256      TEXT    NOT NULL CHECK (length(payload_sha256) = 64),
  payload_json        TEXT    NOT NULL CHECK (json_valid(payload_json) AND json_type(payload_json) = 'object'),
  currency_code       TEXT    CHECK (currency_code IS NULL OR (length(currency_code) = 3 AND currency_code = upper(currency_code))),
  amount_cents        INTEGER CHECK (amount_cents IS NULL OR amount_cents >= 0),
  processing_status   TEXT    NOT NULL DEFAULT 'received'
                              CHECK (processing_status IN ('received', 'processed', 'ignored', 'failed')),
  error_message       TEXT,
  received_at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at        TEXT,
  UNIQUE (provider, provider_event_id)
) STRICT;

CREATE TABLE IF NOT EXISTS entitlement_usage (
  workspace_id          TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period_ym             TEXT    NOT NULL CHECK (length(period_ym) = 7 AND substr(period_ym, 5, 1) = '-'),
  active_vendor_count   INTEGER NOT NULL DEFAULT 0 CHECK (active_vendor_count >= 0),
  active_entity_count   INTEGER NOT NULL DEFAULT 0 CHECK (active_entity_count >= 0),
  invoice_line_count    INTEGER NOT NULL DEFAULT 0 CHECK (invoice_line_count >= 0),
  audit_run_count       INTEGER NOT NULL DEFAULT 0 CHECK (audit_run_count >= 0),
  dispute_export_count  INTEGER NOT NULL DEFAULT 0 CHECK (dispute_export_count >= 0),
  updated_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (workspace_id, period_ym)
) STRICT;

CREATE TABLE IF NOT EXISTS app_audit_log (
  id              TEXT    PRIMARY KEY,
  workspace_id    TEXT    REFERENCES workspaces(id) ON DELETE SET NULL,
  actor_user_id   TEXT    REFERENCES users(id) ON DELETE SET NULL,
  actor_type      TEXT    NOT NULL
                          CHECK (actor_type IN ('user', 'api_key', 'cli', 'webhook', 'system')),
  action          TEXT    NOT NULL,
  target_type     TEXT    NOT NULL,
  target_id       TEXT,
  summary         TEXT    NOT NULL,
  metadata_json   TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

-- ============================================================================
-- DOMAIN B: MASTER DATA, VENDORS, RATE CARDS & MAPPING PRESETS (10 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS entities (
  id              TEXT    PRIMARY KEY,
  workspace_id    TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_code     TEXT    NOT NULL CHECK (length(entity_code) BETWEEN 1 AND 40),
  name            TEXT    NOT NULL,
  entity_type     TEXT    NOT NULL DEFAULT 'warehouse'
                          CHECK (entity_type IN ('brand', 'subsidiary', 'warehouse', '3pl_site')),
  address_line1   TEXT,
  city            TEXT,
  state_region    TEXT,
  postal_code     TEXT,
  country_code    TEXT    NOT NULL DEFAULT 'US' CHECK (length(country_code) = 2 AND country_code = upper(country_code)),
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_demo         INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, entity_code)
) STRICT;

CREATE TABLE IF NOT EXISTS vendors (
  id                            TEXT    PRIMARY KEY,
  workspace_id                  TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_code                   TEXT    NOT NULL CHECK (length(vendor_code) BETWEEN 1 AND 40),
  name                          TEXT    NOT NULL,
  vendor_type                   TEXT    NOT NULL
                                        CHECK (vendor_type IN ('parcel_carrier', 'ltl_carrier', '3pl_warehouse', 'freight_broker')),
  scac_code                     TEXT,
  account_number                TEXT,
  payment_terms_days            INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
  mbg_waived                    INTEGER NOT NULL DEFAULT 0 CHECK (mbg_waived IN (0, 1)),
  default_dim_divisor           INTEGER NOT NULL DEFAULT 139 CHECK (default_dim_divisor > 0),
  default_tolerance_cents       INTEGER NOT NULL DEFAULT 5 CHECK (default_tolerance_cents >= 0),
  claim_window_3pl_days         INTEGER NOT NULL DEFAULT 10 CHECK (claim_window_3pl_days >= 1),
  claim_window_mbg_days         INTEGER NOT NULL DEFAULT 15 CHECK (claim_window_mbg_days >= 1),
  claim_window_loss_damage_days INTEGER NOT NULL DEFAULT 60 CHECK (claim_window_loss_damage_days >= 1),
  claim_window_billing_days     INTEGER NOT NULL DEFAULT 180 CHECK (claim_window_billing_days >= 1),
  dispute_email                 TEXT,
  dispute_portal_url            TEXT,
  contract_ref                  TEXT,
  is_active                     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_demo                       INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  metadata_json                 TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  created_at                    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at                    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, vendor_code)
) STRICT;

CREATE TABLE IF NOT EXISTS mapping_presets (
  id                    TEXT    PRIMARY KEY,
  workspace_id          TEXT    REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id             TEXT,
  preset_slug           TEXT    NOT NULL CHECK (length(preset_slug) BETWEEN 2 AND 80),
  name                  TEXT    NOT NULL,
  source_kind           TEXT    NOT NULL
                                CHECK (source_kind IN ('invoice', 'wms_orders', 'wms_work_orders', 'storage_snapshot', 'ltl_bol', 'rate_card', 'sku_master', 'address_book')),
  file_format           TEXT    NOT NULL
                                CHECK (file_format IN ('csv', 'tsv', 'json', 'edi_210')),
  delimiter             TEXT    NOT NULL DEFAULT ',',
  skip_rows             INTEGER NOT NULL DEFAULT 0 CHECK (skip_rows >= 0),
  has_header            INTEGER NOT NULL DEFAULT 1 CHECK (has_header IN (0, 1)),
  encoding              TEXT    NOT NULL DEFAULT 'utf-8',
  date_format           TEXT    NOT NULL DEFAULT 'ISO',
  column_map_json       TEXT    NOT NULL CHECK (json_valid(column_map_json) AND json_type(column_map_json) = 'object'),
  value_transforms_json TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(value_transforms_json) AND json_type(value_transforms_json) = 'object'),
  is_system             INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
  is_demo               INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((is_system = 1 AND workspace_id IS NULL) OR (is_system = 0 AND workspace_id IS NOT NULL)),
  CHECK (vendor_id IS NULL OR workspace_id IS NOT NULL),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS rate_cards (
  id                TEXT    PRIMARY KEY,
  workspace_id      TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id         TEXT    NOT NULL,
  name              TEXT    NOT NULL,
  card_type         TEXT    NOT NULL
                            CHECK (card_type IN ('parcel', 'ltl', '3pl_fulfillment', '3pl_storage')),
  effective_from    TEXT    NOT NULL,
  effective_to      TEXT,
  currency_code     TEXT    NOT NULL DEFAULT 'USD'
                            CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  dim_divisor       INTEGER NOT NULL DEFAULT 139 CHECK (dim_divisor > 0),
  dim_rounding_mode TEXT    NOT NULL DEFAULT 'ceil_int'
                            CHECK (dim_rounding_mode IN ('ceil_int', 'ceil_half', 'exact')),
  min_charge_cents  INTEGER NOT NULL DEFAULT 0 CHECK (min_charge_cents >= 0),
  base_discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (base_discount_bps BETWEEN 0 AND 10000),
  version_tag       TEXT    NOT NULL DEFAULT 'v1',
  status            TEXT    NOT NULL DEFAULT 'active'
                            CHECK (status IN ('draft', 'active', 'superseded')),
  notes             TEXT,
  is_demo           INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS rate_card_tiers (
  id                    TEXT    PRIMARY KEY,
  workspace_id          TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  rate_card_id          TEXT    NOT NULL,
  service_code          TEXT    NOT NULL DEFAULT 'ALL',
  service_name          TEXT,
  zone_code             TEXT    NOT NULL DEFAULT 'ALL',
  weight_min_lb         REAL    NOT NULL DEFAULT 0 CHECK (weight_min_lb >= 0),
  weight_max_lb         REAL    CHECK (weight_max_lb IS NULL OR weight_max_lb >= weight_min_lb),
  nmfc_class            TEXT,
  fee_code              TEXT    NOT NULL,
  fee_category          TEXT    NOT NULL
                                CHECK (fee_category IN ('base_freight', 'pick_first', 'pick_additional', 'pack_box', 'kit_assembly', 'storage_pallet', 'storage_bin', 'storage_cuft', 'receiving', 'vas', 'minimum')),
  unit_basis            TEXT    NOT NULL DEFAULT 'shipment'
                                CHECK (unit_basis IN ('shipment', 'lb', 'cwt', 'order', 'line', 'unit', 'pallet_day', 'pallet_month', 'bin_month', 'cuft_month', 'hour', 'each')),
  list_rate_cents       INTEGER NOT NULL CHECK (list_rate_cents >= 0),
  discount_bps          INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 10000),
  contracted_rate_cents INTEGER NOT NULL CHECK (contracted_rate_cents >= 0),
  min_charge_cents      INTEGER NOT NULL DEFAULT 0 CHECK (min_charge_cents >= 0),
  max_charge_cents      INTEGER CHECK (max_charge_cents IS NULL OR max_charge_cents >= min_charge_cents),
  metadata_json         TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, rate_card_id) REFERENCES rate_cards(workspace_id, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS fuel_surcharge_tables (
  id              TEXT    PRIMARY KEY,
  workspace_id    TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id       TEXT    NOT NULL,
  rate_card_id    TEXT,
  service_scope   TEXT    NOT NULL DEFAULT 'all'
                          CHECK (service_scope IN ('ground', 'air', 'express', 'ltl', 'all')),
  effective_from  TEXT    NOT NULL,
  effective_to    TEXT,
  surcharge_bps   INTEGER NOT NULL CHECK (surcharge_bps BETWEEN 0 AND 10000),
  index_ref       TEXT,
  source_note     TEXT,
  is_demo         INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, rate_card_id) REFERENCES rate_cards(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS accessorial_rules (
  id                   TEXT    PRIMARY KEY,
  workspace_id         TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id            TEXT    NOT NULL,
  rate_card_id         TEXT,
  accessorial_code     TEXT    NOT NULL,
  accessorial_name     TEXT    NOT NULL,
  category             TEXT    NOT NULL
                               CHECK (category IN ('residential', 'liftgate', 'limited_access', 'inside_delivery', 'address_correction', 'das', 'edas', 'additional_handling', 'oversize', 'peak', 'detention', 'redelivery', 'reweigh_fee', 'vas_ghost', 'other')),
  authorization_status TEXT    NOT NULL
                               CHECK (authorization_status IN ('approved', 'requires_bol_auth', 'requires_wms_wo', 'excluded', 'capped')),
  contracted_fee_cents INTEGER CHECK (contracted_fee_cents IS NULL OR contracted_fee_cents >= 0),
  max_allowed_cents    INTEGER CHECK (max_allowed_cents IS NULL OR max_allowed_cents >= 0),
  discount_bps         INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 10000),
  notes                TEXT,
  is_demo              INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, vendor_id, accessorial_code),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, rate_card_id) REFERENCES rate_cards(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS sku_master (
  id                  TEXT    PRIMARY KEY,
  workspace_id        TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_id           TEXT,
  sku                 TEXT    NOT NULL CHECK (length(sku) BETWEEN 1 AND 80),
  description         TEXT    NOT NULL,
  length_in           REAL    NOT NULL CHECK (length_in > 0),
  width_in            REAL    NOT NULL CHECK (width_in > 0),
  height_in           REAL    NOT NULL CHECK (height_in > 0),
  actual_weight_lb    REAL    NOT NULL CHECK (actual_weight_lb > 0),
  box_code            TEXT,
  cubic_ft            REAL    NOT NULL CHECK (cubic_ft > 0),
  pallet_ti           INTEGER CHECK (pallet_ti IS NULL OR pallet_ti >= 1),
  pallet_hi           INTEGER CHECK (pallet_hi IS NULL OR pallet_hi >= 1),
  pallet_slot_factor  REAL    NOT NULL DEFAULT 1.0 CHECK (pallet_slot_factor > 0),
  is_kit              INTEGER NOT NULL DEFAULT 0 CHECK (is_kit IN (0, 1)),
  kit_billing_mode    TEXT    NOT NULL DEFAULT 'parent_only'
                              CHECK (kit_billing_mode IN ('parent_only', 'components_only', 'parent_plus_assembly')),
  effective_from      TEXT    NOT NULL DEFAULT '2026-01-01',
  effective_to        TEXT,
  is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_demo             INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  metadata_json       TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, sku, effective_from),
  FOREIGN KEY (workspace_id, entity_id) REFERENCES entities(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS sku_kit_components (
  id                TEXT    PRIMARY KEY,
  workspace_id      TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  parent_sku_id     TEXT    NOT NULL,
  component_sku_id  TEXT    NOT NULL,
  qty_per_kit       INTEGER NOT NULL CHECK (qty_per_kit >= 1),
  pick_exempt       INTEGER NOT NULL DEFAULT 1 CHECK (pick_exempt IN (0, 1)),
  is_demo           INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (parent_sku_id != component_sku_id),
  UNIQUE (workspace_id, parent_sku_id, component_sku_id),
  FOREIGN KEY (workspace_id, parent_sku_id) REFERENCES sku_master(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, component_sku_id) REFERENCES sku_master(workspace_id, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS address_book (
  id                  TEXT    PRIMARY KEY,
  workspace_id        TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  address_hash        TEXT    NOT NULL CHECK (length(address_hash) = 64),
  company_name        TEXT,
  street_line1        TEXT    NOT NULL,
  street_line2        TEXT,
  city                TEXT    NOT NULL,
  state_region        TEXT,
  postal_code         TEXT    NOT NULL,
  country_code        TEXT    NOT NULL DEFAULT 'US' CHECK (length(country_code) = 2 AND country_code = upper(country_code)),
  address_class       TEXT    NOT NULL DEFAULT 'UNKNOWN'
                              CHECK (address_class IN ('COMMERCIAL_DOCK', 'RESIDENTIAL', 'LIMITED_ACCESS', 'MIXED_COMMERCIAL', 'UNKNOWN')),
  has_dock            INTEGER NOT NULL DEFAULT 0 CHECK (has_dock IN (0, 1)),
  requires_liftgate   INTEGER NOT NULL DEFAULT 0 CHECK (requires_liftgate IN (0, 1)),
  verification_source TEXT    NOT NULL DEFAULT 'manual'
                              CHECK (verification_source IN ('manual', 'wms_import', 'bol_signed', 'carrier_confirmed', 'customer_master')),
  verified_at         TEXT,
  notes               TEXT,
  is_demo             INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, address_hash)
) STRICT;

-- ============================================================================
-- DOMAIN C: IMPORT BATCHES & OPERATIONAL GROUND TRUTH (6 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS import_batches (
  id                     TEXT    PRIMARY KEY,
  workspace_id           TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id              TEXT,
  preset_id              TEXT,
  entity_id              TEXT,
  source_kind            TEXT    NOT NULL
                                 CHECK (source_kind IN ('invoice', 'wms_orders', 'wms_work_orders', 'storage_snapshot', 'ltl_bol', 'rate_card', 'sku_master', 'address_book')),
  file_format            TEXT    NOT NULL
                                 CHECK (file_format IN ('csv', 'tsv', 'json', 'edi_210')),
  original_filename      TEXT    NOT NULL,
  file_size_bytes        INTEGER NOT NULL DEFAULT 0 CHECK (file_size_bytes >= 0),
  file_sha256            TEXT    NOT NULL CHECK (length(file_sha256) = 64),
  input_mode             TEXT    NOT NULL DEFAULT 'upload'
                                 CHECK (input_mode IN ('upload', 'paste', 'cli', 'demo_seed')),
  status                 TEXT    NOT NULL DEFAULT 'pending'
                                 CHECK (status IN ('pending', 'completed', 'completed_with_warnings', 'failed', 'rolled_back')),
  rows_total             INTEGER NOT NULL DEFAULT 0 CHECK (rows_total >= 0),
  rows_inserted          INTEGER NOT NULL DEFAULT 0 CHECK (rows_inserted >= 0),
  rows_duplicate_skipped INTEGER NOT NULL DEFAULT 0 CHECK (rows_duplicate_skipped >= 0),
  rows_error             INTEGER NOT NULL DEFAULT 0 CHECK (rows_error >= 0),
  warnings_json          TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(warnings_json) AND json_type(warnings_json) = 'array'),
  errors_json            TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(errors_json) AND json_type(errors_json) = 'array'),
  imported_by_user_id    TEXT    REFERENCES users(id) ON DELETE SET NULL,
  started_at             TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at           TEXT,
  is_demo                INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, entity_id) REFERENCES entities(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (preset_id) REFERENCES mapping_presets(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE IF NOT EXISTS wms_orders (
  id                TEXT    PRIMARY KEY,
  workspace_id      TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_id         TEXT,
  vendor_id         TEXT,
  import_batch_id   TEXT,
  order_id_ext      TEXT    NOT NULL,
  order_number      TEXT,
  order_status      TEXT    NOT NULL DEFAULT 'shipped'
                            CHECK (order_status IN ('shipped', 'partially_shipped', 'cancelled', 'returned', 'pending')),
  ordered_at        TEXT    NOT NULL,
  shipped_at        TEXT,
  tracking_number   TEXT,
  carrier_code      TEXT,
  service_code      TEXT,
  total_lines       INTEGER NOT NULL DEFAULT 1 CHECK (total_lines >= 0),
  total_units       INTEGER NOT NULL DEFAULT 1 CHECK (total_units >= 0),
  is_single_sku     INTEGER NOT NULL DEFAULT 0 CHECK (is_single_sku IN (0, 1)),
  is_single_unit    INTEGER NOT NULL DEFAULT 0 CHECK (is_single_unit IN (0, 1)),
  contains_kit      INTEGER NOT NULL DEFAULT 0 CHECK (contains_kit IN (0, 1)),
  ship_length_in    REAL    CHECK (ship_length_in IS NULL OR ship_length_in > 0),
  ship_width_in     REAL    CHECK (ship_width_in IS NULL OR ship_width_in > 0),
  ship_height_in    REAL    CHECK (ship_height_in IS NULL OR ship_height_in > 0),
  actual_weight_lb  REAL    CHECK (actual_weight_lb IS NULL OR actual_weight_lb >= 0),
  dest_address_hash TEXT    CHECK (dest_address_hash IS NULL OR length(dest_address_hash) = 64),
  dest_postal_code  TEXT,
  dest_country_code TEXT    DEFAULT 'US',
  row_hash          TEXT    NOT NULL CHECK (length(row_hash) = 64),
  raw_json          TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(raw_json) AND json_type(raw_json) = 'object'),
  is_demo           INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, order_id_ext),
  FOREIGN KEY (workspace_id, entity_id) REFERENCES entities(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, import_batch_id) REFERENCES import_batches(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS wms_order_lines (
  id               TEXT    PRIMARY KEY,
  workspace_id     TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  wms_order_id     TEXT    NOT NULL,
  sku_id           TEXT,
  sku_raw          TEXT    NOT NULL,
  qty_ordered      INTEGER NOT NULL DEFAULT 1 CHECK (qty_ordered >= 0),
  qty_shipped      INTEGER NOT NULL DEFAULT 0 CHECK (qty_shipped >= 0),
  qty_picked_scans INTEGER NOT NULL DEFAULT 0 CHECK (qty_picked_scans >= 0),
  is_kit_parent    INTEGER NOT NULL DEFAULT 0 CHECK (is_kit_parent IN (0, 1)),
  is_kit_component INTEGER NOT NULL DEFAULT 0 CHECK (is_kit_component IN (0, 1)),
  parent_line_id   TEXT,
  line_cancelled   INTEGER NOT NULL DEFAULT 0 CHECK (line_cancelled IN (0, 1)),
  row_hash         TEXT    NOT NULL CHECK (length(row_hash) = 64),
  raw_json         TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(raw_json) AND json_type(raw_json) = 'object'),
  is_demo          INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, wms_order_id, row_hash),
  FOREIGN KEY (workspace_id, wms_order_id) REFERENCES wms_orders(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, sku_id) REFERENCES sku_master(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, parent_line_id) REFERENCES wms_order_lines(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS wms_work_orders (
  id                   TEXT    PRIMARY KEY,
  workspace_id         TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id            TEXT,
  entity_id            TEXT,
  import_batch_id      TEXT,
  work_order_ref       TEXT    NOT NULL,
  wo_type              TEXT    NOT NULL
                               CHECK (wo_type IN ('receiving', 'labeling', 'inserts', 'kitting', 'repack', 'inspection', 'returns_processing', 'other_vas')),
  wo_date              TEXT    NOT NULL,
  approved_by          TEXT,
  approved_qty         REAL    NOT NULL DEFAULT 0 CHECK (approved_qty >= 0),
  approved_hours       REAL    NOT NULL DEFAULT 0 CHECK (approved_hours >= 0),
  approved_rate_cents  INTEGER NOT NULL DEFAULT 0 CHECK (approved_rate_cents >= 0),
  approved_total_cents INTEGER NOT NULL DEFAULT 0 CHECK (approved_total_cents >= 0),
  status               TEXT    NOT NULL DEFAULT 'approved'
                               CHECK (status IN ('approved', 'pending', 'rejected', 'cancelled')),
  notes                TEXT,
  row_hash             TEXT    NOT NULL CHECK (length(row_hash) = 64),
  raw_json             TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(raw_json) AND json_type(raw_json) = 'object'),
  is_demo              INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, work_order_ref),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, entity_id) REFERENCES entities(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, import_batch_id) REFERENCES import_batches(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS storage_snapshots (
  id                TEXT    PRIMARY KEY,
  workspace_id      TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id         TEXT    NOT NULL,
  entity_id         TEXT,
  import_batch_id   TEXT,
  snapshot_date     TEXT    NOT NULL,
  sku_id            TEXT,
  sku_raw           TEXT,
  location_code     TEXT    NOT NULL DEFAULT 'DEFAULT',
  location_type     TEXT    NOT NULL
                            CHECK (location_type IN ('pallet', 'half_pallet', 'bin', 'shelf', 'cubic_ft', 'floor_sqft')),
  qty_on_hand       REAL    NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
  pallet_count      REAL    NOT NULL DEFAULT 0 CHECK (pallet_count >= 0),
  bin_count         REAL    NOT NULL DEFAULT 0 CHECK (bin_count >= 0),
  cubic_ft_used     REAL    NOT NULL DEFAULT 0 CHECK (cubic_ft_used >= 0),
  stock_exited_date TEXT,
  row_hash          TEXT    NOT NULL CHECK (length(row_hash) = 64),
  raw_json          TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(raw_json) AND json_type(raw_json) = 'object'),
  is_demo           INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, vendor_id, snapshot_date, location_code, row_hash),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, entity_id) REFERENCES entities(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, sku_id) REFERENCES sku_master(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, import_batch_id) REFERENCES import_batches(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS ltl_bols (
  id                     TEXT    PRIMARY KEY,
  workspace_id           TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id              TEXT    NOT NULL,
  entity_id              TEXT,
  import_batch_id        TEXT,
  bol_number             TEXT    NOT NULL,
  pro_number             TEXT,
  ship_date              TEXT    NOT NULL,
  delivery_date          TEXT,
  origin_postal          TEXT    NOT NULL,
  dest_address_hash      TEXT    CHECK (dest_address_hash IS NULL OR length(dest_address_hash) = 64),
  dest_postal            TEXT    NOT NULL,
  pallet_count           INTEGER NOT NULL DEFAULT 1 CHECK (pallet_count >= 1),
  piece_count            INTEGER NOT NULL DEFAULT 1 CHECK (piece_count >= 1),
  signed_weight_lb       REAL    NOT NULL CHECK (signed_weight_lb > 0),
  total_length_in        REAL    CHECK (total_length_in IS NULL OR total_length_in > 0),
  total_width_in         REAL    CHECK (total_width_in IS NULL OR total_width_in > 0),
  total_height_in        REAL    CHECK (total_height_in IS NULL OR total_height_in > 0),
  cubic_ft               REAL    CHECK (cubic_ft IS NULL OR cubic_ft > 0),
  calculated_density_pcf REAL    CHECK (calculated_density_pcf IS NULL OR calculated_density_pcf > 0),
  nmfc_code              TEXT,
  nmfc_class             TEXT    NOT NULL,
  auth_liftgate          INTEGER NOT NULL DEFAULT 0 CHECK (auth_liftgate IN (0, 1)),
  auth_residential       INTEGER NOT NULL DEFAULT 0 CHECK (auth_residential IN (0, 1)),
  auth_limited_access    INTEGER NOT NULL DEFAULT 0 CHECK (auth_limited_access IN (0, 1)),
  auth_inside_delivery   INTEGER NOT NULL DEFAULT 0 CHECK (auth_inside_delivery IN (0, 1)),
  auth_other_json        TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(auth_other_json) AND json_type(auth_other_json) = 'array'),
  has_scale_ticket       INTEGER NOT NULL DEFAULT 0 CHECK (has_scale_ticket IN (0, 1)),
  has_photos             INTEGER NOT NULL DEFAULT 0 CHECK (has_photos IN (0, 1)),
  signed_by              TEXT,
  row_hash               TEXT    NOT NULL CHECK (length(row_hash) = 64),
  raw_json               TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(raw_json) AND json_type(raw_json) = 'object'),
  is_demo                INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at             TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, vendor_id, bol_number),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, entity_id) REFERENCES entities(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, import_batch_id) REFERENCES import_batches(workspace_id, id) ON DELETE NO ACTION
) STRICT;

-- ============================================================================
-- DOMAIN D: INVOICES, LINES & EDI-210 SEGMENT TRACE (3 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS invoices (
  id                   TEXT    PRIMARY KEY,
  workspace_id         TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id            TEXT    NOT NULL,
  entity_id            TEXT,
  import_batch_id      TEXT,
  invoice_number       TEXT    NOT NULL,
  source_format        TEXT    NOT NULL DEFAULT 'csv'
                               CHECK (source_format IN ('csv', 'tsv', 'json', 'edi_210', 'manual', 'demo_seed')),
  edi_interchange_ctrl TEXT,
  edi_group_ctrl       TEXT,
  edi_tx_ctrl          TEXT,
  invoice_date         TEXT    NOT NULL,
  period_start         TEXT,
  period_end           TEXT,
  due_date             TEXT,
  currency_code        TEXT    NOT NULL DEFAULT 'USD'
                               CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  subtotal_cents       INTEGER NOT NULL DEFAULT 0,
  tax_cents            INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_billed_cents   INTEGER NOT NULL DEFAULT 0,
  total_credits_cents  INTEGER NOT NULL DEFAULT 0 CHECK (total_credits_cents >= 0),
  line_count           INTEGER NOT NULL DEFAULT 0 CHECK (line_count >= 0),
  invoice_status       TEXT    NOT NULL DEFAULT 'imported'
                               CHECK (invoice_status IN ('imported', 'audited', 'disputed', 'partially_credited', 'paid', 'void')),
  invoice_sha256       TEXT    NOT NULL CHECK (length(invoice_sha256) = 64),
  notes                TEXT,
  raw_header_json      TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(raw_header_json) AND json_type(raw_header_json) = 'object'),
  is_demo              INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, vendor_id, invoice_number),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, entity_id) REFERENCES entities(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, import_batch_id) REFERENCES import_batches(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS invoice_lines (
  id                      TEXT    PRIMARY KEY,
  workspace_id            TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invoice_id              TEXT    NOT NULL,
  vendor_id               TEXT    NOT NULL,
  line_number             INTEGER NOT NULL CHECK (line_number >= 1),
  line_sha256             TEXT    NOT NULL CHECK (length(line_sha256) = 64),
  composite_dup_key       TEXT    NOT NULL CHECK (length(composite_dup_key) = 64),
  charge_category         TEXT    NOT NULL
                                  CHECK (charge_category IN ('base_freight', 'fuel_surcharge', 'accessorial', 'dim_adjustment', 'reweigh_adjustment', 'reclass_adjustment', 'pick_fee', 'pack_fee', 'kit_fee', 'storage', 'receiving', 'vas', 'mbg_late', 'loss_damage', 'tax', 'credit', 'other')),
  charge_code             TEXT    NOT NULL,
  charge_description      TEXT,
  ship_date               TEXT,
  service_date            TEXT,
  delivery_date           TEXT,
  committed_delivery_date TEXT,
  tracking_number         TEXT,
  pro_number              TEXT,
  bol_number              TEXT,
  order_id_ext            TEXT,
  work_order_ref          TEXT,
  sku_raw                 TEXT,
  service_code            TEXT,
  zone_code               TEXT,
  billed_qty              REAL    NOT NULL DEFAULT 1 CHECK (billed_qty >= 0),
  unit_basis              TEXT    DEFAULT 'each',
  actual_weight_lb        REAL    CHECK (actual_weight_lb IS NULL OR actual_weight_lb >= 0),
  billed_weight_lb        REAL    CHECK (billed_weight_lb IS NULL OR billed_weight_lb >= 0),
  billed_length_in        REAL    CHECK (billed_length_in IS NULL OR billed_length_in > 0),
  billed_width_in         REAL    CHECK (billed_width_in IS NULL OR billed_width_in > 0),
  billed_height_in        REAL    CHECK (billed_height_in IS NULL OR billed_height_in > 0),
  billed_dim_divisor      INTEGER CHECK (billed_dim_divisor IS NULL OR billed_dim_divisor > 0),
  billed_nmfc_code        TEXT,
  billed_nmfc_class       TEXT,
  origin_postal           TEXT,
  dest_address_raw        TEXT,
  dest_address_hash       TEXT    CHECK (dest_address_hash IS NULL OR length(dest_address_hash) = 64),
  dest_postal             TEXT,
  unit_rate_cents         INTEGER,
  base_charge_cents       INTEGER,
  discount_cents          INTEGER NOT NULL DEFAULT 0,
  fuel_surcharge_cents    INTEGER NOT NULL DEFAULT 0,
  billed_amount_cents     INTEGER NOT NULL,
  is_credit_line          INTEGER NOT NULL DEFAULT 0 CHECK (is_credit_line IN (0, 1)),
  edi_loop_ref            TEXT,
  raw_json                TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(raw_json) AND json_type(raw_json) = 'object'),
  is_demo                 INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, invoice_id, line_sha256),
  FOREIGN KEY (workspace_id, invoice_id) REFERENCES invoices(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS edi_210_segments (
  id              TEXT    PRIMARY KEY,
  workspace_id    TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invoice_id      TEXT    NOT NULL,
  import_batch_id TEXT,
  segment_index   INTEGER NOT NULL CHECK (segment_index >= 1),
  loop_id         TEXT,
  segment_id      TEXT    NOT NULL CHECK (length(segment_id) BETWEEN 2 AND 4),
  elements_json   TEXT    NOT NULL CHECK (json_valid(elements_json) AND json_type(elements_json) = 'array'),
  raw_segment     TEXT    NOT NULL,
  is_demo         INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (invoice_id, segment_index),
  FOREIGN KEY (workspace_id, invoice_id) REFERENCES invoices(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, import_batch_id) REFERENCES import_batches(workspace_id, id) ON DELETE NO ACTION
) STRICT;

-- ============================================================================
-- DOMAIN E: AUDIT RUNS, FINDINGS & PER-RULE STATS (3 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS audit_runs (
  id                      TEXT    PRIMARY KEY,
  workspace_id            TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  triggered_by_user_id    TEXT    REFERENCES users(id) ON DELETE SET NULL,
  run_mode                TEXT    NOT NULL DEFAULT 'web'
                                  CHECK (run_mode IN ('web', 'cli', 'cron', 'api', 'demo_seed')),
  scope_json              TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(scope_json) AND json_type(scope_json) = 'object'),
  tolerance_cents         INTEGER NOT NULL DEFAULT 5 CHECK (tolerance_cents >= 0),
  cliff_critical_days     INTEGER NOT NULL DEFAULT 3 CHECK (cliff_critical_days >= 0),
  cliff_urgent_days       INTEGER NOT NULL DEFAULT 7 CHECK (cliff_urgent_days >= cliff_critical_days),
  cliff_soon_days         INTEGER NOT NULL DEFAULT 14 CHECK (cliff_soon_days >= cliff_urgent_days),
  as_of_date              TEXT    NOT NULL,
  invoices_scanned        INTEGER NOT NULL DEFAULT 0 CHECK (invoices_scanned >= 0),
  lines_scanned           INTEGER NOT NULL DEFAULT 0 CHECK (lines_scanned >= 0),
  total_spend_cents       INTEGER NOT NULL DEFAULT 0,
  findings_count          INTEGER NOT NULL DEFAULT 0 CHECK (findings_count >= 0),
  findings_new_count      INTEGER NOT NULL DEFAULT 0 CHECK (findings_new_count >= 0),
  findings_resolved_count INTEGER NOT NULL DEFAULT 0 CHECK (findings_resolved_count >= 0),
  total_recoverable_cents INTEGER NOT NULL DEFAULT 0,
  critical_expiring_cents INTEGER NOT NULL DEFAULT 0,
  urgent_expiring_cents   INTEGER NOT NULL DEFAULT 0,
  forfeited_cents         INTEGER NOT NULL DEFAULT 0,
  cli_exit_code           INTEGER NOT NULL DEFAULT 0 CHECK (cli_exit_code IN (0, 1, 2)),
  rules_version           TEXT    NOT NULL DEFAULT '1.0.0',
  engine_version          TEXT    NOT NULL DEFAULT '1.0.0',
  duration_ms             INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  status                  TEXT    NOT NULL DEFAULT 'completed'
                                  CHECK (status IN ('running', 'completed', 'failed')),
  error_message           TEXT,
  started_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at            TEXT,
  is_demo                 INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  UNIQUE (workspace_id, id)
) STRICT;

CREATE TABLE IF NOT EXISTS audit_findings (
  id                     TEXT    PRIMARY KEY,
  workspace_id           TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  audit_run_id           TEXT    NOT NULL,
  vendor_id              TEXT    NOT NULL,
  invoice_id             TEXT    NOT NULL,
  invoice_line_id        TEXT,
  duplicate_of_line_id   TEXT,
  wms_order_id           TEXT,
  wms_work_order_id      TEXT,
  storage_snapshot_id    TEXT,
  ltl_bol_id             TEXT,
  rate_card_tier_id      TEXT,
  sku_id                 TEXT,
  address_id             TEXT,
  finding_fingerprint    TEXT    NOT NULL CHECK (length(finding_fingerprint) = 64),
  rule_code              TEXT    NOT NULL
                                 CHECK (rule_code IN (
                                   'DUP-001', 'DUP-002',
                                   'PAR-RATE', 'PAR-FUEL', 'PAR-MIN',
                                   'PAR-DIM',
                                   'ACC-RESI', 'ACC-LIFT', 'ACC-AUTH',
                                   '3PL-PICK', '3PL-KIT', '3PL-CANCEL',
                                   '3PL-STOR', '3PL-VAS',
                                   'LTL-REWT', 'LTL-CLSS', 'LTL-DENS',
                                   'MBG-LATE', 'WIN-ALERT'
                                 )),
  rule_module            INTEGER NOT NULL CHECK (rule_module BETWEEN 1 AND 9),
  severity               TEXT    NOT NULL
                                 CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO')),
  title                  TEXT    NOT NULL,
  summary                TEXT    NOT NULL,
  expected_amount_cents  INTEGER NOT NULL,
  billed_amount_cents    INTEGER NOT NULL,
  variance_amount_cents  INTEGER NOT NULL,
  currency_code          TEXT    NOT NULL DEFAULT 'USD'
                                 CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  claim_category         TEXT    NOT NULL
                                 CHECK (claim_category IN ('3pl_prepay', 'mbg_late', 'loss_damage', 'parcel_billing', 'ltl_billing')),
  claim_window_days      INTEGER NOT NULL CHECK (claim_window_days >= 1),
  claim_deadline_date    TEXT    NOT NULL,
  days_remaining         INTEGER NOT NULL,
  urgency_bucket         TEXT    NOT NULL
                                 CHECK (urgency_bucket IN ('EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN', 'RESOLVED')),
  disposition            TEXT    NOT NULL DEFAULT 'OPEN'
                                 CHECK (disposition IN ('OPEN', 'IN_REVIEW', 'DISPUTED', 'CREDITED', 'PARTIAL_CREDIT', 'REJECTED', 'WAIVED', 'EXPIRED_FORFEITED')),
  recovered_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (recovered_amount_cents >= 0),
  evidence_json          TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'object'),
  is_active              INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  first_detected_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_detected_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  is_demo                INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, finding_fingerprint),
  FOREIGN KEY (workspace_id, audit_run_id) REFERENCES audit_runs(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, invoice_id) REFERENCES invoices(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, invoice_line_id) REFERENCES invoice_lines(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, duplicate_of_line_id) REFERENCES invoice_lines(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, wms_order_id) REFERENCES wms_orders(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, wms_work_order_id) REFERENCES wms_work_orders(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, storage_snapshot_id) REFERENCES storage_snapshots(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, ltl_bol_id) REFERENCES ltl_bols(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, rate_card_tier_id) REFERENCES rate_card_tiers(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, sku_id) REFERENCES sku_master(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, address_id) REFERENCES address_book(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS audit_run_rule_stats (
  audit_run_id      TEXT    NOT NULL,
  workspace_id      TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  rule_code         TEXT    NOT NULL,
  lines_evaluated   INTEGER NOT NULL DEFAULT 0 CHECK (lines_evaluated >= 0),
  findings_count    INTEGER NOT NULL DEFAULT 0 CHECK (findings_count >= 0),
  recoverable_cents INTEGER NOT NULL DEFAULT 0,
  critical_count    INTEGER NOT NULL DEFAULT 0 CHECK (critical_count >= 0),
  duration_ms       INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  PRIMARY KEY (audit_run_id, rule_code),
  FOREIGN KEY (workspace_id, audit_run_id) REFERENCES audit_runs(workspace_id, id) ON DELETE CASCADE
) STRICT;

-- ============================================================================
-- DOMAIN F: DISPUTE PACKETS, REMEDIATION ACTIONS & RECOVERY ROI (4 tables)
-- ============================================================================

CREATE TABLE IF NOT EXISTS dispute_packets (
  id                      TEXT    PRIMARY KEY,
  workspace_id            TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id               TEXT    NOT NULL,
  packet_number           TEXT    NOT NULL,
  group_by                TEXT    NOT NULL DEFAULT 'invoice'
                                  CHECK (group_by IN ('invoice', 'rule', 'claim_category', 'manual')),
  title                   TEXT    NOT NULL,
  status                  TEXT    NOT NULL DEFAULT 'DRAFT'
                                  CHECK (status IN ('DRAFT', 'READY', 'SUBMITTED', 'UNDER_REVIEW', 'CREDITED', 'PARTIALLY_CREDITED', 'REJECTED', 'CLOSED', 'WITHDRAWN')),
  finding_count           INTEGER NOT NULL DEFAULT 0 CHECK (finding_count >= 0),
  total_claimed_cents     INTEGER NOT NULL DEFAULT 0 CHECK (total_claimed_cents >= 0),
  total_recovered_cents   INTEGER NOT NULL DEFAULT 0 CHECK (total_recovered_cents >= 0),
  earliest_claim_deadline TEXT,
  snapshot_sha256         TEXT    NOT NULL CHECK (length(snapshot_sha256) = 64),
  export_formats_json     TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(export_formats_json) AND json_type(export_formats_json) = 'array'),
  csv_export_path         TEXT,
  md_export_path          TEXT,
  html_export_path        TEXT,
  email_subject           TEXT,
  email_body_md           TEXT,
  carrier_case_ref        TEXT,
  submitted_at            TEXT,
  submitted_via           TEXT    CHECK (submitted_via IS NULL OR submitted_via IN ('email', 'portal_manual', 'broker', 'edi')),
  resolved_at             TEXT,
  created_by_user_id      TEXT    REFERENCES users(id) ON DELETE SET NULL,
  notes                   TEXT,
  is_demo                 INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, packet_number),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS dispute_packet_items (
  id                    TEXT    PRIMARY KEY,
  workspace_id          TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  dispute_packet_id     TEXT    NOT NULL,
  finding_id            TEXT    NOT NULL,
  claimed_amount_cents  INTEGER NOT NULL CHECK (claimed_amount_cents >= 0),
  credited_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (credited_amount_cents >= 0),
  item_status           TEXT    NOT NULL DEFAULT 'INCLUDED'
                                CHECK (item_status IN ('INCLUDED', 'ACCEPTED', 'PARTIAL', 'DENIED', 'WITHDRAWN')),
  vendor_response_note  TEXT,
  created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (dispute_packet_id, finding_id),
  FOREIGN KEY (workspace_id, dispute_packet_id) REFERENCES dispute_packets(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, finding_id) REFERENCES audit_findings(workspace_id, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE IF NOT EXISTS finding_actions (
  id                   TEXT    PRIMARY KEY,
  workspace_id         TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  finding_id           TEXT    NOT NULL,
  dispute_packet_id    TEXT,
  actor_user_id        TEXT    REFERENCES users(id) ON DELETE SET NULL,
  actor_type           TEXT    NOT NULL
                               CHECK (actor_type IN ('user', 'cli', 'system', 'vendor_response')),
  action_type          TEXT    NOT NULL
                               CHECK (action_type IN ('status_change', 'note', 'override', 'packet_added', 'submitted', 'credit_posted', 'rejected', 'waived', 'evidence_attached', 'deadline_alert')),
  from_disposition     TEXT,
  to_disposition       TEXT,
  amount_delta_cents   INTEGER NOT NULL DEFAULT 0,
  note                 TEXT,
  attachment_meta_json TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(attachment_meta_json) AND json_type(attachment_meta_json) = 'object'),
  is_demo              INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (workspace_id, finding_id) REFERENCES audit_findings(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, dispute_packet_id) REFERENCES dispute_packets(workspace_id, id) ON DELETE NO ACTION
) STRICT;

CREATE TABLE IF NOT EXISTS recovery_ledger (
  id                        TEXT    PRIMARY KEY,
  workspace_id              TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  vendor_id                 TEXT,
  finding_id                TEXT,
  dispute_packet_id         TEXT,
  entry_type                TEXT    NOT NULL
                                    CHECK (entry_type IN ('CREDIT_MEMO', 'INVOICE_OFFSET', 'CHECK_REFUND', 'ACH_REFUND', 'WRITE_OFF_REJECTED', 'FORFEITED_EXPIRED', 'SUBSCRIPTION_COST')),
  entry_date                TEXT    NOT NULL,
  period_ym                 TEXT    NOT NULL CHECK (length(period_ym) = 7 AND substr(period_ym, 5, 1) = '-'),
  currency_code             TEXT    NOT NULL DEFAULT 'USD'
                                    CHECK (length(currency_code) = 3 AND currency_code = upper(currency_code)),
  amount_cents              INTEGER NOT NULL CHECK (amount_cents >= 0),
  vendor_credit_memo_ref    TEXT,
  applied_to_invoice_number TEXT,
  verified_by_user_id       TEXT    REFERENCES users(id) ON DELETE SET NULL,
  notes                     TEXT,
  is_demo                   INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
  created_at                TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (entry_type = 'SUBSCRIPTION_COST' OR vendor_id IS NOT NULL),
  FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, finding_id) REFERENCES audit_findings(workspace_id, id) ON DELETE NO ACTION,
  FOREIGN KEY (workspace_id, dispute_packet_id) REFERENCES dispute_packets(workspace_id, id) ON DELETE NO ACTION
) STRICT;
```

---

## 5. Indexes (42 Explicit Indexes + Partial Unique Indexes)

```sql
-- Domain A: Platform, Auth & Billing
CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user_active ON sessions(user_id, revoked_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_api_keys_workspace ON api_keys(workspace_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_licenses_workspace_status ON licenses(workspace_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_billing_events_status ON billing_events(provider, processing_status, received_at);
CREATE INDEX IF NOT EXISTS idx_app_audit_log_ws_time ON app_audit_log(workspace_id, created_at DESC);

-- Domain B: Master Data & Mapping Presets
CREATE INDEX IF NOT EXISTS idx_vendors_ws_type ON vendors(workspace_id, vendor_type, is_active);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mapping_presets_system_slug ON mapping_presets(preset_slug) WHERE is_system = 1;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mapping_presets_ws_slug ON mapping_presets(workspace_id, preset_slug) WHERE is_system = 0;
CREATE INDEX IF NOT EXISTS idx_rate_cards_lookup ON rate_cards(workspace_id, vendor_id, card_type, status, effective_from, effective_to);
CREATE INDEX IF NOT EXISTS idx_rate_tiers_lookup ON rate_card_tiers(workspace_id, rate_card_id, service_code, zone_code, fee_category, weight_min_lb, weight_max_lb);
CREATE INDEX IF NOT EXISTS idx_fuel_lookup ON fuel_surcharge_tables(workspace_id, vendor_id, service_scope, effective_from, effective_to);
CREATE INDEX IF NOT EXISTS idx_sku_master_ws_active ON sku_master(workspace_id, sku, is_active);
CREATE INDEX IF NOT EXISTS idx_address_book_class ON address_book(workspace_id, address_class, postal_code);

-- Domain C: Imports & Operational Ground Truth
CREATE INDEX IF NOT EXISTS idx_import_batches_ws_time ON import_batches(workspace_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_import_batches_sha ON import_batches(workspace_id, file_sha256);
CREATE INDEX IF NOT EXISTS idx_wms_orders_tracking ON wms_orders(workspace_id, tracking_number) WHERE tracking_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wms_orders_status_date ON wms_orders(workspace_id, order_status, shipped_at);
CREATE INDEX IF NOT EXISTS idx_wms_order_lines_order ON wms_order_lines(workspace_id, wms_order_id);
CREATE INDEX IF NOT EXISTS idx_wms_work_orders_date ON wms_work_orders(workspace_id, vendor_id, wo_type, wo_date);
CREATE INDEX IF NOT EXISTS idx_storage_snap_lookup ON storage_snapshots(workspace_id, vendor_id, snapshot_date, location_type);
CREATE INDEX IF NOT EXISTS idx_ltl_bols_pro ON ltl_bols(workspace_id, vendor_id, pro_number) WHERE pro_number IS NOT NULL;

-- Domain D: Invoices, Lines & EDI-210
CREATE INDEX IF NOT EXISTS idx_invoices_ws_vendor_date ON invoices(workspace_id, vendor_id, invoice_date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_sha ON invoices(workspace_id, invoice_sha256);
CREATE INDEX IF NOT EXISTS idx_inv_lines_dup_key ON invoice_lines(workspace_id, vendor_id, composite_dup_key);
CREATE INDEX IF NOT EXISTS idx_inv_lines_tracking ON invoice_lines(workspace_id, tracking_number) WHERE tracking_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inv_lines_pro ON invoice_lines(workspace_id, pro_number) WHERE pro_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inv_lines_bol ON invoice_lines(workspace_id, bol_number) WHERE bol_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inv_lines_order ON invoice_lines(workspace_id, order_id_ext) WHERE order_id_ext IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inv_lines_wo ON invoice_lines(workspace_id, work_order_ref) WHERE work_order_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inv_lines_addr ON invoice_lines(workspace_id, dest_address_hash) WHERE dest_address_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inv_lines_cat ON invoice_lines(workspace_id, invoice_id, charge_category);
CREATE INDEX IF NOT EXISTS idx_edi_210_inv_seg ON edi_210_segments(workspace_id, invoice_id, segment_id);

-- Domain E: Audit Runs & Findings
CREATE INDEX IF NOT EXISTS idx_audit_runs_ws_time ON audit_runs(workspace_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_findings_ws_queue ON audit_findings(workspace_id, disposition, urgency_bucket, claim_deadline_date, variance_amount_cents DESC);
CREATE INDEX IF NOT EXISTS idx_findings_ws_rule ON audit_findings(workspace_id, rule_code, is_active);
CREATE INDEX IF NOT EXISTS idx_findings_ws_vendor ON audit_findings(workspace_id, vendor_id, disposition);
CREATE INDEX IF NOT EXISTS idx_findings_invoice ON audit_findings(workspace_id, invoice_id);

-- Domain F: Disputes, Actions & Recovery ROI
CREATE INDEX IF NOT EXISTS idx_dispute_packets_ws_status ON dispute_packets(workspace_id, status, earliest_claim_deadline);
CREATE INDEX IF NOT EXISTS idx_dispute_items_finding ON dispute_packet_items(workspace_id, finding_id);
CREATE INDEX IF NOT EXISTS idx_finding_actions_finding ON finding_actions(workspace_id, finding_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recovery_ledger_ws_period ON recovery_ledger(workspace_id, period_ym, entry_type);
```

**Design Note on Cross-Invoice Duplicate Detection (`DUP-001` / `DUP-002`):**  
`invoice_lines` enforces `UNIQUE (workspace_id, invoice_id, line_sha256)` — NOT `UNIQUE (workspace_id, composite_dup_key)`. Re-importing the exact same invoice file skips duplicates idempotently, while **two separate invoices** billing the same tracking/PRO/order + charge + amount are BOTH stored so Rule 1 flags the double bill via `idx_inv_lines_dup_key`.

**Design Note on `mapping_presets` NULL Uniqueness:**  
Standard SQLite treats `NULL != NULL` in `UNIQUE (workspace_id, preset_slug)`. Two partial unique indexes (`WHERE is_system = 1` and `WHERE is_system = 0`) close that loophole completely.

---

## 6. Triggers (23) & State-Machine Contracts

```sql
-- Guarded updated_at maintenance (18 triggers; WHEN prevents recursive re-fire)
CREATE TRIGGER IF NOT EXISTS trg_workspaces_updated_at
AFTER UPDATE ON workspaces FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE workspaces SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_users_updated_at
AFTER UPDATE ON users FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE users SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_workspace_members_updated_at
AFTER UPDATE ON workspace_members FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE workspace_members SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE workspace_id = NEW.workspace_id AND user_id = NEW.user_id; END;

CREATE TRIGGER IF NOT EXISTS trg_licenses_updated_at
AFTER UPDATE ON licenses FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE licenses SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_entitlement_usage_updated_at
AFTER UPDATE ON entitlement_usage FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE entitlement_usage SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE workspace_id = NEW.workspace_id AND period_ym = NEW.period_ym; END;

CREATE TRIGGER IF NOT EXISTS trg_entities_updated_at
AFTER UPDATE ON entities FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE entities SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_vendors_updated_at
AFTER UPDATE ON vendors FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE vendors SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_mapping_presets_updated_at
AFTER UPDATE ON mapping_presets FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE mapping_presets SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_rate_cards_updated_at
AFTER UPDATE ON rate_cards FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE rate_cards SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_accessorial_rules_updated_at
AFTER UPDATE ON accessorial_rules FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE accessorial_rules SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_sku_master_updated_at
AFTER UPDATE ON sku_master FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE sku_master SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_address_book_updated_at
AFTER UPDATE ON address_book FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE address_book SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_wms_orders_updated_at
AFTER UPDATE ON wms_orders FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE wms_orders SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_ltl_bols_updated_at
AFTER UPDATE ON ltl_bols FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE ltl_bols SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_invoices_updated_at
AFTER UPDATE ON invoices FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE invoices SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_audit_findings_updated_at
AFTER UPDATE ON audit_findings FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE audit_findings SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_dispute_packets_updated_at
AFTER UPDATE ON dispute_packets FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE dispute_packets SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS trg_dispute_packet_items_updated_at
AFTER UPDATE ON dispute_packet_items FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN UPDATE dispute_packet_items SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

-- Immutability & lifecycle safety guards (5 triggers)
CREATE TRIGGER IF NOT EXISTS trg_workspaces_block_active_delete
BEFORE DELETE ON workspaces
WHEN OLD.status = 'active' AND OLD.is_demo = 0
BEGIN
  SELECT RAISE(ABORT, 'active non-demo workspace must be archived before deletion');
END;

CREATE TRIGGER IF NOT EXISTS trg_finding_actions_no_update
BEFORE UPDATE ON finding_actions
BEGIN
  SELECT RAISE(ABORT, 'finding_actions is append-only and cannot be modified');
END;

CREATE TRIGGER IF NOT EXISTS trg_finding_actions_no_delete
BEFORE DELETE ON finding_actions
WHEN EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'finding_actions is append-only and cannot be deleted directly');
END;

CREATE TRIGGER IF NOT EXISTS trg_billing_events_no_delete
BEFORE DELETE ON billing_events
BEGIN
  SELECT RAISE(ABORT, 'billing_events is immutable and cannot be deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_dispute_packets_freeze_guard
BEFORE UPDATE ON dispute_packets
WHEN OLD.status != 'DRAFT'
 AND (NEW.snapshot_sha256 != OLD.snapshot_sha256
      OR NEW.total_claimed_cents != OLD.total_claimed_cents
      OR NEW.finding_count != OLD.finding_count
      OR NEW.vendor_id != OLD.vendor_id)
BEGIN
  SELECT RAISE(ABORT, 'frozen dispute_packet snapshot fields cannot be altered after leaving DRAFT');
END;
```

### 6.1 Allowed Application-Layer State Transitions
- **`audit_findings.disposition`:**
  - `OPEN` → `IN_REVIEW | DISPUTED | WAIVED | EXPIRED_FORFEITED`
  - `IN_REVIEW` → `OPEN | DISPUTED | WAIVED | EXPIRED_FORFEITED`
  - `DISPUTED` → `CREDITED | PARTIAL_CREDIT | REJECTED | WAIVED`
  - `PARTIAL_CREDIT` → `CREDITED | REJECTED | WAIVED`
  - `CREDITED`, `REJECTED`, `WAIVED`, `EXPIRED_FORFEITED` are terminal unless an `admin`/`owner` records an explicit `override` row in `finding_actions`.
  - **Re-audit Idempotency:** On re-run, upsert by `(workspace_id, finding_fingerprint)`. Refresh `last_detected_at`, `days_remaining`, `urgency_bucket`, and `evidence_json`, **never** overwriting an existing `IN_REVIEW | DISPUTED | CREDITED | PARTIAL_CREDIT | REJECTED | WAIVED` disposition.
- **`dispute_packets.status`:**
  - `DRAFT` → `READY | WITHDRAWN` (compute `snapshot_sha256` when moving `DRAFT → READY`)
  - `READY` → `SUBMITTED | WITHDRAWN`
  - `SUBMITTED` → `UNDER_REVIEW | CREDITED | PARTIALLY_CREDITED | REJECTED | WITHDRAWN`
  - `UNDER_REVIEW` → `CREDITED | PARTIALLY_CREDITED | REJECTED | CLOSED`
  - Once leaving `DRAFT`, **never** revert to `DRAFT`; snapshot fields remain frozen by `trg_dispute_packets_freeze_guard`.

---

## 7. Analytical Views (3 Views)

```sql
-- 1. Expiring claim-window countdown queue & CLI exit-code-1 feed
CREATE VIEW IF NOT EXISTS v_claim_cliff_queue AS
SELECT
  f.workspace_id,
  f.id AS finding_id,
  f.rule_code,
  f.rule_module,
  f.severity,
  f.title,
  f.vendor_id,
  v.vendor_code,
  v.name AS vendor_name,
  f.invoice_id,
  i.invoice_number,
  i.invoice_date,
  f.claim_category,
  f.claim_window_days,
  f.claim_deadline_date,
  f.days_remaining,
  f.urgency_bucket,
  f.disposition,
  f.expected_amount_cents,
  f.billed_amount_cents,
  f.variance_amount_cents,
  f.recovered_amount_cents,
  (f.variance_amount_cents - f.recovered_amount_cents) AS outstanding_cents,
  f.is_demo
FROM audit_findings f
JOIN vendors v ON v.workspace_id = f.workspace_id AND v.id = f.vendor_id
JOIN invoices i ON i.workspace_id = f.workspace_id AND i.id = f.invoice_id
WHERE f.is_active = 1
  AND f.disposition IN ('OPEN', 'IN_REVIEW', 'DISPUTED', 'PARTIAL_CREDIT')
ORDER BY f.claim_deadline_date ASC, f.variance_amount_cents DESC;

-- 2. Monthly vendor error rate & recovery trendline (bps of billed spend)
CREATE VIEW IF NOT EXISTS v_vendor_error_rates_monthly AS
SELECT
  i.workspace_id,
  i.vendor_id,
  v.vendor_code,
  v.name AS vendor_name,
  v.vendor_type,
  strftime('%Y-%m', i.invoice_date) AS period_ym,
  COUNT(DISTINCT i.id) AS invoice_count,
  SUM(i.line_count) AS billed_line_count,
  SUM(i.total_billed_cents) AS total_billed_cents,
  COALESCE(fn.findings_count, 0) AS findings_count,
  COALESCE(fn.variance_cents, 0) AS variance_cents,
  COALESCE(fn.recovered_cents, 0) AS recovered_cents,
  CASE
    WHEN SUM(i.total_billed_cents) > 0
      THEN CAST(ROUND((COALESCE(fn.variance_cents, 0) * 10000.0) / SUM(i.total_billed_cents)) AS INTEGER)
    ELSE 0
  END AS error_rate_bps
FROM invoices i
JOIN vendors v ON v.workspace_id = i.workspace_id AND v.id = i.vendor_id
LEFT JOIN (
  SELECT
    af.workspace_id,
    af.vendor_id,
    strftime('%Y-%m', inv.invoice_date) AS period_ym,
    COUNT(*) AS findings_count,
    SUM(af.variance_amount_cents) AS variance_cents,
    SUM(af.recovered_amount_cents) AS recovered_cents
  FROM audit_findings af
  JOIN invoices inv ON inv.workspace_id = af.workspace_id AND inv.id = af.invoice_id
  WHERE af.is_active = 1
  GROUP BY af.workspace_id, af.vendor_id, period_ym
) fn
  ON fn.workspace_id = i.workspace_id
 AND fn.vendor_id = i.vendor_id
 AND fn.period_ym = strftime('%Y-%m', i.invoice_date)
WHERE i.invoice_status != 'void'
GROUP BY i.workspace_id, i.vendor_id, v.vendor_code, v.name, v.vendor_type, period_ym;

-- 3. Rule 9 (REC-TRACK) workspace recovery ROI & incumbent contingency benchmark
CREATE VIEW IF NOT EXISTS v_workspace_roi_summary AS
SELECT
  w.id AS workspace_id,
  w.name AS workspace_name,
  w.currency_code,
  w.is_demo,
  COALESCE(fc.total_findings_count, 0) AS total_findings_count,
  COALESCE(fc.total_identified_cents, 0) AS total_identified_cents,
  COALESCE(fc.open_pipeline_cents, 0) AS open_pipeline_cents,
  COALESCE(fc.disputed_pending_cents, 0) AS disputed_pending_cents,
  COALESCE(rl.credited_recovered_cents, 0) AS credited_recovered_cents,
  COALESCE(rl.forfeited_cents, 0) AS forfeited_cents,
  COALESCE(rl.subscription_cost_cents, 0) AS subscription_cost_cents,
  (COALESCE(rl.credited_recovered_cents, 0) - COALESCE(rl.subscription_cost_cents, 0)) AS realized_net_roi_cents,
  (COALESCE(fc.total_identified_cents, 0) - COALESCE(rl.subscription_cost_cents, 0)) AS identified_net_roi_cents,
  CAST(ROUND(COALESCE(rl.credited_recovered_cents, 0) * 0.35) AS INTEGER) AS realized_contingency_35pct_saved_cents,
  CAST(ROUND(COALESCE(rl.credited_recovered_cents, 0) * 0.50) AS INTEGER) AS realized_contingency_50pct_saved_cents,
  CAST(ROUND(COALESCE(fc.total_identified_cents, 0) * 0.35) AS INTEGER) AS identified_contingency_35pct_avoided_cents,
  CAST(ROUND(COALESCE(fc.total_identified_cents, 0) * 0.50) AS INTEGER) AS identified_contingency_50pct_avoided_cents
FROM workspaces w
LEFT JOIN (
  SELECT
    workspace_id,
    COUNT(*) AS total_findings_count,
    SUM(variance_amount_cents) AS total_identified_cents,
    SUM(CASE WHEN disposition IN ('OPEN', 'IN_REVIEW') THEN variance_amount_cents - recovered_amount_cents ELSE 0 END) AS open_pipeline_cents,
    SUM(CASE WHEN disposition IN ('DISPUTED', 'PARTIAL_CREDIT') THEN variance_amount_cents - recovered_amount_cents ELSE 0 END) AS disputed_pending_cents
  FROM audit_findings
  WHERE is_active = 1
  GROUP BY workspace_id
) fc ON fc.workspace_id = w.id
LEFT JOIN (
  SELECT
    workspace_id,
    SUM(CASE WHEN entry_type IN ('CREDIT_MEMO', 'INVOICE_OFFSET', 'CHECK_REFUND', 'ACH_REFUND') THEN amount_cents ELSE 0 END) AS credited_recovered_cents,
    SUM(CASE WHEN entry_type = 'FORFEITED_EXPIRED' THEN amount_cents ELSE 0 END) AS forfeited_cents,
    SUM(CASE WHEN entry_type = 'SUBSCRIPTION_COST' THEN amount_cents ELSE 0 END) AS subscription_cost_cents
  FROM recovery_ledger
  GROUP BY workspace_id
) rl ON rl.workspace_id = w.id;
```

---

## 8. Deterministic Hashing, Auth, License & Webhook Contracts

### 8.1 Canonical SHA-256 Preimages (Separator: `\x1f` Unit Separator, UTF-8, Lowercase Hex)
| Column | Exact Preimage | Purpose |
| :--- | :--- | :--- |
| `address_book.address_hash` & `*.dest_address_hash` | `norm(street_line1) \x1f norm(city) \x1f norm(state_region) \x1f postal_zip5_or_clean \x1f upper(country_code)` (trimmed, collapsed whitespace, uppercased, USPS abbreviations normalized e.g. `STREET→ST`, `AVENUE→AVE`, `SUITE→STE`) | Joins invoice & BOL destinations against commercial/dock master |
| `invoice_lines.line_sha256` | `invoice_number \x1f line_number \x1f charge_code \x1f ref \x1f billed_amount_cents \x1f occurrence_idx` | Prevents intra-invoice double import on retry |
| `invoice_lines.composite_dup_key` | `vendor_id \x1f (tracking_number \|\| pro_number \|\| order_id_ext) \x1f charge_category \x1f charge_code \x1f (sku_raw \|\| '') \x1f billed_qty \x1f billed_amount_cents` | Catches **cross-invoice** double-bills (`DUP-001`) and **3PL duplicate order fees** (`DUP-002`) |
| `audit_findings.finding_fingerprint` | `rule_code \x1f vendor_id \x1f (invoice_line_id \|\| invoice_id) \x1f (duplicate_of_line_id \|\| '') \x1f (wms_order_id \|\| ltl_bol_id \|\| sku_id \|\| '')` | Stable finding identity across repeated audit runs without overwriting `DISPUTED`/`CREDITED` state |
| `dispute_packets.snapshot_sha256` | Canonical sorted JSON array of `[finding_id, rule_code, invoice_number, claim_deadline_date, claimed_amount_cents]` hashed via SHA-256 | Proves dispute packet evidence wasn't altered after export |

### 8.2 Rule Code Registry (All 9 Modules from A10)
| Module | `rule_code` Values | Primary Join Tables | Default Claim Category / Window |
| :---: | :--- | :--- | :--- |
| 1 | `DUP-001`, `DUP-002` | `invoice_lines` self-join via `composite_dup_key` | `parcel_billing` (`180d`), `ltl_billing` (`180d`), or `3pl_prepay` (`10d`) |
| 2 | `PAR-RATE`, `PAR-FUEL`, `PAR-MIN` | `invoice_lines` → `rate_cards`, `rate_card_tiers`, `fuel_surcharge_tables` | `parcel_billing` (`180d`) |
| 3 | `PAR-DIM` | `invoice_lines` → `sku_master`, `wms_orders`, `rate_cards.dim_divisor` | `parcel_billing` (`180d`) |
| 4 | `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH` | `invoice_lines` → `address_book`, `ltl_bols`, `accessorial_rules` | `parcel_billing` (`180d`) / `ltl_billing` (`180d`) |
| 5 | `3PL-PICK`, `3PL-KIT`, `3PL-CANCEL` | `invoice_lines` → `wms_orders`, `wms_order_lines`, `sku_kit_components` | `3pl_prepay` (`7–14d`, default `10d`) |
| 6 | `3PL-STOR`, `3PL-VAS` | `invoice_lines` → `storage_snapshots`, `wms_work_orders` | `3pl_prepay` (`7–14d`, default `10d`) |
| 7 | `LTL-REWT`, `LTL-CLSS`, `LTL-DENS` | `invoice_lines` → `ltl_bols`, `edi_210_segments`, `rate_card_tiers` | `ltl_billing` (`180d`) |
| 8 | `MBG-LATE` *(honors `vendors.mbg_waived`)*, `WIN-ALERT` | `audit_findings`, `invoices`, `vendors` → `v_claim_cliff_queue` | `mbg_late` (`15d`) / `loss_damage` (`60d`) / cliff alert exit `1` |
| 9 | *(ledger module `REC-TRACK`)* | `dispute_packets`, `finding_actions`, `recovery_ledger` → `v_workspace_roi_summary` | Tracks `OPEN → DISPUTED → CREDITED` vs. flat fee & 35%–50% contingency avoided |

### 8.3 Auth, Offline License & Webhook Storage
- **`users.password_hash`:** `scrypt$16384$8$1$<16-byte-hex-salt>$<64-byte-hex-key>` verified via `crypto.timingSafeEqual`.
- **`sessions.token_hash` / `csrf_token_hash` / `api_keys.key_hash`:** SHA-256 hex of 32-byte `crypto.randomBytes(32)` tokens; plaintext returned **once** at creation and **never** stored in SQLite.
- **`licenses`:** Offline verification uses `crypto.createHmac('sha256', LICENSE_SECRET)` (or `ed25519` public key verification when `signature_alg = 'ed25519'`) over canonical `license_payload_json`, checked with `timingSafeEqual`. Maps directly to A10 pricing tiers:
  - `free_preview` (`$0` — 1 workspace, 2 vendors, 1-month preview; dispute export locked)
  - `audit_pack` (`$349` one-time — 1 workspace, unlimited vendors, `audit_window_days = 365`, `edi210 = true`, exports unlocked)
  - `starter` (`$20/mo` or `$200/yr` — 1 workspace, 3 vendors, all 14 checks, unlimited history, exports unlocked)
  - `growth` (`$49/mo` or `$490/yr` — 3 workspaces, unlimited vendors, `edi210 = true`, automated alerts)
  - `agency` (`$99/mo` or `$990/yr` — unlimited isolated workspaces, unlimited vendors, `edi210 = true`, `white_label = true`)
- **`billing_events` Webhook Security:**
  - **Stripe** (`Stripe-Signature: t=...,v1=...`, HMAC-SHA256 over `${timestamp}.${rawBody}`) — disabled cleanly (HTTP `503`) until `STRIPE_WEBHOOK_SECRET` is set.
  - **LemonSqueezy** (`X-Signature`, HMAC-SHA256 hex over `rawBody`) — disabled cleanly until `LEMONSQUEEZY_WEBHOOK_SECRET` is set. *(Note per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md): Lemon Squeezy was acquired by Stripe and wound down independent greenfield store sign-ups; `'paddle'` is pre-allowed in the `provider` `CHECK` constraint for EU/global MoR expansion.)*
  - Never store plaintext webhook secrets or API keys in SQLite.

---

## 9. Realistic Demo Seed Plan (`[SYNTHETIC DEMO / SAMPLE]`)

> **Clear Labeling Mandate:** Every seeded domain row carries **`is_demo = 1`**, `DEMO-` reference prefixes, `input_mode = 'demo_seed'` / `run_mode = 'demo_seed'`, and workspace title **`HarborPeak Outdoor Co. [DEMO]`**. The Web UI and exports MUST render a prominent **`SAMPLE / DEMO DATA`** banner whenever `workspace.is_demo = 1`.

**Anchor Date:** `2026-12-28` (when seeding on a live date `T`, shift all seed dates by `(T - 2026-12-28)` days so `CRITICAL (3d)` and `URGENT (5d)` countdown cliffs stay active).

### 9.1 Exact Record Counts by Table
| Domain | Table | Exact Rows | Notes / `is_demo` |
| :---: | :--- | :---: | :--- |
| A | `schema_migrations` | `1` | Version `1` (`0001_initial`) — system metadata |
| A | `workspaces` | `1` | `demo-harborpeak-outdoor` (`HarborPeak Outdoor Co. [DEMO]`, `USD`, `is_demo=1`) |
| A | `users` | `1` | `demo@freightparity.local` (`Jordan Reyes (Demo Controller)`, `global_role='demo'`, `is_demo=1`, disabled/random scrypt hash) |
| A | `workspace_members` | `1` | `demo` user as `owner` of demo workspace |
| A | `sessions` | `0` | Created at runtime when clicking "Explore Demo" |
| A | `api_keys` | `0` | Never pre-seed live keys |
| A | `licenses` | `1` | `tier='growth'`, `source='demo'`, `status='trial'`, `edi210_enabled=1` |
| A | `billing_events` | `0` | Never fabricate payment webhook events |
| A | `entitlement_usage` | `1` | `2026-12`: 4 vendors, 2 entities, 72 lines, 1 run, 2 exports |
| A | `app_audit_log` | `1` | `demo_seed.initialized` |
| B | `entities` | `2` | `DEMO-HQ` (Boulder, CO) + `DEMO-DC-MW` (Columbus, OH) |
| B | `vendors` | `4` | `DEMO-UPS`, `DEMO-FDX` (`mbg_waived=1`), `DEMO-3PL`, `DEMO-LTL` |
| B | `mapping_presets` | `10` | **System** presets (`is_system=1`, `workspace_id=NULL`, `is_demo=0`): UPS Billing Center CSV, FedEx Billing Online CSV, Shopify Orders CSV, ShipStation Shipments CSV, Generic 3PL Invoice CSV, Generic 3PL WMS Orders CSV, Generic 3PL Storage CSV, Generic LTL BOL CSV, Generic LTL Invoice CSV, X12 EDI-210 Standard |
| B | `rate_cards` | `4` | 1 active Dec 2026 contract per vendor |
| B | `rate_card_tiers` | `24` | Parcel zones 2–8 + min floor, 3PL pick/pack/kit/pallet/receiving, LTL classes 85/92.5/125/150 |
| B | `fuel_surcharge_tables` | `4` | UPS Ground `1425 bps` (14.25%), UPS Air `1600 bps`, FedEx Ground `1475 bps`, LTL `2950 bps` |
| B | `accessorial_rules` | `8` | `RES` (UPS/FedEx/LTL), `LG` (`requires_bol_auth`), `ADC` (`excluded`), `IND` (`requires_bol_auth`), `VAS-LAB`/`VAS-POLY` (`requires_wms_wo`) |
| B | `sku_master` | `8` | `DEMO-SKU-TENT2P`, `DEMO-SKU-SLEEP20`, `DEMO-SKU-STOVE1`, `DEMO-SKU-PAD-R4`, `DEMO-SKU-PACK20`, `DEMO-SKU-COOLER45`, `DEMO-SKU-LANTERN`, `DEMO-SKU-KIT-CAMP` (`is_kit=1`, `parent_only`) |
| B | `sku_kit_components` | `3` | `DEMO-SKU-KIT-CAMP` → `TENT2P×1`, `SLEEP20×1`, `STOVE1×1` (`pick_exempt=1`) |
| B | `address_book` | `10` | 6 `COMMERCIAL_DOCK` (incl. `REI-DENVER-DC`, `BACKCOUNTRY-SLC`, `ALPINE-MKT-CHI`), 3 `RESIDENTIAL`, 1 `LIMITED_ACCESS` |
| C | `import_batches` | `9` | Master CSV, WMS Orders, WMS WOs, Storage Snapshots, LTL BOLs, UPS CSV, FedEx CSV, 3PL CSV, LTL EDI-210 |
| C | `wms_orders` | `45` | 28 single-SKU (`DEMO-ORD-4001..4028`), 15 kit (`4051..4065`), 1 multi-SKU (`4070`), 1 cancelled (`4099`) |
| C | `wms_order_lines` | `91` | 28 single + 60 kit (15×[1 parent+3 children]) + 2 multi-SKU + 1 cancelled |
| C | `wms_work_orders` | `2` | Approved receiving & barcode labeling WOs (deliberately **none** for polybagging/inserts!) |
| C | `storage_snapshots` | `12` | 3 weekly dates × 4 locations (`DEMO-SKU-COOLER45` exited `2026-12-08`, `pallet_count=0` thereafter) |
| C | `ltl_bols` | `4` | Incl. `DEMO-BOL-77101`/`DEMO-PRO-88412` (1,420 lb + scale ticket) & `DEMO-BOL-77109`/`DEMO-PRO-88455` (4 pallets, `11.4 pcf`, Class `92.5`, no liftgate/resi auth) |
| D | `invoices` | `6` | Total billed spend = **`$41,860.00`** (`4186000`¢) — see table 9.2 |
| D | `invoice_lines` | `72` | 20 + 18 + 12 + 12 + 5 + 5 lines across 6 invoices |
| D | `edi_210_segments` | `32` | Parsed X12 segments (`ISA/GS/ST/B3/N1/LX/L0/L1/L7/L3/SE/GE/IEA`) backing `DEMO-LTL-20261219` |
| E | `audit_runs` | `1` | `as_of_date='2026-12-28'`, `findings_count=20`, `total_recoverable_cents=284000`, `critical_expiring_cents=101993`, `urgent_expiring_cents=5000`, `cli_exit_code=1` |
| E | `audit_findings` | `20` | Planted variances summing **EXACTLY to `$2,840.00`** (`284000`¢) — see table 9.3 |
| E | `audit_run_rule_stats` | `19` | 1 row per `rule_code` (`WIN-ALERT` logs `lines_evaluated=20, critical_count=6, recoverable_cents=0`) |
| F | `dispute_packets` | `2` | `DEMO-PKT-001` (`$9.26` FedEx `SUBMITTED`) + `DEMO-PKT-002` (`$459.50` LTL `SUBMITTED`) |
| F | `dispute_packet_items` | `3` | 1 item (`PAR-RATE`) + 2 items (`ACC-LIFT`, `LTL-REWT`) |
| F | `finding_actions` | `29` | 20 initial `OPEN` + 1 `IN_REVIEW` + 3 `packet_added` + 3 `submitted` + 2 `credit_posted` |
| F | `recovery_ledger` | `3` | 2 `CREDIT_MEMO` (`$19.12` + `$22.50` = `$41.62`) + 1 `SUBSCRIPTION_COST` (`$199.00` Tier 1 Starter benchmark) |

### 9.2 Demo Invoices (`$41,860.00` Illustrative 30-Day Spend)
| `invoice_number` | Vendor | Format | `invoice_date` | Lines | `total_billed_cents` | Dollars |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: |
| `DEMO-UPS-20261204` | `DEMO-UPS` | `csv` | `2026-12-04` | `20` | `842000` | `$8,420.00` |
| `DEMO-UPS-20261218` | `DEMO-UPS` | `csv` | `2026-12-18` | `18` | `796000` | `$7,960.00` |
| `DEMO-FDX-20261215` | `DEMO-FDX` | `csv` | `2026-12-15` | `12` | `518000` | `$5,180.00` |
| `DEMO-3PL-20261221` | `DEMO-3PL` | `csv` | `2026-12-21` | `12` | `1284000` | `$12,840.00` |
| `DEMO-LTL-20261219` | `DEMO-LTL` | `edi_210` | `2026-12-19` | `5` | `462000` | `$4,620.00` |
| `DEMO-LTL-20261226` | `DEMO-LTL` | `csv` | `2026-12-26` | `5` | `284000` | `$2,840.00` |
| **Total** | | | | **`72`** | **`4186000`** | **`$41,860.00`** |

*(Identified variance `$2,840.00 / $41,860.00 = 6.78%` [`678 bps`], illustrative synthetic sample aligned inside A03's observed 5%–11% benchmark range.)*

### 9.3 Exact 20 Planted Demo Findings (Sum = `$2,840.00` / `284000`¢)
| # | Rule (`Mod`) | Vendor | Invoice | Concrete Synthetic Scenario | Expected | Billed | Variance (¢) | Deadline (`Days Left`) | Bucket | Disposition |
| :-: | :--- | :--- | :--- | :--- | ---: | ---: | ---: | :---: | :---: | :--- |
| 1 | `DUP-001` (1) | `DEMO-UPS` | `DEMO-UPS-20261218` | Tracking `1Z999AA10123456784` double-billed vs `DEMO-UPS-20261204` | `$0.00` | `$42.80` | `4280` | `2027-06-16` (`170d`) | `OPEN` | `OPEN` |
| 2 | `DUP-002` (1) | `DEMO-3PL` | `DEMO-3PL-20261221` | Order `DEMO-ORD-4012` pick fee billed twice | `$0.00` | `$18.50` | `1850` | `2026-12-31` (`3d`) | **`CRITICAL`** | `OPEN` |
| 3 | `PAR-RATE` (2) | `DEMO-UPS` | `DEMO-UPS-20261204` | Zone 6 Ground 8 lb missed 28% contract discount | `$15.41` | `$21.40` | `599` | `2027-06-02` (`156d`) | `OPEN` | `OPEN` |
| 4 | `PAR-RATE` (2) | `DEMO-FDX` | `DEMO-FDX-20261215` | Zone 8 Ground 14 lb billed list vs 24% tier (`DEMO-PKT-001`) | `$29.34` | `$38.60` | `926` | `2027-06-13` (`167d`) | `OPEN` | `DISPUTED` |
| 5 | `PAR-FUEL` (2) | `DEMO-UPS` | `DEMO-UPS-20261204` | Fuel surcharge `18.50%` vs contracted `14.25%` (`1425 bps`) | `$64.13` | `$83.25` | `1912` | `2027-06-02` (`156d`) | `RESOLVED` | `CREDITED` |
| 6 | `PAR-MIN` (2) | `DEMO-FDX` | `DEMO-FDX-20261215` | Minimum charge floor billed `$14.50` vs contracted `$10.85` | `$10.85` | `$14.50` | `365` | `2027-06-13` (`167d`) | `OPEN` | `OPEN` |
| 7 | `PAR-DIM` (3) | `DEMO-UPS` | `DEMO-UPS-20261218` | Laser-scan inflated `DEMO-SKU-PACK20` (`26×18×12"` = 41 lb vs `20×14×10"` = 21 lb) | `$26.40` | `$48.90` | `2250` | `2027-06-16` (`170d`) | `OPEN` | `OPEN` |
| 8 | `PAR-DIM` (3) | `DEMO-FDX` | `DEMO-FDX-20261215` | Wrong divisor `139` (23 lb) vs contracted `166` (20 lb) on `DEMO-SKU-TENT2P` | `$28.10` | `$34.70` | `660` | `2027-06-13` (`167d`) | `OPEN` | `OPEN` |
| 9 | `ACC-RESI` (4) | `DEMO-UPS` | `DEMO-UPS-20261218` | Residential fee on verified `COMMERCIAL_DOCK` (`REI-DENVER-DC`) | `$0.00` | `$6.15` | `615` | `2027-06-16` (`170d`) | `OPEN` | `OPEN` |
| 10 | `ACC-RESI` (4) | `DEMO-LTL` | `DEMO-LTL-20261226` | Residential surcharge on commercial distributor dock (`ALPINE-MKT-CHI`) | `$0.00` | `$115.00` | `11500` | `2027-06-24` (`178d`) | `OPEN` | `OPEN` |
| 11 | `ACC-LIFT` (4) | `DEMO-LTL` | `DEMO-LTL-20261219` | Liftgate billed with `auth_liftgate=0` (`DEMO-PKT-002`) | `$0.00` | `$135.00` | `13500` | `2027-06-17` (`171d`) | `OPEN` | `DISPUTED` |
| 12 | `ACC-AUTH` (4) | `DEMO-FDX` | `DEMO-FDX-20261215` | Excluded `ADC` address-correction fee | `$0.00` | `$22.50` | `2250` | `2027-06-13` (`167d`) | `RESOLVED` | `CREDITED` |
| 13 | `3PL-PICK` (5) | `DEMO-3PL` | `DEMO-3PL-20261221` | 28 single-SKU orders billed as multi-pick tier (`$5.00` vs `$3.00`) | `$84.00` | `$140.00` | `5600` | `2026-12-31` (`3d`) | **`CRITICAL`** | `OPEN` |
| 14 | `3PL-KIT` (5) | `DEMO-3PL` | `DEMO-3PL-20261221` | 15 `DEMO-SKU-KIT-CAMP` orders double-counted parent + 3 components | `$112.50` | `$312.50` | `20000` | `2026-12-31` (`3d`) | **`CRITICAL`** | `OPEN` |
| 15 | `3PL-CANCEL` (5) | `DEMO-3PL` | `DEMO-3PL-20261221` | Cancelled order `DEMO-ORD-4099` billed pick + pack + box | `$0.00` | `$16.43` | `1643` | `2026-12-31` (`3d`) | **`CRITICAL`** | `OPEN` |
| 16 | `3PL-STOR` (6) | `DEMO-3PL` | `DEMO-3PL-20261221` | 24 `COOLER45` pallets billed post-exit (`2026-12-08`) at `$18.50/pallet` | `$573.50` | `$1,017.50` | `44400` | `2026-12-31` (`3d`) | **`CRITICAL`** | `IN_REVIEW` |
| 17 | `3PL-VAS` (6) | `DEMO-3PL` | `DEMO-3PL-20261221` | Ghost VAS `"Special Polybagging & Insert Labor"` (no `wms_work_orders` row) | `$0.00` | `$285.00` | `28500` | `2026-12-31` (`3d`) | **`CRITICAL`** | `OPEN` |
| 18 | `LTL-REWT` (7) | `DEMO-LTL` | `DEMO-LTL-20261219` | `DEMO-PRO-88412`: billed 1,890 lb vs signed BOL 1,420 lb + scale ticket (`DEMO-PKT-002`) | `$618.00` | `$942.50` | `32450` | `2027-06-17` (`171d`) | `OPEN` | `DISPUTED` |
| 19 | `LTL-CLSS` (7) | `DEMO-LTL` | `DEMO-LTL-20261219` | `DEMO-PRO-88455`: `11.4 pcf` Class `92.5` re-classed to Class `150` (EDI-210) | `$731.00` | `$1,788.00` | `105700` | `2027-06-17` (`171d`) | `OPEN` | `OPEN` |
| 20 | `MBG-LATE` (8) | `DEMO-UPS` | `DEMO-UPS-20261218` | Next Day Air missed commit by 1 day (`mbg_waived = 0`, 15d window) | `$0.00` | `$50.00` | `5000` | `2027-01-02` (`5d`) | **`URGENT`** | `OPEN` |
| **Sum** | **20 findings** | | | **All 9 modules exercised** | | | **`284000` (`$2,840.00`)** | | | |

**Exact Rollup Cross-Check:**
- **`OPEN`:** `188562`¢ (`$1,885.62` — 14 findings)
- **`IN_REVIEW`:** `44400`¢ (`$444.00` — 1 finding)
- **`DISPUTED`:** `46876`¢ (`$468.76` — 3 findings across 2 packets)
- **`CREDITED`:** `4162`¢ (`$41.62` — 2 findings recorded in `recovery_ledger`)
- **Total:** `188562 + 44400 + 46876 + 4162 = 284000`¢ (**`$2,840.00`**)
- **`CRITICAL` (`<= 3d`):** `1850 + 5600 + 20000 + 1643 + 44400 + 28500 = 101993`¢ (**`$1,019.93`**) → sets `audit_runs.cli_exit_code = 1`
- **`URGENT` (`4..7d`):** `5000`¢ (**`$50.00`**)
- **Honest Demo ROI Presentation:** Realized verified credits so far = `$41.62`; identified recoverable pipeline = `$2,840.00` vs. Tier 1 flat `$199.00/mo` (`$2,641.00` identified net ROI; `$994.00–$1,420.00` in 35%–50% incumbent contingency fees avoided `[Illustrative Estimate]`).

---

## 10. Migrations, Backup & `node:test` Verification Checklist

1. **Migration Runner:** Apply versioned SQL files inside `BEGIN IMMEDIATE ... COMMIT` transactions, record SHA-256 checksum in `schema_migrations`, and abort startup on checksum drift for an already-applied version.
2. **Online Safe Backups:** Never copy an active WAL database via raw `fs.copyFileSync` alone. Use SQLite's `VACUUM INTO ?` (safe single-file snapshot with zero corruption!) or checkpoint `PRAGMA wal_checkpoint(TRUNCATE);` before copying.
3. **Mandatory `node:test` Database Tests:**
   - Fresh DB creates all **36 tables, 42 explicit indexes, 23 triggers, 3 views**; second run is 100% idempotent.
   - `PRAGMA foreign_key_check` returns `[]` after full demo seed.
   - Cross-workspace composite FK test: inserting `invoices` in `ws-b` referencing `vendors.id` from `ws-a` throws `FOREIGN KEY constraint failed`.
   - Partial unique index test: duplicate `is_system=1` `mapping_presets.preset_slug` throws `UNIQUE constraint failed`; two different workspaces MAY share the same custom `preset_slug`.
   - Intra-invoice vs cross-invoice duplicate test: re-inserting same `line_sha256` on same `invoice_id` fails `UNIQUE`; inserting same `composite_dup_key` on a **second** `invoice_id` succeeds so `DUP-001` fires.
   - Trigger guards: direct `UPDATE`/`DELETE` on `finding_actions`, parent `DELETE` on `invoices` that owns `finding_actions`, `DELETE` on `billing_events`, mutating `snapshot_sha256`/`total_claimed_cents` on a `SUBMITTED` `dispute_packets` row, and `DELETE` on an active non-demo workspace all abort.
   - Demo reset: `DELETE FROM workspaces WHERE id = 'demo-...'` cascades cleanly to `0` rows across all workspace tables.
   - Exact demo math: `SUM(variance_amount_cents) === 284000`, `critical_expiring_cents === 101993`, `total_billed_cents === 4186000`, `cli_exit_code === 1`.
