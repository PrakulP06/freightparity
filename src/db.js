/**
 * FreightParity — SQLite Database Initialization, Migrations, Tenant Scoping & Backup/Purge
 *
 * Pure ESM, zero external dependencies. Uses built-in node:sqlite (DatabaseSync).
 * Executes sequential .sql files from src/migrations/ sorted by filename.
 */

import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from './config.js';

/** Tracks per-connection transaction nesting depth for SAVEPOINT safety. */
const txDepthMap = new WeakMap();

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

const SQL_IDENTIFIER_RE = /^[a-z_][a-z0-9_]*$/i;
const ORDER_CLAUSE_RE = /^[a-z_][a-z0-9_]*(\s+(ASC|DESC))?$/i;

/** Allowlisted tables whose rows carry a mandatory `workspace_id` tenant boundary. */
const TENANT_SCOPED_TABLES = Object.freeze(new Set([
  'workspace_profiles',
  'vendors',
  'mapping_presets',
  'import_batches',
  'rate_cards',
  'rate_card_tiers',
  'sku_master',
  'address_book',
  'wms_orders',
  'wms_order_lines',
  'storage_snapshots',
  'ltl_bols',
  'invoices',
  'invoice_lines',
  'audit_runs',
  'audit_findings',
  'dispute_packets',
  'audit_events',
]));

/** FK-safe deletion order for permanent workspace data purge (preserves workspace, vendors, presets, audit_events). */
const PURGE_TABLE_ORDER = Object.freeze([
  'dispute_packets',
  'audit_findings',
  'audit_runs',
  'invoice_lines',
  'invoices',
  'wms_order_lines',
  'wms_orders',
  'storage_snapshots',
  'ltl_bols',
  'rate_card_tiers',
  'rate_cards',
  'sku_master',
  'address_book',
  'import_batches',
]);

/** Frozen table & column registry for standalone workspace SQLite export (FK-safe order). */
const EXPORT_TABLE_SPECS = Object.freeze([
  Object.freeze({
    table: 'workspaces',
    whereSql: 'id = ?',
    columns: Object.freeze([
      'id', 'owner_user_id', 'slug', 'name', 'currency', 'is_demo',
      'default_tolerance_cents', 'critical_window_days', 'urgent_window_days', 'soon_window_days',
      'monthly_freight_spend_cents', 'benchmark_contingency_pct', 'branding_json',
      'created_at', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'workspace_profiles',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'workspace_id', 'company_name', 'tax_id', 'billing_email',
      'billing_country', 'billing_address', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'vendors',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'code', 'name', 'vendor_type', 'payment_terms_days',
      'dispute_window_days', 'mbg_window_days', 'damage_window_days', 'prepay_window_days',
      'mbg_waived', 'dim_divisor', 'weight_tolerance_lb', 'weight_tolerance_pct',
      'storage_billing_basis', 'require_accessorial_approval', 'active', 'notes',
      'created_at', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'mapping_presets',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'code', 'name', 'vendor_type', 'dataset_type', 'format',
      'skip_rows', 'column_map_json', 'is_system', 'created_at', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'import_batches',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'vendor_id', 'dataset_type', 'source_filename', 'format',
      'preset_code', 'file_sha256', 'total_rows', 'inserted_rows', 'skipped_duplicate_rows',
      'error_rows', 'warnings_json', 'column_map_json', 'created_at',
    ]),
  }),
  Object.freeze({
    table: 'rate_cards',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'vendor_id', 'name', 'service_code', 'effective_from',
      'effective_to', 'discount_pct', 'min_charge_cents', 'fuel_surcharge_pct',
      'dim_divisor', 'accessorial_schedule_json', 'fee_schedule_json', 'notes',
      'created_at', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'rate_card_tiers',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'rate_card_id', 'workspace_id', 'zone', 'min_weight_lb', 'max_weight_lb',
      'base_rate_cents', 'per_lb_over_cents',
    ]),
  }),
  Object.freeze({
    table: 'sku_master',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'sku', 'description', 'length_in', 'width_in', 'height_in',
      'actual_weight_lb', 'is_kit', 'kit_component_count', 'kit_bom_json',
      'pallet_slot_factor', 'effective_from', 'effective_to', 'import_batch_id', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'address_book',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'address_hash', 'company_name', 'street1', 'city', 'state',
      'postal_code', 'country', 'address_type', 'has_liftgate_required',
      'verification_source', 'import_batch_id', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'wms_orders',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'vendor_id', 'order_id', 'work_order_ref', 'order_date',
      'ship_date', 'status', 'line_count', 'unit_count', 'is_single_sku', 'has_kit',
      'shipped_weight_lb', 'shipped_length_in', 'shipped_width_in', 'shipped_height_in',
      'import_batch_id', 'line_hash', 'created_at',
    ]),
  }),
  Object.freeze({
    table: 'wms_order_lines',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'wms_order_pk', 'order_id', 'sku', 'qty',
      'is_kit_parent', 'is_kit_component',
    ]),
  }),
  Object.freeze({
    table: 'storage_snapshots',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'vendor_id', 'snapshot_date', 'sku', 'storage_unit',
      'qty', 'work_order_ref', 'import_batch_id', 'line_hash',
    ]),
  }),
  Object.freeze({
    table: 'ltl_bols',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'vendor_id', 'bol_number', 'pro_number', 'ship_date',
      'signed_weight_lb', 'length_in', 'width_in', 'height_in', 'pallet_count',
      'nmfc_code', 'nmfc_class', 'authorized_accessorials_json', 'address_hash',
      'import_batch_id', 'line_hash',
    ]),
  }),
  Object.freeze({
    table: 'invoices',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'vendor_id', 'import_batch_id', 'invoice_number',
      'invoice_date', 'due_date', 'period_start', 'period_end', 'currency',
      'total_billed_cents', 'line_count', 'created_at',
    ]),
  }),
  Object.freeze({
    table: 'invoice_lines',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'invoice_id', 'vendor_id', 'import_batch_id', 'line_number',
      'line_hash', 'tracking_or_pro', 'bol_number', 'order_id', 'work_order_ref', 'sku',
      'ship_date', 'promised_delivery_date', 'actual_delivery_date', 'service_code', 'zone',
      'charge_type', 'charge_code', 'description', 'qty', 'billed_weight_lb',
      'billed_length_in', 'billed_width_in', 'billed_height_in', 'billed_dim_divisor',
      'billed_nmfc_class', 'storage_unit', 'dest_street1', 'dest_city', 'dest_state',
      'dest_postal_code', 'dest_country', 'dest_address_hash', 'billed_cents',
      'base_charge_cents', 'fuel_charge_cents', 'raw_json',
    ]),
  }),
  Object.freeze({
    table: 'audit_runs',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'as_of_date', 'tolerance_cents', 'rules_executed_json',
      'lines_evaluated', 'findings_count', 'total_variance_cents', 'critical_count',
      'critical_cents', 'summary_json', 'duration_ms', 'created_at',
    ]),
  }),
  Object.freeze({
    table: 'audit_findings',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'audit_run_id', 'vendor_id', 'invoice_id', 'invoice_line_id',
      'finding_fingerprint', 'rule_code', 'rule_module', 'severity', 'title',
      'reference_id', 'sku', 'charge_code', 'expected_cents', 'billed_cents',
      'variance_cents', 'credited_cents', 'pricing_method', 'invoice_date',
      'claim_deadline_date', 'days_remaining', 'window_bucket', 'status',
      'dispute_ref', 'notes', 'evidence_json', 'created_at', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'dispute_packets',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'vendor_id', 'packet_number', 'title', 'group_by',
      'finding_ids_json', 'findings_count', 'total_claimed_cents', 'total_credited_cents',
      'snapshot_sha256', 'status', 'carrier_ticket_ref', 'submitted_at', 'notes',
      'created_at', 'updated_at',
    ]),
  }),
  Object.freeze({
    table: 'audit_events',
    whereSql: 'workspace_id = ?',
    columns: Object.freeze([
      'id', 'workspace_id', 'user_id', 'action', 'entity_type', 'entity_id',
      'meta_json', 'created_at',
    ]),
  }),
]);

