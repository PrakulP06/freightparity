/**
 * FreightParity — Zero-Dependency Node.js v24 HTTP REST Server & Static SPA Host
 *
 * Pure ESM, Node.js built-ins only. Implements every route in `src/contracts.js`
 * (`API_ROUTES`), strict security headers & CSP, loopback Host DNS-rebinding guard,
 * bounded token-bucket rate limiting, streaming upload cap, raw-body webhooks,
 * and tenant-isolated workspace access via `assertWorkspaceAccess` + `db.forOrg`.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  APP_VERSION,
  AppError,
  PRICING_TIERS,
  RULE_CATALOG,
  DEFAULT_VENDOR_POLICIES,
  loadConfig,
} from './config.js';
import {
  CONTRACT_VERSION,
  API_ROUTES,
  CANONICAL_DTO_KEYS,
  CHARGE_TYPES,
  DATASET_TYPES,
  DISCLAIMERS,
  EXPORT_FORMATS,
  FINDING_STATUSES,
  PACKET_STATUSES,
  REPORT_TYPES,
  RULE_CODES,
  SUPPORTED_CURRENCIES,
  VENDOR_TYPES,
  WINDOW_BUCKETS,
  BILLING_PROVIDERS,
  MAX_UPLOAD_BYTES_DEFAULT,
  MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT,
  SUPPORTED_UPLOAD_EXTENSIONS,
} from './contracts.js';
import {
  openDatabase,
  closeDatabase,
  newId,
  nowIso,
  todayUtc,
  rowToObj,
  rowsToArr,
  withTransaction,
  recordAuditEvent,
  listAuditEvents,
  purgeWorkspaceData,
  exportWorkspaceToSqliteFile,
} from './db.js';
import {
  registerUser,
  loginUser,
  createDemoSession,
  revokeSession,
  requireAuth,
  assertWorkspaceAccess,
  verifyCsrf,
  buildSessionCookie,
  buildClearSessionCookie,
  requestPasswordReset,
  confirmPasswordReset,
  extractAuthToken,
  pruneExpiredSessions,
  pruneExpiredDemoUsers,
  changePassword,
  requestEmailVerification,
  confirmEmailVerification,
  setupTotp2fa,
  enableTotp2fa,
  disableTotp2fa,
  createGoogleOAuthState,
  consumeGoogleOAuthState,
  loginOrRegisterGoogleUser,
} from './auth.js';
import { checkEmailDeliverability } from './emailCheck.js';
import {
  getEntitlements,
  assertEntitlement,
  assertHistoryWindow,
  activateLicenseKey,
  revokeLicense,
  handleDodoWebhook,
  createCheckoutSession,
} from './billing.js';
import {
  inspectUpload,
  decodeTextBuffer,
  listPresets,
  createCustomPreset,
  updateCustomPreset,
  deleteCustomPreset,
  commitImport,
  deleteImportBatch,
  normalizeAddress,
  parseNumber,
  parseCurrencyToCents,
  parseDateToIso,
} from './engine/core.js';
import {
  runAuditEngine,
  runPreviewAnalysis,
} from './engine/rules.js';
import {
  sanitizeUploadFilename,
  inspectUploadedFile,
  extractZipEntryBuffer,
  readXlsxSheetAsCsv,
} from './engine/archive.js';
import {
  queryFindings,
  getFindingDetail,
  updateFindingDisposition,
  bulkUpdateFindingStatus,
  createDisputePacket,
  listDisputePackets,
  getDisputePacketDetail,
  updateDisputePacket,
  getDashboardSummary,
  getClaimAlerts,
  getAgencyRollup,
} from './engine/remediation.js';
import {
  exportDisputePacket,
  exportReport,
} from './exporters/index.js';
import { seedDemoWorkspace } from './seed.js';
import { createLogger } from './logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const STATIC_MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
});

const VALID_VENDOR_TYPES = new Set(VENDOR_TYPES);
const VALID_STORAGE_BASIS = new Set(['avg', 'peak', 'eom']);
const VALID_ADDRESS_TYPES = new Set(['COMMERCIAL_DOCK', 'RESIDENTIAL', 'LIMITED_ACCESS', 'UNKNOWN']);
const VALID_CURRENCY_SET = new Set(SUPPORTED_CURRENCIES);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Bounded In-Memory Token-Bucket Rate Limiter
// ---------------------------------------------------------------------------

/**
 * Memory-bounded token-bucket rate limiter keyed by client IP + route group.
 * Evicts oldest entries once capacity is reached so memory cannot grow unboundedly.
 */
class BoundedTokenBucketLimiter {
  /**
   * @param {{ maxBuckets?: number }} [opts]
   */
  constructor(opts = {}) {
    this.maxBuckets = Math.max(64, Number(opts.maxBuckets) || 4096);
    /** @type {Map<string, { tokens: number, lastRefillMs: number, windowMs: number, capacity: number }>} */
    this.buckets = new Map();
    this.checksSinceSweep = 0;
  }

  /**
   * Consume 1 token for the given key.
   * @param {string} key
   * @param {number} capacity Max requests per windowMs
   * @param {number} windowMs Window duration in ms
   * @returns {{ allowed: boolean, remaining: number, retryAfterSeconds: number }}
   */
  consume(key, capacity, windowMs) {
    const now = Date.now();
    const safeCap = Math.max(1, Math.floor(capacity));
    const safeWindow = Math.max(1000, Math.floor(windowMs));
    const refillRatePerMs = safeCap / safeWindow;

    let bucket = this.buckets.get(key);
    if (!bucket || bucket.capacity !== safeCap || bucket.windowMs !== safeWindow) {
      bucket = { tokens: safeCap, lastRefillMs: now, windowMs: safeWindow, capacity: safeCap };
    } else {
      const elapsed = Math.max(0, now - bucket.lastRefillMs);
      bucket.tokens = Math.min(safeCap, bucket.tokens + elapsed * refillRatePerMs);
      bucket.lastRefillMs = now;
      // Refresh LRU insertion order
      this.buckets.delete(key);
    }

    let allowed = false;
    let retryAfterSeconds = 0;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      allowed = true;
    } else {
      const deficit = 1 - bucket.tokens;
      retryAfterSeconds = Math.max(1, Math.ceil(deficit / refillRatePerMs / 1000));
    }

    this.buckets.set(key, bucket);

    // Bounded capacity eviction (oldest-first via Map iteration order)
    while (this.buckets.size > this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }

    // Periodic stale sweep
    this.checksSinceSweep += 1;
    if (this.checksSinceSweep >= 512) {
      this.checksSinceSweep = 0;
      for (const [k, b] of this.buckets.entries()) {
        if (now - b.lastRefillMs > b.windowMs * 2) {
          this.buckets.delete(k);
        }
      }
    }

    return {
      allowed,
      remaining: Math.max(0, Math.floor(bucket.tokens)),
      retryAfterSeconds,
    };
  }
}

// ---------------------------------------------------------------------------
// Response, Cookie, Header & Body Helpers
// ---------------------------------------------------------------------------

function safeJsonParse(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function setSecurityHeaders(res, isApi = false) {
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  setSecurityHeaders(res, true);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof AppError) {
    const extra = {};
    if (err.code === 'RATE_LIMITED' && err.details && Number.isFinite(err.details.retryAfterSeconds)) {
      extra['Retry-After'] = String(err.details.retryAfterSeconds);
    }
    return sendJson(res, err.status, err.toJSON(), extra);
  }
  if (err && typeof err === 'object' && typeof err.message === 'string' && /UNIQUE constraint failed/i.test(err.message)) {
    return sendJson(res, 409, { error: 'A record with the same unique identifier already exists.', code: 'CONFLICT' });
  }
  return sendJson(res, 500, { error: 'An unexpected internal server error occurred.', code: 'INTERNAL_ERROR' });
}

function sendText(res, status, contentType, content, extraHeaders = {}) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  res.statusCode = status;
  setSecurityHeaders(res, Boolean(extraHeaders['X-Api-Download']));
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', buf.length);
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (k === 'X-Api-Download') continue;
    res.setHeader(k, v);
  }
  res.end(buf);
}

function resolveCookieSecure(req, config) {
  if (config.cookieSecure === 'true') return true;
  if (config.cookieSecure === 'false') return false;
  if (req.socket && req.socket.encrypted) return true;
  if (config.trustProxy) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

function getClientIp(req, config) {
  if (config.trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isHostHeaderAllowed(hostHeader, config) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed || /[\s\\/@]/.test(trimmed)) return false;

  let hostname = trimmed;
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return false;
    hostname = trimmed.slice(0, closeIdx + 1);
  } else {
    const colonIdx = trimmed.lastIndexOf(':');
    if (colonIdx !== -1 && trimmed.indexOf(':') === colonIdx) {
      hostname = trimmed.slice(0, colonIdx);
    }
  }

  const configuredHost = String(config.host || '127.0.0.1').trim().toLowerCase();
  let publicHost = '';
  try {
    publicHost = new URL(config.publicBaseUrl).hostname.toLowerCase();
  } catch {
    publicHost = '';
  }

  if (LOOPBACK_HOSTS.has(configuredHost)) {
    return LOOPBACK_HOSTS.has(hostname) || (Boolean(publicHost) && hostname === publicHost);
  }
  if (configuredHost === '0.0.0.0' || configuredHost === '::') {
    return true;
  }
  return hostname === configuredHost || LOOPBACK_HOSTS.has(hostname) || (Boolean(publicHost) && hostname === publicHost);
}

/**
 * Streaming body reader enforcing `maxBytes` hard limit -> 413 PAYLOAD_TOO_LARGE.
 * @param {http.IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const limit = Math.max(1024, Number(maxBytes) || MAX_UPLOAD_BYTES_DEFAULT);
    const clHeader = req.headers['content-length'];
    if (clHeader !== undefined) {
      const declared = Number(clHeader);
      if (Number.isFinite(declared) && declared > limit) {
        req.resume();
        return reject(new AppError('PAYLOAD_TOO_LARGE', 413, `Request body exceeds ${limit} byte limit.`, { maxBytes: limit }));
      }
    }

    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limit) {
        req.destroy();
        return fail(new AppError('PAYLOAD_TOO_LARGE', 413, `Request body exceeds ${limit} byte limit.`, { maxBytes: limit }));
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      fail(err);
    });
  });
}

/**
 * Stream an incoming raw HTTP request body directly to a temp file on disk
 * while enforcing `maxBytes` hard limit -> 413 PAYLOAD_TOO_LARGE (zero full-file RAM buffering).
 * @param {http.IncomingMessage} req
 * @param {string} destPath
 * @param {number} maxBytes
 * @returns {Promise<number>} bytes written
 */
function streamRequestToFile(req, destPath, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentEncoding = String(req.headers['content-encoding'] || '').trim().toLowerCase();
    if (contentEncoding && contentEncoding !== 'identity') {
      req.resume();
      return reject(new AppError('VALIDATION_ERROR', 415, `Unsupported Content-Encoding "${contentEncoding}". Upload raw uncompressed files.`));
    }
    const limit = Math.max(1024, Number(maxBytes) || MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT);
    const clHeader = req.headers['content-length'];
    if (clHeader !== undefined) {
      const declared = Number(clHeader);
      if (Number.isFinite(declared) && declared > limit) {
        req.resume();
        return reject(new AppError('PAYLOAD_TOO_LARGE', 413, `File exceeds ${Math.round(limit / (1024 * 1024))} MiB upload limit.`, { maxBytes: limit }));
      }
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const ws = fs.createWriteStream(destPath, { mode: 0o600 });
    let total = 0;
    let settled = false;

    const cleanupPartial = () => {
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // Ignore unlink errors
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { ws.destroy(); } catch { /* ignore */ }
      cleanupPartial();
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limit) {
        req.destroy();
        return fail(new AppError('PAYLOAD_TOO_LARGE', 413, `File exceeds ${Math.round(limit / (1024 * 1024))} MiB upload limit.`, { maxBytes: limit }));
      }
      if (!ws.write(buf)) {
        req.pause();
        ws.once('drain', () => {
          if (!settled) req.resume();
        });
      }
    });

    req.on('end', () => {
      if (settled) return;
      ws.end(() => {
        if (settled) return;
        if (total === 0) {
          cleanupPartial();
          settled = true;
          return reject(new AppError('VALIDATION_ERROR', 400, 'Uploaded file is empty.'));
        }
        settled = true;
        resolve(total);
      });
    });

    req.on('error', fail);
    ws.on('error', fail);
  });
}

async function readJsonBody(req, maxBytes) {
  const raw = await readRawBody(req, maxBytes);
  if (raw.length === 0) return {};
  const text = raw.toString('utf8');
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppError('VALIDATION_ERROR', 400, 'JSON request body must be an object.');
    }
    return parsed;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('VALIDATION_ERROR', 400, 'Malformed JSON request body.');
  }
}

