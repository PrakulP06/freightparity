/**
 * FreightParity — Authoritative Configuration, Catalogs, Pricing & Error Definitions
 *
 * Pure ESM, zero external dependencies.
 */

import path from 'node:path';
import {
  MAX_ARCHIVE_ENTRY_BYTES_DEFAULT,
  MAX_ARCHIVE_TOTAL_BYTES_DEFAULT,
  MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT,
  MAX_UPLOAD_BYTES_DEFAULT,
  SUPPORTED_CURRENCIES,
} from './contracts.js';

export { SUPPORTED_CURRENCIES };

/** @type {string} */
export const APP_VERSION = '1.0.0';

/**
 * Static, test-safe Ed25519 SPKI public key PEM placeholder used for offline FP1.*
 * license verification when LICENSE_PUBLIC_KEY_PEM is not provided.
 * No corresponding private key is stored or distributed in this repository.
 * Vendor deployments MUST override via env var LICENSE_PUBLIC_KEY_PEM.
 * @type {string}
 */
export const DEFAULT_EMBEDDED_PUBKEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAlbU5sKCgYTgwYdihXIOkNRhHQulNDxeOZ1qHUPkT8nU=',
  '-----END PUBLIC KEY-----',
  '',
].join('\n');

/**
 * Recursively freeze an object graph so exported catalogs remain immutable at runtime.
 * @template T
 * @param {T} obj
 * @returns {Readonly<T>}
 */
function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

/**
 * Canonical REST API & engine error codes.
 */
export const ERROR_CODES = deepFreeze({
  VALIDATION_ERROR: { status: 400, message: 'Invalid request parameters or payload.' },
  INVALID_NUMBER: { status: 400, message: 'Invalid numeric or currency value.' },
  BAD_IMPORT_FORMAT: { status: 400, message: 'Unable to parse CSV, TSV, JSON, or EDI-210 payload.' },
  INVALID_TRANSITION: { status: 400, message: 'Disallowed status transition for this record.' },
  INVALID_LICENSE_KEY: { status: 400, message: 'Malformed, tampered, or expired FP1 license key.' },
  UNAUTHORIZED: { status: 401, message: 'Authentication required.' },
  INVALID_CREDENTIALS: { status: 401, message: 'Invalid email or password.' },
  INVALID_WEBHOOK_SIGNATURE: { status: 401, message: 'Missing, invalid, or replayed webhook signature.' },
  CSRF_FAILED: { status: 403, message: 'CSRF verification failed.' },
  ENTITLEMENT_REQUIRED: { status: 403, message: 'Active plan does not include this feature or limit.' },
  HISTORY_WINDOW_EXCEEDED: { status: 403, message: 'Invoice date range exceeds the active plan history window.' },
  DEMO_ONLY_ACTION: { status: 403, message: 'This action is restricted to synthetic demo workspaces.' },
  NOT_FOUND: { status: 404, message: 'Requested resource was not found.' },
  WORKSPACE_NOT_FOUND: { status: 404, message: 'Workspace not found or access denied.' },
  CONFLICT: { status: 409, message: 'A record with the same unique identifier already exists.' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'Request body exceeds the maximum upload size limit.' },
  RATE_LIMITED: { status: 429, message: 'Too many requests. Please wait before retrying.' },
  INTERNAL_ERROR: { status: 500, message: 'An unexpected internal server error occurred.' },
  BILLING_PROVIDER_DISABLED: { status: 503, message: 'Billing provider is not configured on this instance.' },
});

/**
 * Structured application error serializing cleanly to `{ error, code, details? }`.
 */
