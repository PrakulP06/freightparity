/**
 * FreightParity — Finding Dispositions, Bulk Actions, Dispute Packets, Dashboard, Alerts & Agency Rollup
 *
 * Pure ESM, zero external dependencies. Uses built-in Node.js modules via sibling
 * modules ../config.js, ../db.js, ./core.js, and ./rules.js.
 *
 * Matches docs/ARCHITECTURE.md §7.4 and §8.3 (Sections H, I, J).
 *
 * NON-NEGOTIABLE INVARIANTS:
 * 1. Integer cents ONLY for money (*_cents / *Cents).
 * 2. Parameterized SQL (?) ONLY. Sort columns & directions strictly allowlisted.
 * 3. WIN-ALERT enriches findings with claim_deadline_date, days_remaining, and
 *    window_bucket — NEVER inserts duplicate dollar-bearing rows.
 * 4. Every child query strictly scopes by `workspace_id = ?`.
 * 5. Dispute packets freeze canonical sorted findings into `snapshot_sha256`
 *    and assign sequential `PKT-YYYY-NNNN` numbers inside transactions.
 */

import { AppError, PRICING_TIERS, RULE_CATALOG } from '../config.js';
import {
  newId,
  nowIso,
  rowToObj,
  rowsToArr,
  todayUtc,
  withTransaction,
} from '../db.js';
import { sha256Hex } from './core.js';
import {
  applyClaimWindows,
  computeRecoveryRoi,
} from './rules.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PACKET_SEQ_RE = /^PKT-\d{4}-(\d+)$/;
const DIGITS_RE = /^\d+$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BULK_IDS = 500;
const MAX_PACKET_FINDING_IDS = 5000;
const MAX_PAGE_SIZE = 500;
const DEFAULT_PAGE_SIZE = 50;
const MAX_TITLE_CHARS = 200;
const MAX_REF_CHARS = 128;
const MAX_NOTES_CHARS = 4000;

/**
 * Canonical finding disposition finite state machine (docs/ARCHITECTURE.md §7.4).
 */
export const ALLOWED_TRANSITIONS = Object.freeze({
  OPEN: Object.freeze(['DISPUTED', 'WAIVED', 'REJECTED']),
  DISPUTED: Object.freeze(['CREDITED', 'REJECTED', 'OPEN']),
  CREDITED: Object.freeze(['DISPUTED']),
  REJECTED: Object.freeze(['OPEN']),
  WAIVED: Object.freeze(['OPEN']),
});

const VALID_FINDING_STATUSES = new Set(Object.keys(ALLOWED_TRANSITIONS));

const ALLOWED_PACKET_TRANSITIONS = Object.freeze({
  DRAFT: Object.freeze(['SUBMITTED', 'CLOSED']),
  SUBMITTED: Object.freeze(['CLOSED']),
  CLOSED: Object.freeze([]),
});

const VALID_PACKET_STATUSES = new Set(Object.keys(ALLOWED_PACKET_TRANSITIONS));
const VALID_PACKET_GROUP_BY = new Set(['invoice', 'rule', 'vendor']);
const WINDOW_BUCKETS = Object.freeze(['EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN']);
const VALID_WINDOW_BUCKETS = new Set(WINDOW_BUCKETS);

const RULE_CATALOG_MAP = Object.freeze(
  Object.fromEntries(RULE_CATALOG.map((entry) => [entry.ruleCode, entry])),
);

const FINDING_SORT_ALLOWLIST = Object.freeze({
  variance_cents: 'f.variance_cents',
  varianceCents: 'f.variance_cents',
  days_remaining: 'f.days_remaining',
  daysRemaining: 'f.days_remaining',
  invoice_date: 'f.invoice_date',
  invoiceDate: 'f.invoice_date',
  rule_code: 'f.rule_code',
  ruleCode: 'f.rule_code',
  status: 'f.status',
  window_bucket: 'f.days_remaining',
  windowBucket: 'f.days_remaining',
  claim_deadline_date: 'f.claim_deadline_date',
  claimDeadlineDate: 'f.claim_deadline_date',
  billed_cents: 'f.billed_cents',
  billedCents: 'f.billed_cents',
  credited_cents: 'f.credited_cents',
  creditedCents: 'f.credited_cents',
  severity: "CASE f.severity WHEN 'CRITICAL' THEN 4 WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 ELSE 1 END",
  created_at: 'f.created_at',
  createdAt: 'f.created_at',
  updated_at: 'f.updated_at',
  updatedAt: 'f.updated_at',
});

const SORT_DIR_ALLOWLIST = Object.freeze({
  asc: 'ASC',
  ASC: 'ASC',
  desc: 'DESC',
  DESC: 'DESC',
});

// ---------------------------------------------------------------------------
// Internal Validation & Serialization Helpers
// ---------------------------------------------------------------------------

/**
 * Safe own-property check.
 * @param {unknown} obj
 * @param {string} key
 * @returns {boolean}
 */
function hasOwn(obj, key) {
  return obj !== null && obj !== undefined && typeof obj === 'object'
    && Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Assert that a DatabaseSync handle was supplied.
 * @param {import('node:sqlite').DatabaseSync} db
 */
function assertDb(db) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
}

/**
 * Load a workspace row or throw WORKSPACE_NOT_FOUND.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @returns {Record<string, any>}
 */
function requireWorkspace(db, workspaceId) {
  assertDb(db);
  if (typeof workspaceId !== 'string' || workspaceId.trim().length === 0) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }
  const workspace = rowToObj(
    db.prepare('SELECT * FROM workspaces WHERE id = ?').get(workspaceId),
  );
  if (!workspace) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }
  return workspace;
}

/**
 * Coerce a numeric DB value into a safe integer (defaults to 0).
 * @param {unknown} value
 * @returns {number}
 */
function toInt(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

/**
 * Coerce a nullable DB number without turning 0 into null.
 * @param {unknown} value
 * @returns {number | null}
 */
function toNullableNum(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Coerce a nullable DB integer without turning 0 into null.
 * @param {unknown} value
 * @returns {number | null}
 */
function toNullableInt(value) {
  const num = toNullableNum(value);
  return num === null ? null : Math.round(num);
}

/**
 * Parse a JSON string safely while stripping prototype-pollution keys.
 * @param {unknown} raw
 * @param {any} fallback
 * @returns {any}
 */
function safeParseJson(raw, fallback) {
  if (raw === null || raw === undefined) {
    return fallback;
  }
  if (typeof raw === 'object') {
    return raw;
  }
  if (typeof raw !== 'string') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(trimmed, (key, value) => (DANGEROUS_KEYS.has(key) ? undefined : value));
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

/**
 * Parse a JSON array of non-empty strings.
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseStringArrayJson(raw) {
  const parsed = safeParseJson(raw, []);
  if (!Array.isArray(parsed)) {
    return [];
  }
  const out = [];
  for (const item of parsed) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

/**
 * Validate and normalize a YYYY-MM-DD calendar date string.
 * @param {unknown} raw
 * @param {string} [label='asOfDate']
 * @returns {string}
 */
function resolveIsoDate(raw, label = 'asOfDate') {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return todayUtc();
  }
  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid ${label}: expected YYYY-MM-DD string.`);
  }
  const value = raw.trim();
  if (!ISO_DATE_RE.test(value)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid ${label}: expected YYYY-MM-DD format.`);
  }
  const [y, m, d] = value.split('-').map((part) => Number.parseInt(part, 10));
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y
    || check.getUTCMonth() + 1 !== m
    || check.getUTCDate() !== d
  ) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid calendar ${label}: ${value}`);
  }
  return value;
}

/**
 * Validate an optional ISO date (`YYYY-MM-DD`) or ISO-8601 timestamp string.
 * @param {unknown} raw
 * @param {string} label
 * @returns {string | null}
 */
function normalizeOptionalTimestamp(raw, label) {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be an ISO date/timestamp string or null.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (ISO_DATE_RE.test(trimmed)) {
    return resolveIsoDate(trimmed, label);
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid ${label}: expected ISO-8601 date or timestamp.`);
  }
  return new Date(ms).toISOString();
}

/**
 * Parse a strict non-negative safe integer from number or digit-only string.
 * @param {unknown} raw
 * @param {string} label
 * @returns {number}
 */
function parseStrictNonNegativeInt(raw, label) {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new AppError('VALIDATION_ERROR', 400, `${label} must be a non-negative integer.`);
    }
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!DIGITS_RE.test(trimmed)) {
      throw new AppError('VALIDATION_ERROR', 400, `${label} must be a non-negative integer.`);
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new AppError('VALIDATION_ERROR', 400, `${label} must be a non-negative integer.`);
    }
    return parsed;
  }
  throw new AppError('VALIDATION_ERROR', 400, `${label} must be a non-negative integer.`);
}

/**
 * Escape LIKE wildcards (`\`, `%`, `_`) for literal substring matching.
 * @param {string} raw
 * @returns {string}
 */
function escapeLikePattern(raw) {
  return raw.replace(/[\\%_]/g, '\\$&');
}

/**
 * Parse a filter that may be a single string, comma-separated string, or string array.
 * @param {unknown} raw
 * @param {{ uppercase?: boolean }} [opts]
 * @returns {string[]}
 */