/**
 * Apply mandatory SQLite PRAGMAs on an open DatabaseSync handle.
 * @param {DatabaseSync} db
 * @param {{ journalMode?: 'WAL' | 'DELETE' }} [opts]
 */
function applyPragmas(db, opts = {}) {
  const journalMode = opts.journalMode === 'DELETE' ? 'DELETE' : 'WAL';
  db.exec(`
    PRAGMA journal_mode = ${journalMode};
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
  `);
}

/**
 * Remove stale SQLite WAL/SHM sidecar files if present.
 * @param {string} filePath
 */
function removeSidecars(filePath) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${filePath}${suffix}`;
    try {
      if (fs.existsSync(sidecar)) {
        fs.unlinkSync(sidecar);
      }
    } catch {
      // Ignore best-effort sidecar cleanup errors.
    }
  }
}

/**
 * Load sequential `.sql` migration files from `src/migrations/` sorted by filename.
 * @returns {Array<{ version: number, name: string, sql: string }>}
 */
function loadMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    throw new AppError('INTERNAL_ERROR', 500, `Migrations directory not found: ${MIGRATIONS_DIR}`);
  }

  const entries = fs.readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.toLowerCase().endsWith('.sql'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  /** @type {Set<number>} */
  const seenVersions = new Set();
  /** @type {Array<{ version: number, name: string, sql: string }>} */
  const migrations = [];

  for (const name of entries) {
    const match = /^(\d+)/.exec(name);
    if (!match) {
      throw new AppError('INTERNAL_ERROR', 500, `Migration filename must start with numeric version: ${name}`);
    }
    const version = Number.parseInt(match[1], 10);
    if (!Number.isSafeInteger(version) || version <= 0) {
      throw new AppError('INTERNAL_ERROR', 500, `Invalid migration version in filename: ${name}`);
    }
    if (seenVersions.has(version)) {
      throw new AppError('INTERNAL_ERROR', 500, `Duplicate migration version ${version} in ${name}.`);
    }
    seenVersions.add(version);

    const filePath = path.join(MIGRATIONS_DIR, name);
    const sql = fs.readFileSync(filePath, 'utf8');
    migrations.push({ version, name, sql });
  }

  return migrations;
}

/**
 * Validate a SQL identifier name (column/table).
 * @param {string} name
 * @param {string} label
 * @returns {string}
 */
function assertSqlIdentifier(name, label) {
  if (typeof name !== 'string' || !SQL_IDENTIFIER_RE.test(name)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid ${label} identifier.`);
  }
  return name;
}

/**
 * Validate a tenant-scoped table name against the allowlist.
 * @param {string} table
 * @returns {string}
 */
function assertTenantTable(table) {
  if (typeof table !== 'string' || !TENANT_SCOPED_TABLES.has(table)) {
    throw new AppError('VALIDATION_ERROR', 400, `Table "${String(table)}" is not allowed in tenant-scoped queries.`);
  }
  return table;
}

/**
 * Strip single/double quoted string literals so SQL pattern checks don't match inside literals.
 * @param {string} sql
 * @returns {string}
 */
