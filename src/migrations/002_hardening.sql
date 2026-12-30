-- FreightParity — Migration 002: Security, Billing & Multi-Currency Hardening
-- NOTE: runMigrations() disables PRAGMA foreign_keys outside the transaction
-- so table rebuilds preserve child foreign key references (e.g. audit_findings.invoice_line_id)
-- and runs PRAGMA foreign_key_check before committing.

-- 1. Idempotent webhook deduplication ledger (supports Stripe, LemonSqueezy, Dodo)
CREATE TABLE IF NOT EXISTS processed_webhooks (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'lemonsqueezy', 'dodo')),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'ignored', 'failed')),
  payload_sha256 TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE(provider, event_id)
);
CREATE INDEX IF NOT EXISTS idx_processed_webhooks_received ON processed_webhooks(received_at DESC);

-- 2. Single-use hashed password reset tokens
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_tokens(expires_at);

-- 3. Optional workspace legal/tax metadata (separate table avoids rebuilding workspaces)
CREATE TABLE IF NOT EXISTS workspace_profiles (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '',
  billing_email TEXT NOT NULL DEFAULT '',
  billing_country TEXT NOT NULL DEFAULT '',
  billing_address TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 4. Rebuild entitlements to add 'dodo' provider source, grace_until, and provider_billing_note
DROP TABLE IF EXISTS entitlements_new;
CREATE TABLE entitlements_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL DEFAULT 'free_preview' CHECK (tier_id IN ('free_preview', 'audit_pack', 'starter', 'growth', 'agency')),
  source TEXT NOT NULL DEFAULT 'default' CHECK (source IN ('default', 'stripe', 'lemonsqueezy', 'dodo', 'license')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled', 'expired')),
  billing_interval TEXT CHECK (billing_interval IS NULL OR billing_interval IN ('monthly', 'annual', 'one_time')),
  external_customer_id TEXT,
  external_subscription_id TEXT,
  period_start TEXT,
  period_end TEXT,
  grace_until TEXT,
  provider_billing_note TEXT,
  updated_at TEXT NOT NULL
);
INSERT INTO entitlements_new (
  id, user_id, tier_id, source, status, billing_interval,
  external_customer_id, external_subscription_id, period_start, period_end, updated_at
)
SELECT
  id, user_id, tier_id, source, status, billing_interval,
  external_customer_id, external_subscription_id, period_start, period_end, updated_at
FROM entitlements;
DROP TABLE entitlements;
ALTER TABLE entitlements_new RENAME TO entitlements;

-- 5. Rebuild legacy webhook_events so existing v1 databases also allow 'dodo'
DROP TABLE IF EXISTS webhook_events_new;
CREATE TABLE webhook_events_new (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'lemonsqueezy', 'dodo')),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'ignored', 'failed')),
  payload_sha256 TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE(provider, event_id)
);
INSERT INTO webhook_events_new (
  id, provider, event_id, event_type, status, payload_sha256, received_at
)
SELECT
  id, provider, event_id, event_type, status, payload_sha256, received_at
FROM webhook_events;
DROP TABLE webhook_events;
ALTER TABLE webhook_events_new RENAME TO webhook_events;

-- 6. Rebuild invoice_lines so existing v1 databases allow charge_type = 'TAX'
DROP TABLE IF EXISTS invoice_lines_new;
CREATE TABLE invoice_lines_new (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  import_batch_id TEXT REFERENCES import_batches(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL DEFAULT 1,
  line_hash TEXT NOT NULL,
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
  charge_type TEXT NOT NULL DEFAULT 'FREIGHT' CHECK (charge_type IN ('FREIGHT', 'ACCESSORIAL', 'FUEL', 'PICK_PACK', 'KIT', 'STORAGE', 'VAS', 'TAX', 'OTHER')),
  charge_code TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  qty REAL NOT NULL DEFAULT 1,
  billed_weight_lb REAL,
  billed_length_in REAL,
  billed_width_in REAL,
  billed_height_in REAL,
  billed_dim_divisor INTEGER,
  billed_nmfc_class TEXT,
  storage_unit TEXT CHECK (storage_unit IS NULL OR storage_unit IN ('PALLET', 'BIN', 'CUBIC_FT')),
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
INSERT INTO invoice_lines_new (
  id, workspace_id, invoice_id, vendor_id, import_batch_id, line_number,
  line_hash, tracking_or_pro, bol_number, order_id, work_order_ref, sku,
  ship_date, promised_delivery_date, actual_delivery_date, service_code, zone,
  charge_type, charge_code, description, qty, billed_weight_lb,
  billed_length_in, billed_width_in, billed_height_in, billed_dim_divisor,
  billed_nmfc_class, storage_unit, dest_street1, dest_city, dest_state,
  dest_postal_code, dest_country, dest_address_hash, billed_cents,
  base_charge_cents, fuel_charge_cents, raw_json
)
SELECT
  id, workspace_id, invoice_id, vendor_id, import_batch_id, line_number,
  line_hash, tracking_or_pro, bol_number, order_id, work_order_ref, sku,
  ship_date, promised_delivery_date, actual_delivery_date, service_code, zone,
  charge_type, charge_code, description, qty, billed_weight_lb,
  billed_length_in, billed_width_in, billed_height_in, billed_dim_divisor,
  billed_nmfc_class, storage_unit, dest_street1, dest_city, dest_state,
  dest_postal_code, dest_country, dest_address_hash, billed_cents,
  base_charge_cents, fuel_charge_cents, raw_json
FROM invoice_lines;
DROP TABLE invoice_lines;
ALTER TABLE invoice_lines_new RENAME TO invoice_lines;
CREATE INDEX IF NOT EXISTS idx_inv_lines_ws_vendor ON invoice_lines(workspace_id, vendor_id);
CREATE INDEX IF NOT EXISTS idx_inv_lines_tracking ON invoice_lines(workspace_id, tracking_or_pro);
CREATE INDEX IF NOT EXISTS idx_inv_lines_order ON invoice_lines(workspace_id, order_id);
CREATE INDEX IF NOT EXISTS idx_inv_lines_bol ON invoice_lines(workspace_id, bol_number);
CREATE INDEX IF NOT EXISTS idx_inv_lines_addr ON invoice_lines(workspace_id, dest_address_hash);