function parseMultiValueFilter(raw, opts = {}) {
  if (raw === undefined || raw === null) {
    return [];
  }
  const rawList = Array.isArray(raw) ? raw : String(raw).split(',');
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (item === null || item === undefined) {
      continue;
    }
    const trimmed = String(item).trim();
    if (!trimmed) {
      continue;
    }
    const val = opts.uppercase ? trimmed.toUpperCase() : trimmed;
    if (!seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

/**
 * Extract normalized claim-window thresholds from a workspace row.
 * @param {Record<string, any>} workspace
 * @returns {{ critical: number, urgent: number, soon: number }}
 */
function workspaceThresholds(workspace) {
  return {
    critical: Math.max(0, toInt(workspace.critical_window_days ?? 3)),
    urgent: Math.max(1, toInt(workspace.urgent_window_days ?? 7)),
    soon: Math.max(1, toInt(workspace.soon_window_days ?? 14)),
  };
}

/**
 * Validate and normalize a finding status string.
 * @param {unknown} raw
 * @returns {'OPEN' | 'DISPUTED' | 'CREDITED' | 'REJECTED' | 'WAIVED'}
 */
function normalizeFindingStatus(raw) {
  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'status must be a valid finding status string.');
  }
  const status = raw.trim().toUpperCase();
  if (!VALID_FINDING_STATUSES.has(status)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid finding status: ${raw}`, {
      allowed: [...VALID_FINDING_STATUSES],
    });
  }
  return /** @type {'OPEN' | 'DISPUTED' | 'CREDITED' | 'REJECTED' | 'WAIVED'} */ (status);
}

/**
 * Validate and normalize a packet status string.
 * @param {unknown} raw
 * @returns {'DRAFT' | 'SUBMITTED' | 'CLOSED'}
 */
function normalizePacketStatus(raw) {
  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'status must be a valid packet status string.');
  }
  const status = raw.trim().toUpperCase();
  if (!VALID_PACKET_STATUSES.has(status)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid packet status: ${raw}`, {
      allowed: [...VALID_PACKET_STATUSES],
    });
  }
  return /** @type {'DRAFT' | 'SUBMITTED' | 'CLOSED'} */ (status);
}

/**
 * Validate and normalize optional reference text (disputeRef / carrierTicketRef).
 * @param {unknown} raw
 * @param {string} label
 * @returns {string | null}
 */
function normalizeOptionalRef(raw, label) {
  if (raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be a string or null.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_REF_CHARS) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be at most ${MAX_REF_CHARS} characters.`);
  }
  return trimmed;
}

/**
 * Validate and normalize optional notes text.
 * @param {unknown} raw
 * @param {string} [label='notes']
 * @returns {string}
 */
function normalizeNotes(raw, label = 'notes') {
  if (raw === null) {
    return '';
  }
  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be a string.`);
  }
  if (raw.length > MAX_NOTES_CHARS) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be at most ${MAX_NOTES_CHARS} characters.`);
  }
  return raw;
}

/**
 * Append an immutable audit_events row inside the current transaction.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   workspaceId: string,
 *   userId?: string | null,
 *   action: string,
 *   entityType: string,
 *   entityId?: string | null,
 *   meta?: Record<string, unknown>,
 *   createdAt?: string,
 * }} entry
 */
function insertAuditEvent(db, entry) {
  const userId = typeof entry.userId === 'string' && entry.userId.trim().length > 0
    ? entry.userId.trim()
    : null;
  db.prepare(`
    INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newId('evt'),
    entry.workspaceId,
    userId,
    entry.action,
    entry.entityType,
    entry.entityId ?? null,
    JSON.stringify(entry.meta || {}),
    entry.createdAt || nowIso(),
  );
}

/**
 * Map a joined `audit_findings` row into a camelCase FindingDto.
 * @param {Record<string, any>} row
 * @param {{
 *   claimDeadlineDate?: string,
 *   daysRemaining?: number,
 *   windowBucket?: string,
 *   windowAlert?: Record<string, any>,
 * }} [windowOverride]
 * @returns {Record<string, any>}
 */
function toFindingDto(row, windowOverride) {
  const ruleCode = String(row.rule_code || '');
  const ruleMeta = RULE_CATALOG_MAP[ruleCode];
  const status = String(row.status || 'OPEN');
  const dto = {
    id: row.id,
    workspaceId: row.workspace_id,
    auditRunId: row.audit_run_id,
    vendorId: row.vendor_id,
    vendorCode: row.vendor_code ?? null,
    vendorName: row.vendor_name ?? null,
    vendorType: row.vendor_type ?? null,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number ?? null,
    invoiceLineId: row.invoice_line_id ?? null,
    findingFingerprint: row.finding_fingerprint,
    ruleCode,
    ruleModule: toInt(row.rule_module),
    ruleTitle: ruleMeta?.title || ruleCode,
    severity: row.severity,
    title: row.title,
    referenceId: row.reference_id ?? null,
    sku: row.sku ?? null,
    chargeCode: row.charge_code ?? null,
    expectedCents: toInt(row.expected_cents),
    billedCents: toInt(row.billed_cents),
    varianceCents: toInt(row.variance_cents),
    creditedCents: toInt(row.credited_cents),
    pricingMethod: row.pricing_method,
    invoiceDate: row.invoice_date,
    claimDeadlineDate: windowOverride?.claimDeadlineDate ?? row.claim_deadline_date,
    daysRemaining: windowOverride?.daysRemaining ?? toInt(row.days_remaining),
    windowBucket: windowOverride?.windowBucket ?? row.window_bucket,
    status,
    disputeRef: row.dispute_ref ?? null,
    notes: row.notes ?? '',
    evidence: safeParseJson(row.evidence_json, {}),
    allowedNextStatuses: [...(ALLOWED_TRANSITIONS[status] || [])],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (windowOverride?.windowAlert) {
    dto.windowAlert = windowOverride.windowAlert;
  }
  return dto;
}

/**
 * Map a `vendors` DB row into a camelCase VendorDto.
 * @param {Record<string, any> | null} row
 * @returns {Record<string, any> | null}
 */
function toVendorDto(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    code: row.code,
    name: row.name,
    vendorType: row.vendor_type,
    paymentTermsDays: toInt(row.payment_terms_days),
    disputeWindowDays: toInt(row.dispute_window_days),
    mbgWindowDays: toInt(row.mbg_window_days),
    damageWindowDays: toInt(row.damage_window_days),
    prepayWindowDays: toInt(row.prepay_window_days),
    mbgWaived: Boolean(Number(row.mbg_waived)),
    dimDivisor: toInt(row.dim_divisor),
    weightToleranceLb: Number(row.weight_tolerance_lb ?? 0),
    weightTolerancePct: Number(row.weight_tolerance_pct ?? 0),
    storageBillingBasis: row.storage_billing_basis,
    requireAccessorialApproval: Boolean(Number(row.require_accessorial_approval)),
    active: Boolean(Number(row.active)),
    notes: row.notes ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Map an `invoices` DB row into a camelCase InvoiceDto.
 * @param {Record<string, any> | null} row
 * @returns {Record<string, any> | null}
 */
function toInvoiceDto(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    vendorId: row.vendor_id,
    importBatchId: row.import_batch_id ?? null,
    invoiceNumber: row.invoice_number,
    invoiceDate: row.invoice_date,
    dueDate: row.due_date ?? null,
    periodStart: row.period_start ?? null,
    periodEnd: row.period_end ?? null,
    currency: row.currency || 'USD',
    totalBilledCents: toInt(row.total_billed_cents),
    lineCount: toInt(row.line_count),
    createdAt: row.created_at,
  };
}

/**
 * Map an `invoice_lines` DB row into a camelCase InvoiceLineDto.
 * @param {Record<string, any> | null} row
 * @returns {Record<string, any> | null}
 */
function toInvoiceLineDto(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    invoiceId: row.invoice_id,
    vendorId: row.vendor_id,
    importBatchId: row.import_batch_id ?? null,
    lineNumber: toInt(row.line_number),
    lineHash: row.line_hash,
    trackingOrPro: row.tracking_or_pro ?? null,
    bolNumber: row.bol_number ?? null,
    orderId: row.order_id ?? null,
    workOrderRef: row.work_order_ref ?? null,
    sku: row.sku ?? null,
    shipDate: row.ship_date ?? null,
    promisedDeliveryDate: row.promised_delivery_date ?? null,
    actualDeliveryDate: row.actual_delivery_date ?? null,
    serviceCode: row.service_code ?? null,
    zone: row.zone ?? null,
    chargeType: row.charge_type,
    chargeCode: row.charge_code,
    description: row.description ?? '',
    qty: Number(row.qty ?? 1),
    billedWeightLb: toNullableNum(row.billed_weight_lb),
    billedLengthIn: toNullableNum(row.billed_length_in),
    billedWidthIn: toNullableNum(row.billed_width_in),
    billedHeightIn: toNullableNum(row.billed_height_in),
    billedDimDivisor: toNullableInt(row.billed_dim_divisor),
    billedNmfcClass: row.billed_nmfc_class ?? null,
    storageUnit: row.storage_unit ?? null,
    destStreet1: row.dest_street1 ?? null,
    destCity: row.dest_city ?? null,
    destState: row.dest_state ?? null,
    destPostalCode: row.dest_postal_code ?? null,
    destCountry: row.dest_country ?? 'US',
    destAddressHash: row.dest_address_hash ?? null,
    billedCents: toInt(row.billed_cents),
    baseChargeCents: toNullableInt(row.base_charge_cents),
    fuelChargeCents: toNullableInt(row.fuel_charge_cents),
    raw: safeParseJson(row.raw_json, {}),
  };
}

/**
 * Map an `audit_events` DB row into a camelCase AuditEventDto.
 * @param {Record<string, any>} row
 * @returns {Record<string, any>}
 */
function toAuditEventDto(row) {
  return {
    id: row.id,
    workspaceId: row.workspace_id ?? null,
    userId: row.user_id ?? null,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id ?? null,
    meta: safeParseJson(row.meta_json, {}),
    createdAt: row.created_at,
  };
}

/**
 * Map a joined `dispute_packets` DB row into a camelCase DisputePacketDto.
 * @param {Record<string, any>} row
 * @returns {Record<string, any>}
 */
function toDisputePacketDto(row) {
  const status = String(row.status || 'DRAFT');
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    vendorId: row.vendor_id ?? null,
    vendorCode: row.vendor_code ?? null,
    vendorName: row.vendor_name ?? null,
    vendorType: row.vendor_type ?? null,
    packetNumber: row.packet_number,
    title: row.title,
    groupBy: row.group_by,
    findingIds: parseStringArrayJson(row.finding_ids_json),
    findingsCount: toInt(row.findings_count),
    totalClaimedCents: toInt(row.total_claimed_cents),
    totalCreditedCents: toInt(row.total_credited_cents),
    snapshotSha256: row.snapshot_sha256,
    status,
    allowedNextStatuses: [...(ALLOWED_PACKET_TRANSITIONS[status] || [])],
    carrierTicketRef: row.carrier_ticket_ref ?? null,
    submittedAt: row.submitted_at ?? null,
    notes: row.notes ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Fetch a single joined finding row scoped strictly to `workspaceId`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} findingId
 * @returns {Record<string, any> | null}
 */