export class AppError extends Error {
  /**
   * Supported call signatures:
   *   new AppError(code)
   *   new AppError(code, status)
   *   new AppError(code, message)
   *   new AppError(code, status, details)
   *   new AppError(code, message, details)
   *   new AppError(code, status, message, details)
   *   new AppError(code, message, status, details)
   *
   * @param {string} code
   * @param {string | number | Record<string, unknown>} [arg2]
   * @param {string | number | Record<string, unknown>} [arg3]
   * @param {Record<string, unknown>} [arg4]
   */
  constructor(code, arg2, arg3, arg4) {
    const resolvedCode = typeof code === 'string' && code.length > 0 ? code : 'INTERNAL_ERROR';
    const def = ERROR_CODES[resolvedCode] || ERROR_CODES.INTERNAL_ERROR;
    let message = def.message;
    let status = def.status;
    let details;

    if (typeof arg2 === 'number') {
      status = arg2;
      if (typeof arg3 === 'string' && arg3.length > 0) {
        message = arg3;
        details = arg4;
      } else if (arg3 && typeof arg3 === 'object') {
        details = arg3;
      }
    } else if (typeof arg2 === 'string') {
      if (arg2.length > 0) {
        message = arg2;
      }
      if (typeof arg3 === 'number') {
        status = arg3;
        details = arg4;
      } else if (arg3 && typeof arg3 === 'object') {
        details = arg3;
      }
    } else if (arg2 && typeof arg2 === 'object') {
      details = arg2;
      if (typeof arg3 === 'number') {
        status = arg3;
      }
    }

    super(message);
    this.name = 'AppError';
    this.code = resolvedCode;
    this.status = Number.isInteger(status) ? status : def.status;
    this.statusCode = this.status;
    if (details && typeof details === 'object' && Object.keys(details).length > 0) {
      this.details = details;
    }
  }

  /** @returns {{ error: string, code: string, details?: Record<string, unknown> }} */
  toJSON() {
    const payload = { error: this.message, code: this.code };
    if (this.details !== undefined) {
      payload.details = this.details;
    }
    return payload;
  }
}

/**
 * Authoritative flat-fee pricing & entitlement matrix (integer cents, [Estimate]).
 * Matches docs/ARCHITECTURE.md §4.2.
 */
export const PRICING_TIERS = deepFreeze({
  free_preview: {
    tierId: 'free_preview',
    rank: 0,
    label: 'Free',
    monthlyCents: 0,
    annualCents: 0,
    oneTimeCents: 0,
    maxWorkspaces: 1,
    maxVendorsPerWorkspace: 2,
    historyDays: 31,
    edi210: false,
    exports: false,
    whiteLabel: false,
    cliCron: false,
    agencyRollup: false,
    isEstimate: false,
    notes: 'Try the app free with sample data or a 1-month preview.',
  },
  audit_pack: {
    tierId: 'audit_pack',
    rank: 1,
    label: 'One-Time Audit Pack',
    monthlyCents: 0,
    annualCents: 0,
    oneTimeCents: 34900,
    maxWorkspaces: 1,
    maxVendorsPerWorkspace: null,
    historyDays: 365,
    edi210: true,
    exports: true,
    whiteLabel: false,
    cliCron: false,
    agencyRollup: false,
    isEstimate: false,
    notes: 'One-time 12-month catch-up audit: unlimited carriers, EDI-210 & full exports.',
  },
  starter: {
    tierId: 'starter',
    rank: 2,
    label: 'Basic',
    monthlyCents: 2000,
    annualCents: 20000,
    oneTimeCents: 0,
    maxWorkspaces: 1,
    maxVendorsPerWorkspace: 3,
    historyDays: null,
    edi210: false,
    exports: true,
    whiteLabel: false,
    cliCron: false,
    agencyRollup: false,
    isEstimate: false,
    notes: '1 workspace, up to 3 carriers or 3PLs, unlimited history & dispute exports.',
  },
  growth: {
    tierId: 'growth',
    rank: 3,
    label: 'Pro',
    monthlyCents: 4900,
    annualCents: 49000,
    oneTimeCents: 0,
    maxWorkspaces: 3,
    maxVendorsPerWorkspace: null,
    historyDays: null,
    edi210: true,
    exports: true,
    whiteLabel: false,
    cliCron: true,
    agencyRollup: false,
    isEstimate: false,
    notes: 'Up to 3 workspaces, unlimited carriers/3PLs, EDI-210 & automated alerts.',
  },
  agency: {
    tierId: 'agency',
    rank: 4,
    label: 'Agency',
    monthlyCents: 9900,
    annualCents: 99000,
    oneTimeCents: 0,
    maxWorkspaces: null,
    maxVendorsPerWorkspace: null,
    historyDays: null,
    edi210: true,
    exports: true,
    whiteLabel: true,
    cliCron: true,
    agencyRollup: true,
    isEstimate: false,
    notes: 'Unlimited client workspaces, custom report branding & multi-client overview.',
  },
});