function stripSqlStringLiterals(sql) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'" && next === "'") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
        out += "''";
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"' && next === '"') {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
        out += '""';
      }
      continue;
    }
    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    out += ch;
  }

  return out;
}

/**
 * Build parameterized `AND ...` conditions for a tenant-scoped table helper.
 * Rejects any attempt to override `workspace_id` with a different orgId or pass `undefined`.
 *
 * @param {string} orgId
 * @param {Record<string, unknown> | undefined} where
 * @returns {{ sql: string, params: unknown[] }}
 */
function buildScopedWhere(orgId, where) {
  /** @type {string[]} */
  const clauses = ['workspace_id = ?'];
  /** @type {unknown[]} */
  const params = [orgId];

  if (!where || typeof where !== 'object' || Array.isArray(where)) {
    return { sql: clauses.join(' AND '), params };
  }

  for (const [col, val] of Object.entries(where)) {
    assertSqlIdentifier(col, 'column');
    if (val === undefined) {
      throw new AppError('VALIDATION_ERROR', 400, `Undefined filter value for column "${col}".`);
    }
    if (col === 'workspace_id') {
      if (val !== orgId) {
        throw new AppError('VALIDATION_ERROR', 400, 'Cannot override scoped workspace_id.');
      }
      continue;
    }
    if (val === null) {
      clauses.push(`${col} IS NULL`);
    } else {
      clauses.push(`${col} = ?`);
      params.push(val);
    }
  }

  return { sql: clauses.join(' AND '), params };
}

/**
 * Validate and enforce `workspace_id = ?` (or named `:workspace_id`) on a raw scoped SQL statement.
 * Prevents multi-statement injection and cross-tenant parameter substitution.
 *
 * @param {string} sql
 * @param {string} orgId
 * @param {unknown[]} rawArgs
 * @returns {{ sql: string, params: unknown[] | Record<string, unknown>, isNamed: boolean }}
 */
function prepareScopedRawSql(sql, orgId, rawArgs) {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new AppError('VALIDATION_ERROR', 400, 'SQL statement must be a non-empty string.');
  }

  const trimmed = sql.trim().replace(/;\s*$/, '');
  const sanitized = stripSqlStringLiterals(trimmed);
  if (sanitized.includes(';')) {
    throw new AppError('VALIDATION_ERROR', 400, 'Multi-statement SQL is not allowed in forOrg helpers.');
  }

  const namedMatch = /\bworkspace_id\s*=\s*([:@$])workspace_id\b/i.exec(sanitized);
  if (namedMatch) {
    const paramObj = rawArgs.length === 1 && rawArgs[0] && typeof rawArgs[0] === 'object' && !Array.isArray(rawArgs[0])
      ? { .../** @type {Record<string, unknown>} */ (rawArgs[0]) }
      : {};
    if (paramObj.workspace_id !== undefined && paramObj.workspace_id !== orgId) {
      throw new AppError('VALIDATION_ERROR', 400, 'Cannot override scoped workspace_id parameter.');
    }
    paramObj.workspace_id = orgId;
    return { sql: trimmed, params: paramObj, isNamed: true };
  }

  const positionalRegex = /\bworkspace_id\s*=\s*\?/gi;
  const positionalMatches = [...sanitized.matchAll(positionalRegex)];
  if (positionalMatches.length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'Tenant-scoped SQL must enforce "workspace_id = ?" (or ":workspace_id").');
  }

  const flatParams = rawArgs.length === 1 && Array.isArray(rawArgs[0])
    ? [...rawArgs[0]]
    : [...rawArgs];

  const totalPlaceholders = (sanitized.match(/\?/g) || []).length;
  /** @type {number[]} */
  const wsIndexes = [];
  for (const match of positionalMatches) {
    const before = sanitized.slice(0, match.index + match[0].length - 1);
    wsIndexes.push((before.match(/\?/g) || []).length);
  }

  if (flatParams.length === totalPlaceholders) {
    for (const idx of wsIndexes) {
      if (flatParams[idx] !== orgId) {
        throw new AppError('VALIDATION_ERROR', 400, 'Cross-tenant workspace_id parameter mismatch.');
      }
    }
    return { sql: trimmed, params: flatParams, isNamed: false };
  }

  if (flatParams.length === totalPlaceholders - wsIndexes.length) {
    const merged = [...flatParams];
    for (const idx of wsIndexes) {
      merged.splice(idx, 0, orgId);
    }
    return { sql: trimmed, params: merged, isNamed: false };
  }

  throw new AppError(
    'VALIDATION_ERROR',
    400,
    `Parameter count mismatch for scoped SQL (expected ${totalPlaceholders} or ${totalPlaceholders - wsIndexes.length}, got ${flatParams.length}).`,
  );
}

/**
 * Return a prefixed random identifier matching `${prefix}_${16 hex chars}`.
 * @param {string} prefix
 * @returns {string}
 */
export function newId(prefix) {
  const cleanPrefix = String(prefix || 'id').trim() || 'id';
  const shortHex = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  return `${cleanPrefix}_${shortHex}`;
}

/**
 * Return current UTC ISO-8601 timestamp string.
 * @returns {string}
 */
export function nowIso() {
  return new Date().toISOString();
}

/**
 * Return current UTC business date formatted as `YYYY-MM-DD`.
 * @returns {string}
 */
export function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Convert a node:sqlite null-prototype row object into a plain JS object.
 * @template T
 * @param {unknown} row
 * @returns {T | null}
 */
export function rowToObj(row) {
  if (row === null || row === undefined) {
    return null;
  }
  return /** @type {T} */ ({ .../** @type {Record<string, unknown>} */ (row) });
}