function loadJoinedFindingRow(db, workspaceId, findingId) {
  return rowToObj(db.prepare(`
    SELECT f.*,
           v.code AS vendor_code,
           v.name AS vendor_name,
           v.vendor_type AS vendor_type,
           i.invoice_number AS invoice_number
    FROM audit_findings f
    LEFT JOIN vendors v ON v.id = f.vendor_id AND v.workspace_id = f.workspace_id
    LEFT JOIN invoices i ON i.id = f.invoice_id AND i.workspace_id = f.workspace_id
    WHERE f.id = ? AND f.workspace_id = ?
  `).get(findingId, workspaceId));
}

/**
 * Fetch a single joined dispute_packets row scoped strictly to `workspaceId`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} packetId
 * @returns {Record<string, any> | null}
 */
function loadJoinedPacketRow(db, workspaceId, packetId) {
  return rowToObj(db.prepare(`
    SELECT p.*,
           v.code AS vendor_code,
           v.name AS vendor_name,
           v.vendor_type AS vendor_type
    FROM dispute_packets p
    LEFT JOIN vendors v ON v.id = p.vendor_id AND v.workspace_id = p.workspace_id
    WHERE p.id = ? AND p.workspace_id = ?
  `).get(packetId, workspaceId));
}

/**
 * Refresh `total_credited_cents` on all dispute packets containing any of the
 * specified finding IDs so live credit recovery totals stay accurate without
 * touching the immutable `snapshot_sha256`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {Set<string>} touchedFindingIds
 * @param {string} ts
 */