/**
 * Deterministic rule catalog covering all 14 dollar-bearing rules across Modules 1–7,
 * plus metadata-only descriptors for Module 8 (WIN-ALERT) and Module 9 (REC-TRACK).
 *
 * INVARIANT: WIN-ALERT enriches findings with claim_deadline_date, days_remaining, and
 * window_bucket — it NEVER inserts duplicate dollar-bearing rows into audit_findings.
 */
export const RULE_CATALOG = deepFreeze([
  // --- Module 1: Duplicates / Double-Bills ---
  {
    ruleCode: 'DUP-001',
    ruleModule: 1,
    vendorTypes: ['parcel', 'ltl', '3pl'],
    title: 'Exact Duplicate Shipment / Tracking',
    shortLabel: 'Duplicate Tracking',
    description: 'Detects identical tracking, PRO, or shipment charges billed more than once on the same or separate invoices.',
    defaultSeverity: 'HIGH',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },
  {
    ruleCode: 'DUP-002',
    ruleModule: 1,
    vendorTypes: ['3pl', 'parcel', 'ltl'],
    title: 'Split-Invoice Duplicate Line Fee',
    shortLabel: 'Split Duplicate Fee',
    description: 'Detects identical order/reference and charge-code fees billed repeatedly across split invoices or batches.',
    defaultSeverity: 'HIGH',
    claimWindowField: 'prepayWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },

  // --- Module 2: Parcel Rate-Card & Money-Back Guarantee ---
  {
    ruleCode: 'PAR-RATE',
    ruleModule: 2,
    vendorTypes: ['parcel'],
    title: 'Parcel Rate-Card & Fuel Drift',
    shortLabel: 'Parcel Rate-Card',
    description: 'Reconciles billed base freight, discount percentage, minimum charge, and fuel surcharge against effective-dated rate cards.',
    defaultSeverity: 'MEDIUM',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },
  {
    ruleCode: 'PAR-MBG',
    ruleModule: 2,
    vendorTypes: ['parcel'],
    title: 'Late Delivery MBG Refund',
    shortLabel: 'MBG Late Delivery',
    description: 'Flags guaranteed parcel deliveries arriving after the promised date. Skipped automatically when vendors.mbg_waived = 1.',
    defaultSeverity: 'HIGH',
    claimWindowField: 'mbgWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },

  // --- Module 3: DIM Weight vs. SKU Box Master ---
  {
    ruleCode: 'PAR-DIM',
    ruleModule: 3,
    vendorTypes: ['parcel'],
    title: 'DIM Weight vs. SKU Master',
    shortLabel: 'DIM Weight',
    description: 'Compares carrier-scanned box dimensions and DIM divisor (e.g., 139 vs. 166) against SKU master dimensions and actual weight.',
    defaultSeverity: 'MEDIUM',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },

  // --- Module 4: Accessorial / Dock Guard ---
  {
    ruleCode: 'ACC-RESI',
    ruleModule: 4,
    vendorTypes: ['parcel', 'ltl'],
    title: 'Residential Surcharge on Commercial Dock',
    shortLabel: 'Bogus Residential',
    description: 'Flags residential delivery surcharges billed on addresses verified as COMMERCIAL_DOCK in the address book.',
    defaultSeverity: 'MEDIUM',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },
  {
    ruleCode: 'ACC-LIFT',
    ruleModule: 4,
    vendorTypes: ['ltl', 'parcel'],
    title: 'Unauthorized Liftgate Surcharge',
    shortLabel: 'Liftgate Guard',
    description: 'Flags liftgate delivery fees not authorized on the signed BOL or not required by the verified destination address.',
    defaultSeverity: 'MEDIUM',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },
  {
    ruleCode: 'ACC-AUTH',
    ruleModule: 4,
    vendorTypes: ['ltl', 'parcel', '3pl'],
    title: 'Unapproved or Over-Schedule Accessorial',
    shortLabel: 'Accessorial Cap',
    description: 'Flags excluded, unapproved, or over-cap accessorial charges relative to contracted rate-card accessorial schedules.',
    defaultSeverity: 'MEDIUM',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },

  // --- Module 5: 3PL Pick / Kit Double-Count ---
  {
    ruleCode: '3PL-PICK',
    ruleModule: 5,
    vendorTypes: ['3pl'],
    title: '3PL Pick Fee / Order Mismatch',
    shortLabel: '3PL Pick Fee',
    description: 'Catches cancelled/void orders billed as shipped, single-SKU orders billed as multi-pick, and pick-fee variances vs. rate cards.',
    defaultSeverity: 'HIGH',
    claimWindowField: 'prepayWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },
  {
    ruleCode: '3PL-KIT',
    ruleModule: 5,
    vendorTypes: ['3pl'],
    title: 'Kit / Bundle Double-Count',
    shortLabel: 'Kit Double-Count',
    description: 'Detects pre-assembled kits billed as both parent SKU pick and separate child component picks against SKU BOM definitions.',
    defaultSeverity: 'HIGH',
    claimWindowField: 'prepayWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },

  // --- Module 6: 3PL Storage / Ghost VAS ---
  {
    ruleCode: '3PL-STOR',
    ruleModule: 6,
    vendorTypes: ['3pl'],
    title: '3PL Storage Over-Billing',
    shortLabel: '3PL Storage',
    description: 'Reconciles billed pallet, bin, or cubic-foot storage quantities and unit rates against ground-truth WMS storage snapshots.',
    defaultSeverity: 'MEDIUM',
    claimWindowField: 'prepayWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },
  {
    ruleCode: '3PL-VAS',
    ruleModule: 6,
    vendorTypes: ['3pl'],
    title: 'Ghost or Unmatched VAS Fee',
    shortLabel: 'Ghost VAS',
    description: 'Flags value-added service charges (labeling, kitting, rework) lacking a matching WMS work order reference or exceeding schedule rates.',
    defaultSeverity: 'MEDIUM',
    claimWindowField: 'prepayWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },

  // --- Module 7: LTL Re-Weigh / NMFC Class ---
  {
    ruleCode: 'LTL-REWT',
    ruleModule: 7,
    vendorTypes: ['ltl'],
    title: 'LTL Re-Weigh Over Signed BOL',
    shortLabel: 'LTL Re-Weigh',
    description: 'Flags post-delivery carrier re-weighs exceeding signed BOL weight beyond configured lb/% tolerances.',
    defaultSeverity: 'HIGH',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },
  {
    ruleCode: 'LTL-CLSS',
    ruleModule: 7,
    vendorTypes: ['ltl'],
    title: 'LTL NMFC Re-Class vs. Density & BOL',
    shortLabel: 'NMFC Re-Class',
    description: 'Flags freight-class upgrades conflicting with signed BOL NMFC class or calculated cubic-density class guidelines.',
    defaultSeverity: 'HIGH',
    claimWindowField: 'disputeWindowDays',
    emitsFindings: true,
    isMetadata: false,
  },

  // --- Module 8: Metadata-Only Claim-Window Enrichment (NO duplicate dollar rows) ---
  {
    ruleCode: 'WIN-ALERT',
    ruleModule: 8,
    vendorTypes: ['parcel', 'ltl', '3pl'],
    title: 'Claim-Window Cliff Metadata',
    shortLabel: 'Window Cliffs',
    description: 'Enriches Module 1–7 findings with claim_deadline_date, days_remaining, and window_bucket (EXPIRED, CRITICAL, URGENT, SOON, OPEN).',
    defaultSeverity: 'CRITICAL',
    claimWindowField: null,
    emitsFindings: false,
    isMetadata: true,
    metadataNote: 'Metadata enrichment only — NEVER inserts duplicate dollar-bearing rows into audit_findings.',
  },

  // --- Module 9: Metadata-Only Recovery ROI Ledger ---
  {
    ruleCode: 'REC-TRACK',
    ruleModule: 9,
    vendorTypes: ['parcel', 'ltl', '3pl'],
    title: 'Recovery & ROI Ledger Metadata',
    shortLabel: 'Recovery Ledger',
    description: 'Tracks disposition lifecycle (OPEN -> DISPUTED -> CREDITED | REJECTED | WAIVED) and computes flat-fee vs. contingency ROI rollups.',
    defaultSeverity: 'LOW',
    claimWindowField: null,
    emitsFindings: false,
    isMetadata: true,
    metadataNote: 'Lifecycle and ROI rollup metadata only — never creates duplicate dollar-bearing rows in audit_findings.',
  },
]);

/**
 * Default vendor policy profiles by vendor_type (docs/ARCHITECTURE.md §5.2 & §7.3).
 */
export const DEFAULT_VENDOR_POLICIES = deepFreeze({
  parcel: {
    vendorType: 'parcel',
    paymentTermsDays: 30,
    disputeWindowDays: 180,
    mbgWindowDays: 15,
    damageWindowDays: 60,
    prepayWindowDays: 14,
    mbgWaived: false,
    dimDivisor: 139,
    weightToleranceLb: 0.5,
    weightTolerancePct: 2.0,
    storageBillingBasis: 'avg',
    requireAccessorialApproval: true,
  },
  ltl: {
    vendorType: 'ltl',
    paymentTermsDays: 30,
    disputeWindowDays: 180,
    mbgWindowDays: 15,
    damageWindowDays: 60,
    prepayWindowDays: 14,
    mbgWaived: true,
    dimDivisor: 139,
    weightToleranceLb: 10.0,
    weightTolerancePct: 2.0,
    storageBillingBasis: 'avg',
    requireAccessorialApproval: true,
  },
  '3pl': {
    vendorType: '3pl',
    paymentTermsDays: 30,
    disputeWindowDays: 30,
    mbgWindowDays: 15,
    damageWindowDays: 60,
    prepayWindowDays: 14,
    mbgWaived: true,
    dimDivisor: 139,
    weightToleranceLb: 1.0,
    weightTolerancePct: 2.0,
    storageBillingBasis: 'avg',
    requireAccessorialApproval: true,
  },
});

/**
 * Standard 18-tier NMFC density-based freight class guideline table.
 * Intervals are half-open: minPcf <= densityPcf < maxPcf.
 */
export const NMFC_DENSITY_CLASS_TABLE = deepFreeze([
  { minPcf: 0, maxPcf: 1, nmfcClass: 500 },
  { minPcf: 1, maxPcf: 2, nmfcClass: 400 },
  { minPcf: 2, maxPcf: 3, nmfcClass: 300 },
  { minPcf: 3, maxPcf: 4, nmfcClass: 250 },
  { minPcf: 4, maxPcf: 5, nmfcClass: 200 },
  { minPcf: 5, maxPcf: 6, nmfcClass: 175 },
  { minPcf: 6, maxPcf: 7, nmfcClass: 150 },
  { minPcf: 7, maxPcf: 8, nmfcClass: 125 },
  { minPcf: 8, maxPcf: 9, nmfcClass: 110 },
  { minPcf: 9, maxPcf: 10.5, nmfcClass: 100 },
  { minPcf: 10.5, maxPcf: 12, nmfcClass: 92.5 },
  { minPcf: 12, maxPcf: 13.5, nmfcClass: 85 },
  { minPcf: 13.5, maxPcf: 15, nmfcClass: 77.5 },
  { minPcf: 15, maxPcf: 22.5, nmfcClass: 70 },
  { minPcf: 22.5, maxPcf: 30, nmfcClass: 65 },
  { minPcf: 30, maxPcf: 35, nmfcClass: 60 },
  { minPcf: 35, maxPcf: 50, nmfcClass: 55 },
  { minPcf: 50, maxPcf: Infinity, nmfcClass: 50 },
]);

/**
 * Parse a non-empty environment string as a bounded integer, else return fallback.
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function parseIntEnv(raw, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const str = String(raw).trim();
  if (!/^-?\d+$/.test(str)) {
    return fallback;
  }
  const parsed = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

/**
 * Parse a boolean environment variable.
 * @param {string | undefined} raw
 * @param {boolean} fallback
 * @returns {boolean}
 */
function parseBoolEnv(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }
  return fallback;
}

/**
 * Parse a JSON object mapping string keys to string values (price/variant IDs).
 * @param {string | undefined} raw
 * @returns {Record<string, string>}
 */
function parseStringMapJson(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return {};
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    /** @type {Record<string, string>} */
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        out[k] = v.trim();
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        out[k] = String(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Normalize single-line escaped PEM environment values into multi-line PEM text.
 * @param {string | undefined} raw
 * @returns {string}
 */
function normalizePemEnv(raw) {
  if (raw === undefined || raw === null) {
    return '';
  }
  const trimmed = String(raw).trim();
  if (trimmed.length === 0) {
    return '';
  }
  return trimmed.replace(/\\n/g, '\n');
}

const VALID_NODE_ENVS = new Set(['development', 'production', 'test']);
const VALID_LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error', 'silent']);
const VALID_LOG_FORMATS = new Set(['json', 'pretty']);
const VALID_COOKIE_SECURE = new Set(['auto', 'true', 'false']);

/**
 * Load and validate runtime configuration from environment variables.
 * Never mutates process.env.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env=process.env]
 */
export function loadConfig(env = process.env) {
  const source = env || {};

  const rawEnv = String(source.NODE_ENV || 'development').trim().toLowerCase();
  const nodeEnv = VALID_NODE_ENVS.has(rawEnv) ? rawEnv : 'development';

  const host = String(source.HOST || '127.0.0.1').trim() || '127.0.0.1';
  const port = parseIntEnv(source.PORT, 4310, 0, 65535);

  const rawDataDir = String(source.DATA_DIR || './data').trim() || './data';
  const dataDir = path.resolve(rawDataDir);

  const rawDbPath = String(source.DB_PATH || './data/app.sqlite').trim() || './data/app.sqlite';
  const dbPath = rawDbPath === ':memory:' ? ':memory:' : path.resolve(rawDbPath);

  const rawExportDir = String(source.EXPORT_DIR || '').trim();
  const exportDir = rawExportDir ? path.resolve(rawExportDir) : path.resolve(dataDir, 'exports');

  const sessionTtlHours = parseIntEnv(source.SESSION_TTL_HOURS, 168, 1, 8760);
  const demoSessionTtlHours = parseIntEnv(source.DEMO_SESSION_TTL_HOURS, 24, 1, 720);
  const maxUploadBytes = parseIntEnv(source.MAX_UPLOAD_BYTES, MAX_UPLOAD_BYTES_DEFAULT, 1024, 250 * 1024 * 1024);
  const maxArchiveBytes = parseIntEnv(source.MAX_ARCHIVE_BYTES, MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT, 1024 * 1024, 250 * 1024 * 1024);
  const maxArchiveEntryBytes = parseIntEnv(source.MAX_ARCHIVE_ENTRY_BYTES, MAX_ARCHIVE_ENTRY_BYTES_DEFAULT, 1024 * 1024, 250 * 1024 * 1024);
  const maxArchiveTotalBytes = parseIntEnv(source.MAX_ARCHIVE_TOTAL_BYTES, MAX_ARCHIVE_TOTAL_BYTES_DEFAULT, 1024 * 1024, 500 * 1024 * 1024);
  const auditDefaultToleranceCents = parseIntEnv(source.AUDIT_DEFAULT_TOLERANCE_CENTS, 5, 0, 1000000);
  const criticalWindowDays = parseIntEnv(source.CRITICAL_WINDOW_DAYS, 3, 0, 365);

  const rawLogLevel = String(source.LOG_LEVEL || 'info').trim().toLowerCase();
  const logLevel = VALID_LOG_LEVELS.has(rawLogLevel) ? rawLogLevel : 'info';

  const defaultLogFormat = nodeEnv === 'development' ? 'pretty' : 'json';
  const rawLogFormat = String(source.LOG_FORMAT || '').trim().toLowerCase();
  const logFormat = VALID_LOG_FORMATS.has(rawLogFormat) ? rawLogFormat : defaultLogFormat;

  const trustProxy = parseBoolEnv(source.TRUST_PROXY, false);

  const rawCookieSecure = String(source.COOKIE_SECURE || 'auto').trim().toLowerCase();
  const cookieSecure = VALID_COOKIE_SECURE.has(rawCookieSecure) ? rawCookieSecure : 'auto';

  const publicBaseUrl = (String(source.PUBLIC_BASE_URL || `http://${host}:${port}`).trim() || 'http://127.0.0.1:4310')
    .replace(/\/+$/, '');

  const rateLimitEnabled = parseBoolEnv(source.RATE_LIMIT_ENABLED, nodeEnv !== 'test');
  const rateLimitAuthMax = parseIntEnv(source.RATE_LIMIT_AUTH_MAX, 20, 1, 10000);
  const rateLimitPreviewMax = parseIntEnv(source.RATE_LIMIT_PREVIEW_MAX, 30, 1, 10000);
  const rateLimitWindowMs = parseIntEnv(source.RATE_LIMIT_WINDOW_MS, 60000, 1000, 3600000);
  const allowLocalAutoOwner = parseBoolEnv(source.ALLOW_LOCAL_AUTO_OWNER, false);

  const dodoCheckoutUrl = String(source.DODO_CHECKOUT_URL || '').trim();
  const dodoWebhookSecret = String(source.DODO_WEBHOOK_SECRET || '').trim();
  const dodoApiKey = String(source.DODO_API_KEY || '').trim();
  const rawDodoApiBase = String(source.DODO_API_BASE || '').trim().replace(/\/+$/, '');
  let dodoApiBase = 'https://live.dodopayments.com';
  if (rawDodoApiBase) {
    try {
      const parsedBase = new URL(rawDodoApiBase);
      const isHttps = parsedBase.protocol === 'https:';
      const isLocalDevHttp = parsedBase.protocol === 'http:' && nodeEnv !== 'production' &&
        (parsedBase.hostname === '127.0.0.1' || parsedBase.hostname === 'localhost');
      if (isHttps || isLocalDevHttp) {
        dodoApiBase = parsedBase.origin + parsedBase.pathname.replace(/\/+$/, '');
      }
    } catch {
      // Ignore invalid URL and retain safe default live endpoint
    }
  }
  const dodoProductIds = parseStringMapJson(source.DODO_PRODUCT_IDS_JSON);

  const notifyWebhookUrl = String(source.NOTIFY_WEBHOOK_URL || '').trim();
  const resendApiKey = String(source.RESEND_API_KEY || '').trim();
  const googleClientId = String(source.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = String(source.GOOGLE_CLIENT_SECRET || '').trim();
  const emailMxCheckEnabled = parseBoolEnv(source.EMAIL_MX_CHECK_ENABLED, nodeEnv === 'production');
  const smtpUrl = String(source.SMTP_URL || '').trim();
  const notifyFrom = String(source.NOTIFY_FROM || 'noreply@freightparity.local').trim() || 'noreply@freightparity.local';
  const rawNotifyOutboxPath = String(source.NOTIFY_OUTBOX_PATH || '').trim();
  const notifyOutboxPath = rawNotifyOutboxPath ? path.resolve(rawNotifyOutboxPath) : path.resolve(dataDir, 'outbox.jsonl');

  const overridePubKey = normalizePemEnv(source.LICENSE_PUBLIC_KEY_PEM);
  const licensePublicKeyPem = overridePubKey || DEFAULT_EMBEDDED_PUBKEY;
  const licensePrivateKeyPem = normalizePemEnv(source.LICENSE_PRIVATE_KEY_PEM);

  return deepFreeze({
    nodeEnv,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
    isTest: nodeEnv === 'test',
    host,
    port,
    dbPath,
    dataDir,
    exportDir,
    sessionTtlHours,
    demoSessionTtlHours,
    maxUploadBytes,
    maxArchiveBytes,
    maxArchiveEntryBytes,
    maxArchiveTotalBytes,
    auditDefaultToleranceCents,
    criticalWindowDays,
    logLevel,
    logFormat,
    trustProxy,
    cookieSecure,
    publicBaseUrl,
    supportedCurrencies: SUPPORTED_CURRENCIES,
    rateLimitEnabled,
    rateLimitAuthMax,
    rateLimitPreviewMax,
    rateLimitWindowMs,
    allowLocalAutoOwner,
    dodoCheckoutUrl,
    dodoWebhookSecret,
    dodoApiKey,
    dodoApiBase,
    dodoProductIds,
    notifyWebhookUrl,
    resendApiKey,
    googleClientId,
    googleClientSecret,
    emailMxCheckEnabled,
    smtpUrl,
    notifyFrom,
    notifyOutboxPath,
    licensePublicKeyPem,
    licensePrivateKeyPem,
  });
}