function contentDispositionAttachment(filename) {
  const clean = String(filename || 'download')
    .replace(/[\r\n"\\\/]/g, '_')
    .slice(0, 180) || 'download';
  return `attachment; filename="${clean}"`;
}

function slugify(value) {
  const base = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || `workspace-${crypto.randomBytes(3).toString('hex')}`;
}

function sanitizeJsonObject(val) {
  if (val === undefined || val === null) return {};
  if (typeof val === 'string') {
    const parsed = safeJsonParse(val, null);
    if (!parsed || typeof parsed !== 'object') {
      throw new AppError('VALIDATION_ERROR', 400, 'Expected valid JSON object.');
    }
    return parsed;
  }
  if (typeof val === 'object' && !Array.isArray(val)) return val;
  throw new AppError('VALIDATION_ERROR', 400, 'Expected an object value.');
}

function parseOptionalInt(val, label, min = null, max = null) {
  if (val === undefined || val === null || val === '') return undefined;
  const num = Number(val);
  if (!Number.isSafeInteger(num)) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be an integer.`);
  }
  if (min !== null && num < min) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be >= ${min}.`);
  }
  if (max !== null && num > max) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be <= ${max}.`);
  }
  return num;
}

function parseOptionalNumber(val, label, min = null) {
  if (val === undefined || val === null || val === '') return undefined;
  const num = Number(val);
  if (!Number.isFinite(num)) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be a valid number.`);
  }
  if (min !== null && num < min) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be >= ${min}.`);
  }
  return num;
}

function parseBoolInt(val, fallback = 0) {
  if (val === undefined || val === null) return fallback;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val === 1 || val === '1' || val === 'true') return 1;
  if (val === 0 || val === '0' || val === 'false') return 0;
  return fallback;
}

function validateIsoDateOrNull(val, label) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const str = String(val).trim();
  const parsed = ISO_DATE_RE.test(str) ? str : parseDateToIso(str);
  if (!parsed || !ISO_DATE_RE.test(parsed)) {
    throw new AppError('VALIDATION_ERROR', 400, `${label} must be a valid YYYY-MM-DD date.`);
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// DTO Mappers
// ---------------------------------------------------------------------------

function toWorkspaceDto(row) {
  const branding = safeJsonParse(row.branding_json, {}) || {};
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    currency: String(row.currency),
    isDemo: Number(row.is_demo) === 1,
    defaultToleranceCents: Number(row.default_tolerance_cents),
    criticalWindowDays: Number(row.critical_window_days),
    urgentWindowDays: Number(row.urgent_window_days),
    soonWindowDays: Number(row.soon_window_days),
    monthlyFreightSpendCents: Number(row.monthly_freight_spend_cents),
    benchmarkContingencyPct: Number(row.benchmark_contingency_pct),
    companyName: branding.entityCompanyName ? String(branding.entityCompanyName) : '',
    taxId: branding.entityTaxId ? String(branding.entityTaxId) : '',
    branding,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function toVendorDto(row) {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    code: String(row.code),
    name: String(row.name),
    vendorType: String(row.vendor_type),
    paymentTermsDays: Number(row.payment_terms_days),
    disputeWindowDays: Number(row.dispute_window_days),
    mbgWindowDays: Number(row.mbg_window_days),
    damageWindowDays: Number(row.damage_window_days),
    prepayWindowDays: Number(row.prepay_window_days),
    mbgWaived: Number(row.mbg_waived) === 1,
    dimDivisor: Number(row.dim_divisor),
    weightToleranceLb: Number(row.weight_tolerance_lb),
    weightTolerancePct: Number(row.weight_tolerance_pct),
    storageBillingBasis: String(row.storage_billing_basis),
    requireAccessorialApproval: Number(row.require_accessorial_approval) === 1,
    active: Number(row.active) === 1,
    notes: String(row.notes || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function toRateCardDto(row, tiers = []) {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    vendorId: String(row.vendor_id),
    name: String(row.name),
    serviceCode: String(row.service_code),
    effectiveFrom: String(row.effective_from),
    effectiveTo: row.effective_to ? String(row.effective_to) : null,
    discountPct: Number(row.discount_pct),
    minChargeCents: Number(row.min_charge_cents),
    fuelSurchargePct: Number(row.fuel_surcharge_pct),
    dimDivisor: row.dim_divisor !== null && row.dim_divisor !== undefined ? Number(row.dim_divisor) : null,
    accessorialSchedule: safeJsonParse(row.accessorial_schedule_json, {}) || {},
    feeSchedule: safeJsonParse(row.fee_schedule_json, {}) || {},
    notes: String(row.notes || ''),
    tiers: tiers.map((t) => ({
      id: String(t.id),
      rateCardId: String(t.rate_card_id),
      zone: String(t.zone),
      minWeightLb: Number(t.min_weight_lb),
      maxWeightLb: Number(t.max_weight_lb),
      baseRateCents: Number(t.base_rate_cents),
      perLbOverCents: Number(t.per_lb_over_cents),
    })),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function toSkuDto(row) {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    sku: String(row.sku),
    description: String(row.description || ''),
    lengthIn: Number(row.length_in),
    widthIn: Number(row.width_in),
    heightIn: Number(row.height_in),
    actualWeightLb: Number(row.actual_weight_lb),
    isKit: Number(row.is_kit) === 1,
    kitComponentCount: Number(row.kit_component_count),
    kitBom: safeJsonParse(row.kit_bom_json, []) || [],
    palletSlotFactor: Number(row.pallet_slot_factor),
    effectiveFrom: String(row.effective_from),
    effectiveTo: row.effective_to ? String(row.effective_to) : null,
    importBatchId: row.import_batch_id ? String(row.import_batch_id) : null,
    updatedAt: String(row.updated_at),
  };
}

function toAddressDto(row) {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    addressHash: String(row.address_hash),
    companyName: String(row.company_name || ''),
    street1: String(row.street1),
    city: String(row.city),
    state: String(row.state),
    postalCode: String(row.postal_code),
    country: String(row.country),
    addressType: String(row.address_type),
    hasLiftgateRequired: Number(row.has_liftgate_required) === 1,
    verificationSource: String(row.verification_source),
    importBatchId: row.import_batch_id ? String(row.import_batch_id) : null,
    updatedAt: String(row.updated_at),
  };
}

function toImportBatchDto(row) {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    vendorId: row.vendor_id ? String(row.vendor_id) : null,
    datasetType: String(row.dataset_type),
    sourceFilename: String(row.source_filename),
    format: String(row.format),
    presetCode: row.preset_code ? String(row.preset_code) : null,
    fileSha256: String(row.file_sha256),
    totalRows: Number(row.total_rows),
    insertedRows: Number(row.inserted_rows),
    skippedDuplicateRows: Number(row.skipped_duplicate_rows),
    errorRows: Number(row.error_rows),
    warnings: safeJsonParse(row.warnings_json, []) || [],
    columnMap: safeJsonParse(row.column_map_json, {}) || {},
    createdAt: String(row.created_at),
  };
}

function toInvoiceDto(row) {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    vendorId: String(row.vendor_id),
    vendorName: row.vendor_name ? String(row.vendor_name) : null,
    vendorCode: row.vendor_code ? String(row.vendor_code) : null,
    importBatchId: row.import_batch_id ? String(row.import_batch_id) : null,
    invoiceNumber: String(row.invoice_number),
    invoiceDate: String(row.invoice_date),
    dueDate: row.due_date ? String(row.due_date) : null,
    periodStart: row.period_start ? String(row.period_start) : null,
    periodEnd: row.period_end ? String(row.period_end) : null,
    currency: String(row.currency),
    totalBilledCents: Number(row.total_billed_cents),
    lineCount: Number(row.line_count),
    createdAt: String(row.created_at),
  };
}

function toAuditRunDto(row) {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    asOfDate: String(row.as_of_date),
    toleranceCents: Number(row.tolerance_cents),
    rulesExecuted: safeJsonParse(row.rules_executed_json, []) || [],
    linesEvaluated: Number(row.lines_evaluated),
    findingsCount: Number(row.findings_count),
    totalVarianceCents: Number(row.total_variance_cents),
    criticalCount: Number(row.critical_count),
    criticalCents: Number(row.critical_cents),
    summary: safeJsonParse(row.summary_json, {}) || {},
    durationMs: Number(row.duration_ms),
    createdAt: String(row.created_at),
  };
}

// ---------------------------------------------------------------------------
// Static File Server with Strict path.resolve Containment
// ---------------------------------------------------------------------------

function sendHtmlErrorPage(req, res, statusCode, filename) {
  const errPath = path.resolve(PUBLIC_DIR, filename);
  try {
    const html = fs.readFileSync(errPath);
    res.statusCode = statusCode;
    setSecurityHeaders(res, false);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Length', html.length);
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    res.end(html);
    return true;
  } catch {
    return false;
  }
}

function wantsHtmlResponse(req) {
  const accept = String(req.headers.accept || '');
  return accept.includes('text/html');
}

function serveStaticFile(req, res, pathname) {
  let targetRel = pathname;
  if (pathname === '/' || pathname === '/index.html') {
    targetRel = 'index.html';
  } else if (pathname === '/app' || pathname === '/app/' || pathname.startsWith('/app/')) {
    targetRel = 'app.html';
  } else if (pathname === '/reset-password' || pathname === '/reset-password/') {
    targetRel = 'reset-password.html';
  } else if (pathname === '/verify-email' || pathname === '/verify-email/') {
    targetRel = 'verify-email.html';
  } else if (pathname === '/terms' || pathname === '/terms/') {
    targetRel = 'terms.html';
  } else if (pathname === '/privacy' || pathname === '/privacy/') {
    targetRel = 'privacy.html';
  } else if (pathname === '/download' || pathname === '/download/') {
    targetRel = 'download.html';
  } else if (pathname.startsWith('/')) {
    targetRel = pathname.slice(1);
  }

  let decodedRel;
  try {
    decodedRel = decodeURIComponent(targetRel);
  } catch {
    return sendJson(res, 400, { error: 'Malformed path.', code: 'VALIDATION_ERROR' });
  }

  // Reject null bytes, backslashes, and hidden dotfiles
  if (decodedRel.includes('\0') || decodedRel.includes('\\') || decodedRel.split('/').some((seg) => seg.startsWith('.') || seg === '..')) {
    return sendJson(res, 403, { error: 'Access denied.', code: 'CSRF_FAILED' });
  }

  // Only allow root HTML pages, css/*, js/*, and safe static assets
  const resolved = path.resolve(PUBLIC_DIR, decodedRel);
  const publicPrefix = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : `${PUBLIC_DIR}${path.sep}`;
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(publicPrefix)) {
    return sendJson(res, 403, { error: 'Access denied.', code: 'CSRF_FAILED' });
  }

  const ext = path.extname(resolved).toLowerCase();
  const mime = STATIC_MIME_TYPES[ext];
  if (!mime) {
    if (wantsHtmlResponse(req) && sendHtmlErrorPage(req, res, 404, '404.html')) return;
    return sendJson(res, 404, { error: 'Not found.', code: 'NOT_FOUND' });
  }

  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    if (pathname === '/favicon.ico') {
      res.statusCode = 204;
      setSecurityHeaders(res, false);
      res.end();
      return;
    }
    if (wantsHtmlResponse(req) && sendHtmlErrorPage(req, res, 404, '404.html')) return;
    return sendJson(res, 404, { error: 'Not found.', code: 'NOT_FOUND' });
  }

  if (!stat.isFile()) {
    if (wantsHtmlResponse(req) && sendHtmlErrorPage(req, res, 404, '404.html')) return;
    return sendJson(res, 404, { error: 'Not found.', code: 'NOT_FOUND' });
  }

  const content = fs.readFileSync(resolved);
  const headers = {
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  };
  res.statusCode = 200;
  setSecurityHeaders(res, false);
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', content.length);
  for (const [k, v] of Object.entries(headers)) {
    res.setHeader(k, v);
  }
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(content);
}

// ---------------------------------------------------------------------------
// Minimal Route Matcher
// ---------------------------------------------------------------------------

/**
 * Compile a route pattern like `/api/workspaces/:workspaceId/vendors/:vendorId`
 * into a RegExp and parameter name list.
 */
function compilePattern(pattern) {
  const keys = [];
  const regexStr = pattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        keys.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^${regexStr}$`), keys };
}

function matchPath(compiled, pathname) {
  const m = compiled.regex.exec(pathname);
  if (!m) return null;
  /** @type {Record<string, string>} */
  const params = {};
  for (let i = 0; i < compiled.keys.length; i += 1) {
    try {
      params[compiled.keys[i]] = decodeURIComponent(m[i + 1]);
    } catch {
      return null;
    }
  }
  return params;
}

// ---------------------------------------------------------------------------
// Server Factory
// ---------------------------------------------------------------------------

/**
 * Create a FreightParity HTTP server with explicit DI support for testing.
 *
 * @param {{
 *   config?: ReturnType<typeof loadConfig>,
 *   db?: import('node:sqlite').DatabaseSync & { forOrg: Function },
 *   logger?: ReturnType<typeof createLogger>,
 * }} [opts={}]
 */