function refreshPacketCreditedTotals(db, workspaceId, touchedFindingIds, ts) {
  if (!touchedFindingIds || touchedFindingIds.size === 0) {
    return;
  }
  const packets = rowsToArr(
    db.prepare('SELECT id, finding_ids_json, total_credited_cents FROM dispute_packets WHERE workspace_id = ?').all(workspaceId),
  );
  if (packets.length === 0) {
    return;
  }
  const updateStmt = db.prepare(`
    UPDATE dispute_packets
    SET total_credited_cents = ?, updated_at = ?
    WHERE id = ? AND workspace_id = ?
  `);

  for (const pkt of packets) {
    const ids = parseStringArrayJson(pkt.finding_ids_json);
    if (ids.length === 0 || !ids.some((id) => touchedFindingIds.has(id))) {
      continue;
    }
    const placeholders = ids.map(() => '?').join(', ');
    const agg = rowToObj(db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN status = 'CREDITED' THEN credited_cents ELSE 0 END), 0) AS credited_sum
      FROM audit_findings
      WHERE workspace_id = ? AND id IN (${placeholders})
    `).get(workspaceId, ...ids));
    const newSum = Math.max(0, toInt(agg?.credited_sum));
    if (newSum !== toInt(pkt.total_credited_cents)) {
      updateStmt.run(newSum, ts, pkt.id, workspaceId);
    }
  }
}

/**
 * Build a grouped breakdown of FindingDto items for dispute packet detail views
 * and exporters (`invoice` | `rule` | `vendor`).
 * @param {Array<Record<string, any>>} findings
 * @param {'invoice' | 'rule' | 'vendor'} groupBy
 * @returns {Array<{ key: string, label: string, count: number, varianceCents: number, creditedCents: number, findings: Array<Record<string, any>> }>}
 */
function buildPacketGroups(findings, groupBy) {
  /** @type {Map<string, { key: string, label: string, count: number, varianceCents: number, creditedCents: number, findings: Array<Record<string, any>> }>} */
  const groups = new Map();
  for (const f of findings) {
    let key;
    let label;
    if (groupBy === 'invoice') {
      key = String(f.invoiceId || 'unknown');
      label = f.invoiceNumber ? `${f.invoiceNumber} (${f.invoiceDate})` : key;
    } else if (groupBy === 'rule') {
      key = String(f.ruleCode || 'UNKNOWN');
      label = f.ruleTitle ? `${f.ruleCode} — ${f.ruleTitle}` : key;
    } else {
      key = String(f.vendorId || 'unknown');
      label = f.vendorName ? `${f.vendorName}${f.vendorCode ? ` (${f.vendorCode})` : ''}` : key;
    }
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label,
        count: 0,
        varianceCents: 0,
        creditedCents: 0,
        findings: [],
      });
    }
    const g = groups.get(key);
    g.count += 1;
    g.varianceCents += toInt(f.varianceCents);
    if (f.status === 'CREDITED') {
      g.creditedCents += toInt(f.creditedCents);
    }
    g.findings.push(f);
  }
  return [...groups.values()].sort(
    (a, b) => b.varianceCents - a.varianceCents || a.label.localeCompare(b.label),
  );
}

/**
 * Aggregate FindingDto or raw finding rows by rule code (Modules 1–7 only).
 * @param {Array<Record<string, any>>} rows
 * @returns {Array<{ ruleCode: string, ruleModule: number, title: string, count: number, varianceCents: number }>}
 */
function buildRuleSummary(rows) {
  /** @type {Map<string, { ruleCode: string, ruleModule: number, title: string, count: number, varianceCents: number }>} */
  const map = new Map();
  for (const row of rows) {
    const ruleCode = String(row.ruleCode ?? row.rule_code ?? '');
    if (ruleCode === 'WIN-ALERT' || ruleCode === 'REC-TRACK') {
      continue;
    }
    const meta = RULE_CATALOG_MAP[ruleCode];
    const varianceCents = toInt(row.varianceCents ?? row.variance_cents);
    if (!map.has(ruleCode)) {
      map.set(ruleCode, {
        ruleCode,
        ruleModule: toInt(row.ruleModule ?? row.rule_module ?? meta?.ruleModule ?? 1),
        title: meta?.title || ruleCode,
        count: 0,
        varianceCents: 0,
      });
    }
    const entry = map.get(ruleCode);
    entry.count += 1;
    entry.varianceCents += varianceCents;
  }
  return [...map.values()].sort(
    (a, b) => b.varianceCents - a.varianceCents || a.ruleCode.localeCompare(b.ruleCode),
  );
}

// ---------------------------------------------------------------------------
// Findings Query, Detail & Disposition FSM
// ---------------------------------------------------------------------------

/**
 * Query workspace findings with strict allowlisted sorting, multi-facet filters,
 * pagination, and aggregate variance/credited summary totals.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {{
 *   ruleCode?: string | string[],
 *   ruleCodes?: string[],
 *   vendorId?: string,
 *   status?: string | string[],
 *   windowBucket?: string | string[],
 *   minVarianceCents?: number | string,
 *   sku?: string,
 *   q?: string,
 *   from?: string,
 *   to?: string,
 *   sort?: string,
 *   dir?: string,
 *   page?: number | string,
 *   pageSize?: number | string,
 * }} [filters={}]
 */
export function queryFindings(db, workspaceId, filters = {}) {
  requireWorkspace(db, workspaceId);
  const f = filters && typeof filters === 'object' ? filters : {};

  /** @type {string[]} */
  const whereClauses = [
    'f.workspace_id = ?',
    "f.rule_code NOT IN ('WIN-ALERT', 'REC-TRACK')",
  ];
  /** @type {Array<string | number>} */
  const params = [workspaceId];

  const ruleCodes = parseMultiValueFilter(
    f.ruleCodes !== undefined ? f.ruleCodes : f.ruleCode,
    { uppercase: true },
  );
  if (ruleCodes.length > 0) {
    whereClauses.push(`f.rule_code IN (${ruleCodes.map(() => '?').join(', ')})`);
    params.push(...ruleCodes);
  }

  if (f.vendorId !== undefined && f.vendorId !== null && String(f.vendorId).trim() !== '') {
    whereClauses.push('f.vendor_id = ?');
    params.push(String(f.vendorId).trim());
  }

  const statuses = parseMultiValueFilter(f.status, { uppercase: true });
  if (statuses.length > 0) {
    for (const s of statuses) {
      if (!VALID_FINDING_STATUSES.has(s)) {
        throw new AppError('VALIDATION_ERROR', 400, `Invalid status filter: ${s}`, {
          allowed: [...VALID_FINDING_STATUSES],
        });
      }
    }
    whereClauses.push(`f.status IN (${statuses.map(() => '?').join(', ')})`);
    params.push(...statuses);
  }

  const buckets = parseMultiValueFilter(f.windowBucket, { uppercase: true });
  if (buckets.length > 0) {
    for (const b of buckets) {
      if (!VALID_WINDOW_BUCKETS.has(b)) {
        throw new AppError('VALIDATION_ERROR', 400, `Invalid windowBucket filter: ${b}`, {
          allowed: [...WINDOW_BUCKETS],
        });
      }
    }
    whereClauses.push(`f.window_bucket IN (${buckets.map(() => '?').join(', ')})`);
    params.push(...buckets);
  }

  if (f.minVarianceCents !== undefined && f.minVarianceCents !== null && String(f.minVarianceCents).trim() !== '') {
    const minVar = parseStrictNonNegativeInt(f.minVarianceCents, 'minVarianceCents');
    whereClauses.push('f.variance_cents >= ?');
    params.push(minVar);
  }

  if (f.sku !== undefined && f.sku !== null && String(f.sku).trim() !== '') {
    const skuTerm = `%${escapeLikePattern(String(f.sku).trim().toLowerCase())}%`;
    whereClauses.push("LOWER(COALESCE(f.sku, '')) LIKE ? ESCAPE '\\'");
    params.push(skuTerm);
  }

  if (f.from !== undefined && f.from !== null && String(f.from).trim() !== '') {
    whereClauses.push('f.invoice_date >= ?');
    params.push(resolveIsoDate(f.from, 'from'));
  }

  if (f.to !== undefined && f.to !== null && String(f.to).trim() !== '') {
    whereClauses.push('f.invoice_date <= ?');
    params.push(resolveIsoDate(f.to, 'to'));
  }

  if (f.q !== undefined && f.q !== null && String(f.q).trim() !== '') {
    const term = `%${escapeLikePattern(String(f.q).trim().toLowerCase())}%`;
    whereClauses.push(`(
      LOWER(COALESCE(f.title, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(f.reference_id, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(f.sku, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(f.charge_code, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(f.rule_code, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(f.dispute_ref, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(f.notes, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(i.invoice_number, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(v.name, '')) LIKE ? ESCAPE '\\'
      OR LOWER(COALESCE(v.code, '')) LIKE ? ESCAPE '\\'
    )`);
    for (let i = 0; i < 10; i += 1) {
      params.push(term);
    }
  }

  // Strict allowlist mapping for ORDER BY column and direction.
  const rawSort = f.sort !== undefined && f.sort !== null && String(f.sort).trim() !== ''
    ? String(f.sort).trim()
    : 'variance_cents';
  if (!hasOwn(FINDING_SORT_ALLOWLIST, rawSort)) {
    throw new AppError('VALIDATION_ERROR', 400, `Unsupported sort column: ${rawSort}`, {
      allowed: ['variance_cents', 'days_remaining', 'invoice_date', 'rule_code', 'status'],
    });
  }
  const sortExpr = FINDING_SORT_ALLOWLIST[rawSort];

  const rawDir = f.dir !== undefined && f.dir !== null && String(f.dir).trim() !== ''
    ? String(f.dir).trim()
    : 'desc';
  if (!hasOwn(SORT_DIR_ALLOWLIST, rawDir)) {
    throw new AppError('VALIDATION_ERROR', 400, `Unsupported sort direction: ${rawDir}`, {
      allowed: ['asc', 'desc'],
    });
  }
  const sortDir = SORT_DIR_ALLOWLIST[rawDir];

  let page = 1;
  if (f.page !== undefined && f.page !== null && String(f.page).trim() !== '') {
    page = Math.max(1, parseStrictNonNegativeInt(f.page, 'page'));
  }

  let pageSize = DEFAULT_PAGE_SIZE;
  if (f.pageSize !== undefined && f.pageSize !== null && String(f.pageSize).trim() !== '') {
    const parsed = parseStrictNonNegativeInt(f.pageSize, 'pageSize');
    pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parsed));
  }

  const offset = (page - 1) * pageSize;
  const whereSql = whereClauses.join(' AND ');
  const orderSql = sortExpr === 'f.variance_cents'
    ? `${sortExpr} ${sortDir}, f.id ASC`
    : `${sortExpr} ${sortDir}, f.variance_cents DESC, f.id ASC`;

  const joinSql = `
    FROM audit_findings f
    LEFT JOIN vendors v ON v.id = f.vendor_id AND v.workspace_id = f.workspace_id
    LEFT JOIN invoices i ON i.id = f.invoice_id AND i.workspace_id = f.workspace_id
  `;

  const summaryRow = rowToObj(db.prepare(`
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(f.variance_cents), 0) AS total_variance_cents,
      COALESCE(SUM(f.credited_cents), 0) AS total_credited_cents
    ${joinSql}
    WHERE ${whereSql}
  `).get(...params));

  const rows = rowsToArr(db.prepare(`
    SELECT f.*,
           v.code AS vendor_code,
           v.name AS vendor_name,
           v.vendor_type AS vendor_type,
           i.invoice_number AS invoice_number
    ${joinSql}
    WHERE ${whereSql}
    ORDER BY ${orderSql}
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, offset));

  return {
    items: rows.map((row) => toFindingDto(row)),
    total: toInt(summaryRow?.total),
    page,
    pageSize,
    summary: {
      totalVarianceCents: toInt(summaryRow?.total_variance_cents),
      totalCreditedCents: toInt(summaryRow?.total_credited_cents),
    },
  };
}

/**
 * Retrieve complete finding detail joined with invoice, invoiceLine (nullable),
 * vendor, allowed FSM transitions, and audit_events history.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} findingId
 */
export function getFindingDetail(db, workspaceId, findingId) {
  requireWorkspace(db, workspaceId);
  if (typeof findingId !== 'string' || findingId.trim().length === 0) {
    throw new AppError('NOT_FOUND', 404, 'Finding not found.');
  }

  const row = loadJoinedFindingRow(db, workspaceId, findingId);
  if (!row) {
    throw new AppError('NOT_FOUND', 404, 'Finding not found.');
  }

  const invoiceRow = rowToObj(
    db.prepare('SELECT * FROM invoices WHERE id = ? AND workspace_id = ?').get(row.invoice_id, workspaceId),
  );
  const invoiceLineRow = row.invoice_line_id
    ? rowToObj(
        db.prepare('SELECT * FROM invoice_lines WHERE id = ? AND workspace_id = ?').get(row.invoice_line_id, workspaceId),
      )
    : null;
  const vendorRow = rowToObj(
    db.prepare('SELECT * FROM vendors WHERE id = ? AND workspace_id = ?').get(row.vendor_id, workspaceId),
  );
  const eventRows = rowsToArr(
    db.prepare(`
      SELECT * FROM audit_events
      WHERE workspace_id = ? AND entity_type = 'finding' AND entity_id = ?
      ORDER BY created_at DESC, rowid DESC
    `).all(workspaceId, findingId),
  );

  const finding = toFindingDto(row);
  return {
    finding,
    invoice: toInvoiceDto(invoiceRow),
    invoiceLine: toInvoiceLineDto(invoiceLineRow),
    vendor: toVendorDto(vendorRow),
    allowedNextStatuses: [...finding.allowedNextStatuses],
    history: eventRows.map((evt) => toAuditEventDto(evt)),
  };
}

/**
 * Update a single finding's disposition, credited cents, dispute reference, or notes.
 * Enforces the ALLOWED_TRANSITIONS FSM, defaults `creditedCents` to `variance_cents`
 * when transitioning to `CREDITED` without an explicit amount, bounds-checks
 * `0 <= creditedCents <= variance_cents` (unless `overrideNote` is explicitly passed),
 * updates affected dispute packets' `total_credited_cents`, and logs `audit_events`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} findingId
 * @param {string | null | undefined} userId
 * @param {{
 *   status?: string,
 *   creditedCents?: number,
 *   disputeRef?: string | null,
 *   notes?: string,
 *   overrideNote?: string,
 * }} [patch={}]
 */
export function updateFindingDisposition(db, workspaceId, findingId, userId, patch = {}) {
  requireWorkspace(db, workspaceId);
  if (typeof findingId !== 'string' || findingId.trim().length === 0) {
    throw new AppError('NOT_FOUND', 404, 'Finding not found.');
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Patch payload must be an object.');
  }

  return withTransaction(db, () => {
    const existing = rowToObj(
      db.prepare('SELECT * FROM audit_findings WHERE id = ? AND workspace_id = ?').get(findingId, workspaceId),
    );
    if (!existing) {
      throw new AppError('NOT_FOUND', 404, 'Finding not found.');
    }

    const currentStatus = String(existing.status || 'OPEN');
    const varianceCents = toInt(existing.variance_cents);
    const maxCreditableCents = Math.max(0, varianceCents);
    const previousCreditedCents = toInt(existing.credited_cents);
    const previousDisputeRef = existing.dispute_ref ?? null;

    const nextStatus = hasOwn(patch, 'status') && patch.status !== undefined
      ? normalizeFindingStatus(patch.status)
      : currentStatus;
    const statusChanged = nextStatus !== currentStatus;

    if (statusChanged) {
      const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(nextStatus)) {
        throw new AppError(
          'INVALID_TRANSITION',
          400,
          `Cannot transition finding from ${currentStatus} to ${nextStatus}.`,
          { from: currentStatus, to: nextStatus, allowedNextStatuses: [...allowed] },
        );
      }
    }

    const overrideNote = typeof patch.overrideNote === 'string' && patch.overrideNote.trim().length > 0
      ? patch.overrideNote.trim().slice(0, MAX_NOTES_CHARS)
      : '';
    const hasOverride = overrideNote.length > 0;
    const hasExplicitCredit = hasOwn(patch, 'creditedCents')
      && patch.creditedCents !== undefined
      && patch.creditedCents !== null;

    let nextCreditedCents = previousCreditedCents;
    if (hasExplicitCredit) {
      const parsedCredit = parseStrictNonNegativeInt(patch.creditedCents, 'creditedCents');
      if (!hasOverride && parsedCredit > maxCreditableCents) {
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          `creditedCents (${parsedCredit}) cannot exceed varianceCents (${maxCreditableCents}) without an explicit overrideNote.`,
          { creditedCents: parsedCredit, varianceCents: maxCreditableCents },
        );
      }
      nextCreditedCents = parsedCredit;
    } else if (nextStatus === 'CREDITED' && currentStatus !== 'CREDITED') {
      nextCreditedCents = maxCreditableCents;
    } else if (statusChanged && currentStatus === 'CREDITED' && nextStatus !== 'CREDITED') {
      // Clear stale credit when a credited finding is reopened to DISPUTED.
      nextCreditedCents = 0;
    }

    const nextDisputeRef = hasOwn(patch, 'disputeRef') && patch.disputeRef !== undefined
      ? normalizeOptionalRef(patch.disputeRef, 'disputeRef')
      : previousDisputeRef;

    const nextNotes = hasOwn(patch, 'notes') && patch.notes !== undefined
      ? normalizeNotes(patch.notes, 'notes')
      : String(existing.notes ?? '');

    const ts = nowIso();
    db.prepare(`
      UPDATE audit_findings
      SET status = ?,
          credited_cents = ?,
          dispute_ref = ?,
          notes = ?,
          updated_at = ?
      WHERE id = ? AND workspace_id = ?
    `).run(
      nextStatus,
      nextCreditedCents,
      nextDisputeRef,
      nextNotes,
      ts,
      findingId,
      workspaceId,
    );

    if (
      nextCreditedCents !== previousCreditedCents
      || (statusChanged && (currentStatus === 'CREDITED' || nextStatus === 'CREDITED'))
    ) {
      refreshPacketCreditedTotals(db, workspaceId, new Set([findingId]), ts);
    }

    /** @type {Record<string, unknown>} */
    const meta = {
      previousStatus: currentStatus,
      newStatus: nextStatus,
      previousCreditedCents,
      newCreditedCents: nextCreditedCents,
      previousDisputeRef,
      newDisputeRef: nextDisputeRef,
    };
    if (nextNotes !== String(existing.notes ?? '')) {
      meta.notesUpdated = true;
    }
    if (hasOverride) {
      meta.overrideNote = overrideNote;
    }

    insertAuditEvent(db, {
      workspaceId,
      userId,
      action: statusChanged ? 'finding.status_changed' : 'finding.updated',
      entityType: 'finding',
      entityId: findingId,
      meta,
      createdAt: ts,
    });

    const updated = loadJoinedFindingRow(db, workspaceId, findingId);
    return toFindingDto(updated);
  });
}

/**
 * Bulk-update disposition status for up to 500 findings in a single transaction.
 * Disallowed transitions, missing IDs, and already-in-status IDs are recorded
 * in `skippedIds` rather than aborting valid updates.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string | null | undefined} userId
 * @param {{
 *   findingIds: string[],
 *   status: string,
 *   disputeRef?: string | null,
 *   notes?: string,
 * }} input
 */
export function bulkUpdateFindingStatus(db, workspaceId, userId, input) {
  requireWorkspace(db, workspaceId);
  if (!input || typeof input !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'Bulk update payload is required.');
  }
  if (!Array.isArray(input.findingIds) || input.findingIds.length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'findingIds must be a non-empty array.');
  }
  if (input.findingIds.length > MAX_BULK_IDS) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      `findingIds cannot exceed ${MAX_BULK_IDS} items per request.`,
      { max: MAX_BULK_IDS, received: input.findingIds.length },
    );
  }

  const targetStatus = normalizeFindingStatus(input.status);
  const hasDisputeRef = hasOwn(input, 'disputeRef') && input.disputeRef !== undefined;
  const parsedDisputeRef = hasDisputeRef ? normalizeOptionalRef(input.disputeRef, 'disputeRef') : null;
  const hasNotes = hasOwn(input, 'notes') && input.notes !== undefined;
  const parsedNotes = hasNotes ? normalizeNotes(input.notes, 'notes') : '';

  return withTransaction(db, () => {
    /** @type {string[]} */
    const uniqueValidIds = [];
    const seen = new Set();
    /** @type {Array<{ id: string, reason: string }>} */
    const skippedIds = [];

    for (const rawId of input.findingIds) {
      if (typeof rawId !== 'string' || rawId.trim().length === 0) {
        skippedIds.push({ id: String(rawId ?? ''), reason: 'INVALID_ID' });
        continue;
      }
      const id = rawId.trim();
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      uniqueValidIds.push(id);
    }

    /** @type {Map<string, Record<string, any>>} */
    const byId = new Map();
    if (uniqueValidIds.length > 0) {
      const placeholders = uniqueValidIds.map(() => '?').join(', ');
      const foundRows = rowsToArr(
        db.prepare(`SELECT * FROM audit_findings WHERE workspace_id = ? AND id IN (${placeholders})`).all(
          workspaceId,
          ...uniqueValidIds,
        ),
      );
      for (const row of foundRows) {
        byId.set(String(row.id), row);
      }
    }

    const updateStmt = db.prepare(`
      UPDATE audit_findings
      SET status = ?,
          credited_cents = ?,
          dispute_ref = ?,
          notes = ?,
          updated_at = ?
      WHERE id = ? AND workspace_id = ?
    `);

    const ts = nowIso();
    let updatedCount = 0;
    /** @type {Set<string>} */
    const creditTouchedIds = new Set();

    for (const id of uniqueValidIds) {
      const existing = byId.get(id);
      if (!existing) {
        skippedIds.push({ id, reason: 'NOT_FOUND' });
        continue;
      }
      const currentStatus = String(existing.status || 'OPEN');
      if (currentStatus === targetStatus) {
        skippedIds.push({ id, reason: 'ALREADY_IN_STATUS' });
        continue;
      }
      const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(targetStatus)) {
        skippedIds.push({ id, reason: `INVALID_TRANSITION:${currentStatus}_TO_${targetStatus}` });
        continue;
      }

      const previousCreditedCents = toInt(existing.credited_cents);
      let nextCreditedCents = previousCreditedCents;
      if (targetStatus === 'CREDITED') {
        nextCreditedCents = Math.max(0, toInt(existing.variance_cents));
      } else if (currentStatus === 'CREDITED') {
        nextCreditedCents = 0;
      }

      const nextDisputeRef = hasDisputeRef ? parsedDisputeRef : (existing.dispute_ref ?? null);
      const nextNotes = hasNotes ? parsedNotes : String(existing.notes ?? '');

      updateStmt.run(
        targetStatus,
        nextCreditedCents,
        nextDisputeRef,
        nextNotes,
        ts,
        id,
        workspaceId,
      );

      if (currentStatus === 'CREDITED' || targetStatus === 'CREDITED' || nextCreditedCents !== previousCreditedCents) {
        creditTouchedIds.add(id);
      }

      insertAuditEvent(db, {
        workspaceId,
        userId,
        action: 'finding.status_changed',
        entityType: 'finding',
        entityId: id,
        meta: {
          bulk: true,
          previousStatus: currentStatus,
          newStatus: targetStatus,
          previousCreditedCents,
          newCreditedCents: nextCreditedCents,
          disputeRef: nextDisputeRef,
        },
        createdAt: ts,
      });
      updatedCount += 1;
    }

    if (creditTouchedIds.size > 0) {
      refreshPacketCreditedTotals(db, workspaceId, creditTouchedIds, ts);
    }

    if (updatedCount > 0) {
      insertAuditEvent(db, {
        workspaceId,
        userId,
        action: 'finding.bulk_status_updated',
        entityType: 'workspace',
        entityId: workspaceId,
        meta: {
          targetStatus,
          updatedCount,
          skippedCount: skippedIds.length,
        },
        createdAt: ts,
      });
    }

    return { updatedCount, skippedIds };
  });
}

