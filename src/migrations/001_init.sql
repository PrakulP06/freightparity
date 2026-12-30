-- FreightParity — Migration 001: Initial Schema (v1 + TAX / dodo CHECK support)
-- Pure SQLite DDL. Integer cents only for monetary values.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'demo')),
  is_demo_user INTEGER NOT NULL DEFAULT 0 CHECK (is_demo_user IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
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
  source TEXT NOT NULL DEFAULT 'default' CHECK (source IN ('default', 'stripe', 'lemonsqueezy', 'dodo', 'license')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled', 'expired')),
  billing_interval TEXT CHECK (billing_interval IS NULL OR billing_interval IN ('monthly', 'annual', 'one_time')),
  external_customer_id TEXT,
  external_subscription_id TEXT,
  period_start TEXT,
  period_end TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  license_fingerprint TEXT NOT NULL UNIQUE,
  key_preview TEXT NOT NULL,
  tier_id TEXT NOT NULL CHECK (tier_id IN ('audit_pack', 'starter', 'growth', 'agency')),
  issued_to_email TEXT NOT NULL,
  max_workspaces INTEGER,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  payload_json TEXT NOT NULL,
  activated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_licenses_user ON licenses(user_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'lemonsqueezy', 'dodo')),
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
  monthly_freight_spend_cents INTEGER NOT NULL DEFAULT 0,
  benchmark_contingency_pct REAL NOT NULL DEFAULT 40.0,
  branding_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(owner_user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_user_id);

CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  vendor_type TEXT NOT NULL CHECK (vendor_type IN ('parcel', 'ltl', '3pl')),
  payment_terms_days INTEGER NOT NULL DEFAULT 30,
  dispute_window_days INTEGER NOT NULL DEFAULT 180,
  mbg_window_days INTEGER NOT NULL DEFAULT 15,
  damage_window_days INTEGER NOT NULL DEFAULT 60,
  prepay_window_days INTEGER NOT NULL DEFAULT 14,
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
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  vendor_type TEXT CHECK (vendor_type IS NULL OR vendor_type IN ('parcel', 'ltl', '3pl', 'reference')),
  dataset_type TEXT NOT NULL CHECK (dataset_type IN ('invoices', 'rate_cards', 'skus', 'addresses', 'wms_orders', 'storage_snapshots', 'ltl_bols')),
  format TEXT NOT NULL DEFAULT 'csv' CHECK (format IN ('csv', 'tsv', 'json', 'edi210')),
  skip_rows INTEGER NOT NULL DEFAULT 0,
  column_map_json TEXT NOT NULL,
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
  service_code TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  discount_pct REAL NOT NULL DEFAULT 0.0,
  min_charge_cents INTEGER NOT NULL DEFAULT 0,
  fuel_surcharge_pct REAL NOT NULL DEFAULT 0.0,
  dim_divisor INTEGER,
  accessorial_schedule_json TEXT NOT NULL DEFAULT '{}',
  fee_schedule_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_cards_lookup ON rate_cards(workspace_id, vendor_id, service_code, effective_from);

CREATE TABLE IF NOT EXISTS rate_card_tiers (
  id TEXT PRIMARY KEY,
  rate_card_id TEXT NOT NULL REFERENCES rate_cards(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  zone TEXT NOT NULL,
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
  kit_bom_json TEXT NOT NULL DEFAULT '[]',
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
  address_hash TEXT NOT NULL,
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
  work_order_ref TEXT,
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
  snapshot_date TEXT NOT NULL,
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
  nmfc_class TEXT,
  authorized_accessorials_json TEXT NOT NULL DEFAULT '[]',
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
  invoice_date TEXT NOT NULL,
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
CREATE INDEX IF NOT EXISTS idx_inv_lines_ws_vendor ON invoice_lines(workspace_id, vendor_id);
CREATE INDEX IF NOT EXISTS idx_inv_lines_tracking ON invoice_lines(workspace_id, tracking_or_pro);
CREATE INDEX IF NOT EXISTS idx_inv_lines_order ON invoice_lines(workspace_id, order_id);
CREATE INDEX IF NOT EXISTS idx_inv_lines_bol ON invoice_lines(workspace_id, bol_number);
CREATE INDEX IF NOT EXISTS idx_inv_lines_addr ON invoice_lines(workspace_id, dest_address_hash);

CREATE TABLE IF NOT EXISTS audit_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  as_of_date TEXT NOT NULL,
  tolerance_cents INTEGER NOT NULL,
  rules_executed_json TEXT NOT NULL,
  lines_evaluated INTEGER NOT NULL DEFAULT 0,
  findings_count INTEGER NOT NULL DEFAULT 0,
  total_variance_cents INTEGER NOT NULL DEFAULT 0,
  critical_count INTEGER NOT NULL DEFAULT 0,
  critical_cents INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT NOT NULL DEFAULT '{}',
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
  finding_fingerprint TEXT NOT NULL,
  rule_code TEXT NOT NULL,
  rule_module INTEGER NOT NULL CHECK (rule_module BETWEEN 1 AND 7),
  severity TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  title TEXT NOT NULL,
  reference_id TEXT,
  sku TEXT,
  charge_code TEXT,
  expected_cents INTEGER NOT NULL,
  billed_cents INTEGER NOT NULL,
  variance_cents INTEGER NOT NULL,
  credited_cents INTEGER NOT NULL DEFAULT 0,
  pricing_method TEXT NOT NULL DEFAULT 'exact' CHECK (pricing_method IN ('exact', 'rate_card', 'schedule', 'weight_delta_only', 'duplicate_full', 'accessorial_full')),
  invoice_date TEXT NOT NULL,
  claim_deadline_date TEXT NOT NULL,
  days_remaining INTEGER NOT NULL,
  window_bucket TEXT NOT NULL CHECK (window_bucket IN ('EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DISPUTED', 'CREDITED', 'REJECTED', 'WAIVED')),
  dispute_ref TEXT,
  notes TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL,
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
  packet_number TEXT NOT NULL,
  title TEXT NOT NULL,
  group_by TEXT NOT NULL CHECK (group_by IN ('invoice', 'rule', 'vendor')),
  finding_ids_json TEXT NOT NULL,
  findings_count INTEGER NOT NULL,
  total_claimed_cents INTEGER NOT NULL,
  total_credited_cents INTEGER NOT NULL DEFAULT 0,
  snapshot_sha256 TEXT NOT NULL,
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
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ws ON audit_events(workspace_id, created_at DESC);