export function createAppServer(opts = {}) {
  const config = opts.config || loadConfig();
  const ownsDb = !opts.db;
  const db = opts.db || openDatabase(config.dbPath);
  const logger = opts.logger || createLogger({
    level: config.logLevel,
    format: config.logFormat,
  });

  const limiter = new BoundedTokenBucketLimiter({ maxBuckets: 4096 });
  const routes = [];

  /**
   * Register a route handler.
   * @param {string} method
   * @param {string} pattern
   * @param {Function} handler
   */
  function route(method, pattern, handler) {
    routes.push({
      method: method.toUpperCase(),
      pattern,
      compiled: compilePattern(pattern),
      handler,
    });
  }

  function authenticate(req, { requireCsrf = true } = {}) {
    const auth = requireAuth(db, req);
    if (requireCsrf && !['GET', 'HEAD', 'OPTIONS'].includes(req.method || 'GET')) {
      verifyCsrf(req, auth.source, config, auth.session.csrf_token);
    }
    return auth;
  }

  function checkWorkspace(auth, workspaceId) {
    const ws = assertWorkspaceAccess(db, auth.user.id, workspaceId);
    return { workspace: ws, orgDb: db.forOrg(workspaceId) };
  }

  function enforceRateLimit(req, group, maxRequests) {
    if (!config.rateLimitEnabled) return;
    const ip = getClientIp(req, config);
    const result = limiter.consume(`${group}:${ip}`, maxRequests, config.rateLimitWindowMs);
    if (!result.allowed) {
      throw new AppError(
        'RATE_LIMITED',
        429,
        'Too many requests. Please wait before retrying.',
        { retryAfterSeconds: result.retryAfterSeconds, group },
      );
    }
  }

  // ---- Health, Meta, Contracts ----

  route('GET', '/api/health', async (_req, res) => {
    let dbOk = false;
    try {
      const r = db.prepare('SELECT 1 AS ok').get();
      dbOk = Boolean(r && Number(r.ok) === 1);
    } catch {
      dbOk = false;
    }
    sendJson(res, dbOk ? 200 : 503, {
      status: dbOk ? 'ok' : 'degraded',
      version: APP_VERSION,
      contractVersion: CONTRACT_VERSION,
      db: dbOk ? 'connected' : 'error',
      timestamp: nowIso(),
    });
  });

  route('GET', '/api/meta', async (_req, res) => {
    sendJson(res, 200, {
      name: 'FreightParity',
      version: APP_VERSION,
      contractVersion: CONTRACT_VERSION,
      nodeVersion: process.version,
      currencies: SUPPORTED_CURRENCIES,
      vendorTypes: VENDOR_TYPES,
      chargeTypes: CHARGE_TYPES,
      datasetTypes: DATASET_TYPES,
      findingStatuses: FINDING_STATUSES,
      packetStatuses: PACKET_STATUSES,
      windowBuckets: WINDOW_BUCKETS,
      exportFormats: EXPORT_FORMATS,
      reportTypes: REPORT_TYPES,
      ruleCatalog: RULE_CATALOG,
      pricingTiers: PRICING_TIERS,
      defaultVendorPolicies: DEFAULT_VENDOR_POLICIES,
      billingProviders: BILLING_PROVIDERS,
      maxUploadBytes: config.maxUploadBytes,
      maxArchiveBytes: config.maxArchiveBytes,
      maxArchiveEntryBytes: config.maxArchiveEntryBytes,
      supportedUploadExtensions: SUPPORTED_UPLOAD_EXTENSIONS,
      disclaimers: DISCLAIMERS,
      billing: {
        dodoConfigured: Boolean(config.dodoCheckoutUrl || config.dodoApiKey),
      },
      auth: {
        googleEnabled: Boolean(config.googleClientId && config.googleClientSecret),
        emailDeliveryEnabled: Boolean(config.resendApiKey || config.notifyWebhookUrl),
      },
    });
  });

  route('GET', '/api/contracts', async (_req, res) => {
    sendJson(res, 200, {
      contractVersion: CONTRACT_VERSION,
      currencies: SUPPORTED_CURRENCIES,
      vendorTypes: VENDOR_TYPES,
      chargeTypes: CHARGE_TYPES,
      datasetTypes: DATASET_TYPES,
      findingStatuses: FINDING_STATUSES,
      packetStatuses: PACKET_STATUSES,
      windowBuckets: WINDOW_BUCKETS,
      exportFormats: EXPORT_FORMATS,
      reportTypes: REPORT_TYPES,
      ruleCodes: RULE_CODES,
      billingProviders: BILLING_PROVIDERS,
      maxUploadBytesDefault: MAX_UPLOAD_BYTES_DEFAULT,
      disclaimers: DISCLAIMERS,
      routes: API_ROUTES,
      dtoKeys: CANONICAL_DTO_KEYS,
    });
  });

  // ---- Stateless Preview Endpoints (Rate-Limited) ----

  route('POST', '/api/preview/roi', async (req, res) => {
    enforceRateLimit(req, 'preview', config.rateLimitPreviewMax);
    const body = await readJsonBody(req, Math.min(config.maxUploadBytes, 256 * 1024));
    const monthlySpendCents = body.monthlyFreightSpendCents !== undefined
      ? parseOptionalInt(body.monthlyFreightSpendCents, 'monthlyFreightSpendCents', 0)
      : (Number(body.monthlyFreightSpendDollars || 0) * 100);
    const errRatePct = body.errorRatePct !== undefined ? Number(body.errorRatePct) : 3.5;
    const contingencyPct = body.benchmarkContingencyPct !== undefined ? Number(body.benchmarkContingencyPct) : 40;
    const tierId = String(body.tierId || 'starter');
    const tier = PRICING_TIERS[tierId] || PRICING_TIERS.starter;

    if (!Number.isFinite(monthlySpendCents) || monthlySpendCents < 0) {
      throw new AppError('VALIDATION_ERROR', 400, 'monthlyFreightSpendCents must be a non-negative number.');
    }
    if (!Number.isFinite(errRatePct) || errRatePct < 0 || errRatePct > 50) {
      throw new AppError('VALIDATION_ERROR', 400, 'errorRatePct must be between 0 and 50.');
    }
    if (!Number.isFinite(contingencyPct) || contingencyPct < 0 || contingencyPct > 100) {
      throw new AppError('VALIDATION_ERROR', 400, 'benchmarkContingencyPct must be between 0 and 100.');
    }

    const annualSpendCents = Math.round(monthlySpendCents * 12);
    const estimatedLeakageCents = Math.round((annualSpendCents * errRatePct) / 100);
    const contingencyFeeCents = Math.round((estimatedLeakageCents * contingencyPct) / 100);
    const flatAnnualCents = tier.annualCents > 0 ? tier.annualCents : tier.monthlyCents * 12;
    const netSavingsVsContingencyCents = contingencyFeeCents - flatAnnualCents;
    const paybackMultiple = flatAnnualCents > 0
      ? Number((estimatedLeakageCents / flatAnnualCents).toFixed(2))
      : null;

    sendJson(res, 200, {
      currency: VALID_CURRENCY_SET.has(String(body.currency || 'USD').toUpperCase())
        ? String(body.currency || 'USD').toUpperCase()
        : 'USD',
      tierId: tier.tierId,
      tierLabel: tier.label,
      monthlyFreightSpendCents: Math.round(monthlySpendCents),
      annualFreightSpendCents: annualSpendCents,
      errorRatePct: errRatePct,
      benchmarkContingencyPct: contingencyPct,
      estimatedAnnualLeakageCents: estimatedLeakageCents,
      incumbentContingencyFeeCents: contingencyFeeCents,
      subscriptionAnnualizedCents: flatAnnualCents,
      netSavingsVsContingencyCents,
      paybackMultiple,
      isEstimate: true,
      disclaimer: DISCLAIMERS.automatedEstimate,
    });
  });

  route('POST', '/api/preview/analyze', async (req, res) => {
    enforceRateLimit(req, 'preview', config.rateLimitPreviewMax);
    const body = await readJsonBody(req, config.maxUploadBytes);
    const result = runPreviewAnalysis({
      content: body.content,
      format: body.format || 'auto',
      filename: body.filename || 'preview.csv',
      vendorType: body.vendorType || 'parcel',
      asOfDate: body.asOfDate || todayUtc(),
      currency: body.currency || 'USD',
      toleranceCents: body.toleranceCents ?? config.auditDefaultToleranceCents,
      maxBytes: config.maxUploadBytes,
    });
    sendJson(res, 200, result);
  });

  // ---- Authentication & Demo Session (Rate-Limited) ----

  route('POST', '/api/auth/register', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const body = await readJsonBody(req, 64 * 1024);
    const emailCheck = await checkEmailDeliverability(body.email, { checkMx: config.emailMxCheckEnabled });
    if (!emailCheck.ok) {
      throw new AppError('VALIDATION_ERROR', 400, emailCheck.reason || 'Invalid email address.');
    }
    const result = registerUser(db, {
      email: body.email,
      password: body.password,
      name: body.name,
    }, { ttlHours: config.sessionTtlHours });
    void requestEmailVerification(db, result.user.id, result.user.email, config);
    const secure = resolveCookieSecure(req, config);
    const cookie = buildSessionCookie(result.session.rawToken, config.sessionTtlHours * 3600, secure);
    sendJson(res, 201, {
      user: result.user,
      csrfToken: result.session.csrfToken,
      expiresAt: result.session.expiresAt,
      defaultWorkspace: result.defaultWorkspace,
      entitlement: getEntitlements(db, result.user.id, config),
    }, { 'Set-Cookie': cookie });
  });

  route('POST', '/api/auth/login', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const body = await readJsonBody(req, 64 * 1024);
    const result = loginUser(db, {
      email: body.email,
      password: body.password,
      totpCode: body.totpCode,
    }, { ttlHours: config.sessionTtlHours });
    const secure = resolveCookieSecure(req, config);
    const cookie = buildSessionCookie(result.session.rawToken, config.sessionTtlHours * 3600, secure);
    sendJson(res, 200, {
      user: result.user,
      csrfToken: result.session.csrfToken,
      expiresAt: result.session.expiresAt,
      entitlement: getEntitlements(db, result.user.id, config),
    }, { 'Set-Cookie': cookie });
  });

  route('POST', '/api/auth/verify-email', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const body = await readJsonBody(req, 32 * 1024);
    const result = confirmEmailVerification(db, body.token);
    sendJson(res, 200, result);
  });

  route('POST', '/api/auth/resend-verification', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const auth = authenticate(req, { requireCsrf: true });
    const result = await requestEmailVerification(db, auth.user.id, auth.user.email, config);
    sendJson(res, 200, result);
  });

  route('POST', '/api/auth/2fa/setup', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const auth = authenticate(req, { requireCsrf: true });
    sendJson(res, 200, setupTotp2fa(db, auth.user.id));
  });

  route('POST', '/api/auth/2fa/enable', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const auth = authenticate(req, { requireCsrf: true });
    const body = await readJsonBody(req, 32 * 1024);
    sendJson(res, 200, enableTotp2fa(db, auth.user.id, body.code));
  });

  route('POST', '/api/auth/2fa/disable', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const auth = authenticate(req, { requireCsrf: true });
    const body = await readJsonBody(req, 32 * 1024);
    sendJson(res, 200, disableTotp2fa(db, auth.user.id, { password: body.password, totpCode: body.code }));
  });

  route('GET', '/api/auth/google/start', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    if (!config.googleClientId || !config.googleClientSecret) {
      throw new AppError('BILLING_PROVIDER_DISABLED', 503, 'Google Sign-In is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to your environment.');
    }
    const { state, codeChallenge } = createGoogleOAuthState(db);
    const redirectUri = `${config.publicBaseUrl}/api/auth/google/callback`;
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', config.googleClientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('prompt', 'select_account');
    res.statusCode = 302;
    setSecurityHeaders(res, false);
    res.setHeader('Location', authUrl.toString());
    res.end();
  });

  route('GET', '/api/auth/google/callback', async (req, res, _params, query) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    if (!config.googleClientId || !config.googleClientSecret) {
      throw new AppError('BILLING_PROVIDER_DISABLED', 503, 'Google Sign-In is not configured.');
    }
    const code = query.get('code') || '';
    const state = query.get('state') || '';
    if (!code || !state) {
      throw new AppError('VALIDATION_ERROR', 400, 'Google sign-in was cancelled or incomplete.');
    }
    const { codeVerifier } = consumeGoogleOAuthState(db, state);
    const redirectUri = `${config.publicBaseUrl}/api/auth/google/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: config.googleClientId,
        client_secret: config.googleClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }).toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!tokenRes.ok) {
      throw new AppError('UNAUTHORIZED', 401, 'Google sign-in token exchange failed.');
    }
    const tokens = await tokenRes.json();
    const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!userInfoRes.ok) {
      throw new AppError('UNAUTHORIZED', 401, 'Could not fetch verified Google profile.');
    }
    const profile = await userInfoRes.json();
    const result = loginOrRegisterGoogleUser(db, profile, { ttlHours: config.sessionTtlHours });
    const secure = resolveCookieSecure(req, config);
    const cookie = buildSessionCookie(result.session.rawToken, config.sessionTtlHours * 3600, secure);
    res.statusCode = 302;
    setSecurityHeaders(res, false);
    res.setHeader('Set-Cookie', cookie);
    res.setHeader('Location', '/app#/dashboard');
    res.end();
  });

  route('POST', '/api/auth/logout', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const { token } = extractAuthToken(req);
    if (token) {
      revokeSession(db, token);
    }
    const secure = resolveCookieSecure(req, config);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie(secure) });
  });

  route('GET', '/api/auth/me', async (req, res) => {
    const auth = authenticate(req, { requireCsrf: false });
    const workspaces = rowsToArr(
      db.prepare('SELECT * FROM workspaces WHERE owner_user_id = ? ORDER BY is_demo DESC, created_at ASC').all(auth.user.id),
    ).map(toWorkspaceDto);
    sendJson(res, 200, {
      user: auth.user,
      csrfToken: auth.session.csrf_token,
      isDemoSession: Number(auth.session.is_demo) === 1,
      expiresAt: auth.session.expires_at,
      entitlement: getEntitlements(db, auth.user.id, config),
      workspaces,
    });
  });

  route('POST', '/api/auth/forgot-password', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const body = await readJsonBody(req, 32 * 1024);
    const result = await requestPasswordReset(db, body.email, config);
    sendJson(res, 200, result);
  });

  route('POST', '/api/auth/reset-password', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const body = await readJsonBody(req, 32 * 1024);
    const result = confirmPasswordReset(db, body.token, body.newPassword);
    sendJson(res, 200, result);
  });

  route('POST', '/api/auth/change-password', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const auth = authenticate(req, { requireCsrf: true });
    const body = await readJsonBody(req, 32 * 1024);
    const result = changePassword(db, auth.user.id, body.currentPassword, body.newPassword, auth.session.id);
    sendJson(res, 200, result);
  });

  route('POST', '/api/demo/start', async (req, res) => {
    enforceRateLimit(req, 'auth', config.rateLimitAuthMax);
    const body = await readJsonBody(req, 32 * 1024);
    const asOfDate = validateIsoDateOrNull(body.asOfDate, 'asOfDate') || todayUtc();
    const result = createDemoSession(db, asOfDate, { ttlHours: config.demoSessionTtlHours });
    const secure = resolveCookieSecure(req, config);
    const cookie = buildSessionCookie(result.session.rawToken, config.demoSessionTtlHours * 3600, secure);
    sendJson(res, 201, {
      user: result.user,
      csrfToken: result.session.csrfToken,
      expiresAt: result.session.expiresAt,
      workspace: result.workspace,
      seedSummary: result.seedSummary,
      isDemoSession: true,
      disclaimer: DISCLAIMERS.demoBadge,
    }, { 'Set-Cookie': cookie });
  });

  // ---- Workspaces CRUD & Governance ----

  route('GET', '/api/workspaces', async (req, res) => {
    const auth = authenticate(req, { requireCsrf: false });
    const rows = rowsToArr(
      db.prepare('SELECT * FROM workspaces WHERE owner_user_id = ? ORDER BY is_demo DESC, created_at ASC').all(auth.user.id),
    );
    sendJson(res, 200, { workspaces: rows.map(toWorkspaceDto) });
  });

  route('POST', '/api/workspaces', async (req, res) => {
    const auth = authenticate(req);
    const body = await readJsonBody(req, 64 * 1024);
    const name = String(body.name || '').trim();
    if (!name || name.length > 120) {
      throw new AppError('VALIDATION_ERROR', 400, 'Workspace name (1-120 chars) is required.');
    }
    assertEntitlement(db, auth.user.id, 'add_workspace');

    const currency = String(body.currency || 'USD').trim().toUpperCase();
    if (!VALID_CURRENCY_SET.has(currency)) {
      throw new AppError('VALIDATION_ERROR', 400, `Unsupported currency "${currency}".`);
    }
    const slug = slugify(body.slug || name);
    const defaultToleranceCents = parseOptionalInt(body.defaultToleranceCents, 'defaultToleranceCents', 0) ?? config.auditDefaultToleranceCents;
    const criticalWindowDays = parseOptionalInt(body.criticalWindowDays, 'criticalWindowDays', 0, 365) ?? config.criticalWindowDays;
    const urgentWindowDays = parseOptionalInt(body.urgentWindowDays, 'urgentWindowDays', 1, 365) ?? 7;
    const soonWindowDays = parseOptionalInt(body.soonWindowDays, 'soonWindowDays', 1, 365) ?? 14;
    const monthlyFreightSpendCents = parseOptionalInt(body.monthlyFreightSpendCents, 'monthlyFreightSpendCents', 0) ?? 0;
    const benchmarkContingencyPct = parseOptionalNumber(body.benchmarkContingencyPct, 'benchmarkContingencyPct', 0) ?? 40.0;
    const brandingObj = sanitizeJsonObject(body.branding);
    if (Object.keys(brandingObj).length > 0) {
      assertEntitlement(db, auth.user.id, 'white_label');
    }

    const id = newId('ws');
    const ts = nowIso();
    db.prepare(`
      INSERT INTO workspaces (
        id, owner_user_id, slug, name, currency, is_demo,
        default_tolerance_cents, critical_window_days, urgent_window_days, soon_window_days,
        monthly_freight_spend_cents, benchmark_contingency_pct, branding_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      auth.user.id,
      slug,
      name,
      currency,
      defaultToleranceCents,
      criticalWindowDays,
      urgentWindowDays,
      soonWindowDays,
      monthlyFreightSpendCents,
      benchmarkContingencyPct,
      JSON.stringify(brandingObj),
      ts,
      ts,
    );

    recordAuditEvent(db, {
      workspaceId: id,
      userId: auth.user.id,
      action: 'workspace.created',
      entityType: 'workspace',
      entityId: id,
      meta: { name, currency, slug },
    });

    const created = rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id));
    sendJson(res, 201, { workspace: toWorkspaceDto(created) });
  });

  route('GET', '/api/workspaces/:workspaceId', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    sendJson(res, 200, { workspace: toWorkspaceDto(workspace) });
  });

  route('PATCH', '/api/workspaces/:workspaceId', async (req, res, params) => {
    const auth = authenticate(req);
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 128 * 1024);

    const sets = [];
    const values = [];

    if (body.name !== undefined) {
      const name = String(body.name || '').trim();
      if (!name || name.length > 120) {
        throw new AppError('VALIDATION_ERROR', 400, 'Workspace name must be 1-120 characters.');
      }
      sets.push('name = ?');
      values.push(name);
    }
    if (body.currency !== undefined) {
      const currency = String(body.currency || '').trim().toUpperCase();
      if (!VALID_CURRENCY_SET.has(currency)) {
        throw new AppError('VALIDATION_ERROR', 400, `Unsupported currency "${currency}".`);
      }
      sets.push('currency = ?');
      values.push(currency);
    }
    if (body.defaultToleranceCents !== undefined) {
      sets.push('default_tolerance_cents = ?');
      values.push(parseOptionalInt(body.defaultToleranceCents, 'defaultToleranceCents', 0));
    }
    if (body.criticalWindowDays !== undefined) {
      sets.push('critical_window_days = ?');
      values.push(parseOptionalInt(body.criticalWindowDays, 'criticalWindowDays', 0, 365));
    }
    if (body.urgentWindowDays !== undefined) {
      sets.push('urgent_window_days = ?');
      values.push(parseOptionalInt(body.urgentWindowDays, 'urgentWindowDays', 1, 365));
    }
    if (body.soonWindowDays !== undefined) {
      sets.push('soon_window_days = ?');
      values.push(parseOptionalInt(body.soonWindowDays, 'soonWindowDays', 1, 365));
    }
    if (body.monthlyFreightSpendCents !== undefined) {
      sets.push('monthly_freight_spend_cents = ?');
      values.push(parseOptionalInt(body.monthlyFreightSpendCents, 'monthlyFreightSpendCents', 0));
    }
    if (body.benchmarkContingencyPct !== undefined) {
      const pct = parseOptionalNumber(body.benchmarkContingencyPct, 'benchmarkContingencyPct', 0);
      if (pct > 100) throw new AppError('VALIDATION_ERROR', 400, 'benchmarkContingencyPct must be <= 100.');
      sets.push('benchmark_contingency_pct = ?');
      values.push(pct);
    }
    if (body.branding !== undefined || body.companyName !== undefined || body.taxId !== undefined) {
      const existingBranding = sanitizeJsonObject(safeJsonParse(workspace.branding_json, {}) || {});
      let nextBranding = existingBranding;
      if (body.branding !== undefined) {
        const brandingObj = sanitizeJsonObject(body.branding);
        if (Object.keys(brandingObj).length > 0 && Number(workspace.is_demo) !== 1) {
          assertEntitlement(db, auth.user.id, 'white_label');
        }
        nextBranding = {
          ...brandingObj,
          ...(existingBranding.entityCompanyName ? { entityCompanyName: existingBranding.entityCompanyName } : {}),
          ...(existingBranding.entityTaxId ? { entityTaxId: existingBranding.entityTaxId } : {}),
        };
      }
      if (body.companyName !== undefined) {
        const cn = String(body.companyName || '').trim().slice(0, 120);
        if (cn) nextBranding.entityCompanyName = cn;
        else delete nextBranding.entityCompanyName;
      }
      if (body.taxId !== undefined) {
        const tid = String(body.taxId || '').trim().slice(0, 64);
        if (tid) nextBranding.entityTaxId = tid;
        else delete nextBranding.entityTaxId;
      }
      sets.push('branding_json = ?');
      values.push(JSON.stringify(nextBranding));
    }

    if (sets.length > 0) {
      sets.push('updated_at = ?');
      values.push(nowIso(), params.workspaceId, auth.user.id);
      db.prepare(`UPDATE workspaces SET ${sets.join(', ')} WHERE id = ? AND owner_user_id = ?`).run(...values);
      recordAuditEvent(db, {
        workspaceId: params.workspaceId,
        userId: auth.user.id,
        action: 'workspace.updated',
        entityType: 'workspace',
        entityId: params.workspaceId,
        meta: { fields: sets.map((s) => s.split('=')[0].trim()) },
      });
    }

    const updated = rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(params.workspaceId));
    sendJson(res, 200, { workspace: toWorkspaceDto(updated) });
  });

  route('DELETE', '/api/workspaces/:workspaceId', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    db.prepare('DELETE FROM workspaces WHERE id = ? AND owner_user_id = ?').run(params.workspaceId, auth.user.id);
    sendJson(res, 200, { deleted: true, workspaceId: params.workspaceId });
  });

  route('POST', '/api/workspaces/:workspaceId/purge', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 16 * 1024);
    if (body.confirm !== true && body.confirm !== 'PURGE') {
      throw new AppError('VALIDATION_ERROR', 400, 'Purge requires confirm: true or confirm: "PURGE".');
    }
    const result = purgeWorkspaceData(db, params.workspaceId, auth.user.id);
    sendJson(res, 200, result);
  });

  route('POST', '/api/workspaces/:workspaceId/reset-demo', async (req, res, params) => {
    const auth = authenticate(req);
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    if (Number(workspace.is_demo) !== 1) {
      throw new AppError('DEMO_ONLY_ACTION', 403, 'reset-demo is restricted to synthetic demo workspaces.');
    }
    const body = await readJsonBody(req, 16 * 1024);
    const asOfDate = validateIsoDateOrNull(body.asOfDate, 'asOfDate') || todayUtc();
    const seeded = seedDemoWorkspace(db, auth.user.id, {
      workspaceId: params.workspaceId,
      reset: true,
      asOfDate,
    });
    const refreshed = rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(params.workspaceId));
    sendJson(res, 200, {
      workspace: toWorkspaceDto(refreshed),
      seedSummary: seeded.summary,
    });
  });

  route('GET', '/api/workspaces/:workspaceId/export-sqlite', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    const tmpFile = path.join(os.tmpdir(), `fp-export-${params.workspaceId}-${crypto.randomUUID()}.sqlite`);
    try {
      const exported = exportWorkspaceToSqliteFile(db, params.workspaceId, tmpFile);
      const buf = fs.readFileSync(tmpFile);
      const filename = `${slugify(workspace.slug || workspace.name)}.sqlite`;
      sendText(res, 200, 'application/vnd.sqlite3', buf, {
        'Content-Disposition': contentDispositionAttachment(filename),
        'X-Api-Download': '1',
        'X-Export-Bytes': String(exported.bytes),
      });
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // Ignore cleanup failure
      }
    }
  });

  route('GET', '/api/workspaces/:workspaceId/audit-events', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    const limit = Math.min(500, Math.max(1, Number(query.get('limit')) || 100));
    const events = listAuditEvents(db, params.workspaceId, limit);
    sendJson(res, 200, { events });
  });

  // ---- Vendors CRUD ----

  route('GET', '/api/workspaces/:workspaceId/vendors', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const rows = orgDb.selectAll('vendors', {}, { orderBy: 'name ASC, code ASC' });
    sendJson(res, 200, { vendors: rows.map(toVendorDto) });
  });

  route('POST', '/api/workspaces/:workspaceId/vendors', async (req, res, params) => {
    const auth = authenticate(req);
    const { workspace, orgDb } = checkWorkspace(auth, params.workspaceId);
    assertEntitlement(db, auth.user.id, 'add_vendor', {
      workspaceId: params.workspaceId,
      isDemo: Number(workspace.is_demo) === 1,
    });

    const body = await readJsonBody(req, 64 * 1024);
    const name = String(body.name || '').trim();
    const vendorType = String(body.vendorType || '').trim().toLowerCase();
    if (!name || name.length > 120) throw new AppError('VALIDATION_ERROR', 400, 'Vendor name (1-120 chars) is required.');
    if (!VALID_VENDOR_TYPES.has(vendorType)) {
      throw new AppError('VALIDATION_ERROR', 400, `vendorType must be one of: ${VENDOR_TYPES.join(', ')}`);
    }

    let code = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    if (!code) {
      const baseSlug = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'VENDOR';
      let candidate = baseSlug;
      let suffix = 2;
      while (db.prepare('SELECT 1 FROM vendors WHERE workspace_id = ? AND code = ?').get(params.workspaceId, candidate)) {
        candidate = `${baseSlug.slice(0, 32 - String(suffix).length - 1)}_${suffix}`;
        suffix += 1;
      }
      code = candidate;
    }
    if (!code || code.length > 40) throw new AppError('VALIDATION_ERROR', 400, 'Vendor code (1-40 chars) is required.');

    const storageBasis = String(body.storageBillingBasis || body.storageBasis || 'avg').toLowerCase();
    if (!VALID_STORAGE_BASIS.has(storageBasis)) {
      throw new AppError('VALIDATION_ERROR', 400, 'storageBillingBasis must be avg, peak, or eom.');
    }

    const id = newId('vnd');
    const ts = nowIso();
    orgDb.insertScoped('vendors', {
      id,
      code,
      name,
      vendor_type: vendorType,
      payment_terms_days: parseOptionalInt(body.paymentTermsDays, 'paymentTermsDays', 0, 365) ?? 30,
      dispute_window_days: parseOptionalInt(body.disputeWindowDays ?? body.claimWindowDays, 'disputeWindowDays', 1, 730) ?? 180,
      mbg_window_days: parseOptionalInt(body.mbgWindowDays, 'mbgWindowDays', 0, 365) ?? 15,
      damage_window_days: parseOptionalInt(body.damageWindowDays, 'damageWindowDays', 0, 365) ?? 60,
      prepay_window_days: parseOptionalInt(body.prepayWindowDays, 'prepayWindowDays', 0, 365) ?? 14,
      mbg_waived: parseBoolInt(body.mbgWaived, 0),
      dim_divisor: parseOptionalInt(body.dimDivisor, 'dimDivisor', 1, 1000) ?? 139,
      weight_tolerance_lb: parseOptionalNumber(body.weightToleranceLb, 'weightToleranceLb', 0) ?? 10.0,
      weight_tolerance_pct: parseOptionalNumber(body.weightTolerancePct, 'weightTolerancePct', 0) ?? 2.0,
      storage_billing_basis: storageBasis,
      require_accessorial_approval: parseBoolInt(body.requireAccessorialApproval, 1),
      active: parseBoolInt(body.active, 1),
      notes: String(body.notes || '').slice(0, 2000),
      created_at: ts,
      updated_at: ts,
    });

    const row = orgDb.selectOne('vendors', { id });
    sendJson(res, 201, { vendor: toVendorDto(row) });
  });

  route('PATCH', '/api/workspaces/:workspaceId/vendors/:vendorId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const existing = orgDb.selectOne('vendors', { id: params.vendorId });
    if (!existing) throw new AppError('NOT_FOUND', 404, 'Vendor not found.');

    const body = await readJsonBody(req, 64 * 1024);
    const sets = [];
    const values = [];

    if (body.code !== undefined) {
      const code = String(body.code || '').trim().toUpperCase();
      if (!code || code.length > 40) throw new AppError('VALIDATION_ERROR', 400, 'Invalid vendor code.');
      sets.push('code = ?'); values.push(code);
    }
    if (body.name !== undefined) {
      const name = String(body.name || '').trim();
      if (!name || name.length > 120) throw new AppError('VALIDATION_ERROR', 400, 'Invalid vendor name.');
      sets.push('name = ?'); values.push(name);
    }
    if (body.vendorType !== undefined) {
      const vt = String(body.vendorType).trim().toLowerCase();
      if (!VALID_VENDOR_TYPES.has(vt)) throw new AppError('VALIDATION_ERROR', 400, 'Invalid vendorType.');
      sets.push('vendor_type = ?'); values.push(vt);
    }
    if (body.paymentTermsDays !== undefined) { sets.push('payment_terms_days = ?'); values.push(parseOptionalInt(body.paymentTermsDays, 'paymentTermsDays', 0, 365)); }
    if (body.disputeWindowDays !== undefined) { sets.push('dispute_window_days = ?'); values.push(parseOptionalInt(body.disputeWindowDays, 'disputeWindowDays', 1, 730)); }
    if (body.mbgWindowDays !== undefined) { sets.push('mbg_window_days = ?'); values.push(parseOptionalInt(body.mbgWindowDays, 'mbgWindowDays', 0, 365)); }
    if (body.damageWindowDays !== undefined) { sets.push('damage_window_days = ?'); values.push(parseOptionalInt(body.damageWindowDays, 'damageWindowDays', 0, 365)); }
    if (body.prepayWindowDays !== undefined) { sets.push('prepay_window_days = ?'); values.push(parseOptionalInt(body.prepayWindowDays, 'prepayWindowDays', 0, 365)); }
    if (body.mbgWaived !== undefined) { sets.push('mbg_waived = ?'); values.push(parseBoolInt(body.mbgWaived)); }
    if (body.dimDivisor !== undefined) { sets.push('dim_divisor = ?'); values.push(parseOptionalInt(body.dimDivisor, 'dimDivisor', 1, 1000)); }
    if (body.weightToleranceLb !== undefined) { sets.push('weight_tolerance_lb = ?'); values.push(parseOptionalNumber(body.weightToleranceLb, 'weightToleranceLb', 0)); }
    if (body.weightTolerancePct !== undefined) { sets.push('weight_tolerance_pct = ?'); values.push(parseOptionalNumber(body.weightTolerancePct, 'weightTolerancePct', 0)); }
    if (body.storageBillingBasis !== undefined) {
      const basis = String(body.storageBillingBasis).toLowerCase();
      if (!VALID_STORAGE_BASIS.has(basis)) throw new AppError('VALIDATION_ERROR', 400, 'Invalid storageBillingBasis.');
      sets.push('storage_billing_basis = ?'); values.push(basis);
    }
    if (body.requireAccessorialApproval !== undefined) { sets.push('require_accessorial_approval = ?'); values.push(parseBoolInt(body.requireAccessorialApproval)); }
    if (body.active !== undefined) { sets.push('active = ?'); values.push(parseBoolInt(body.active)); }
    if (body.notes !== undefined) { sets.push('notes = ?'); values.push(String(body.notes || '').slice(0, 2000)); }

    if (sets.length > 0) {
      sets.push('updated_at = ?');
      values.push(nowIso(), params.vendorId);
      orgDb.run(`UPDATE vendors SET ${sets.join(', ')} WHERE workspace_id = ? AND id = ?`, ...values);
    }

    const updated = orgDb.selectOne('vendors', { id: params.vendorId });
    sendJson(res, 200, { vendor: toVendorDto(updated) });
  });

  route('DELETE', '/api/workspaces/:workspaceId/vendors/:vendorId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const result = orgDb.deleteScoped('vendors', { id: params.vendorId });
    if (result.changes === 0) throw new AppError('NOT_FOUND', 404, 'Vendor not found.');
    sendJson(res, 200, { deleted: true, vendorId: params.vendorId });
  });

  // ---- Mapping Presets CRUD ----

  route('GET', '/api/workspaces/:workspaceId/presets', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    sendJson(res, 200, { presets: listPresets(db, params.workspaceId) });
  });

  route('POST', '/api/workspaces/:workspaceId/presets', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 128 * 1024);
    const preset = createCustomPreset(db, params.workspaceId, body);
    sendJson(res, 201, { preset });
  });

  route('PATCH', '/api/workspaces/:workspaceId/presets/:presetId', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 128 * 1024);
    const preset = updateCustomPreset(db, params.workspaceId, params.presetId, body);
    sendJson(res, 200, { preset });
  });

  route('DELETE', '/api/workspaces/:workspaceId/presets/:presetId', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const result = deleteCustomPreset(db, params.workspaceId, params.presetId);
    sendJson(res, 200, result || { deleted: true, presetId: params.presetId });
  });

  // ---- Rate Cards CRUD ----

  route('GET', '/api/workspaces/:workspaceId/rate-cards', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const vendorId = query.get('vendorId');
    const where = vendorId ? { vendor_id: vendorId } : {};
    const cards = orgDb.selectAll('rate_cards', where, { orderBy: 'effective_from DESC, name ASC' });
    const tiers = orgDb.selectAll('rate_card_tiers', {}, { orderBy: 'zone ASC, min_weight_lb ASC' });
    const tiersByCard = new Map();
    for (const t of tiers) {
      const list = tiersByCard.get(t.rate_card_id) || [];
      list.push(t);
      tiersByCard.set(t.rate_card_id, list);
    }
    sendJson(res, 200, {
      rateCards: cards.map((c) => toRateCardDto(c, tiersByCard.get(c.id) || [])),
    });
  });

  route('POST', '/api/workspaces/:workspaceId/rate-cards', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 512 * 1024);
    const vendorId = String(body.vendorId || '').trim();
    const vendor = orgDb.selectOne('vendors', { id: vendorId });
    if (!vendor) throw new AppError('NOT_FOUND', 404, 'Vendor not found in workspace.');

    const name = String(body.name || '').trim();
    const serviceCode = String(body.serviceCode || '').trim().toUpperCase();
    const effectiveFrom = validateIsoDateOrNull(body.effectiveFrom, 'effectiveFrom');
    const effectiveTo = validateIsoDateOrNull(body.effectiveTo, 'effectiveTo');
    if (!name || !serviceCode || !effectiveFrom) {
      throw new AppError('VALIDATION_ERROR', 400, 'name, serviceCode, and effectiveFrom are required.');
    }

    const id = newId('rc');
    const ts = nowIso();
    withTransaction(db, () => {
      orgDb.insertScoped('rate_cards', {
        id,
        vendor_id: vendorId,
        name,
        service_code: serviceCode,
        effective_from: effectiveFrom,
        effective_to: effectiveTo,
        discount_pct: parseOptionalNumber(body.discountPct, 'discountPct', 0) ?? 0,
        min_charge_cents: parseOptionalInt(body.minChargeCents, 'minChargeCents', 0) ?? 0,
        fuel_surcharge_pct: parseOptionalNumber(body.fuelSurchargePct, 'fuelSurchargePct', 0) ?? 0,
        dim_divisor: parseOptionalInt(body.dimDivisor, 'dimDivisor', 1, 1000) ?? null,
        accessorial_schedule_json: JSON.stringify(sanitizeJsonObject(body.accessorialSchedule)),
        fee_schedule_json: JSON.stringify(sanitizeJsonObject(body.feeSchedule)),
        notes: String(body.notes || '').slice(0, 2000),
        created_at: ts,
        updated_at: ts,
      });

      if (Array.isArray(body.tiers)) {
        for (const t of body.tiers) {
          orgDb.insertScoped('rate_card_tiers', {
            id: newId('rct'),
            rate_card_id: id,
            zone: String(t.zone || '*').trim(),
            min_weight_lb: parseOptionalNumber(t.minWeightLb, 'minWeightLb', 0) ?? 0,
            max_weight_lb: parseOptionalNumber(t.maxWeightLb, 'maxWeightLb', 0) ?? 999999,
            base_rate_cents: parseOptionalInt(t.baseRateCents, 'baseRateCents', 0) ?? 0,
            per_lb_over_cents: parseOptionalInt(t.perLbOverCents, 'perLbOverCents', 0) ?? 0,
          });
        }
      }
    });

    const card = orgDb.selectOne('rate_cards', { id });
    const cardTiers = orgDb.selectAll('rate_card_tiers', { rate_card_id: id }, { orderBy: 'zone ASC, min_weight_lb ASC' });
    sendJson(res, 201, { rateCard: toRateCardDto(card, cardTiers) });
  });

  route('PATCH', '/api/workspaces/:workspaceId/rate-cards/:rateCardId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const existing = orgDb.selectOne('rate_cards', { id: params.rateCardId });
    if (!existing) throw new AppError('NOT_FOUND', 404, 'Rate card not found.');

    const body = await readJsonBody(req, 512 * 1024);
    withTransaction(db, () => {
      const sets = [];
      const values = [];
      if (body.name !== undefined) { sets.push('name = ?'); values.push(String(body.name).trim()); }
      if (body.serviceCode !== undefined) { sets.push('service_code = ?'); values.push(String(body.serviceCode).trim().toUpperCase()); }
      if (body.effectiveFrom !== undefined) { sets.push('effective_from = ?'); values.push(validateIsoDateOrNull(body.effectiveFrom, 'effectiveFrom')); }
      if (body.effectiveTo !== undefined) { sets.push('effective_to = ?'); values.push(validateIsoDateOrNull(body.effectiveTo, 'effectiveTo')); }
      if (body.discountPct !== undefined) { sets.push('discount_pct = ?'); values.push(parseOptionalNumber(body.discountPct, 'discountPct', 0)); }
      if (body.minChargeCents !== undefined) { sets.push('min_charge_cents = ?'); values.push(parseOptionalInt(body.minChargeCents, 'minChargeCents', 0)); }
      if (body.fuelSurchargePct !== undefined) { sets.push('fuel_surcharge_pct = ?'); values.push(parseOptionalNumber(body.fuelSurchargePct, 'fuelSurchargePct', 0)); }
      if (body.dimDivisor !== undefined) { sets.push('dim_divisor = ?'); values.push(body.dimDivisor === null ? null : parseOptionalInt(body.dimDivisor, 'dimDivisor', 1, 1000)); }
      if (body.accessorialSchedule !== undefined) { sets.push('accessorial_schedule_json = ?'); values.push(JSON.stringify(sanitizeJsonObject(body.accessorialSchedule))); }
      if (body.feeSchedule !== undefined) { sets.push('fee_schedule_json = ?'); values.push(JSON.stringify(sanitizeJsonObject(body.feeSchedule))); }
      if (body.notes !== undefined) { sets.push('notes = ?'); values.push(String(body.notes || '').slice(0, 2000)); }
      if (sets.length > 0) {
        sets.push('updated_at = ?');
        values.push(nowIso(), params.rateCardId);
        orgDb.run(`UPDATE rate_cards SET ${sets.join(', ')} WHERE workspace_id = ? AND id = ?`, ...values);
      }
      if (Array.isArray(body.tiers)) {
        orgDb.deleteScoped('rate_card_tiers', { rate_card_id: params.rateCardId });
        for (const t of body.tiers) {
          orgDb.insertScoped('rate_card_tiers', {
            id: newId('rct'),
            rate_card_id: params.rateCardId,
            zone: String(t.zone || '*').trim(),
            min_weight_lb: parseOptionalNumber(t.minWeightLb, 'minWeightLb', 0) ?? 0,
            max_weight_lb: parseOptionalNumber(t.maxWeightLb, 'maxWeightLb', 0) ?? 999999,
            base_rate_cents: parseOptionalInt(t.baseRateCents, 'baseRateCents', 0) ?? 0,
            per_lb_over_cents: parseOptionalInt(t.perLbOverCents, 'perLbOverCents', 0) ?? 0,
          });
        }
      }
    });

    const card = orgDb.selectOne('rate_cards', { id: params.rateCardId });
    const cardTiers = orgDb.selectAll('rate_card_tiers', { rate_card_id: params.rateCardId }, { orderBy: 'zone ASC, min_weight_lb ASC' });
    sendJson(res, 200, { rateCard: toRateCardDto(card, cardTiers) });
  });

  route('DELETE', '/api/workspaces/:workspaceId/rate-cards/:rateCardId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const result = orgDb.deleteScoped('rate_cards', { id: params.rateCardId });
    if (result.changes === 0) throw new AppError('NOT_FOUND', 404, 'Rate card not found.');
    sendJson(res, 200, { deleted: true, rateCardId: params.rateCardId });
  });

  // ---- SKUs CRUD ----

  route('GET', '/api/workspaces/:workspaceId/skus', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const search = (query.get('search') || '').trim();
    const rows = search
      ? orgDb.selectAll(
          'SELECT * FROM sku_master WHERE workspace_id = ? AND (sku LIKE ? OR description LIKE ?) ORDER BY sku ASC LIMIT 500',
          `%${search}%`,
          `%${search}%`,
        )
      : orgDb.selectAll('sku_master', {}, { orderBy: 'sku ASC', limit: 500 });
    sendJson(res, 200, { skus: rows.map(toSkuDto) });
  });

  route('POST', '/api/workspaces/:workspaceId/skus', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 64 * 1024);
    const sku = String(body.sku || '').trim();
    if (!sku) throw new AppError('VALIDATION_ERROR', 400, 'sku is required.');

    const lengthIn = parseOptionalNumber(body.lengthIn, 'lengthIn', 0) ?? 0;
    const widthIn = parseOptionalNumber(body.widthIn, 'widthIn', 0) ?? 0;
    const heightIn = parseOptionalNumber(body.heightIn, 'heightIn', 0) ?? 0;
    const actualWeightLb = parseOptionalNumber(body.actualWeightLb, 'actualWeightLb', 0) ?? 0;
    const isKit = parseBoolInt(body.isKit, 0);
    const kitBom = Array.isArray(body.kitBom) ? body.kitBom : [];
    const kitComponentCount = parseOptionalInt(body.kitComponentCount, 'kitComponentCount', 0) ?? kitBom.length;
    const palletSlotFactor = parseOptionalNumber(body.palletSlotFactor, 'palletSlotFactor', 0) ?? 0;
    const effectiveFrom = validateIsoDateOrNull(body.effectiveFrom, 'effectiveFrom') || '2020-01-01';
    const effectiveTo = validateIsoDateOrNull(body.effectiveTo, 'effectiveTo');
    const ts = nowIso();

    const existing = orgDb.selectOne('sku_master', { sku });
    let id;
    if (existing) {
      id = existing.id;
      orgDb.run(
        `UPDATE sku_master SET description=?, length_in=?, width_in=?, height_in=?, actual_weight_lb=?,
         is_kit=?, kit_component_count=?, kit_bom_json=?, pallet_slot_factor=?,
         effective_from=?, effective_to=?, updated_at=? WHERE workspace_id=? AND id=?`,
        String(body.description ?? existing.description ?? ''),
        lengthIn, widthIn, heightIn, actualWeightLb,
        isKit, kitComponentCount, JSON.stringify(kitBom), palletSlotFactor,
        effectiveFrom, effectiveTo, ts, id,
      );
    } else {
      id = newId('sku');
      orgDb.insertScoped('sku_master', {
        id,
        sku,
        description: String(body.description || ''),
        length_in: lengthIn,
        width_in: widthIn,
        height_in: heightIn,
        actual_weight_lb: actualWeightLb,
        is_kit: isKit,
        kit_component_count: kitComponentCount,
        kit_bom_json: JSON.stringify(kitBom),
        pallet_slot_factor: palletSlotFactor,
        effective_from: effectiveFrom,
        effective_to: effectiveTo,
        updated_at: ts,
      });
    }

    const row = orgDb.selectOne('sku_master', { id });
    sendJson(res, existing ? 200 : 201, { sku: toSkuDto(row) });
  });

  route('PATCH', '/api/workspaces/:workspaceId/skus/:skuId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const existing = orgDb.selectOne('sku_master', { id: params.skuId });
    if (!existing) throw new AppError('NOT_FOUND', 404, 'SKU not found.');

    const body = await readJsonBody(req, 64 * 1024);
    const sets = [];
    const values = [];
    if (body.description !== undefined) { sets.push('description = ?'); values.push(String(body.description || '')); }
    if (body.lengthIn !== undefined) { sets.push('length_in = ?'); values.push(parseOptionalNumber(body.lengthIn, 'lengthIn', 0)); }
    if (body.widthIn !== undefined) { sets.push('width_in = ?'); values.push(parseOptionalNumber(body.widthIn, 'widthIn', 0)); }
    if (body.heightIn !== undefined) { sets.push('height_in = ?'); values.push(parseOptionalNumber(body.heightIn, 'heightIn', 0)); }
    if (body.actualWeightLb !== undefined) { sets.push('actual_weight_lb = ?'); values.push(parseOptionalNumber(body.actualWeightLb, 'actualWeightLb', 0)); }
    if (body.isKit !== undefined) { sets.push('is_kit = ?'); values.push(parseBoolInt(body.isKit)); }
    if (body.kitComponentCount !== undefined) { sets.push('kit_component_count = ?'); values.push(parseOptionalInt(body.kitComponentCount, 'kitComponentCount', 0)); }
    if (body.kitBom !== undefined) { sets.push('kit_bom_json = ?'); values.push(JSON.stringify(Array.isArray(body.kitBom) ? body.kitBom : [])); }
    if (body.palletSlotFactor !== undefined) { sets.push('pallet_slot_factor = ?'); values.push(parseOptionalNumber(body.palletSlotFactor, 'palletSlotFactor', 0)); }
    if (body.effectiveFrom !== undefined) { sets.push('effective_from = ?'); values.push(validateIsoDateOrNull(body.effectiveFrom, 'effectiveFrom')); }
    if (body.effectiveTo !== undefined) { sets.push('effective_to = ?'); values.push(validateIsoDateOrNull(body.effectiveTo, 'effectiveTo')); }

    if (sets.length > 0) {
      sets.push('updated_at = ?');
      values.push(nowIso(), params.skuId);
      orgDb.run(`UPDATE sku_master SET ${sets.join(', ')} WHERE workspace_id = ? AND id = ?`, ...values);
    }

    const updated = orgDb.selectOne('sku_master', { id: params.skuId });
    sendJson(res, 200, { sku: toSkuDto(updated) });
  });

  route('DELETE', '/api/workspaces/:workspaceId/skus/:skuId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const result = orgDb.deleteScoped('sku_master', { id: params.skuId });
    if (result.changes === 0) throw new AppError('NOT_FOUND', 404, 'SKU not found.');
    sendJson(res, 200, { deleted: true, skuId: params.skuId });
  });

  // ---- Addresses CRUD ----

  route('GET', '/api/workspaces/:workspaceId/addresses', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const search = (query.get('search') || '').trim();
    const rows = search
      ? orgDb.selectAll(
          'SELECT * FROM address_book WHERE workspace_id = ? AND (street1 LIKE ? OR city LIKE ? OR company_name LIKE ? OR postal_code LIKE ?) ORDER BY city ASC, street1 ASC LIMIT 500',
          `%${search}%`,
          `%${search}%`,
          `%${search}%`,
          `%${search}%`,
        )
      : orgDb.selectAll('address_book', {}, { orderBy: 'city ASC, street1 ASC', limit: 500 });
    sendJson(res, 200, { addresses: rows.map(toAddressDto) });
  });

  route('POST', '/api/workspaces/:workspaceId/addresses', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 64 * 1024);
    const street1 = String(body.street1 || '').trim();
    const city = String(body.city || '').trim();
    const state = String(body.state || '').trim();
    const postalCode = String(body.postalCode || '').trim();
    const country = String(body.country || 'US').trim().toUpperCase();
    if (!street1 || !city || !postalCode) {
      throw new AppError('VALIDATION_ERROR', 400, 'street1, city, and postalCode are required.');
    }
    const addressType = String(body.addressType || 'UNKNOWN').trim().toUpperCase();
    if (!VALID_ADDRESS_TYPES.has(addressType)) {
      throw new AppError('VALIDATION_ERROR', 400, `addressType must be one of: ${[...VALID_ADDRESS_TYPES].join(', ')}`);
    }

    const norm = normalizeAddress({ street1, city, state, postalCode, country });
    const ts = nowIso();
    const existing = orgDb.selectOne('address_book', { address_hash: norm.addressHash });
    let id;
    if (existing) {
      id = existing.id;
      orgDb.run(
        `UPDATE address_book SET company_name=?, street1=?, city=?, state=?, postal_code=?, country=?,
         address_type=?, has_liftgate_required=?, verification_source=?, updated_at=?
         WHERE workspace_id=? AND id=?`,
        String(body.companyName ?? existing.company_name ?? ''),
        street1, city, state, postalCode, country,
        addressType, parseBoolInt(body.hasLiftgateRequired, 0),
        String(body.verificationSource || 'manual'), ts, id,
      );
    } else {
      id = newId('adr');
      orgDb.insertScoped('address_book', {
        id,
        address_hash: norm.addressHash,
        company_name: String(body.companyName || ''),
        street1,
        city,
        state,
        postal_code: postalCode,
        country,
        address_type: addressType,
        has_liftgate_required: parseBoolInt(body.hasLiftgateRequired, 0),
        verification_source: String(body.verificationSource || 'manual'),
        updated_at: ts,
      });
    }

    const row = orgDb.selectOne('address_book', { id });
    sendJson(res, existing ? 200 : 201, { address: toAddressDto(row) });
  });

  route('PATCH', '/api/workspaces/:workspaceId/addresses/:addressId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const existing = orgDb.selectOne('address_book', { id: params.addressId });
    if (!existing) throw new AppError('NOT_FOUND', 404, 'Address not found.');

    const body = await readJsonBody(req, 64 * 1024);
    const nextStreet = body.street1 !== undefined ? String(body.street1).trim() : String(existing.street1);
    const nextCity = body.city !== undefined ? String(body.city).trim() : String(existing.city);
    const nextState = body.state !== undefined ? String(body.state).trim() : String(existing.state);
    const nextPostal = body.postalCode !== undefined ? String(body.postalCode).trim() : String(existing.postal_code);
    const nextCountry = body.country !== undefined ? String(body.country).trim().toUpperCase() : String(existing.country);
    const nextType = body.addressType !== undefined ? String(body.addressType).trim().toUpperCase() : String(existing.address_type);
    if (!VALID_ADDRESS_TYPES.has(nextType)) {
      throw new AppError('VALIDATION_ERROR', 400, 'Invalid addressType.');
    }
    const norm = normalizeAddress({
      street1: nextStreet,
      city: nextCity,
      state: nextState,
      postalCode: nextPostal,
      country: nextCountry,
    });

    orgDb.run(
      `UPDATE address_book SET address_hash=?, company_name=?, street1=?, city=?, state=?, postal_code=?, country=?,
       address_type=?, has_liftgate_required=?, verification_source=?, updated_at=?
       WHERE workspace_id=? AND id=?`,
      norm.addressHash,
      body.companyName !== undefined ? String(body.companyName || '') : String(existing.company_name || ''),
      nextStreet, nextCity, nextState, nextPostal, nextCountry,
      nextType,
      body.hasLiftgateRequired !== undefined ? parseBoolInt(body.hasLiftgateRequired) : Number(existing.has_liftgate_required),
      body.verificationSource !== undefined ? String(body.verificationSource || 'manual') : String(existing.verification_source),
      nowIso(),
      params.addressId,
    );

    const updated = orgDb.selectOne('address_book', { id: params.addressId });
    sendJson(res, 200, { address: toAddressDto(updated) });
  });

  route('DELETE', '/api/workspaces/:workspaceId/addresses/:addressId', async (req, res, params) => {
    const auth = authenticate(req);
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const result = orgDb.deleteScoped('address_book', { id: params.addressId });
    if (result.changes === 0) throw new AppError('NOT_FOUND', 404, 'Address not found.');
    sendJson(res, 200, { deleted: true, addressId: params.addressId });
  });

  // ---- Reference Datasets Read Views ----

  route('GET', '/api/workspaces/:workspaceId/wms-orders', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const limit = Math.min(500, Math.max(1, Number(query.get('limit')) || 200));
    const rows = orgDb.selectAll('wms_orders', {}, { orderBy: 'order_date DESC, order_id ASC', limit });
    sendJson(res, 200, { wmsOrders: rows });
  });

  route('GET', '/api/workspaces/:workspaceId/storage-snapshots', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const limit = Math.min(500, Math.max(1, Number(query.get('limit')) || 200));
    const rows = orgDb.selectAll('storage_snapshots', {}, { orderBy: 'snapshot_date DESC', limit });
    sendJson(res, 200, { storageSnapshots: rows });
  });

  route('GET', '/api/workspaces/:workspaceId/ltl-bols', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const limit = Math.min(500, Math.max(1, Number(query.get('limit')) || 200));
    const rows = orgDb.selectAll('ltl_bols', {}, { orderBy: 'ship_date DESC, bol_number ASC', limit });
    sendJson(res, 200, { ltlBols: rows });
  });

  // ---- Imports & Streamed Archive / Excel Staging ----

  const uploadsRoot = path.resolve(config.dataDir, 'uploads');
  const STAGED_UPLOAD_TTL_MS = 30 * 60 * 1000;
  const MAX_STAGED_UPLOADS = 200;
  /** @type {Map<string, any>} */
  const stagedUploads = new Map();

  function safeUnlink(filePath) {
    try {
      if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Ignore cleanup errors
    }
  }

  function removeStagedUpload(uploadId) {
    const entry = stagedUploads.get(uploadId);
    if (!entry) return false;
    stagedUploads.delete(uploadId);
    safeUnlink(entry.filePath);
    return true;
  }

  function pruneStagedUploads() {
    const now = Date.now();
    for (const [id, entry] of stagedUploads.entries()) {
      if (entry.expiresAtMs <= now || !fs.existsSync(entry.filePath)) {
        stagedUploads.delete(id);
        safeUnlink(entry.filePath);
      }
    }
    try {
      if (fs.existsSync(uploadsRoot)) {
        for (const wsDir of fs.readdirSync(uploadsRoot)) {
          const fullWsDir = path.join(uploadsRoot, wsDir);
          if (!fs.statSync(fullWsDir).isDirectory()) continue;
          for (const fname of fs.readdirSync(fullWsDir)) {
            const fullPath = path.join(fullWsDir, fname);
            try {
              const st = fs.statSync(fullPath);
              if (st.isFile() && now - st.mtimeMs > STAGED_UPLOAD_TTL_MS) {
                fs.unlinkSync(fullPath);
              }
            } catch {
              // Ignore per-file stat/unlink failures
            }
          }
        }
      }
    } catch {
      // Ignore directory sweep errors
    }
  }

  function resolveStagedUploadContent(workspaceId, body) {
    const uploadId = String(body.uploadId || '').trim();
    if (!/^upl_[a-z0-9]{8,40}$/i.test(uploadId)) {
      throw new AppError('NOT_FOUND', 404, 'Uploaded file not found or expired. Please re-upload.');
    }
    const entry = stagedUploads.get(uploadId);
    if (!entry || entry.workspaceId !== workspaceId || entry.expiresAtMs <= Date.now() || !fs.existsSync(entry.filePath)) {
      if (entry && entry.expiresAtMs <= Date.now()) {
        removeStagedUpload(uploadId);
      }
      throw new AppError('NOT_FOUND', 404, 'Uploaded file not found or expired. Please re-upload.');
    }

    const archiveOpts = {
      maxEntryBytes: config.maxArchiveEntryBytes,
      maxTotalBytes: config.maxArchiveTotalBytes,
    };

    if (entry.kind === 'zip') {
      const requestedMember = typeof body.memberName === 'string' && body.memberName.trim() !== ''
        ? body.memberName.trim()
        : (entry.members.length === 1 ? entry.members[0].name : '');
      if (!requestedMember) {
        throw new AppError('VALIDATION_ERROR', 400, 'Select a file inside the ZIP archive before inspecting or importing.');
      }
      const memberBuf = extractZipEntryBuffer(entry.filePath, requestedMember, archiveOpts);
      const content = decodeTextBuffer(memberBuf);
      return {
        content,
        filename: `${entry.filename}::${requestedMember}`,
        effectiveMaxBytes: Math.max(config.maxUploadBytes, config.maxArchiveEntryBytes),
        warnings: Array.isArray(entry.warnings) ? [...entry.warnings] : [],
        memberName: requestedMember,
        sheetName: null,
        sheets: [],
      };
    }

    if (entry.kind === 'xlsx') {
      const sheetSelector = body.sheetName !== undefined && body.sheetName !== null && String(body.sheetName).trim() !== ''
        ? String(body.sheetName).trim()
        : (body.sheetIndex !== undefined ? Number(body.sheetIndex) : undefined);
      const sheetRes = readXlsxSheetAsCsv(entry.filePath, sheetSelector, archiveOpts);
      return {
        content: sheetRes.csv,
        filename: `${entry.filename}::${sheetRes.sheetName}`,
        effectiveMaxBytes: Math.max(config.maxUploadBytes, config.maxArchiveEntryBytes),
        warnings: sheetRes.warnings,
        memberName: null,
        sheetName: sheetRes.sheetName,
        sheets: sheetRes.sheets,
      };
    }

    if (entry.sizeBytes > config.maxArchiveEntryBytes) {
      throw new AppError(
        'PAYLOAD_TOO_LARGE',
        413,
        `Uploaded file exceeds the ${Math.round(config.maxArchiveEntryBytes / (1024 * 1024))} MiB text limit.`,
      );
    }
    const rawBuf = fs.readFileSync(entry.filePath);
    return {
      content: decodeTextBuffer(rawBuf),
      filename: entry.filename,
      effectiveMaxBytes: Math.max(config.maxUploadBytes, config.maxArchiveEntryBytes),
      warnings: [],
      memberName: null,
      sheetName: null,
      sheets: [],
    };
  }

  route('POST', '/api/workspaces/:workspaceId/imports/files', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    pruneStagedUploads();

    if (stagedUploads.size >= MAX_STAGED_UPLOADS) {
      const oldestId = stagedUploads.keys().next().value;
      if (oldestId) removeStagedUpload(oldestId);
    }

    const rawFilename = String(req.headers['x-filename'] || 'upload.csv');
    const filename = sanitizeUploadFilename(rawFilename, 'upload.csv');
    const safeWsDir = String(params.workspaceId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const uploadId = `upl_${crypto.randomBytes(12).toString('hex')}`;
    const destPath = path.resolve(uploadsRoot, safeWsDir, `${uploadId}.bin`);
    if (!destPath.startsWith(uploadsRoot + path.sep)) {
      throw new AppError('VALIDATION_ERROR', 400, 'Invalid upload destination.');
    }

    const sizeBytes = await streamRequestToFile(req, destPath, config.maxArchiveBytes);
    let inspected;
    try {
      inspected = inspectUploadedFile(destPath, filename, {
        maxEntryBytes: config.maxArchiveEntryBytes,
        maxTotalBytes: config.maxArchiveTotalBytes,
      });
    } catch (err) {
      safeUnlink(destPath);
      throw err;
    }

    const now = Date.now();
    const expiresAtMs = now + STAGED_UPLOAD_TTL_MS;
    stagedUploads.set(uploadId, {
      id: uploadId,
      workspaceId: params.workspaceId,
      userId: auth.user.id,
      filePath: destPath,
      filename: inspected.filename,
      sizeBytes,
      kind: inspected.kind,
      members: inspected.members,
      skippedEntries: inspected.skippedEntries,
      sheets: inspected.sheets,
      totalUncompressedBytes: inspected.totalUncompressedBytes,
      warnings: inspected.warnings,
      createdAtMs: now,
      expiresAtMs,
    });

    sendJson(res, 201, {
      uploadId,
      filename: inspected.filename,
      sizeBytes,
      kind: inspected.kind,
      members: inspected.members,
      skippedEntries: inspected.skippedEntries,
      sheets: inspected.sheets,
      totalUncompressedBytes: inspected.totalUncompressedBytes,
      warnings: inspected.warnings,
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
  });

  route('DELETE', '/api/workspaces/:workspaceId/imports/files/:uploadId', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const entry = stagedUploads.get(params.uploadId);
    if (!entry || entry.workspaceId !== params.workspaceId) {
      throw new AppError('NOT_FOUND', 404, 'Uploaded file not found.');
    }
    removeStagedUpload(params.uploadId);
    sendJson(res, 200, { deletedUploadId: params.uploadId });
  });

  route('POST', '/api/workspaces/:workspaceId/imports/inspect', async (req, res, params) => {
    const auth = authenticate(req);
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, config.maxUploadBytes);

    let content = body.content;
    let filename = body.filename || 'upload.csv';
    let effectiveMaxBytes = config.maxUploadBytes;
    let extraWarnings = [];
    let resolvedMeta = {};

    if (body.uploadId) {
      const resolved = resolveStagedUploadContent(params.workspaceId, body);
      content = resolved.content;
      filename = resolved.filename;
      effectiveMaxBytes = resolved.effectiveMaxBytes;
      extraWarnings = resolved.warnings;
      resolvedMeta = {
        uploadId: String(body.uploadId),
        memberName: resolved.memberName,
        sheetName: resolved.sheetName,
        ...(resolved.sheets.length > 0 ? { sheets: resolved.sheets } : {}),
      };
    }

    const inspection = inspectUpload(db, params.workspaceId, {
      content,
      filename,
      format: body.format || 'auto',
      datasetType: body.datasetType,
      skipRows: body.skipRows,
      maxBytes: effectiveMaxBytes,
    });
    if (inspection.format === 'edi210' && Number(workspace.is_demo) !== 1) {
      assertEntitlement(db, auth.user.id, 'edi210', {
        workspaceId: params.workspaceId,
        isDemo: false,
      });
    }
    if (extraWarnings.length > 0) {
      inspection.warnings = [...extraWarnings, ...(Array.isArray(inspection.warnings) ? inspection.warnings : [])];
    }
    sendJson(res, 200, { ...inspection, ...resolvedMeta });
  });

  route('POST', '/api/workspaces/:workspaceId/imports', async (req, res, params) => {
    const auth = authenticate(req);
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, config.maxUploadBytes);
    const isDemo = Number(workspace.is_demo) === 1;

    let content = body.content;
    let filename = body.filename || 'upload.csv';
    let effectiveMaxBytes = config.maxUploadBytes;

    if (body.uploadId) {
      const resolved = resolveStagedUploadContent(params.workspaceId, body);
      content = resolved.content;
      filename = resolved.filename;
      effectiveMaxBytes = resolved.effectiveMaxBytes;
    }

    if (String(body.format || '').toLowerCase() === 'edi210' && !isDemo) {
      assertEntitlement(db, auth.user.id, 'edi210', { workspaceId: params.workspaceId, isDemo: false });
    }

    const result = commitImport(db, {
      workspaceId: params.workspaceId,
      vendorId: body.vendorId || null,
      datasetType: body.datasetType,
      content,
      filename,
      format: body.format || 'auto',
      presetCode: body.presetCode || null,
      columnMap: body.columnMap || body.mapping,
      skipRows: body.skipRows,
      maxBytes: effectiveMaxBytes,
    });

    const importBatchId = result.batch?.id || result.batchId || null;
    const importFormat = result.batch?.format || result.format || '';

    if (importFormat === 'edi210' && !isDemo) {
      assertEntitlement(db, auth.user.id, 'edi210', { workspaceId: params.workspaceId, isDemo: false });
    }

    if (body.datasetType === 'invoices' && !isDemo && importBatchId) {
      const invDates = rowsToArr(
        db.prepare('SELECT invoice_date FROM invoices WHERE workspace_id = ? AND import_batch_id = ?').all(params.workspaceId, importBatchId),
      ).map((r) => String(r.invoice_date));
      if (invDates.length > 0) {
        try {
          assertHistoryWindow(db, auth.user.id, invDates, { isDemo: false });
        } catch (err) {
          deleteImportBatch(db, params.workspaceId, importBatchId);
          throw err;
        }
      }
    }

    sendJson(res, 201, result);
  });

  route('GET', '/api/workspaces/:workspaceId/imports', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const rows = orgDb.selectAll('import_batches', {}, { orderBy: 'created_at DESC', limit: 200 });
    sendJson(res, 200, { imports: rows.map(toImportBatchDto) });
  });

  route('GET', '/api/workspaces/:workspaceId/imports/:batchId', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const row = orgDb.selectOne('import_batches', { id: params.batchId });
    if (!row) throw new AppError('NOT_FOUND', 404, 'Import batch not found.');
    sendJson(res, 200, { importBatch: toImportBatchDto(row) });
  });

  route('DELETE', '/api/workspaces/:workspaceId/imports/:batchId', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const result = deleteImportBatch(db, params.workspaceId, params.batchId);
    sendJson(res, 200, result);
  });

  // ---- Invoices ----

  route('GET', '/api/workspaces/:workspaceId/invoices', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const vendorId = query.get('vendorId');
    const paramsArr = vendorId ? [vendorId] : [];
    const sql = vendorId
      ? `SELECT i.*, v.name AS vendor_name, v.code AS vendor_code
         FROM invoices i LEFT JOIN vendors v ON v.id = i.vendor_id
         WHERE i.workspace_id = ? AND i.vendor_id = ?
         ORDER BY i.invoice_date DESC, i.invoice_number DESC LIMIT 500`
      : `SELECT i.*, v.name AS vendor_name, v.code AS vendor_code
         FROM invoices i LEFT JOIN vendors v ON v.id = i.vendor_id
         WHERE i.workspace_id = ?
         ORDER BY i.invoice_date DESC, i.invoice_number DESC LIMIT 500`;
    const rows = orgDb.selectAll(sql, ...paramsArr);
    sendJson(res, 200, { invoices: rows.map(toInvoiceDto) });
  });

  route('GET', '/api/workspaces/:workspaceId/invoices/:invoiceId', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const invoice = orgDb.selectOne(
      `SELECT i.*, v.name AS vendor_name, v.code AS vendor_code
       FROM invoices i LEFT JOIN vendors v ON v.id = i.vendor_id
       WHERE i.workspace_id = ? AND i.id = ?`,
      params.invoiceId,
    );
    if (!invoice) throw new AppError('NOT_FOUND', 404, 'Invoice not found.');
    const lines = orgDb.selectAll('invoice_lines', { invoice_id: params.invoiceId }, { orderBy: 'line_number ASC' });
    sendJson(res, 200, { invoice: toInvoiceDto(invoice), lines });
  });

  // ---- Audit Engine Runs ----

  route('POST', '/api/workspaces/:workspaceId/audit/run', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 64 * 1024);
    const result = runAuditEngine(db, params.workspaceId, {
      asOfDate: validateIsoDateOrNull(body.asOfDate, 'asOfDate') || todayUtc(),
      toleranceCents: body.toleranceCents !== undefined ? parseOptionalInt(body.toleranceCents, 'toleranceCents', 0) : undefined,
      ruleCodes: Array.isArray(body.ruleCodes)
        ? body.ruleCodes
        : (Array.isArray(body.rules) ? body.rules : undefined),
    });
    recordAuditEvent(db, {
      workspaceId: params.workspaceId,
      userId: auth.user.id,
      action: 'audit.run',
      entityType: 'audit_run',
      entityId: result.runId || result.id || null,
      meta: {
        findingsCount: result.findingsCount,
        totalVarianceCents: result.totalVarianceCents,
        criticalCount: result.criticalCount,
      },
    });
    sendJson(res, 200, result);
  });

  route('GET', '/api/workspaces/:workspaceId/audit/runs', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const rows = orgDb.selectAll('audit_runs', {}, { orderBy: 'created_at DESC', limit: 100 });
    sendJson(res, 200, { runs: rows.map(toAuditRunDto) });
  });

  route('GET', '/api/workspaces/:workspaceId/audit/runs/:runId', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { orgDb } = checkWorkspace(auth, params.workspaceId);
    const row = orgDb.selectOne('audit_runs', { id: params.runId });
    if (!row) throw new AppError('NOT_FOUND', 404, 'Audit run not found.');
    sendJson(res, 200, { run: toAuditRunDto(row) });
  });

  // ---- Dashboard, Alerts, Agency Rollup ----

  route('GET', '/api/workspaces/:workspaceId/dashboard', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    const summary = getDashboardSummary(db, params.workspaceId, {
      asOfDate: query.get('asOfDate') || undefined,
      vendorId: query.get('vendorId') || undefined,
    });
    sendJson(res, 200, summary);
  });

  route('GET', '/api/workspaces/:workspaceId/alerts', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    const maxDaysRaw = query.get('maxDaysRemaining') || query.get('criticalDays');
    const alerts = getClaimAlerts(db, params.workspaceId, {
      asOfDate: query.get('asOfDate') || undefined,
      maxDaysRemaining: maxDaysRaw !== null ? Number(maxDaysRaw) : undefined,
      bucket: query.get('bucket') || undefined,
    });
    sendJson(res, 200, alerts);
  });

  route('GET', '/api/agency/rollup', async (req, res, _params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    assertEntitlement(db, auth.user.id, 'agency_rollup');
    const rollup = getAgencyRollup(db, auth.user.id, {
      asOfDate: query.get('asOfDate') || undefined,
    });
    sendJson(res, 200, rollup);
  });

  // ---- Findings ----

  route('GET', '/api/workspaces/:workspaceId/findings', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    const filters = {
      status: query.get('status') || undefined,
      vendorId: query.get('vendorId') || undefined,
      ruleCode: query.get('ruleCode') || undefined,
      windowBucket: query.get('windowBucket') || undefined,
      severity: query.get('severity') || undefined,
      search: query.get('search') || undefined,
      sort: query.get('sort') || undefined,
      dir: query.get('dir') || undefined,
      minVarianceCents: query.get('minVarianceCents') !== null ? Number(query.get('minVarianceCents')) : undefined,
      page: query.get('page') !== null ? Number(query.get('page')) : undefined,
      pageSize: query.get('pageSize') !== null ? Number(query.get('pageSize')) : undefined,
      limit: query.get('limit') !== null ? Number(query.get('limit')) : undefined,
      offset: query.get('offset') !== null ? Number(query.get('offset')) : undefined,
    };
    sendJson(res, 200, queryFindings(db, params.workspaceId, filters));
  });

  route('POST', '/api/workspaces/:workspaceId/findings/bulk-status', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 256 * 1024);
    const result = bulkUpdateFindingStatus(db, params.workspaceId, auth.user.id, body);
    sendJson(res, 200, result);
  });

  route('GET', '/api/workspaces/:workspaceId/findings/:findingId', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    sendJson(res, 200, getFindingDetail(db, params.workspaceId, params.findingId));
  });

  route('PATCH', '/api/workspaces/:workspaceId/findings/:findingId', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 64 * 1024);
    const finding = updateFindingDisposition(db, params.workspaceId, params.findingId, auth.user.id, body);
    sendJson(res, 200, { finding });
  });

  // ---- Dispute Packets & Exports ----

  route('GET', '/api/workspaces/:workspaceId/packets', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    sendJson(res, 200, { packets: listDisputePackets(db, params.workspaceId) });
  });

  route('POST', '/api/workspaces/:workspaceId/packets', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 256 * 1024);
    const packet = createDisputePacket(db, params.workspaceId, auth.user.id, body);
    sendJson(res, 201, packet);
  });

  route('GET', '/api/workspaces/:workspaceId/packets/:packetId', async (req, res, params) => {
    const auth = authenticate(req, { requireCsrf: false });
    checkWorkspace(auth, params.workspaceId);
    sendJson(res, 200, getDisputePacketDetail(db, params.workspaceId, params.packetId));
  });

  route('PATCH', '/api/workspaces/:workspaceId/packets/:packetId', async (req, res, params) => {
    const auth = authenticate(req);
    checkWorkspace(auth, params.workspaceId);
    const body = await readJsonBody(req, 64 * 1024);
    sendJson(res, 200, updateDisputePacket(db, params.workspaceId, params.packetId, auth.user.id, body));
  });

  route('GET', '/api/workspaces/:workspaceId/packets/:packetId/export', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    const isDemo = Number(workspace.is_demo) === 1;
    assertEntitlement(db, auth.user.id, 'export', { workspaceId: params.workspaceId, isDemo });

    const ent = getEntitlements(db, auth.user.id, config);
    const format = String(query.get('format') || 'html').toLowerCase();
    const detail = getDisputePacketDetail(db, params.workspaceId, params.packetId);
    const artifact = exportDisputePacket(detail, workspace, format, {
      whiteLabelAllowed: Boolean(ent.whiteLabel),
    });

    sendText(res, 200, artifact.contentType, artifact.content, {
      'Content-Disposition': contentDispositionAttachment(artifact.filename),
      'X-Content-Sha256': artifact.sha256,
      'X-Api-Download': '1',
    });
  });

  route('GET', '/api/workspaces/:workspaceId/reports/export', async (req, res, params, query) => {
    const auth = authenticate(req, { requireCsrf: false });
    const { workspace } = checkWorkspace(auth, params.workspaceId);
    const isDemo = Number(workspace.is_demo) === 1;
    assertEntitlement(db, auth.user.id, 'export', { workspaceId: params.workspaceId, isDemo });

    const ent = getEntitlements(db, auth.user.id, config);
    const artifact = exportReport(db, params.workspaceId, {
      type: query.get('type') || 'executive',
      format: query.get('format') || 'html',
      vendorId: query.get('vendorId') || undefined,
      status: query.get('status') || undefined,
      from: query.get('from') || undefined,
      to: query.get('to') || undefined,
      asOfDate: query.get('asOfDate') || undefined,
      whiteLabelAllowed: Boolean(ent.whiteLabel),
    });

    sendText(res, 200, artifact.contentType, artifact.content, {
      'Content-Disposition': contentDispositionAttachment(artifact.filename),
      'X-Content-Sha256': artifact.sha256,
      'X-Api-Download': '1',
    });
  });

  // ---- Billing & Offline License Keys ----

  route('GET', '/api/billing/status', async (req, res) => {
    const auth = authenticate(req, { requireCsrf: false });
    const entitlements = getEntitlements(db, auth.user.id, config);
    sendJson(res, 200, {
      entitlement: entitlements,
      pricingTiers: PRICING_TIERS,
      providers: entitlements.providers,
    });
  });

  route('POST', '/api/billing/checkout', async (req, res) => {
    const auth = authenticate(req);
    const body = await readJsonBody(req, 32 * 1024);
    const session = await createCheckoutSession(db, auth.user.id, body, config);
    sendJson(res, 200, session);
  });

  route('POST', '/api/billing/license/activate', async (req, res) => {
    const auth = authenticate(req);
    const body = await readJsonBody(req, 32 * 1024);
    const result = activateLicenseKey(db, auth.user.id, body.licenseKey, config);
    sendJson(res, 200, result);
  });

  route('DELETE', '/api/billing/license/:licenseId', async (req, res, params) => {
    const auth = authenticate(req);
    const result = revokeLicense(db, auth.user.id, params.licenseId);
    sendJson(res, 200, result);
  });

  // ---- Payment Webhooks (RAW Buffer Body Required!) ----

  route('POST', '/api/webhooks/dodo', async (req, res) => {
    const rawBody = await readRawBody(req, Math.min(config.maxUploadBytes, 2 * 1024 * 1024));
    const result = handleDodoWebhook(db, rawBody, req.headers, config);
    sendJson(res, 200, result);
  });

  // ---- Main HTTP Request Dispatcher ----

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';

    try {
      // DNS-rebinding Host header guard
      if (!isHostHeaderAllowed(req.headers.host, config)) {
        return sendJson(res, 403, { error: 'Forbidden Host header.', code: 'CSRF_FAILED' });
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(rawUrl, `http://${req.headers.host || '127.0.0.1'}`);
      } catch {
        return sendJson(res, 400, { error: 'Malformed request URL.', code: 'VALIDATION_ERROR' });
      }

      const pathname = parsedUrl.pathname;

      if (pathname.startsWith('/api/')) {
        let matchedRoute = null;
        let matchedParams = null;
        let pathMatchedWrongMethod = false;

        for (const r of routes) {
          const params = matchPath(r.compiled, pathname);
          if (params !== null) {
            if (r.method === method) {
              matchedRoute = r;
              matchedParams = params;
              break;
            }
            pathMatchedWrongMethod = true;
          }
        }

        if (!matchedRoute) {
          if (pathMatchedWrongMethod) {
            return sendJson(res, 405, { error: `Method ${method} not allowed.`, code: 'VALIDATION_ERROR' });
          }
          return sendJson(res, 404, { error: `API route not found: ${method} ${pathname}`, code: 'NOT_FOUND' });
        }

        await matchedRoute.handler(req, res, matchedParams, parsedUrl.searchParams);
        logger.debug('http_request', {
          method,
          path: pathname,
          status: res.statusCode,
          ms: Date.now() - startedAt,
        });
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed.', code: 'VALIDATION_ERROR' });
      }
      serveStaticFile(req, res, pathname);
    } catch (err) {
      if (!(err instanceof AppError) || err.status >= 500) {
        logger.error('http_error', {
          method,
          url: rawUrl,
          err,
          ms: Date.now() - startedAt,
        });
      }
      if (!res.headersSent) {
        if (!String(rawUrl || '').startsWith('/api/') && wantsHtmlResponse(req) && sendHtmlErrorPage(req, res, 500, '500.html')) {
          return;
        }
        sendError(res, err);
      } else {
        try {
          res.end();
        } catch {
          // Ignore broken socket
        }
      }
    }
  });

  // Periodic background session & expired-demo cleanup (unref'd so it never blocks shutdown)
  const cleanupTimer = setInterval(() => {
    try {
      pruneExpiredSessions(db);
      pruneExpiredDemoUsers(db, config.demoSessionTtlHours);
      pruneStagedUploads();
    } catch {
      // Ignore transient cleanup error
    }
  }, 60 * 60 * 1000);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  /**
   * Start listening on configured host/port.
   * @param {{ port?: number, host?: string }} [listenOpts]
   */
  function start(listenOpts = {}) {
    const port = listenOpts.port !== undefined ? listenOpts.port : config.port;
    const host = listenOpts.host !== undefined ? listenOpts.host : config.host;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        logger.info('server_started', {
          host,
          port: actualPort,
          url: `http://${host}:${actualPort}`,
          version: APP_VERSION,
        });
        resolve({ host, port: actualPort, url: `http://${host}:${actualPort}` });
      });
    });
  }

  /**
   * Gracefully close HTTP server and owned SQLite database handle.
   */
  function stop() {
    clearInterval(cleanupTimer);
    return new Promise((resolve) => {
      if (!server.listening) {
        if (ownsDb) closeDatabase(db);
        return resolve();
      }
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
      server.close(() => {
        if (ownsDb) closeDatabase(db);
        resolve();
      });
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    });
  }

  return { server, db, config, start, stop };
}

// ---------------------------------------------------------------------------
// Direct Execution Entrypoint with Graceful Shutdown
// ---------------------------------------------------------------------------

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const app = createAppServer();
  let shuttingDown = false;

  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`Received ${signal}, shutting down FreightParity server...\n`);
    try {
      await app.stop();
      process.exit(0);
    } catch (err) {
      process.stderr.write(`Shutdown error: ${err?.message || String(err)}\n`);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });

  app.start().catch((err) => {
    process.stderr.write(`Failed to start server: ${err?.message || String(err)}\n`);
    process.exit(1);
  });
}