/**
 * Convert an array of node:sqlite row objects into plain JS objects.
 * @template T
 * @param {unknown[]} rows
 * @returns {T[]}
 */
export function rowsToArr(rows) {
  if (!Array.isArray(rows)) {
    return [];
  }
  return rows.map((row) => (row === null || row === undefined ? null : /** @type {T} */ ({ .../** @type {Record<string, unknown>} */ (row) })));
}

/**
 * Execute a synchronous callback inside a nested-safe SQLite transaction.
 * Outer calls issue BEGIN IMMEDIATE / COMMIT / ROLLBACK; nested calls use SAVEPOINT.
 *
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function withTransaction(db, fn) {
  if (!db) {
    throw new TypeError('withTransaction requires an open DatabaseSync instance.');
  }
  if (typeof fn !== 'function') {
    throw new TypeError('withTransaction requires a callback function.');
  }

  const depth = txDepthMap.get(db) ?? 0;
  const isOuter = depth === 0;
  const savepointName = `fp_sp_${depth}`;

  if (isOuter) {
    db.exec('BEGIN IMMEDIATE');
  } else {
    db.exec(`SAVEPOINT ${savepointName}`);
  }
  txDepthMap.set(db, depth + 1);

  try {
    const result = fn();
    if (result instanceof Promise) {
      throw new TypeError('withTransaction callback must be synchronous (Promises are not supported).');
    }
    if (isOuter) {
      db.exec('COMMIT');
    } else {
      db.exec(`RELEASE SAVEPOINT ${savepointName}`);
    }
    return result;
  } catch (err) {
    try {
      if (isOuter) {
        db.exec('ROLLBACK');
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
        db.exec(`RELEASE SAVEPOINT ${savepointName}`);
      }
    } catch {
      // Preserve the original failure if SQLite already rolled back the transaction.
    }
    throw err;
  } finally {
    if (depth === 0) {
      txDepthMap.delete(db);
    } else {
      txDepthMap.set(db, depth);
    }
  }
}

/**
 * Ensure `schema_migrations` exists with `(version, name, applied_at)` columns.
 * Upgrades pre-hardening v1 `schema_migrations` tables lacking `name`.
 * @param {DatabaseSync} db
 */
function ensureSchemaMigrationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT,
      applied_at TEXT NOT NULL
    );
  `);

  const cols = rowsToArr(db.prepare('PRAGMA table_info(schema_migrations)').all());
  const hasName = cols.some((col) => col && col.name === 'name');
  if (!hasName) {
    db.exec('ALTER TABLE schema_migrations ADD COLUMN name TEXT');
  }
}

/**
 * Apply pending sequential `.sql` migrations from `src/migrations/`, tracked in
 * `schema_migrations(version, name, applied_at)`.
 *
 * Temporarily disables `PRAGMA foreign_keys` outside each migration transaction
 * so SQLite table rebuilds preserve child FK references, then verifies
 * `PRAGMA foreign_key_check` before committing.
 *
 * @param {DatabaseSync} db
 * @returns {{ currentVersion: number, applied: number[] }}
 */
export function runMigrations(db) {
  ensureSchemaMigrationsTable(db);

  const migrations = loadMigrationFiles();
  const existingRows = rowsToArr(
    db.prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC').all(),
  );
  const appliedSet = new Set(existingRows.map((row) => Number(row.version)));
  const existingNameByVersion = new Map(existingRows.map((row) => [Number(row.version), row.name]));

  // Backfill filename metadata on legacy v1 rows where `name` was newly added.
  for (const migration of migrations) {
    if (appliedSet.has(migration.version) && !existingNameByVersion.get(migration.version)) {
      db.prepare('UPDATE schema_migrations SET name = ? WHERE version = ?').run(
        migration.name,
        migration.version,
      );
    }
  }

  /** @type {number[]} */
  const applied = [];

  for (const migration of migrations) {
    if (appliedSet.has(migration.version)) {
      continue;
    }

    const canToggleFk = (txDepthMap.get(db) ?? 0) === 0;
    const fkRow = rowToObj(db.prepare('PRAGMA foreign_keys').get());
    const wasFkOn = fkRow ? Number(fkRow.foreign_keys) === 1 : true;

    if (canToggleFk && wasFkOn) {
      db.exec('PRAGMA foreign_keys = OFF');
    }

    try {
      withTransaction(db, () => {
        db.exec(migration.sql);
        const fkIssues = rowsToArr(db.prepare('PRAGMA foreign_key_check').all());
        if (fkIssues.length > 0) {
          throw new AppError(
            'INTERNAL_ERROR',
            500,
            `Migration ${migration.name} failed foreign key verification.`,
            { issueCount: fkIssues.length },
          );
        }
        db.prepare(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        ).run(migration.version, migration.name, nowIso());
      });
    } finally {
      if (canToggleFk && wasFkOn) {
        db.exec('PRAGMA foreign_keys = ON');
      }
    }

    applied.push(migration.version);
    appliedSet.add(migration.version);
  }

  // Idempotently ensure Cloud SaaS auth columns exist on `users`
  const userCols = new Set(
    rowsToArr(db.prepare('PRAGMA table_info(users)').all()).map((r) => String(r.name)),
  );
  if (userCols.size > 0) {
    if (!userCols.has('email_verified_at')) db.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
    if (!userCols.has('google_sub')) db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
    if (!userCols.has('totp_secret')) db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT');
    if (!userCols.has('totp_enabled')) db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0');
    if (!userCols.has('recovery_codes_json')) db.exec("ALTER TABLE users ADD COLUMN recovery_codes_json TEXT NOT NULL DEFAULT '[]'");
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL');
  }

  let currentVersion = 0;
  for (const version of appliedSet) {
    if (version > currentVersion) {
      currentVersion = version;
    }
  }

  return { currentVersion, applied };
}

/**
 * Create a tenant-scoped query wrapper requiring an explicit `orgId` (`workspace_id`).
 * Exposes safe parameterized helpers enforcing `workspace_id = ?` on every query.
 *
 * @param {DatabaseSync} db
 * @param {string} orgId
 */
export function forOrg(db, orgId) {
  if (!db) {
    throw new TypeError('forOrg requires an open DatabaseSync instance.');
  }
  const scopedOrgId = typeof orgId === 'string' ? orgId.trim() : '';
  if (!scopedOrgId) {
    throw new AppError('VALIDATION_ERROR', 400, 'Explicit orgId (workspace_id) is required.');
  }

  /**
   * Select all matching rows from a tenant-scoped table OR a raw SQL statement containing `workspace_id = ?`.
   * @param {string} tableOrSql
   * @param {unknown} [whereOrParam]
   * @param {...unknown} rest
   * @returns {Array<Record<string, unknown>>}
   */
  function selectAll(tableOrSql, whereOrParam, ...rest) {
    if (TENANT_SCOPED_TABLES.has(tableOrSql)) {
      const table = assertTenantTable(tableOrSql);
      const where = whereOrParam && typeof whereOrParam === 'object' && !Array.isArray(whereOrParam)
        ? /** @type {Record<string, unknown>} */ (whereOrParam)
        : undefined;
      const options = rest[0] && typeof rest[0] === 'object' ? /** @type {Record<string, unknown>} */ (rest[0]) : {};

      const cols = Array.isArray(options.columns) && options.columns.length > 0
        ? options.columns.map((c) => assertSqlIdentifier(String(c), 'column')).join(', ')
        : '*';
      const { sql: whereSql, params } = buildScopedWhere(scopedOrgId, where);

      let query = `SELECT ${cols} FROM ${table} WHERE ${whereSql}`;
      if (typeof options.orderBy === 'string' && options.orderBy.trim()) {
        const parts = options.orderBy.split(',').map((p) => p.trim()).filter(Boolean);
        for (const part of parts) {
          if (!ORDER_CLAUSE_RE.test(part)) {
            throw new AppError('VALIDATION_ERROR', 400, `Invalid orderBy clause: "${part}".`);
          }
        }
        query += ` ORDER BY ${parts.join(', ')}`;
      }
      if (options.limit !== undefined && options.limit !== null) {
        const limit = Number(options.limit);
        if (!Number.isSafeInteger(limit) || limit < 0) {
          throw new AppError('VALIDATION_ERROR', 400, 'limit must be a non-negative integer.');
        }
        query += ' LIMIT ?';
        params.push(limit);
      }
      if (options.offset !== undefined && options.offset !== null) {
        const offset = Number(options.offset);
        if (!Number.isSafeInteger(offset) || offset < 0) {
          throw new AppError('VALIDATION_ERROR', 400, 'offset must be a non-negative integer.');
        }
        query += ' OFFSET ?';
        params.push(offset);
      }

      return rowsToArr(db.prepare(query).all(...params));
    }

    const rawArgs = whereOrParam === undefined ? rest : [whereOrParam, ...rest];
    const prepared = prepareScopedRawSql(tableOrSql, scopedOrgId, rawArgs);
    return prepared.isNamed
      ? rowsToArr(db.prepare(prepared.sql).all(/** @type {Record<string, unknown>} */ (prepared.params)))
      : rowsToArr(db.prepare(prepared.sql).all(.../** @type {unknown[]} */ (prepared.params)));
  }

  /**
   * Select a single matching row (or null) from a tenant-scoped table OR raw scoped SQL.
   * @param {string} tableOrSql
   * @param {unknown} [whereOrParam]
   * @param {...unknown} rest
   * @returns {Record<string, unknown> | null}
   */
  function selectOne(tableOrSql, whereOrParam, ...rest) {
    if (TENANT_SCOPED_TABLES.has(tableOrSql)) {
      const options = rest[0] && typeof rest[0] === 'object' ? { .../** @type {Record<string, unknown>} */ (rest[0]) } : {};
      options.limit = 1;
      const rows = selectAll(tableOrSql, whereOrParam, options);
      return rows.length > 0 ? rows[0] : null;
    }

    const rawArgs = whereOrParam === undefined ? rest : [whereOrParam, ...rest];
    const prepared = prepareScopedRawSql(tableOrSql, scopedOrgId, rawArgs);
    const row = prepared.isNamed
      ? db.prepare(prepared.sql).get(/** @type {Record<string, unknown>} */ (prepared.params))
      : db.prepare(prepared.sql).get(.../** @type {unknown[]} */ (prepared.params));
    return rowToObj(row);
  }

  /**
   * Execute a tenant-scoped write SQL statement enforcing `workspace_id = ?`.
   * @param {string} sql
   * @param {...unknown} rawArgs
   */
  function run(sql, ...rawArgs) {
    const prepared = prepareScopedRawSql(sql, scopedOrgId, rawArgs);
    return prepared.isNamed
      ? db.prepare(prepared.sql).run(/** @type {Record<string, unknown>} */ (prepared.params))
      : db.prepare(prepared.sql).run(.../** @type {unknown[]} */ (prepared.params));
  }

  /**
   * Insert a row into an allowlisted tenant table with `workspace_id` forced to `orgId`.
   * @param {string} table
   * @param {Record<string, unknown>} data
   */
  function insertScoped(table, data) {
    const validTable = assertTenantTable(table);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new AppError('VALIDATION_ERROR', 400, 'insertScoped requires a plain row object.');
    }
    if (data.workspace_id !== undefined && data.workspace_id !== scopedOrgId) {
      throw new AppError('VALIDATION_ERROR', 400, 'Cannot insert row for a different workspace_id.');
    }

    /** @type {Record<string, unknown>} */
    const row = { ...data, workspace_id: scopedOrgId };
    const cols = Object.keys(row).map((c) => assertSqlIdentifier(c, 'column'));
    const placeholders = cols.map(() => '?').join(', ');
    const values = cols.map((c) => (row[c] === undefined ? null : row[c]));

    const result = db.prepare(
      `INSERT INTO ${validTable} (${cols.join(', ')}) VALUES (${placeholders})`,
    ).run(...values);

    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
      workspaceId: scopedOrgId,
    };
  }

  /**
   * Delete rows matching `where` from an allowlisted tenant table strictly scoped to `orgId`.
   * @param {string} table
   * @param {Record<string, unknown>} [where={}]
   */
  function deleteScoped(table, where = {}) {
    const validTable = assertTenantTable(table);
    const { sql: whereSql, params } = buildScopedWhere(scopedOrgId, where);
    const result = db.prepare(`DELETE FROM ${validTable} WHERE ${whereSql}`).run(...params);
    return {
      changes: Number(result.changes),
      workspaceId: scopedOrgId,
    };
  }

  /**
   * Count rows matching `where` in an allowlisted tenant table strictly scoped to `orgId`.
   * @param {string} table
   * @param {Record<string, unknown>} [where={}]
   * @returns {number}
   */
  function count(table, where = {}) {
    const validTable = assertTenantTable(table);
    const { sql: whereSql, params } = buildScopedWhere(scopedOrgId, where);
    const row = rowToObj(
      db.prepare(`SELECT COUNT(*) AS cnt FROM ${validTable} WHERE ${whereSql}`).get(...params),
    );
    return row ? Number(row.cnt) : 0;
  }

  return Object.freeze({
    orgId: scopedOrgId,
    selectAll,
    selectOne,
    run,
    insertScoped,
    deleteScoped,
    count,
  });
}

/**
 * Record an append-only audit event inside `audit_events`.
 *
 * @param {DatabaseSync} db
 * @param {{
 *   workspaceId?: string | null,
 *   userId?: string | null,
 *   action: string,
 *   entityType: string,
 *   entityId?: string | null,
 *   meta?: Record<string, unknown>,
 * }} event
 */
export function recordAuditEvent(db, { workspaceId, userId, action, entityType, entityId, meta } = {}) {
  if (!db) {
    throw new TypeError('recordAuditEvent requires an open DatabaseSync instance.');
  }
  const cleanAction = typeof action === 'string' ? action.trim() : '';
  const cleanEntityType = typeof entityType === 'string' ? entityType.trim() : '';
  if (!cleanAction || !cleanEntityType) {
    throw new AppError('VALIDATION_ERROR', 400, 'action and entityType are required for audit events.');
  }

  const cleanMeta = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
  let metaJson = '{}';
  try {
    metaJson = JSON.stringify(cleanMeta);
  } catch {
    throw new AppError('VALIDATION_ERROR', 400, 'Audit event meta must be JSON-serializable.');
  }

  const id = newId('evt');
  const createdAt = nowIso();
  const wsId = workspaceId ? String(workspaceId).trim() : null;
  const uId = userId ? String(userId).trim() : null;
  const entId = entityId !== undefined && entityId !== null && String(entityId).trim() !== ''
    ? String(entityId).trim()
    : null;

  db.prepare(
    `INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, wsId, uId, cleanAction, cleanEntityType, entId, metaJson, createdAt);

  return {
    id,
    workspaceId: wsId,
    userId: uId,
    action: cleanAction,
    entityType: cleanEntityType,
    entityId: entId,
    meta: cleanMeta,
    createdAt,
  };
}