// ---------------------------------------------------------------------------
// Frozen SHA-256 Dispute Packets
// ---------------------------------------------------------------------------

/**
 * Create an immutable dispute packet freezing canonical sorted findings into
 * `snapshot_sha256` and assigning a sequential `PKT-YYYY-NNNN` packet number.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string | null | undefined} userId
 * @param {{
 *   title?: string,
 *   vendorId?: string | null,
 *   groupBy?: 'invoice' | 'rule' | 'vendor',
 *   findingIds?: string[],
 *   filter?: { vendorId?: string, ruleCodes?: string[], status?: string, minVarianceCents?: number },
 * }} [input={}]
 */
export function createDisputePacket(db, workspaceId, userId, input = {}) {
  requireWorkspace(db, workspaceId);
  const opts = input && typeof input === 'object' ? input : {};

  const groupBy = opts.groupBy !== undefined && opts.groupBy !== null && String(opts.groupBy).trim() !== ''
    ? String(opts.groupBy).trim().toLowerCase()
    : 'vendor';
  if (!VALID_PACKET_GROUP_BY.has(groupBy)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid groupBy: ${groupBy}`, {
      allowed: [...VALID_PACKET_GROUP_BY],
    });
  }

  return withTransaction(db, () => {
    const requestedVendorId = opts.vendorId !== undefined && opts.vendorId !== null && String(opts.vendorId).trim() !== ''
      ? String(opts.vendorId).trim()
      : null;

    if (requestedVendorId) {
      const vRow = rowToObj(
        db.prepare('SELECT id, name FROM vendors WHERE id = ? AND workspace_id = ?').get(requestedVendorId, workspaceId),
      );
      if (!vRow) {
        throw new AppError('NOT_FOUND', 404, 'Vendor not found in this workspace.');
      }
    }

    /** @type {Array<Record<string, any>>} */
    let selectedRows = [];
    const hasFindingIds = hasOwn(opts, 'findingIds') && opts.findingIds !== undefined && opts.findingIds !== null;

    if (hasFindingIds) {
      if (!Array.isArray(opts.findingIds) || opts.findingIds.length === 0) {
        throw new AppError('VALIDATION_ERROR', 400, 'findingIds must be a non-empty array.');
      }
      if (opts.findingIds.length > MAX_PACKET_FINDING_IDS) {
        throw new AppError('VALIDATION_ERROR', 400, `findingIds cannot exceed ${MAX_PACKET_FINDING_IDS} items.`);
      }
      const uniqueIds = [];
      const seen = new Set();
      for (const rawId of opts.findingIds) {
        if (typeof rawId !== 'string' || rawId.trim().length === 0) {
          throw new AppError('VALIDATION_ERROR', 400, 'All findingIds must be non-empty strings.');
        }
        const id = rawId.trim();
        if (!seen.has(id)) {
          seen.add(id);
          uniqueIds.push(id);
        }
      }
      const placeholders = uniqueIds.map(() => '?').join(', ');
      selectedRows = rowsToArr(db.prepare(`
        SELECT f.*,
               v.code AS vendor_code,
               v.name AS vendor_name,
               v.vendor_type AS vendor_type,
               i.invoice_number AS invoice_number
        FROM audit_findings f
        LEFT JOIN vendors v ON v.id = f.vendor_id AND v.workspace_id = f.workspace_id
        LEFT JOIN invoices i ON i.id = f.invoice_id AND i.workspace_id = f.workspace_id
        WHERE f.workspace_id = ?
          AND f.rule_code NOT IN ('WIN-ALERT', 'REC-TRACK')
          AND f.id IN (${placeholders})
      `).all(workspaceId, ...uniqueIds));

      if (selectedRows.length !== uniqueIds.length) {
        const foundSet = new Set(selectedRows.map((r) => String(r.id)));
        const missingIds = uniqueIds.filter((id) => !foundSet.has(id));
        throw new AppError('NOT_FOUND', 404, 'One or more findings were not found in this workspace.', {
          missingIds,
        });
      }
    } else {
      const filter = opts.filter && typeof opts.filter === 'object' ? opts.filter : {};
      /** @type {string[]} */
      const whereClauses = [
        'f.workspace_id = ?',
        "f.rule_code NOT IN ('WIN-ALERT', 'REC-TRACK')",
      ];
      /** @type {Array<string | number>} */
      const params = [workspaceId];

      const filterVendorId = filter.vendorId !== undefined && filter.vendorId !== null && String(filter.vendorId).trim() !== ''
        ? String(filter.vendorId).trim()
        : requestedVendorId;
      if (filterVendorId) {
        whereClauses.push('f.vendor_id = ?');
        params.push(filterVendorId);
      }

      const filterRuleCodes = parseMultiValueFilter(filter.ruleCodes, { uppercase: true });
      if (filterRuleCodes.length > 0) {
        whereClauses.push(`f.rule_code IN (${filterRuleCodes.map(() => '?').join(', ')})`);
        params.push(...filterRuleCodes);
      }

      const filterStatus = filter.status !== undefined && filter.status !== null && String(filter.status).trim() !== ''
        ? normalizeFindingStatus(filter.status)
        : 'OPEN';
      whereClauses.push('f.status = ?');
      params.push(filterStatus);

      if (filter.minVarianceCents !== undefined && filter.minVarianceCents !== null && String(filter.minVarianceCents).trim() !== '') {
        whereClauses.push('f.variance_cents >= ?');
        params.push(parseStrictNonNegativeInt(filter.minVarianceCents, 'minVarianceCents'));
      }

      selectedRows = rowsToArr(db.prepare(`
        SELECT f.*,
               v.code AS vendor_code,
               v.name AS vendor_name,
               v.vendor_type AS vendor_type,
               i.invoice_number AS invoice_number
        FROM audit_findings f
        LEFT JOIN vendors v ON v.id = f.vendor_id AND v.workspace_id = f.workspace_id
        LEFT JOIN invoices i ON i.id = f.invoice_id AND i.workspace_id = f.workspace_id
        WHERE ${whereClauses.join(' AND ')}
      `).all(...params));
    }

    if (selectedRows.length === 0) {
      throw new AppError('VALIDATION_ERROR', 400, 'No matching findings found to include in dispute packet.');
    }

    // Canonical deterministic sort by finding id ensures identical snapshot_sha256 regardless of input order.
    selectedRows.sort((a, b) => String(a.id).localeCompare(String(b.id)));

    const canonicalFindings = selectedRows.map((row) => ({
      id: row.id,
      findingFingerprint: row.finding_fingerprint,
      vendorId: row.vendor_id,
      invoiceId: row.invoice_id,
      invoiceLineId: row.invoice_line_id ?? null,
      invoiceNumber: row.invoice_number ?? null,
      invoiceDate: row.invoice_date,
      ruleCode: row.rule_code,
      ruleModule: toInt(row.rule_module),
      referenceId: row.reference_id ?? null,
      sku: row.sku ?? null,
      chargeCode: row.charge_code ?? null,
      expectedCents: toInt(row.expected_cents),
      billedCents: toInt(row.billed_cents),
      varianceCents: toInt(row.variance_cents),
      pricingMethod: row.pricing_method,
      claimDeadlineDate: row.claim_deadline_date,
    }));

    const snapshotPayload = {
      version: 1,
      workspaceId,
      groupBy,
      findings: canonicalFindings,
    };
    const snapshotSha256 = sha256Hex(JSON.stringify(snapshotPayload));

    const uniqueVendorIds = [...new Set(selectedRows.map((r) => String(r.vendor_id)))];
    const resolvedVendorId = requestedVendorId || (uniqueVendorIds.length === 1 ? uniqueVendorIds[0] : null);

    // Sequential PKT-YYYY-NNNN scoped to workspace inside BEGIN IMMEDIATE transaction.
    const year = todayUtc().slice(0, 4);
    const existingNumbers = rowsToArr(
      db.prepare('SELECT packet_number FROM dispute_packets WHERE workspace_id = ? AND packet_number LIKE ?').all(
        workspaceId,
        `PKT-${year}-%`,
      ),
    );
    let maxSeq = 0;
    for (const row of existingNumbers) {
      const match = PACKET_SEQ_RE.exec(String(row.packet_number || ''));
      if (match) {
        const seq = Number.parseInt(match[1], 10);
        if (Number.isSafeInteger(seq) && seq > maxSeq) {
          maxSeq = seq;
        }
      }
    }
    const packetNumber = `PKT-${year}-${String(maxSeq + 1).padStart(4, '0')}`;

    const rawTitle = typeof opts.title === 'string' ? opts.title.trim() : '';
    if (rawTitle.length > MAX_TITLE_CHARS) {
      throw new AppError('VALIDATION_ERROR', 400, `title must be at most ${MAX_TITLE_CHARS} characters.`);
    }
    const defaultVendorLabel = uniqueVendorIds.length === 1 && selectedRows[0].vendor_name
      ? String(selectedRows[0].vendor_name)
      : 'Multi-Vendor';
    const title = rawTitle || `${defaultVendorLabel} Dispute Packet (${packetNumber})`;

    const findingIds = selectedRows.map((r) => String(r.id));
    const totalClaimedCents = selectedRows.reduce((sum, r) => sum + toInt(r.variance_cents), 0);
    const totalCreditedCents = selectedRows.reduce(
      (sum, r) => sum + (String(r.status) === 'CREDITED' ? toInt(r.credited_cents) : 0),
      0,
    );

    const packetId = newId('pkt');
    const ts = nowIso();

    db.prepare(`
      INSERT INTO dispute_packets (
        id, workspace_id, vendor_id, packet_number, title, group_by,
        finding_ids_json, findings_count, total_claimed_cents, total_credited_cents,
        snapshot_sha256, status, carrier_ticket_ref, submitted_at, notes,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', NULL, NULL, '', ?, ?)
    `).run(
      packetId,
      workspaceId,
      resolvedVendorId,
      packetNumber,
      title,
      groupBy,
      JSON.stringify(findingIds),
      findingIds.length,
      totalClaimedCents,
      totalCreditedCents,
      snapshotSha256,
      ts,
      ts,
    );

    insertAuditEvent(db, {
      workspaceId,
      userId,
      action: 'packet.created',
      entityType: 'packet',
      entityId: packetId,
      meta: {
        packetNumber,
        groupBy,
        vendorId: resolvedVendorId,
        findingsCount: findingIds.length,
        totalClaimedCents,
        snapshotSha256,
      },
      createdAt: ts,
    });

    const created = loadJoinedPacketRow(db, workspaceId, packetId);
    return toDisputePacketDto(created);
  });
}

/**
 * List all dispute packets in a workspace ordered newest first.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 */
export function listDisputePackets(db, workspaceId) {
  requireWorkspace(db, workspaceId);
  const rows = rowsToArr(db.prepare(`
    SELECT p.*,
           v.code AS vendor_code,
           v.name AS vendor_name,
           v.vendor_type AS vendor_type
    FROM dispute_packets p
    LEFT JOIN vendors v ON v.id = p.vendor_id AND v.workspace_id = p.workspace_id
    WHERE p.workspace_id = ?
    ORDER BY p.created_at DESC, p.packet_number DESC
  `).all(workspaceId));
  return rows.map((row) => toDisputePacketDto(row));
}

/**
 * Load a dispute packet along with its frozen findings, grouped breakdown,
 * rule summary, primary vendor record, and audit history.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} packetId
 */
export function getDisputePacketDetail(db, workspaceId, packetId) {
  const workspace = requireWorkspace(db, workspaceId);
  if (typeof packetId !== 'string' || packetId.trim().length === 0) {
    throw new AppError('NOT_FOUND', 404, 'Dispute packet not found.');
  }
  const packetRow = loadJoinedPacketRow(db, workspaceId, packetId);
  if (!packetRow) {
    throw new AppError('NOT_FOUND', 404, 'Dispute packet not found.');
  }

  const packet = toDisputePacketDto(packetRow);
  const findingIds = packet.findingIds;

  /** @type {Array<Record<string, any>>} */
  let findingRows = [];
  if (findingIds.length > 0) {
    const placeholders = findingIds.map(() => '?').join(', ');
    findingRows = rowsToArr(db.prepare(`
      SELECT f.*,
             v.code AS vendor_code,
             v.name AS vendor_name,
             v.vendor_type AS vendor_type,
             i.invoice_number AS invoice_number
      FROM audit_findings f
      LEFT JOIN vendors v ON v.id = f.vendor_id AND v.workspace_id = f.workspace_id
      LEFT JOIN invoices i ON i.id = f.invoice_id AND i.workspace_id = f.workspace_id
      WHERE f.workspace_id = ? AND f.id IN (${placeholders})
      ORDER BY f.invoice_date ASC, f.rule_code ASC, f.variance_cents DESC, f.id ASC
    `).all(workspaceId, ...findingIds));
  }

  const foundSet = new Set(findingRows.map((r) => String(r.id)));
  const missingFindingIds = findingIds.filter((id) => !foundSet.has(id));
  const findings = findingRows.map((row) => toFindingDto(row));
  const groups = buildPacketGroups(findings, packet.groupBy);
  const byRule = buildRuleSummary(findings);

  const vendorRow = packet.vendorId
    ? rowToObj(db.prepare('SELECT * FROM vendors WHERE id = ? AND workspace_id = ?').get(packet.vendorId, workspaceId))
    : null;
  const eventRows = rowsToArr(db.prepare(`
    SELECT * FROM audit_events
    WHERE workspace_id = ? AND entity_type = 'packet' AND entity_id = ?
    ORDER BY created_at DESC, rowid DESC
  `).all(workspaceId, packetId));

  return {
    ...packet,
    isDemo: Boolean(Number(workspace.is_demo)),
    workspaceName: workspace.name,
    currency: workspace.currency || 'USD',
    vendor: toVendorDto(vendorRow),
    findings,
    groups,
    byRule,
    missingFindingIds,
    history: eventRows.map((evt) => toAuditEventDto(evt)),
  };
}

/**
 * Update a dispute packet's status, carrier ticket ref, submission date, or notes.
 * When `markFindingsDisputed: true` and the packet status is `SUBMITTED`, transitions
 * every `OPEN` finding in the packet to `DISPUTED` atomically (FSM-safe).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} packetId
 * @param {string | null | undefined} userId
 * @param {{
 *   status?: 'DRAFT' | 'SUBMITTED' | 'CLOSED',
 *   carrierTicketRef?: string | null,
 *   submittedAt?: string | null,
 *   notes?: string,
 *   markFindingsDisputed?: boolean,
 * }} [patch={}]
 */
export function updateDisputePacket(db, workspaceId, packetId, userId, patch = {}) {
  requireWorkspace(db, workspaceId);
  if (typeof packetId !== 'string' || packetId.trim().length === 0) {
    throw new AppError('NOT_FOUND', 404, 'Dispute packet not found.');
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Patch payload must be an object.');
  }

  return withTransaction(db, () => {
    const existing = rowToObj(
      db.prepare('SELECT * FROM dispute_packets WHERE id = ? AND workspace_id = ?').get(packetId, workspaceId),
    );
    if (!existing) {
      throw new AppError('NOT_FOUND', 404, 'Dispute packet not found.');
    }

    const currentStatus = String(existing.status || 'DRAFT');
    const nextStatus = hasOwn(patch, 'status') && patch.status !== undefined
      ? normalizePacketStatus(patch.status)
      : currentStatus;
    const statusChanged = nextStatus !== currentStatus;

    if (statusChanged) {
      const allowed = ALLOWED_PACKET_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(nextStatus)) {
        throw new AppError(
          'INVALID_TRANSITION',
          400,
          `Cannot transition dispute packet from ${currentStatus} to ${nextStatus}.`,
          { from: currentStatus, to: nextStatus, allowedNextStatuses: [...allowed] },
        );
      }
    }

    const nextCarrierTicketRef = hasOwn(patch, 'carrierTicketRef') && patch.carrierTicketRef !== undefined
      ? normalizeOptionalRef(patch.carrierTicketRef, 'carrierTicketRef')
      : (existing.carrier_ticket_ref ?? null);

    const ts = nowIso();
    let nextSubmittedAt = existing.submitted_at ?? null;
    if (hasOwn(patch, 'submittedAt') && patch.submittedAt !== undefined) {
      nextSubmittedAt = normalizeOptionalTimestamp(patch.submittedAt, 'submittedAt');
    } else if (nextStatus === 'SUBMITTED' && !nextSubmittedAt) {
      nextSubmittedAt = ts;
    }

    const nextNotes = hasOwn(patch, 'notes') && patch.notes !== undefined
      ? normalizeNotes(patch.notes, 'notes')
      : String(existing.notes ?? '');

    const findingIds = parseStringArrayJson(existing.finding_ids_json);
    let markedFindingsDisputedCount = 0;

    if (patch.markFindingsDisputed === true && nextStatus === 'SUBMITTED' && findingIds.length > 0) {
      const placeholders = findingIds.map(() => '?').join(', ');
      const openRows = rowsToArr(db.prepare(`
        SELECT id, dispute_ref
        FROM audit_findings
        WHERE workspace_id = ? AND status = 'OPEN' AND id IN (${placeholders})
      `).all(workspaceId, ...findingIds));

      const defaultRef = nextCarrierTicketRef || String(existing.packet_number);
      const updateFindingStmt = db.prepare(`
        UPDATE audit_findings
        SET status = 'DISPUTED',
            dispute_ref = ?,
            updated_at = ?
        WHERE id = ? AND workspace_id = ?
      `);

      for (const fRow of openRows) {
        const effectiveRef = (typeof fRow.dispute_ref === 'string' && fRow.dispute_ref.trim().length > 0)
          ? fRow.dispute_ref.trim()
          : defaultRef;
        updateFindingStmt.run(effectiveRef, ts, fRow.id, workspaceId);
        insertAuditEvent(db, {
          workspaceId,
          userId,
          action: 'finding.status_changed',
          entityType: 'finding',
          entityId: fRow.id,
          meta: {
            packetId,
            packetNumber: existing.packet_number,
            previousStatus: 'OPEN',
            newStatus: 'DISPUTED',
            disputeRef: effectiveRef,
          },
          createdAt: ts,
        });
        markedFindingsDisputedCount += 1;
      }
    }

    let totalCreditedCents = toInt(existing.total_credited_cents);
    if (findingIds.length > 0) {
      const placeholders = findingIds.map(() => '?').join(', ');
      const agg = rowToObj(db.prepare(`
        SELECT COALESCE(SUM(CASE WHEN status = 'CREDITED' THEN credited_cents ELSE 0 END), 0) AS credited_sum
        FROM audit_findings
        WHERE workspace_id = ? AND id IN (${placeholders})
      `).get(workspaceId, ...findingIds));
      totalCreditedCents = Math.max(0, toInt(agg?.credited_sum));
    }

    db.prepare(`
      UPDATE dispute_packets
      SET status = ?,
          carrier_ticket_ref = ?,
          submitted_at = ?,
          notes = ?,
          total_credited_cents = ?,
          updated_at = ?
      WHERE id = ? AND workspace_id = ?
    `).run(
      nextStatus,
      nextCarrierTicketRef,
      nextSubmittedAt,
      nextNotes,
      totalCreditedCents,
      ts,
      packetId,
      workspaceId,
    );

    insertAuditEvent(db, {
      workspaceId,
      userId,
      action: statusChanged ? 'packet.status_changed' : 'packet.updated',
      entityType: 'packet',
      entityId: packetId,
      meta: {
        packetNumber: existing.packet_number,
        previousStatus: currentStatus,
        newStatus: nextStatus,
        carrierTicketRef: nextCarrierTicketRef,
        submittedAt: nextSubmittedAt,
        markedFindingsDisputedCount,
      },
      createdAt: ts,
    });

    const updated = loadJoinedPacketRow(db, workspaceId, packetId);
    return toDisputePacketDto(updated);
  });
}

// ---------------------------------------------------------------------------
// Dashboard Summary, Claim-Window Alerts & Multi-Workspace Agency Rollup
// ---------------------------------------------------------------------------

/**
 * Compute live dashboard KPIs, rule/vendor scorecards, claim-window buckets,
 * monthly error-rate trend, and flat-fee vs. contingency ROI (zero DB writes).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {{ asOfDate?: string, subscriptionMonthlyCents?: number }} [opts={}]
 */
export function getDashboardSummary(db, workspaceId, opts = {}) {
  const workspace = requireWorkspace(db, workspaceId);
  const asOfDate = resolveIsoDate(opts?.asOfDate, 'asOfDate');
  const thresholds = workspaceThresholds(workspace);

  const lastRunRow = rowToObj(
    db.prepare('SELECT created_at FROM audit_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1').get(workspaceId),
  );
  const vendorRows = rowsToArr(
    db.prepare('SELECT * FROM vendors WHERE workspace_id = ? ORDER BY name ASC').all(workspaceId),
  );
  /** @type {Map<string, Record<string, any>>} */
  const vendorsById = new Map();
  for (const v of vendorRows) {
    vendorsById.set(String(v.id), v);
  }

  const findingRows = rowsToArr(db.prepare(`
    SELECT * FROM audit_findings
    WHERE workspace_id = ? AND rule_code NOT IN ('WIN-ALERT', 'REC-TRACK')
  `).all(workspaceId));

  // WIN-ALERT enriches existing findings in memory — never duplicates dollar rows.
  const { enrichedFindings, windowAlerts } = applyClaimWindows(
    findingRows,
    vendorsById,
    asOfDate,
    thresholds,
  );

  // Spend billed per vendor & total billed.
  const vendorSpendRows = rowsToArr(db.prepare(`
    SELECT vendor_id, COALESCE(SUM(billed_cents), 0) AS total_billed
    FROM invoice_lines
    WHERE workspace_id = ?
    GROUP BY vendor_id
  `).all(workspaceId));
  /** @type {Map<string, number>} */
  const billedByVendor = new Map();
  let totalBilledCents = 0;
  for (const sr of vendorSpendRows) {
    const amt = toInt(sr.total_billed);
    billedByVendor.set(String(sr.vendor_id), amt);
    totalBilledCents += amt;
  }

  const taxRow = rowToObj(db.prepare(`
    SELECT COALESCE(SUM(billed_cents), 0) AS total_tax_excluded
    FROM invoice_lines
    WHERE workspace_id = ?
      AND (
        UPPER(COALESCE(charge_type, '')) = 'TAX'
        OR UPPER(COALESCE(charge_code, '')) IN ('TAX', 'VAT', 'GST', 'CGST', 'SGST', 'IGST', 'HST', 'DUTY', 'SALES_TAX')
      )
  `).get(workspaceId));
  const totalTaxExcludedCents = toInt(taxRow?.total_tax_excluded);

  // Monthly spend from invoices joined with invoice_lines.
  const monthlySpendRows = rowsToArr(db.prepare(`
    SELECT SUBSTR(i.invoice_date, 1, 7) AS month,
           COALESCE(SUM(il.billed_cents), 0) AS billed_cents
    FROM invoice_lines il
    INNER JOIN invoices i ON i.id = il.invoice_id AND i.workspace_id = il.workspace_id
    WHERE il.workspace_id = ?
    GROUP BY SUBSTR(i.invoice_date, 1, 7)
  `).all(workspaceId));

  /** @type {Map<string, { month: string, billedCents: number, varianceCents: number, creditedCents: number }>} */
  const trendMap = new Map();
  const ensureMonth = (month) => {
    const key = (typeof month === 'string' && /^\d{4}-\d{2}$/.test(month)) ? month : asOfDate.slice(0, 7);
    if (!trendMap.has(key)) {
      trendMap.set(key, { month: key, billedCents: 0, varianceCents: 0, creditedCents: 0 });
    }
    return trendMap.get(key);
  };

  for (const ms of monthlySpendRows) {
    if (!ms.month) {
      continue;
    }
    const entry = ensureMonth(String(ms.month));
    entry.billedCents += toInt(ms.billed_cents);
  }

  // Aggregate vendor variance/open/critical counts cleanly.
  /** @type {Map<string, { vendorId: string, vendorCode: string, vendorName: string, vendorType: string, billedCents: number, varianceCents: number, count: number, openCount: number, criticalCount: number }>} */
  const vendorRollupMap = new Map();
  for (const [vid, v] of vendorsById.entries()) {
    vendorRollupMap.set(vid, {
      vendorId: vid,
      vendorCode: String(v.code || ''),
      vendorName: String(v.name || ''),
      vendorType: String(v.vendor_type || 'parcel'),
      billedCents: billedByVendor.get(vid) || 0,
      varianceCents: 0,
      count: 0,
      openCount: 0,
      criticalCount: 0,
    });
  }

  for (const ef of enrichedFindings) {
    const vid = String(ef.vendor_id);
    const varianceCents = toInt(ef.variance_cents);
    const status = String(ef.status || 'OPEN').toUpperCase();
    const bucket = String(ef.windowBucket || 'OPEN').toUpperCase();
    const credited = status === 'CREDITED' ? toInt(ef.credited_cents) : 0;

    const monthEntry = ensureMonth(String(ef.invoice_date || '').slice(0, 7));
    monthEntry.varianceCents += varianceCents;
    monthEntry.creditedCents += credited;

    const vEntry = vendorRollupMap.get(vid);
    if (vEntry) {
      vEntry.count += 1;
      vEntry.varianceCents += varianceCents;
      if (status === 'OPEN') {
        vEntry.openCount += 1;
        if (bucket === 'CRITICAL') {
          vEntry.criticalCount += 1;
        }
      }
    }
  }

  const byRule = buildRuleSummary(enrichedFindings);
  const byVendor = [...vendorRollupMap.values()]
    .map((entry) => ({
      ...entry,
      errorRatePct: entry.billedCents > 0
        ? Number(((entry.varianceCents * 100) / entry.billedCents).toFixed(2))
        : 0,
    }))
    .sort((a, b) => b.varianceCents - a.varianceCents || a.vendorName.localeCompare(b.vendorName));

  const windowBuckets = WINDOW_BUCKETS.map((bucket) => ({
    bucket,
    count: toInt(windowAlerts.byBucket[bucket]?.count),
    varianceCents: toInt(windowAlerts.byBucket[bucket]?.varianceCents),
  }));

  const monthlyTrend = [...trendMap.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((entry) => ({
      ...entry,
      errorRatePct: entry.billedCents > 0
        ? Number(((entry.varianceCents * 100) / entry.billedCents).toFixed(2))
        : 0,
    }));

  const subscriptionMonthlyCents = opts?.subscriptionMonthlyCents !== undefined && opts.subscriptionMonthlyCents !== null
    ? Math.max(0, toInt(opts.subscriptionMonthlyCents))
    : PRICING_TIERS.starter.monthlyCents;

  const roi = computeRecoveryRoi(enrichedFindings, {
    monthlySpendCents: toInt(workspace.monthly_freight_spend_cents),
    subscriptionMonthlyCents,
    benchmarkContingencyPct: Number(workspace.benchmark_contingency_pct ?? 40.0),
  });

  return {
    isDemo: Boolean(Number(workspace.is_demo)),
    asOfDate,
    lastRunAt: lastRunRow?.created_at ?? null,
    kpis: {
      totalBilledCents,
      totalTaxExcludedCents,
      totalRecoverableCents: roi.activeRecoverableCents,
      totalIdentifiedCents: roi.totalIdentifiedCents,
      openCents: roi.openCents,
      disputedCents: roi.disputedCents,
      creditedCents: roi.creditedCents,
      forfeitedCents: roi.forfeitedCents,
      criticalExpiringCents: windowAlerts.criticalCents,
      criticalCount: windowAlerts.criticalCount,
      findingsCount: enrichedFindings.length,
      contingencyTaxSavedEstimateCents: roi.contingencyFeeSavedCents,
      subscriptionAnnualizedCents: roi.subscriptionAnnualizedCents,
      netRoiCents: roi.netRoiCents,
    },
    byRule,
    byVendor,
    windowBuckets,
    monthlyTrend,
    roi,
  };
}

/**
 * Retrieve live claim-window countdown alerts for OPEN findings, optionally
 * filtered to a single window bucket (`EXPIRED | CRITICAL | URGENT | SOON | OPEN`).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {{ asOfDate?: string, bucket?: string }} [opts={}]
 */
export function getClaimAlerts(db, workspaceId, opts = {}) {
  const workspace = requireWorkspace(db, workspaceId);
  const asOfDate = resolveIsoDate(opts?.asOfDate, 'asOfDate');
  const thresholds = workspaceThresholds(workspace);

  let bucketFilter = null;
  if (opts?.bucket !== undefined && opts.bucket !== null && String(opts.bucket).trim() !== '') {
    const candidate = String(opts.bucket).trim().toUpperCase();
    if (!VALID_WINDOW_BUCKETS.has(candidate)) {
      throw new AppError('VALIDATION_ERROR', 400, `Invalid window bucket: ${opts.bucket}`, {
        allowed: [...WINDOW_BUCKETS],
      });
    }
    bucketFilter = candidate;
  }

  const vendorRows = rowsToArr(
    db.prepare('SELECT * FROM vendors WHERE workspace_id = ?').all(workspaceId),
  );
  /** @type {Map<string, Record<string, any>>} */
  const vendorsById = new Map();
  for (const v of vendorRows) {
    vendorsById.set(String(v.id), v);
  }

  const openRows = rowsToArr(db.prepare(`
    SELECT f.*,
           v.code AS vendor_code,
           v.name AS vendor_name,
           v.vendor_type AS vendor_type,
           i.invoice_number AS invoice_number
    FROM audit_findings f
    LEFT JOIN vendors v ON v.id = f.vendor_id AND v.workspace_id = f.workspace_id
    LEFT JOIN invoices i ON i.id = f.invoice_id AND i.workspace_id = f.workspace_id
    WHERE f.workspace_id = ?
      AND f.status = 'OPEN'
      AND f.rule_code NOT IN ('WIN-ALERT', 'REC-TRACK')
  `).all(workspaceId));

  const { enrichedFindings, windowAlerts } = applyClaimWindows(
    openRows,
    vendorsById,
    asOfDate,
    thresholds,
  );

  const filtered = bucketFilter
    ? enrichedFindings.filter((f) => f.windowBucket === bucketFilter)
    : enrichedFindings;

  filtered.sort((a, b) => (
    toInt(a.daysRemaining) - toInt(b.daysRemaining)
    || toInt(b.variance_cents) - toInt(a.variance_cents)
    || String(a.id).localeCompare(String(b.id))
  ));

  return {
    asOfDate,
    totalsByBucket: windowAlerts.byBucket,
    items: filtered.map((row) => toFindingDto(row, {
      claimDeadlineDate: row.claimDeadlineDate,
      daysRemaining: row.daysRemaining,
      windowBucket: row.windowBucket,
      windowAlert: row.windowAlert,
    })),
  };
}

/**
 * Aggregate open, critical expiring, and credited recovery metrics across all
 * workspaces owned by `userId` (Agency / Fractional CFO rollup).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {{ asOfDate?: string }} [opts={}]
 */
export function getAgencyRollup(db, userId, opts = {}) {
  assertDb(db);
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'userId is required.');
  }
  const asOfDate = resolveIsoDate(opts?.asOfDate, 'asOfDate');

  const workspaceRows = rowsToArr(db.prepare(`
    SELECT * FROM workspaces
    WHERE owner_user_id = ?
    ORDER BY is_demo ASC, name ASC, created_at ASC
  `).all(userId));

  const vendorsStmt = db.prepare('SELECT * FROM vendors WHERE workspace_id = ?');
  const findingsStmt = db.prepare(`
    SELECT * FROM audit_findings
    WHERE workspace_id = ? AND rule_code NOT IN ('WIN-ALERT', 'REC-TRACK')
  `);
  const lastRunStmt = db.prepare(`
    SELECT created_at FROM audit_runs
    WHERE workspace_id = ?
    ORDER BY created_at DESC LIMIT 1
  `);

  let totalOpenCents = 0;
  let totalCriticalCents = 0;
  let totalCreditedCents = 0;

  const workspaces = workspaceRows.map((ws) => {
    const wsId = String(ws.id);
    const thresholds = workspaceThresholds(ws);

    const vendorRows = rowsToArr(vendorsStmt.all(wsId));
    /** @type {Map<string, Record<string, any>>} */
    const vendorsById = new Map();
    for (const v of vendorRows) {
      vendorsById.set(String(v.id), v);
    }

    const findingRows = rowsToArr(findingsStmt.all(wsId));
    const { enrichedFindings, windowAlerts } = applyClaimWindows(
      findingRows,
      vendorsById,
      asOfDate,
      thresholds,
    );

    const roi = computeRecoveryRoi(enrichedFindings, {
      monthlySpendCents: toInt(ws.monthly_freight_spend_cents),
      subscriptionMonthlyCents: PRICING_TIERS.agency.monthlyCents,
      benchmarkContingencyPct: Number(ws.benchmark_contingency_pct ?? 40.0),
    });

    const lastRunRow = rowToObj(lastRunStmt.get(wsId));

    totalOpenCents += roi.openCents;
    totalCriticalCents += windowAlerts.criticalCents;
    totalCreditedCents += roi.creditedCents;

    return {
      workspaceId: wsId,
      slug: ws.slug,
      name: ws.name,
      isDemo: Boolean(Number(ws.is_demo)),
      openCents: roi.openCents,
      disputedCents: roi.disputedCents,
      criticalCount: windowAlerts.criticalCount,
      criticalCents: windowAlerts.criticalCents,
      creditedCents: roi.creditedCents,
      forfeitedCents: roi.forfeitedCents,
      findingsCount: enrichedFindings.length,
      lastRunAt: lastRunRow?.created_at ?? null,
    };
  });

  return {
    asOfDate,
    workspacesCount: workspaces.length,
    totalOpenCents,
    totalCriticalCents,
    totalCreditedCents,
    workspaces,
  };
}