/**
 * List recent append-only audit events for a workspace (newest first).
 * @param {DatabaseSync} db
 * @param {string} workspaceId
 * @param {number} [limit=100]
 */
export function listAuditEvents(db, workspaceId, limit = 100) {
  if (!db) {
    throw new TypeError('listAuditEvents requires an open DatabaseSync instance.');
  }
  const cleanWsId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!cleanWsId) {
    throw new AppError('VALIDATION_ERROR', 400, 'workspaceId is required to list audit events.');
  }

  const numericLimit = Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 100;
  const safeLimit = Math.max(1, Math.min(500, numericLimit));

  const rows = rowsToArr(
    db.prepare(
      `SELECT id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at
       FROM audit_events
       WHERE workspace_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    ).all(cleanWsId, safeLimit),
  );

  return rows.map((row) => {
    let parsedMeta = {};
    if (typeof row.meta_json === 'string' && row.meta_json.trim()) {
      try {
        parsedMeta = JSON.parse(row.meta_json);
      } catch {
        parsedMeta = {};
      }
    }
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      userId: row.user_id,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      meta: parsedMeta,
      createdAt: row.created_at,
    };
  });
}

/**
 * Create a consistent online SQLite backup using `VACUUM INTO`.
 * Validates path safety, refuses overwrite collisions, writes to a unique temp file,
 * and cleans up on error.
 *
 * @param {DatabaseSync} db
 * @param {string} outPath
 * @returns {{ path: string, bytes: number, createdAt: string }}
 */
export function backupDatabaseVacuumInto(db, outPath) {
  if (!db) {
    throw new TypeError('backupDatabaseVacuumInto requires an open DatabaseSync instance.');
  }
  if ((txDepthMap.get(db) ?? 0) > 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'VACUUM INTO backup cannot run inside an active transaction.');
  }
  const rawOut = typeof outPath === 'string' ? outPath.trim() : '';
  if (!rawOut || rawOut === ':memory:' || rawOut.includes('\0')) {
    throw new AppError('VALIDATION_ERROR', 400, 'outPath must be a valid filesystem path.');
  }

  const resolvedOut = path.resolve(rawOut);
  if (fs.existsSync(resolvedOut)) {
    throw new AppError('CONFLICT', 409, 'Backup destination already exists; refusing to overwrite.', {
      path: resolvedOut,
    });
  }

  const dbList = rowsToArr(db.prepare('PRAGMA database_list').all());
  const mainDb = dbList.find((entry) => entry && entry.name === 'main');
  if (mainDb && typeof mainDb.file === 'string' && mainDb.file.trim()) {
    const resolvedMain = path.resolve(mainDb.file);
    if (resolvedMain.toLowerCase() === resolvedOut.toLowerCase()) {
      throw new AppError('CONFLICT', 409, 'Backup destination cannot match the active database file.');
    }
  }

  const outDir = path.dirname(resolvedOut);
  fs.mkdirSync(outDir, { recursive: true });

  const tempPath = path.join(outDir, `.${path.basename(resolvedOut)}.bak-tmp-${crypto.randomUUID().slice(0, 8)}`);
  if (fs.existsSync(tempPath)) {
    fs.unlinkSync(tempPath);
  }
  removeSidecars(tempPath);

  const escapedTemp = tempPath.replace(/'/g, "''");

  try {
    db.exec(`VACUUM INTO '${escapedTemp}'`);
    if (fs.existsSync(resolvedOut)) {
      throw new AppError('CONFLICT', 409, 'Backup destination already exists; refusing to overwrite.', {
        path: resolvedOut,
      });
    }
    fs.renameSync(tempPath, resolvedOut);
    removeSidecars(resolvedOut);
    const stats = fs.statSync(resolvedOut);
    return {
      path: resolvedOut,
      bytes: stats.size,
      createdAt: nowIso(),
    };
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {
      // Ignore cleanup errors.
    }
    removeSidecars(tempPath);
    throw err;
  }
}

/**
 * Permanently wipe uploaded/derived operational data for a workspace with
 * `PRAGMA secure_delete = ON` inside a single transaction, and append an
 * audit trail record into `audit_events`.
 *
 * Wipes: dispute_packets, audit_findings, audit_runs, invoice_lines, invoices,
 * wms_order_lines, wms_orders, storage_snapshots, ltl_bols, rate_card_tiers,
 * rate_cards, sku_master, address_book, import_batches.
 * Preserves: workspace record, vendors, mapping_presets, and audit_events.
 *
 * @param {DatabaseSync} db
 * @param {string} workspaceId
 * @param {string | null} [userId=null]
 */
export function purgeWorkspaceData(db, workspaceId, userId = null) {
  if (!db) {
    throw new TypeError('purgeWorkspaceData requires an open DatabaseSync instance.');
  }
  const cleanWsId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!cleanWsId) {
    throw new AppError('VALIDATION_ERROR', 400, 'workspaceId is required for workspace purge.');
  }

  const ws = rowToObj(db.prepare('SELECT id FROM workspaces WHERE id = ?').get(cleanWsId));
  if (!ws) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }

  const canToggleSecureDelete = (txDepthMap.get(db) ?? 0) === 0;
  const prevRow = rowToObj(db.prepare('PRAGMA secure_delete').get());
  const prevSecureDelete = prevRow ? Number(prevRow.secure_delete) : 0;

  if (canToggleSecureDelete) {
    db.exec('PRAGMA secure_delete = ON');
  }

  try {
    return withTransaction(db, () => {
      /** @type {Record<string, number>} */
      const deletedCounts = {};
      let totalDeleted = 0;

      for (const table of PURGE_TABLE_ORDER) {
        const res = db.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).run(cleanWsId);
        const count = Number(res.changes);
        deletedCounts[table] = count;
        totalDeleted += count;
      }

      const evt = recordAuditEvent(db, {
        workspaceId: cleanWsId,
        userId,
        action: 'workspace.purge',
        entityType: 'workspace',
        entityId: cleanWsId,
        meta: {
          secureDelete: true,
          deletedCounts,
          totalDeleted,
        },
      });

      return {
        workspaceId: cleanWsId,
        secureDelete: true,
        deletedCounts,
        totalDeleted,
        auditEventId: evt.id,
        purgedAt: evt.createdAt,
      };
    });
  } finally {
    if (canToggleSecureDelete && prevSecureDelete !== 1) {
      db.exec(`PRAGMA secure_delete = ${prevSecureDelete === 2 ? 'FAST' : 'OFF'}`);
    }
  }
}

/**
 * Open a SQLite database, ensure parent directory exists, apply PRAGMAs, migrate to latest schema,
 * and attach `db.forOrg(orgId)` tenant-scoped query helper.
 * @param {string} [dbPath='./data/app.sqlite']
 * @returns {DatabaseSync & { forOrg: (orgId: string) => ReturnType<typeof forOrg> }}
 */
export function openDatabase(dbPath) {
  const rawTarget = (dbPath !== undefined && dbPath !== null && String(dbPath).trim() !== '')
    ? String(dbPath).trim()
    : (process.env.DB_PATH && process.env.DB_PATH.trim() !== '' ? process.env.DB_PATH.trim() : './data/app.sqlite');

  const isMemory = rawTarget === ':memory:';
  const resolvedPath = isMemory ? ':memory:' : path.resolve(rawTarget);

  if (!isMemory) {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = /** @type {DatabaseSync & { forOrg: (orgId: string) => ReturnType<typeof forOrg> }} */ (
    new DatabaseSync(resolvedPath, {
      enableForeignKeyConstraints: true,
      timeout: 5000,
    })
  );

  try {
    applyPragmas(db, { journalMode: 'WAL' });
    runMigrations(db);
    db.forOrg = (orgId) => forOrg(db, orgId);
    return db;
  } catch (err) {
    closeDatabase(db);
    throw err;
  }
}

/**
 * Safely close a DatabaseSync handle and clear transaction tracking state.
 * @param {DatabaseSync | null | undefined} db
 */
export function closeDatabase(db) {
  if (!db) {
    return;
  }
  txDepthMap.delete(db);
  try {
    if (typeof db.isOpen === 'boolean' && !db.isOpen) {
      return;
    }
    db.close();
  } catch {
    // Ignore close errors on already-closed handles.
  }
}

/**
 * Export a single workspace's rows into a brand-new standalone SQLite file.
 * Strips all user credentials/password hashes, sessions, password reset tokens,
 * entitlements, licenses, webhook events, and rows belonging to any other workspace.
 *
 * @param {DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} outPath
 * @returns {{ path: string, bytes: number, tablesExported: Record<string, number> }}
 */
export function exportWorkspaceToSqliteFile(db, workspaceId, outPath) {
  if (!workspaceId || typeof workspaceId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'workspaceId is required for SQLite export.');
  }
  const rawOut = typeof outPath === 'string' ? outPath.trim() : '';
  if (!rawOut || rawOut === ':memory:') {
    throw new AppError('VALIDATION_ERROR', 400, 'outPath must be a valid filesystem path.');
  }

  const workspace = rowToObj(
    db.prepare('SELECT * FROM workspaces WHERE id = ?').get(workspaceId),
  );
  if (!workspace) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }

  const ownerUser = rowToObj(
    db.prepare('SELECT id, role, is_demo_user, created_at, updated_at FROM users WHERE id = ?').get(workspace.owner_user_id),
  );
  if (!ownerUser) {
    throw new AppError('NOT_FOUND', 404, 'Workspace owner record not found.');
  }

  const resolvedOut = path.resolve(rawOut);
  const outDir = path.dirname(resolvedOut);
  fs.mkdirSync(outDir, { recursive: true });

  const tempPath = path.join(outDir, `.${path.basename(resolvedOut)}.tmp-${crypto.randomUUID().slice(0, 8)}`);
  /** @type {Record<string, number>} */
  const tablesExported = {
    users: 0,
    sessions: 0,
    password_reset_tokens: 0,
    entitlements: 0,
    licenses: 0,
    webhook_events: 0,
    processed_webhooks: 0,
  };

  /** @type {DatabaseSync | null} */
  let targetDb = null;

  try {
    targetDb = new DatabaseSync(tempPath, {
      enableForeignKeyConstraints: true,
      timeout: 5000,
    });
    // Use DELETE journal mode inside the export snapshot so all data lives in a single standalone file.
    applyPragmas(targetDb, { journalMode: 'DELETE' });
    runMigrations(targetDb);

    withTransaction(targetDb, () => {
      // Insert a sanitized placeholder owner row preserving FK integrity with zero password hash or PII leakage.
      targetDb.prepare(
        `INSERT INTO users (id, email, name, password_hash, role, is_demo_user, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        ownerUser.id,
        `exported-owner-${ownerUser.id}@local.invalid`,
        ownerUser.is_demo_user ? 'Demo Workspace Owner' : 'Exported Workspace Owner',
        'REDACTED_ON_EXPORT',
        ownerUser.role,
        ownerUser.is_demo_user,
        ownerUser.created_at,
        ownerUser.updated_at,
      );
      tablesExported.users = 1;

      for (const spec of EXPORT_TABLE_SPECS) {
        const colList = spec.columns.join(', ');
        const placeholders = spec.columns.map(() => '?').join(', ');
        const sourceRows = rowsToArr(
          db.prepare(`SELECT ${colList} FROM ${spec.table} WHERE ${spec.whereSql}`).all(workspaceId),
        );

        const insertStmt = targetDb.prepare(
          `INSERT INTO ${spec.table} (${colList}) VALUES (${placeholders})`,
        );

        for (const row of sourceRows) {
          const values = spec.columns.map((col) => {
            if (spec.table === 'audit_events' && col === 'user_id') {
              return row.user_id === ownerUser.id ? ownerUser.id : null;
            }
            return row[col] === undefined ? null : row[col];
          });
          insertStmt.run(...values);
        }

        tablesExported[spec.table] = sourceRows.length;
      }
    });

    const fkIssues = rowsToArr(targetDb.prepare('PRAGMA foreign_key_check').all());
    if (fkIssues.length > 0) {
      throw new AppError('INTERNAL_ERROR', 500, 'Exported SQLite snapshot failed foreign key verification.', {
        issueCount: fkIssues.length,
      });
    }

    closeDatabase(targetDb);
    targetDb = null;
    removeSidecars(tempPath);

    removeSidecars(resolvedOut);
    if (fs.existsSync(resolvedOut)) {
      fs.unlinkSync(resolvedOut);
    }
    fs.renameSync(tempPath, resolvedOut);

    const stats = fs.statSync(resolvedOut);
    return {
      path: resolvedOut,
      bytes: stats.size,
      tablesExported,
    };
  } catch (err) {
    if (targetDb) {
      closeDatabase(targetDb);
      targetDb = null;
    }
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {
      // Ignore cleanup errors.
    }
    removeSidecars(tempPath);
    throw err;
  }
}
