/**
 * FreightParity — Deterministic 9-Module Freight & 3PL Audit Rule Engine
 *
 * Pure ESM, zero external dependencies. Uses built-in Node.js modules plus
 * sibling modules ../config.js, ../db.js, and ./core.js.
 *
 * Matches docs/ARCHITECTURE.md §7.3 and docs/DOMAIN_ENGINE.md.
 *
 * NON-NEGOTIABLE INVARIANTS:
 * 1. Integer cents ONLY for money (*_cents / *Cents). BigInt half-away-from-zero
 *    rounding for basis-point and fractional-quantity multiplications.
 * 2. Zero LLM, zero network, zero randomness, zero fabricated dollars.
 * 3. WIN-ALERT (Module 8) enriches findings with claim_deadline_date,
 *    days_remaining, and window_bucket — NEVER inserts duplicate dollar rows.
 * 4. PAR-MBG is STRICTLY skipped whenever vendor.mbg_waived === 1.
 * 5. Non-OPEN dispositions (DISPUTED, CREDITED, REJECTED, WAIVED) +
 *    credited_cents + dispute_ref + notes are preserved across re-audits.
 */

import {
  AppError,
  DEFAULT_VENDOR_POLICIES,
  NMFC_DENSITY_CLASS_TABLE,
  PRICING_TIERS,
  RULE_CATALOG,
} from '../config.js';
import {
  newId,
  nowIso,
  rowToObj,
  rowsToArr,
  todayUtc,
  withTransaction,
} from '../db.js';
import {
  normalizeAddress,
  normalizeChargeCode,
  normalizeNmfcClass,
  parseCurrencyToCents,
  parseDateToIso,
  parseDocument,
  parseNumber,
  sha256Hex,
  suggestPresetAndMap,
} from './core.js';

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WINDOW_BUCKETS = Object.freeze(['EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN']);
const DOLLAR_BEARING_RULE_CODES = Object.freeze(
  RULE_CATALOG.filter((entry) => entry.emitsFindings && !entry.isMetadata).map((entry) => entry.ruleCode),
);
const RULE_CATALOG_MAP = Object.freeze(
  Object.fromEntries(RULE_CATALOG.map((entry) => [entry.ruleCode, entry])),
);
const NON_OPEN_STATUSES = new Set(['DISPUTED', 'CREDITED', 'REJECTED', 'WAIVED']);
const VALID_STORAGE_UNITS = new Set(['PALLET', 'BIN', 'CUBIC_FT']);
const EXCLUDED_SCHEDULE_TOKENS = new Set(['EXCLUDED', 'WAIVED', 'NOT_ALLOWED', 'DISALLOWED', 'DENIED', 'PROHIBITED', 'NO', 'FALSE']);
const DEFAULT_FUZZY_DUP_DAYS = 45;

// ---------------------------------------------------------------------------
// Exact Integer Math & Canonical Parsing Helpers
// ---------------------------------------------------------------------------

/**
 * Divide BigInt numerator by positive BigInt denominator using commercial
 * half-away-from-zero rounding.
 * @param {bigint} num
 * @param {bigint} den
 * @returns {bigint}
 */
function divRoundHalfUpBig(num, den) {
  if (den <= 0n) {
    throw new RangeError('Denominator must be positive.');
  }
  if (num === 0n) {
    return 0n;
  }
  const absNum = num < 0n ? -num : num;
  const rounded = (absNum * 2n + den) / (2n * den);
  return num < 0n ? -rounded : rounded;
}

/**
 * Multiply integer cents by integer basis points (10000 bps = 100%) using
 * BigInt half-away-from-zero rounding.
 * @param {number} cents
 * @param {number} bps
 * @returns {number}
 */
function mulBpsRoundHalfUp(cents, bps) {
  if (!Number.isFinite(cents) || !Number.isFinite(bps) || cents === 0 || bps === 0) {
    return 0;
  }
  const num = BigInt(Math.round(cents)) * BigInt(Math.round(bps));
  return Number(divRoundHalfUpBig(num, 10000n));
}

/**
 * Convert a percentage value (e.g., 12.5 for 12.5%) to integer basis points (1250).
 * @param {number | null | undefined} pct
 * @returns {number}
 */
function percentToBps(pct) {
  const num = Number(pct);
  if (!Number.isFinite(num)) {
    return 0;
  }
  return Math.round(num * 100);
}

/**
 * Multiply a quantity (scaled to milli-units) by an integer-cent unit rate
 * using BigInt half-away-from-zero rounding.
 * @param {number} qty
 * @param {number} unitCents
 * @returns {number}
 */
function mulQtyCentsRoundHalfUp(qty, unitCents) {
  if (!Number.isFinite(qty) || !Number.isFinite(unitCents) || qty === 0 || unitCents === 0) {
    return 0;
  }
  const qtyMilli = BigInt(Math.round(qty * 1000));
  const rate = BigInt(Math.round(unitCents));
  return Number(divRoundHalfUpBig(qtyMilli * rate, 1000n));
}

/**
 * Validate and parse a `YYYY-MM-DD` string into UTC epoch milliseconds.
 * Throws AppError('VALIDATION_ERROR') on malformed or rolled-over dates.
 * @param {string} isoDate
 * @param {string} [label='date']
 * @returns {number}
 */
function parseIsoDateToUtcMs(isoDate, label = 'date') {
  if (typeof isoDate !== 'string' || !ISO_DATE_RE.test(isoDate.trim())) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid ${label}: expected YYYY-MM-DD format.`);
  }
  const value = isoDate.trim();
  const [y, m, d] = value.split('-').map((part) => Number.parseInt(part, 10));
  const ms = Date.UTC(y, m - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== m || check.getUTCDate() !== d) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid calendar ${label}: ${value}`);
  }
  return ms;
}

/**
 * Safely parse a JSON string into a plain object or array, stripping prototype keys.
 * @param {unknown} raw
 * @param {unknown} fallback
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
 * Normalize an identifier (tracking/PRO/BOL/order_id/work_order_ref) for deterministic joins.
 * Strips internal whitespace and hyphens and uppercases.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeRefId(raw) {
  if (raw === null || raw === undefined) {
    return '';
  }
  const s = String(raw).trim();
  if (s.length === 0) {
    return '';
  }
  return s.toUpperCase().replace(/[\s-]+/g, '');
}

/**
 * Strip leading zeros from numeric-like BOL/PRO identifiers for secondary matching.
 * @param {string} normRef
 * @returns {string}
 */
function stripLeadingZeros(normRef) {
  if (!normRef) {
    return '';
  }
  const stripped = normRef.replace(/^0+/, '');
  return stripped.length > 0 ? stripped : '0';
}

/**
 * Normalize SKU codes (trim + uppercase).
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeSku(raw) {
  if (raw === null || raw === undefined) {
    return '';
  }
  return String(raw).trim().toUpperCase();
}

/**
 * Normalize zone labels (trim, uppercase, strip leading zeros on numeric zones).
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeZone(raw) {
  if (raw === null || raw === undefined) {
    return '';
  }
  let s = String(raw).trim().toUpperCase();
  if (/^\d+$/.test(s)) {
    s = s.replace(/^0+(?=\d)/, '');
  }
  return s;
}

/**
 * Normalize vendor service codes into canonical tariff keys.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeServiceCode(raw) {
  if (raw === null || raw === undefined) {
    return '';
  }
  const upper = String(raw).trim().toUpperCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!upper) {
    return '';
  }
  if (upper === 'GROUND' || upper.includes('GROUND') || upper === 'GND') {
    return 'GROUND';
  }
  if (upper === '2DAY' || upper.includes('2ND DAY') || upper.includes('SECOND DAY') || upper.includes('2 DAY')) {
    return '2DAY';
  }
  if (upper === 'NEXTDAY' || upper.includes('NEXT DAY') || upper.includes('OVERNIGHT') || upper === 'NDA') {
    return 'NEXTDAY';
  }
  if (upper.includes('3 DAY') || upper.includes('3DAY') || upper.includes('THREE DAY')) {
    return '3DAY';
  }
  if (upper.includes('LTL') && upper.includes('FAK')) {
    return 'LTL_FAK';
  }
  return upper.replace(/\s+/g, '_');
}

/**
 * Normalize storage billing basis values from both DB enums and long-form labels.
 * @param {unknown} raw
 * @returns {'avg' | 'peak' | 'eom'}
 */
function normalizeStorageBillingBasis(raw) {
  const s = String(raw || 'avg').trim().toLowerCase();
  if (s === 'peak' || s === 'peak_daily' || s === 'max' || s === 'high_water') {
    return 'peak';
  }
  if (s === 'eom' || s === 'end_of_month' || s === 'month_end' || s === 'closing') {
    return 'eom';
  }
  return 'avg';
}

/**
 * Parse a schedule JSON map (accessorial_schedule_json or fee_schedule_json)
 * into canonical uppercase keys. Values are `{ excluded: true }` or `{ capCents: number }`.
 * @param {unknown} raw
 * @returns {Map<string, { excluded: boolean, capCents: number | null }>}
 */
function parseScheduleMap(raw) {
  /** @type {Map<string, { excluded: boolean, capCents: number | null }>} */
  const map = new Map();
  const obj = safeParseJson(raw, {});
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return map;
  }
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    if (DANGEROUS_KEYS.has(rawKey)) {
      continue;
    }
    const upperKey = rawKey.trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (!upperKey) {
      continue;
    }
    const normalized = normalizeChargeCode(rawKey).chargeCode;
    /** @type {{ excluded: boolean, capCents: number | null } | null} */
    let entry = null;
    if (typeof rawVal === 'string') {
      const token = rawVal.trim().toUpperCase();
      if (EXCLUDED_SCHEDULE_TOKENS.has(token)) {
        entry = { excluded: true, capCents: null };
      } else if (/^-?\d+$/.test(token)) {
        entry = { excluded: false, capCents: Number.parseInt(token, 10) };
      }
    } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      entry = { excluded: false, capCents: Math.round(rawVal) };
    } else if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
      const statusToken = String(rawVal.status || '').trim().toUpperCase();
      if (EXCLUDED_SCHEDULE_TOKENS.has(statusToken) || rawVal.excluded === true) {
        entry = { excluded: true, capCents: null };
      } else {
        const capRaw = rawVal.capCents ?? rawVal.cap_cents ?? rawVal.feeCents ?? rawVal.fee_cents ?? rawVal.cents;
        if (typeof capRaw === 'number' && Number.isFinite(capRaw)) {
          entry = { excluded: false, capCents: Math.round(capRaw) };
        }
      }
    }
    if (entry) {
      map.set(upperKey, entry);
      if (normalized && normalized !== upperKey && !map.has(normalized)) {
        map.set(normalized, entry);
      }
    }
  }
  return map;
}

/**
 * Parse authorized accessorials JSON from an LTL BOL into canonical charge codes.
 * @param {unknown} raw
 * @returns {Set<string>}
 */
function parseAuthorizedAccessorials(raw) {
  const out = new Set();
  const parsed = safeParseJson(raw, []);
  const items = Array.isArray(parsed)
    ? parsed
    : (typeof raw === 'string' && raw.trim().length > 0 ? raw.split(/[;,\s]+/) : []);
  for (const item of items) {
    if (item === null || item === undefined) {
      continue;
    }
    const text = String(item).trim();
    if (!text) {
      continue;
    }
    const upper = text.toUpperCase().replace(/[\s-]+/g, '_');
    out.add(upper);
    const mapped = normalizeChargeCode(text, 'ltl').chargeCode;
    if (mapped) {
      out.add(mapped);
    }
  }
  return out;
}

/**
 * Parse kit BOM JSON array into normalized `{ sku, qty }` entries.
 * @param {unknown} raw
 * @returns {Array<{ sku: string, qty: number }>}
 */
function parseKitBomList(raw) {
  const parsed = safeParseJson(raw, []);
  if (!Array.isArray(parsed)) {
    return [];
  }
  const out = [];
  for (const item of parsed) {
    if (typeof item === 'string') {
      const sku = normalizeSku(item);
      if (sku) {
        out.push({ sku, qty: 1 });
      }
    } else if (item && typeof item === 'object') {
      const sku = normalizeSku(item.sku ?? item.childSku ?? item.child_sku);
      const qtyRaw = Number(item.qty ?? item.quantity ?? 1);
      if (sku) {
        out.push({ sku, qty: Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1 });
      }
    }
  }
  return out;
}

/**
 * Deterministic finding fingerprint preserving dispositions across re-audits.
 * @param {string} workspaceId
 * @param {string} ruleCode
 * @param {string} vendorId
 * @param {string} invoiceId
 * @param {string | null | undefined} invoiceLineId
 * @param {string | null | undefined} referenceId
 * @param {string | null | undefined} chargeCode
 * @param {string} [subKey='']
 * @returns {string}
 */
function computeFindingFingerprint(workspaceId, ruleCode, vendorId, invoiceId, invoiceLineId, referenceId, chargeCode, subKey = '') {
  const payload = [
    workspaceId || '',
    ruleCode || '',
    vendorId || '',
    invoiceId || '',
    invoiceLineId || '',
    normalizeRefId(referenceId),
    String(chargeCode || '').trim().toUpperCase(),
    String(subKey || '').trim().toUpperCase(),
  ].join('\u001f');
  return sha256Hex(payload);
}

/**
 * Extract primary reference ID from an invoice line for display/matching.
 * @param {Record<string, any>} line
 * @returns {string | null}
 */
function linePrimaryRef(line) {
  const candidates = [line.tracking_or_pro, line.bol_number, line.order_id, line.work_order_ref, line.sku];
  for (const val of candidates) {
    if (val !== null && val !== undefined && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return null;
}

function normalizeIsoCurrency(raw) {
  const s = String(raw ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : '';
}

/**
 * Resolve normalized invoice line charge code and charge type cleanly.
 * Legacy rows stored with `charge_type = 'OTHER'` whose code/description is a
 * recognized VAT/GST/sales-tax token are treated as `'TAX'`.
 * @param {Record<string, any>} line
 * @param {Record<string, any> | undefined} vendor
 * @returns {{ chargeCode: string, chargeType: string }}
 */
function resolveLineCharge(line, vendor) {
  const rawCode = String(line.charge_code || '').trim().toUpperCase();
  const rawType = String(line.charge_type || '').trim().toUpperCase();
  if (rawType === 'TAX') {
    return { chargeCode: rawCode || 'TAX', chargeType: 'TAX' };
  }
  if (rawCode && rawType) {
    const mapped = normalizeChargeCode(rawCode, vendor ? vendor.vendor_type : undefined);
    if (mapped.chargeType === 'TAX' && rawType === 'OTHER') {
      return { chargeCode: 'TAX', chargeType: 'TAX' };
    }
    // Keep explicit domain codes (e.g., BASE_PICK, ADDITIONAL_PICK, KIT_PICK, PALLET_STORAGE, LABEL, REWORK).
    const chargeCode = mapped.chargeType !== 'OTHER' ? mapped.chargeCode : rawCode;
    return { chargeCode, chargeType: rawType };
  }
  return normalizeChargeCode(rawCode || line.description || '', vendor ? vendor.vendor_type : undefined);
}

/**
 * Determine whether an invoice line is a Tax/VAT/GST/Duty line that must be
 * strictly excluded from all freight overcharge, duplicate, rate, DIM, and
 * accessorial variance rules.
 * @param {Record<string, any>} line
 * @param {Record<string, any> | undefined} vendor
 * @returns {boolean}
 */
function isTaxLine(line, vendor) {
  const rawType = String(line?.charge_type ?? line?.chargeType ?? '').trim().toUpperCase();
  if (rawType === 'TAX') {
    return true;
  }
  const resolved = resolveLineCharge(line, vendor);
  return resolved.chargeType === 'TAX';
}

/**
 * Guard cross-currency rate-card comparisons so EUR cents are never subtracted
 * from USD rate-card cents. Emits an explicit warning on `ctx.warnings` when
 * skipped and returns `true` when currencies mismatch.
 * @param {Record<string, any>} line
 * @param {Record<string, any> | null | undefined} card
 * @param {any} ctx
 * @returns {boolean}
 */
function isCrossCurrencyMismatch(line, card, ctx) {
  if (!card) {
    return false;
  }
  const lineCurr = normalizeIsoCurrency(line?.currency);
  const cardCurr = normalizeIsoCurrency(card?.currency || ctx?.workspaceCurrency);
  if (!lineCurr || !cardCurr || lineCurr === cardCurr) {
    return false;
  }
  const msg = `CURRENCY_MISMATCH: Skipped rate-card delta for line ${line?.id || line?.line_number || '?'} (${lineCurr}) vs rate card ${card?.id || '?'} (${cardCurr}).`;
  if (Array.isArray(ctx?.warnings)) {
    ctx.warnings.push(msg);
  }
  return true;
}

/**
 * Read a numeric vendor policy value without treating explicit 0 as falsy.
 * @param {unknown} raw
 * @param {number} fallback
 * @returns {number}
 */
function readNumOr(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') {
    return fallback;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

// ---------------------------------------------------------------------------
// Exported Pure Date, Window, DIM & Density Helpers
// ---------------------------------------------------------------------------

/**
 * Add an integer number of UTC calendar days to an ISO date (`YYYY-MM-DD`).
 * Completely immune to DST and host local timezone.
 *
 * @param {string} isoDate
 * @param {number} days
 * @returns {string}
 */
export function addUtcDays(isoDate, days) {
  const baseMs = parseIsoDateToUtcMs(isoDate, 'isoDate');
  const delta = Number(days);
  if (!Number.isFinite(delta)) {
    throw new AppError('VALIDATION_ERROR', 400, 'days must be a finite number.');
  }
  const resultMs = baseMs + Math.trunc(delta) * MS_PER_DAY;
  return new Date(resultMs).toISOString().slice(0, 10);
}

/**
 * Compute UTC calendar day difference `laterIso - earlierIso` (DST-immune).
 *
 * @param {string} laterIso
 * @param {string} earlierIso
 * @returns {number}
 */
export function diffUtcDays(laterIso, earlierIso) {
  const laterMs = parseIsoDateToUtcMs(laterIso, 'laterIso');
  const earlierMs = parseIsoDateToUtcMs(earlierIso, 'earlierIso');
  return Math.trunc((laterMs - earlierMs) / MS_PER_DAY);
}

/**
 * Classify remaining claim-window days into canonical urgency buckets.
 *
 * @param {number} daysRemaining
 * @param {{ critical?: number, urgent?: number, soon?: number }} [thresholds]
 * @returns {'EXPIRED' | 'CRITICAL' | 'URGENT' | 'SOON' | 'OPEN'}
 */
export function classifyWindowBucket(daysRemaining, thresholds = {}) {
  const days = Number(daysRemaining);
  if (!Number.isFinite(days)) {
    return 'OPEN';
  }
  const critical = readNumOr(thresholds.critical, 3);
  const urgent = readNumOr(thresholds.urgent, 7);
  const soon = readNumOr(thresholds.soon, 14);
  if (days < 0) {
    return 'EXPIRED';
  }
  if (days <= critical) {
    return 'CRITICAL';
  }
  if (days <= urgent) {
    return 'URGENT';
  }
  if (days <= soon) {
    return 'SOON';
  }
  return 'OPEN';
}

/**
 * Compute parcel dimensional weight rounded up to the next whole pound:
 * `Math.ceil((L * W * H) / divisor - 1e-9)`.
 *
 * @param {{ lengthIn: number, widthIn: number, heightIn: number }} dims
 * @param {number} divisor
 * @returns {number}
 */
export function computeDimWeightLb(dims, divisor) {
  if (!dims || typeof dims !== 'object') {
    return 0;
  }
  const lengthIn = Number(dims.lengthIn ?? dims.length_in ?? 0);
  const widthIn = Number(dims.widthIn ?? dims.width_in ?? 0);
  const heightIn = Number(dims.heightIn ?? dims.height_in ?? 0);
  const div = Number(divisor);
  if (
    !Number.isFinite(lengthIn) || !Number.isFinite(widthIn) || !Number.isFinite(heightIn)
    || !Number.isFinite(div) || lengthIn <= 0 || widthIn <= 0 || heightIn <= 0 || div <= 0
  ) {
    return 0;
  }
  const raw = (lengthIn * widthIn * heightIn) / div;
  return Math.max(0, Math.ceil(raw - 1e-9));
}

/**
 * Compute cubic volume (ft³), density (PCF), and NMFC guideline freight class.
 *
 * @param {number} weightLb
 * @param {{ lengthIn: number, widthIn: number, heightIn: number }} dims
 * @returns {{ cubicFeet: number, densityPcf: number, guidelineNmfcClass: number | null }}
 */
export function computeCubicDensityPcf(weightLb, dims) {
  if (!dims || typeof dims !== 'object') {
    return { cubicFeet: 0, densityPcf: 0, guidelineNmfcClass: null };
  }
  const wt = Number(weightLb);
  const lengthIn = Number(dims.lengthIn ?? dims.length_in ?? 0);
  const widthIn = Number(dims.widthIn ?? dims.width_in ?? 0);
  const heightIn = Number(dims.heightIn ?? dims.height_in ?? 0);
  if (
    !Number.isFinite(wt) || wt <= 0
    || !Number.isFinite(lengthIn) || lengthIn <= 0
    || !Number.isFinite(widthIn) || widthIn <= 0
    || !Number.isFinite(heightIn) || heightIn <= 0
  ) {
    return { cubicFeet: 0, densityPcf: 0, guidelineNmfcClass: null };
  }
  const cubicFeet = (lengthIn * widthIn * heightIn) / 1728;
  const densityPcf = wt / cubicFeet;
  /** @type {number | null} */
  let guidelineNmfcClass = null;
  for (const row of NMFC_DENSITY_CLASS_TABLE) {
    if (densityPcf >= row.minPcf && densityPcf < row.maxPcf) {
      guidelineNmfcClass = row.nmfcClass;
      break;
    }
  }
  return { cubicFeet, densityPcf, guidelineNmfcClass };
}

/**
 * Resolve exact contractual claim window days per docs/ARCHITECTURE.md §7.3.
 *
 * @param {Record<string, any> | null | undefined} vendor
 * @param {string} ruleCode
 * @param {{ chargeCategory?: string | null }} [opts]
 * @returns {number}
 */
export function resolveClaimWindowDays(vendor, ruleCode, opts = {}) {
  const vendorType = String(vendor?.vendor_type ?? vendor?.vendorType ?? 'parcel').trim().toLowerCase();
  const defaults = DEFAULT_VENDOR_POLICIES[vendorType] || DEFAULT_VENDOR_POLICIES.parcel;
  const code = String(ruleCode || '').trim().toUpperCase();
  const category = String(opts.chargeCategory || '').trim().toUpperCase();

  if (code === 'PAR-MBG') {
    return Math.max(0, Math.round(readNumOr(vendor?.mbg_window_days ?? vendor?.mbgWindowDays, defaults.mbgWindowDays)));
  }
  if (code.startsWith('3PL-') || (code.startsWith('DUP-') && vendorType === '3pl')) {
    return Math.max(0, Math.round(readNumOr(vendor?.prepay_window_days ?? vendor?.prepayWindowDays, defaults.prepayWindowDays)));
  }
  if (category === 'CLAIM_DAMAGE' || code === 'CLAIM_DAMAGE') {
    return Math.max(0, Math.round(readNumOr(vendor?.damage_window_days ?? vendor?.damageWindowDays, defaults.damageWindowDays)));
  }
  return Math.max(0, Math.round(readNumOr(vendor?.dispute_window_days ?? vendor?.disputeWindowDays, defaults.disputeWindowDays)));
}

// ---------------------------------------------------------------------------
// Shared Lookup Helpers for Rate Cards, Addresses, WMS, SKUs & BOLs
// ---------------------------------------------------------------------------

/**
 * Return a rate card's parsed accessorial schedule map (falling back cleanly if
 * a unit test passes raw rate_card objects without pre-parsed `_accessorialMap`).
 * @param {any} card
 * @returns {Map<string, { excluded: boolean, capCents: number | null }>}
 */
function getAccessorialMap(card) {
  if (!card) {
    return new Map();
  }
  if (card._accessorialMap instanceof Map) {
    return card._accessorialMap;
  }
  const parsed = parseScheduleMap(card.accessorial_schedule_json ?? card.accessorialSchedule);
  return parsed;
}

/**
 * Return a rate card's parsed fee schedule map (falling back cleanly if a unit
 * test passes raw rate_card objects without pre-parsed `_feeMap`).
 * @param {any} card
 * @returns {Map<string, { excluded: boolean, capCents: number | null }>}
 */
function getFeeMap(card) {
  if (!card) {
    return new Map();
  }
  if (card._feeMap instanceof Map) {
    return card._feeMap;
  }
  const parsed = parseScheduleMap(card.fee_schedule_json ?? card.feeSchedule);
  return parsed;
}

/**
 * Select the best effective-dated rate card for a vendor on a given date.
 * @param {Map<string, any[]>} rateCardsByVendor
 * @param {string} vendorId
 * @param {string | null | undefined} serviceCode
 * @param {string} refDate
 * @param {{ requireAccessorial?: string, requireFee?: string }} [opts]
 * @returns {any | null}
 */
function findActiveRateCard(rateCardsByVendor, vendorId, serviceCode, refDate, opts = {}) {
  if (!rateCardsByVendor) {
    return null;
  }
  const cards = rateCardsByVendor.get(vendorId);
  if (!cards || cards.length === 0) {
    return null;
  }
  const targetSvc = normalizeServiceCode(serviceCode);
  const dateStr = refDate || todayUtc();

  const active = cards.filter((card) => {
    const from = String(card.effective_from || '1900-01-01');
    const to = card.effective_to ? String(card.effective_to) : null;
    if (dateStr < from) {
      return false;
    }
    if (to && dateStr > to) {
      return false;
    }
    return true;
  });

  if (active.length === 0) {
    return null;
  }

  active.sort((a, b) => String(b.effective_from || '').localeCompare(String(a.effective_from || '')));

  if (opts.requireAccessorial) {
    const code = opts.requireAccessorial;
    const exactSvc = targetSvc
      ? active.find((c) => normalizeServiceCode(c.service_code) === targetSvc && getAccessorialMap(c).has(code))
      : null;
    if (exactSvc) {
      return exactSvc;
    }
    const anyAcc = active.find((c) => getAccessorialMap(c).has(code));
    if (anyAcc) {
      return anyAcc;
    }
  }

  if (opts.requireFee) {
    const code = opts.requireFee;
    const exactSvc = targetSvc
      ? active.find((c) => normalizeServiceCode(c.service_code) === targetSvc && getFeeMap(c).has(code))
      : null;
    if (exactSvc) {
      return exactSvc;
    }
    const anyFee = active.find((c) => getFeeMap(c).has(code));
    if (anyFee) {
      return anyFee;
    }
  }

  if (targetSvc) {
    const exact = active.find((c) => normalizeServiceCode(c.service_code) === targetSvc);
    if (exact) {
      return exact;
    }
    const allCard = active.find((c) => normalizeServiceCode(c.service_code) === 'ALL');
    if (allCard) {
      return allCard;
    }
    return null;
  }

  if (active.length === 1) {
    return active[0];
  }
  return active.find((c) => normalizeServiceCode(c.service_code) === 'ALL') || active[0];
}

/**
 * Find the matching weight band tier inside a rate card for a zone/class key.
 * @param {any} card
 * @param {string[]} zoneCandidates
 * @param {number} weightLb
 * @returns {any | null}
 */
function findMatchingTier(card, zoneCandidates, weightLb) {
  if (!card || !Array.isArray(card.tiers) || card.tiers.length === 0) {
    return null;
  }
  const wt = Math.max(0, Number(weightLb) || 0);
  for (const candidate of zoneCandidates) {
    if (!candidate) {
      continue;
    }
    const matchingZone = card.tiers
      .filter((t) => String(t.zone || '').trim().toUpperCase() === candidate)
      .sort((a, b) => Number(a.min_weight_lb) - Number(b.min_weight_lb) || Number(a.max_weight_lb) - Number(b.max_weight_lb));
    if (matchingZone.length === 0) {
      continue;
    }
    // First band accepts wt == min_weight_lb (including 0); subsequent bands are (min, max].
    for (let i = 0; i < matchingZone.length; i++) {
      const tier = matchingZone[i];
      const minW = Number(tier.min_weight_lb);
      const maxW = Number(tier.max_weight_lb);
      if (i === 0 ? (wt >= minW && wt <= maxW) : (wt > minW && wt <= maxW)) {
        return tier;
      }
    }
    // If weight falls strictly below first tier min, pick first tier; if above max, pick highest tier.
    if (wt < Number(matchingZone[0].min_weight_lb)) {
      return matchingZone[0];
    }
    return matchingZone[matchingZone.length - 1];
  }
  return null;
}

/**
 * Compute base freight cents from a rate card & matching tier at the given billable weight.
 * Pure integer-cent arithmetic using BigInt basis-point rounding.
 * @param {any} card
 * @param {any} tier
 * @param {number} weightLb
 * @param {{ roundOverWeight?: 'ceil' | 'round' }} [opts]
 * @returns {{ rawTierCents: number, discountedCents: number, expectedBaseCents: number, usedMinCharge: boolean }}
 */
function computeTierBaseCents(card, tier, weightLb, opts = {}) {
  const minW = Number(tier.min_weight_lb || 0);
  const perLbOver = Math.round(Number(tier.per_lb_over_cents || 0));
  const baseTierCents = Math.round(Number(tier.base_rate_cents || 0));
  let overLb = 0;
  if (perLbOver > 0 && weightLb > minW) {
    overLb = opts.roundOverWeight === 'round'
      ? Math.max(0, Math.round(weightLb - minW))
      : Math.max(0, Math.ceil(weightLb - minW - 1e-9));
  }
  const rawTierCents = baseTierCents + overLb * perLbOver;
  const discountBps = Math.max(0, Math.min(10000, percentToBps(card.discount_pct || 0)));
  const discountedCents = mulBpsRoundHalfUp(rawTierCents, 10000 - discountBps);
  const minChargeCents = Math.round(Number(card.min_charge_cents || 0));
  const usedMinCharge = discountedCents <= minChargeCents;
  const expectedBaseCents = Math.max(minChargeCents, discountedCents);
  return { rawTierCents, discountedCents, expectedBaseCents, usedMinCharge };
}

/**
 * Determine whether a parcel FREIGHT invoice line's `billed_cents` bundles fuel surcharge.
 * @param {Record<string, any>} line
 * @param {any} card
 * @param {Set<string>} freightWithSeparateFuel
 * @returns {boolean}
 */
function freightLineIncludesFuel(line, card, freightWithSeparateFuel) {
  const fuelBps = percentToBps(card?.fuel_surcharge_pct || 0);
  if (fuelBps <= 0) {
    return false;
  }
  const hasFuelCol = line.fuel_charge_cents !== null && line.fuel_charge_cents !== undefined;
  const hasBaseCol = line.base_charge_cents !== null && line.base_charge_cents !== undefined;
  if (hasFuelCol && Number(line.fuel_charge_cents) > 0) {
    if (!hasBaseCol || Number(line.base_charge_cents) + Number(line.fuel_charge_cents) === Number(line.billed_cents)) {
      return true;
    }
  }
  if (hasBaseCol && !hasFuelCol && Number(line.base_charge_cents) === Number(line.billed_cents)) {
    return false;
  }
  if (hasFuelCol && Number(line.fuel_charge_cents) === 0 && hasBaseCol && Number(line.base_charge_cents) === Number(line.billed_cents)) {
    return false;
  }
  const siblingKey = `${line.invoice_id}\u001f${normalizeRefId(line.tracking_or_pro)}`;
  if (line.tracking_or_pro && freightWithSeparateFuel && freightWithSeparateFuel.has(siblingKey)) {
    return false;
  }
  return true;
}

/**
 * Compute full expected parcel freight cents (base + fuel when bundled).
 * @param {any} card
 * @param {Record<string, any>} line
 * @param {number} weightLb
 * @param {Set<string>} freightWithSeparateFuel
 * @returns {{ tier: any, rawTierCents: number, discountedCents: number, expectedBaseCents: number, expectedFuelCents: number, expectedTotalCents: number, usedMinCharge: boolean, includesFuel: boolean } | null}
 */
function computeParcelExpectedCents(card, line, weightLb, freightWithSeparateFuel) {
  const zoneNorm = normalizeZone(line.zone);
  const candidates = zoneNorm ? [zoneNorm, 'ALL'] : ['ALL'];
  const tier = findMatchingTier(card, candidates, weightLb);
  if (!tier) {
    return null;
  }
  const baseCalc = computeTierBaseCents(card, tier, weightLb, { roundOverWeight: 'ceil' });
  const includesFuel = freightLineIncludesFuel(line, card, freightWithSeparateFuel);
  const fuelBps = percentToBps(card.fuel_surcharge_pct || 0);
  const expectedFuelCents = includesFuel ? mulBpsRoundHalfUp(baseCalc.expectedBaseCents, fuelBps) : 0;
  return {
    tier,
    ...baseCalc,
    expectedFuelCents,
    expectedTotalCents: baseCalc.expectedBaseCents + expectedFuelCents,
    includesFuel,
  };
}

/**
 * Compute expected LTL tariff cents for an NMFC class & weight (lb).
 * @param {any} card
 * @param {string | null | undefined} nmfcClass
 * @param {number} weightLb
 * @returns {{ tier: any, expectedCents: number } | null}
 */
function computeLtlTariffCents(card, nmfcClass, weightLb) {
  if (!card) {
    return null;
  }
  const cls = normalizeNmfcClass(nmfcClass);
  const candidates = [];
  if (cls) {
    candidates.push(`CLASS_${cls}`, cls);
  }
  candidates.push('ALL');
  const tier = findMatchingTier(card, candidates, weightLb);
  if (!tier) {
    return null;
  }
  const calc = computeTierBaseCents(card, tier, weightLb, { roundOverWeight: 'round' });
  return { tier, expectedCents: calc.expectedBaseCents };
}

/**
 * Pair positive lines with exact reversing negative credit lines sharing
 * `(vendor_id, ref, charge_code)` so reversed lines do not produce false positives.
 * @param {any[]} lines
 * @returns {{ nettedLineIds: Set<string>, creditOffsetByLineId: Map<string, number> }}
 */
function computeCreditNetting(lines) {
  const nettedLineIds = new Set();
  /** @type {Map<string, number>} */
  const creditOffsetByLineId = new Map();

  /** @type {Map<string, any[]>} */
  const positives = new Map();
  /** @type {any[]} */
  const negatives = [];

  for (const line of lines) {
    const billed = Number(line.billed_cents || 0);
    if (billed < 0) {
      negatives.push(line);
      continue;
    }
    if (billed > 0) {
      const ref = normalizeRefId(line.tracking_or_pro || line.order_id || line.bol_number);
      if (!ref) {
        continue;
      }
      const key = `${line.vendor_id}\u001f${ref}\u001f${String(line.charge_code || '').toUpperCase()}`;
      if (!positives.has(key)) {
        positives.set(key, []);
      }
      positives.get(key).push(line);
    }
  }

  for (const neg of negatives) {
    const ref = normalizeRefId(neg.tracking_or_pro || neg.order_id || neg.bol_number);
    if (!ref) {
      continue;
    }
    const creditAbs = Math.abs(Number(neg.billed_cents || 0));
    const key = `${neg.vendor_id}\u001f${ref}\u001f${String(neg.charge_code || '').toUpperCase()}`;
    const bucket = positives.get(key);
    if (!bucket) {
      continue;
    }
    const exactMatch = bucket.find((pos) => !nettedLineIds.has(pos.id) && Number(pos.billed_cents) === creditAbs);
    if (exactMatch) {
      nettedLineIds.add(exactMatch.id);
      nettedLineIds.add(neg.id);
      creditOffsetByLineId.set(exactMatch.id, creditAbs);
    } else if (bucket.length === 1 && !nettedLineIds.has(bucket[0].id)) {
      const prev = creditOffsetByLineId.get(bucket[0].id) || 0;
      const capped = Math.min(Number(bucket[0].billed_cents), prev + creditAbs);
      creditOffsetByLineId.set(bucket[0].id, capped);
      if (capped >= Number(bucket[0].billed_cents)) {
        nettedLineIds.add(bucket[0].id);
      }
    }
  }

  return { nettedLineIds, creditOffsetByLineId };
}

/**
 * Look up a verified address_book row for an invoice line (or linked BOL).
 * @param {any} ctx
 * @param {Record<string, any>} line
 * @param {Record<string, any> | null} bol
 * @returns {Record<string, any> | null}
 */
function lookupAddressForLine(ctx, line, bol) {
  const byHash = ctx.addressesByHash;
  if (!byHash || byHash.size === 0) {
    return null;
  }
  if (line.dest_address_hash && byHash.has(line.dest_address_hash)) {
    return byHash.get(line.dest_address_hash);
  }
  if (line.dest_street1 || line.dest_city || line.dest_postal_code) {
    const norm = normalizeAddress({
      street1: line.dest_street1 || '',
      city: line.dest_city || '',
      state: line.dest_state || '',
      postalCode: line.dest_postal_code || '',
      country: line.dest_country || 'US',
    });
    if (norm.addressHash && byHash.has(norm.addressHash)) {
      return byHash.get(norm.addressHash);
    }
  }
  if (bol && bol.address_hash && byHash.has(bol.address_hash)) {
    return byHash.get(bol.address_hash);
  }
  return null;
}

/**
 * Match a signed LTL BOL record by PRO number (preferred) or BOL number.
 * @param {any} ctx
 * @param {Record<string, any>} line
 * @returns {{ bol: Record<string, any>, matchType: string } | null}
 */
function lookupBolForLine(ctx, line) {
  const bolsByPro = ctx.bolsByPro;
  const bolsByBol = ctx.bolsByBol;
  if ((!bolsByPro || bolsByPro.size === 0) && (!bolsByBol || bolsByBol.size === 0)) {
    return null;
  }

  const pickVendorMatch = (list) => {
    if (!list || list.length === 0) {
      return null;
    }
    return list.find((b) => b.vendor_id === line.vendor_id)
      || list.find((b) => b.vendor_id === null || b.vendor_id === undefined)
      || list[0];
  };

  if (line.tracking_or_pro && bolsByPro) {
    const proNorm = normalizeRefId(line.tracking_or_pro);
    const exact = pickVendorMatch(bolsByPro.get(proNorm));
    if (exact) {
      return { bol: exact, matchType: 'exact_pro' };
    }
    const stripped = stripLeadingZeros(proNorm);
    const fuzzy = pickVendorMatch(bolsByPro.get(`Z:${stripped}`));
    if (fuzzy) {
      return { bol: fuzzy, matchType: 'normalized_pro' };
    }
  }

  if (line.bol_number && bolsByBol) {
    const bolNorm = normalizeRefId(line.bol_number);
    const exact = pickVendorMatch(bolsByBol.get(bolNorm));
    if (exact) {
      return { bol: exact, matchType: 'exact_bol' };
    }
    const stripped = stripLeadingZeros(bolNorm);
    const fuzzy = pickVendorMatch(bolsByBol.get(`Z:${stripped}`));
    if (fuzzy) {
      return { bol: fuzzy, matchType: 'normalized_bol' };
    }
  }

  return null;
}

/**
 * Resolve WMS order matching a line's order_id (preferring matching vendor_id).
 * @param {any} ctx
 * @param {Record<string, any>} line
 * @returns {Record<string, any> | null}
 */
function lookupWmsOrder(ctx, line) {
  const byOrder = ctx.wmsOrdersByOrderId;
  if (!byOrder || !line.order_id) {
    return null;
  }
  const key = normalizeRefId(line.order_id);
  const candidates = byOrder.get(key);
  if (!candidates || candidates.length === 0) {
    return null;
  }
  return candidates.find((o) => o.vendor_id === line.vendor_id)
    || candidates.find((o) => o.vendor_id === null || o.vendor_id === undefined)
    || candidates[0];
}

/**
 * Build a set of `${invoice_id}\x1f${trackNorm}` keys that have separate FUEL lines.
 * @param {any[]} lines
 * @returns {Set<string>}
 */
function buildSeparateFuelIndex(lines) {
  const out = new Set();
  for (const line of lines) {
    if (line.tracking_or_pro && (line.charge_type === 'FUEL' || String(line.charge_code || '').toUpperCase() === 'FUEL')) {
      out.add(`${line.invoice_id}\u001f${normalizeRefId(line.tracking_or_pro)}`);
    }
  }
  return out;
}

/**
 * Check whether an invoice line's raw JSON contains a non-empty carrier exception code.
 * @param {Record<string, any>} line
 * @returns {string | null}
 */
function extractExceptionCode(line) {
  const raw = safeParseJson(line.raw_json, {});
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  for (const key of ['exception_code', 'exceptionCode', 'delay_exception', 'mbg_exception', 'Exception Code']) {
    const val = raw[key];
    if (val !== null && val !== undefined && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return null;
}

/**
 * Construct a normalized RawFinding object (Module 1–7).
 * @param {any} ctx
 * @param {Record<string, any>} line
 * @param {object} spec
 * @returns {Record<string, any>}
 */
function makeRawFinding(ctx, line, spec) {
  const workspaceId = ctx.workspaceId || line.workspace_id || '';
  const ruleCode = spec.ruleCode;
  const meta = RULE_CATALOG_MAP[ruleCode];
  const ruleModule = spec.ruleModule ?? meta?.ruleModule ?? 1;
  const severity = spec.severity ?? meta?.defaultSeverity ?? 'MEDIUM';
  const referenceId = spec.referenceId !== undefined ? spec.referenceId : linePrimaryRef(line);
  const chargeCode = spec.chargeCode !== undefined ? spec.chargeCode : (line.charge_code || null);
  const invoiceDate = spec.invoiceDate || line.invoice_date || line.ship_date || ctx.asOfDate || todayUtc();
  const currency = normalizeIsoCurrency(spec.currency || line?.currency || ctx?.workspaceCurrency) || 'USD';
  const billedCents = Math.round(Number(spec.billedCents ?? line.billed_cents ?? 0));
  const expectedCents = Math.round(Number(spec.expectedCents ?? 0));
  const varianceCents = spec.varianceCents !== undefined
    ? Math.round(Number(spec.varianceCents))
    : (billedCents - expectedCents);
  const evidence = spec.evidence && typeof spec.evidence === 'object' ? { ...spec.evidence } : {};
  if (!evidence.currency) {
    evidence.currency = currency;
  }
  const subKey = spec.subKey || '';
  const fingerprint = spec.findingFingerprint || computeFindingFingerprint(
    workspaceId,
    ruleCode,
    line.vendor_id,
    line.invoice_id,
    line.id,
    referenceId,
    chargeCode,
    subKey,
  );

  return {
    workspaceId,
    vendorId: line.vendor_id,
    invoiceId: line.invoice_id,
    invoiceLineId: line.id || null,
    findingFingerprint: fingerprint,
    ruleCode,
    ruleModule,
    severity,
    title: spec.title || meta?.title || ruleCode,
    referenceId: referenceId || null,
    sku: spec.sku !== undefined ? spec.sku : (line.sku || null),
    chargeCode: chargeCode || null,
    currency,
    expectedCents,
    billedCents,
    varianceCents,
    pricingMethod: spec.pricingMethod || 'exact',
    invoiceDate,
    chargeCategory: spec.chargeCategory || null,
    evidence,
    // snake_case aliases for interoperability with raw-row callers
    workspace_id: workspaceId,
    vendor_id: line.vendor_id,
    invoice_id: line.invoice_id,
    invoice_line_id: line.id || null,
    finding_fingerprint: fingerprint,
    rule_code: ruleCode,
    rule_module: ruleModule,
    reference_id: referenceId || null,
    charge_code: chargeCode || null,
    expected_cents: expectedCents,
    billed_cents: billedCents,
    variance_cents: varianceCents,
    pricing_method: spec.pricingMethod || 'exact',
    invoice_date: invoiceDate,
  };
}

/**
 * Deterministic canonical comparator ordering older/earlier lines as the original kept row.
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
function compareLinesChronological(a, b) {
  const dateCmp = String(a.invoice_date || '').localeCompare(String(b.invoice_date || ''));
  if (dateCmp !== 0) {
    return dateCmp;
  }
  const invCmp = String(a.invoice_id || '').localeCompare(String(b.invoice_id || ''));
  if (invCmp !== 0) {
    return invCmp;
  }
  const numCmp = Number(a.line_number || 0) - Number(b.line_number || 0);
  if (numCmp !== 0) {
    return numCmp;
  }
  return String(a.id || '').localeCompare(String(b.id || ''));
}

// ---------------------------------------------------------------------------
// Module 1: Duplicates / Double-Bills (DUP-001, DUP-002)
// ---------------------------------------------------------------------------

/**
 * Module 1 — Detects exact duplicates (`DUP-001`) and split-invoice /
 * cross-invoice duplicate charge references (`DUP-002`).
 *
 * @param {any} ctx
 * @returns {Array<Record<string, any>>}
 */
export function ruleDuplicates(ctx) {
  const lines = Array.isArray(ctx?.invoiceLines) ? ctx.invoiceLines : [];
  const vendorsById = ctx?.vendorsById || new Map();
  const duplicateLineIds = ctx?.duplicateLineIds instanceof Set ? ctx.duplicateLineIds : new Set();
  const netting = ctx?.nettedLineIds instanceof Set
    ? { nettedLineIds: ctx.nettedLineIds, creditOffsetByLineId: ctx.creditOffsetByLineId || new Map() }
    : computeCreditNetting(lines);

  /** @type {Array<Record<string, any>>} */
  const findings = [];
  const dup1Ids = new Set();
  const dup2Ids = new Set();

  const sorted = [...lines].sort(compareLinesChronological);

  /** @type {Map<string, any[]>} */
  const sameInvoiceGroups = new Map();
  /** @type {Map<string, any[]>} */
  const exactTrackGroups = new Map();
  /** @type {Map<string, any[]>} */
  const crossInvoiceOrderGroups = new Map();
  /** @type {Map<string, any[]>} */
  const fuzzyVendorGroups = new Map();
  /** @type {Map<string, any[]>} */
  const crossVendorGroups = new Map();

  for (const line of sorted) {
    const billed = Math.round(Number(line.billed_cents || 0));
    if (billed <= 0 || netting.nettedLineIds.has(line.id)) {
      continue;
    }
    const vendor = vendorsById.get(line.vendor_id);
    if (isTaxLine(line, vendor)) {
      continue;
    }
    const { chargeCode, chargeType } = resolveLineCharge(line, vendor);
    const lineCurr = normalizeIsoCurrency(line.currency || ctx?.workspaceCurrency) || 'USD';
    const trackNorm = normalizeRefId(line.tracking_or_pro);
    const bolNorm = normalizeRefId(line.bol_number);
    const orderNorm = normalizeRefId(line.order_id);
    const skuNorm = normalizeSku(line.sku);
    const ref = trackNorm || orderNorm || bolNorm;
    const isStorage = chargeType === 'STORAGE';
    const shipOrInvDate = line.ship_date || line.invoice_date || '';

    // 1. Same-invoice exact duplicate (same invoice, ref, charge, sku, qty, amount, currency, date).
    if (ref) {
      const sameKey = [
        line.vendor_id,
        line.invoice_id,
        ref,
        chargeCode,
        skuNorm,
        Number(line.qty || 1),
        billed,
        lineCurr,
        shipOrInvDate,
      ].join('\u001f');
      if (!sameInvoiceGroups.has(sameKey)) {
        sameInvoiceGroups.set(sameKey, []);
      }
      sameInvoiceGroups.get(sameKey).push(line);
    }

    // 2. Cross-invoice exact tracking/PRO or BOL duplicate (physical shipment uniquely identified).
    const shipmentRef = trackNorm || bolNorm;
    if (shipmentRef && !isStorage) {
      const exactKey = [line.vendor_id, shipmentRef, chargeCode, skuNorm, billed, lineCurr].join('\u001f');
      if (!exactTrackGroups.has(exactKey)) {
        exactTrackGroups.set(exactKey, []);
      }
      exactTrackGroups.get(exactKey).push(line);
    }

    // 3. Split-invoice / cross-invoice order/charge ref duplicate (no tracking/PRO).
    if (!shipmentRef && orderNorm && !isStorage) {
      const splitKey = [line.vendor_id, orderNorm, chargeCode, skuNorm].join('\u001f');
      if (!crossInvoiceOrderGroups.has(splitKey)) {
        crossInvoiceOrderGroups.set(splitKey, []);
      }
      crossInvoiceOrderGroups.get(splitKey).push(line);
    }

    // 4. Fuzzy cross-invoice near-duplicate (same vendor + ref + chargeCode).
    if (ref && !isStorage) {
      const fuzzyKey = [line.vendor_id, ref, chargeCode, skuNorm].join('\u001f');
      if (!fuzzyVendorGroups.has(fuzzyKey)) {
        fuzzyVendorGroups.set(fuzzyKey, []);
      }
      fuzzyVendorGroups.get(fuzzyKey).push(line);
    }

    // 5. Cross-vendor duplicate ref (length >= 8 avoids short generic order numbers).
    if (ref && ref.length >= 8 && !isStorage) {
      const xvKey = [ref, chargeType, chargeCode].join('\u001f');
      if (!crossVendorGroups.has(xvKey)) {
        crossVendorGroups.set(xvKey, []);
      }
      crossVendorGroups.get(xvKey).push(line);
    }
  }

  // Emit DUP-001 for same-invoice exact duplicates.
  for (const group of sameInvoiceGroups.values()) {
    if (group.length < 2) {
      continue;
    }
    const orig = group[0];
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      if (dup1Ids.has(dup.id)) {
        continue;
      }
      const creditOffset = netting.creditOffsetByLineId.get(dup.id) || 0;
      const netBilled = Math.round(Number(dup.billed_cents));
      const variance = Math.max(0, netBilled - creditOffset);
      if (variance <= 0) {
        continue;
      }
      dup1Ids.add(dup.id);
      duplicateLineIds.add(dup.id);
      const ref = linePrimaryRef(dup);
      const charge = resolveLineCharge(dup, vendorsById.get(dup.vendor_id));
      findings.push(makeRawFinding(ctx, dup, {
        ruleCode: 'DUP-001',
        ruleModule: 1,
        severity: variance >= 25000 ? 'CRITICAL' : 'HIGH',
        title: `Exact duplicate charge on invoice ${dup.invoice_number || dup.invoice_id} (${ref})`,
        referenceId: ref,
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: netBilled,
        varianceCents: variance,
        pricingMethod: 'duplicate_full',
        subKey: `SAME_INV_${orig.line_number || 1}`,
        evidence: {
          subtype: 'SAME_INVOICE_DOUBLE_BILL',
          referenceId: ref,
          chargeCode: charge.chargeCode,
          creditOffsetCents: creditOffset,
          originalInvoiceId: orig.invoice_id,
          originalInvoiceNumber: orig.invoice_number || orig.invoice_id,
          originalInvoiceDate: orig.invoice_date,
          originalLineNumber: orig.line_number,
          originalBilledCents: Math.round(Number(orig.billed_cents)),
          duplicateInvoiceNumber: dup.invoice_number || dup.invoice_id,
          duplicateInvoiceDate: dup.invoice_date,
          duplicateLineNumber: dup.line_number,
          duplicateBilledCents: netBilled,
          daysBetween: 0,
        },
      }));
    }
  }

  // Emit DUP-001 for cross-invoice exact tracking/PRO/BOL duplicates.
  for (const group of exactTrackGroups.values()) {
    if (group.length < 2) {
      continue;
    }
    const orig = group[0];
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      if (dup1Ids.has(dup.id) || dup.invoice_id === orig.invoice_id) {
        continue;
      }
      const creditOffset = netting.creditOffsetByLineId.get(dup.id) || 0;
      const netBilled = Math.round(Number(dup.billed_cents));
      const variance = Math.max(0, netBilled - creditOffset);
      if (variance <= 0) {
        continue;
      }
      dup1Ids.add(dup.id);
      duplicateLineIds.add(dup.id);
      const ref = dup.tracking_or_pro || dup.bol_number || linePrimaryRef(dup);
      const charge = resolveLineCharge(dup, vendorsById.get(dup.vendor_id));
      const daysBetween = (orig.invoice_date && dup.invoice_date)
        ? Math.abs(diffUtcDays(dup.invoice_date, orig.invoice_date))
        : 0;
      findings.push(makeRawFinding(ctx, dup, {
        ruleCode: 'DUP-001',
        ruleModule: 1,
        severity: variance >= 25000 ? 'CRITICAL' : 'HIGH',
        title: `Duplicate shipment ${ref} billed across invoices ${orig.invoice_number || orig.invoice_id} & ${dup.invoice_number || dup.invoice_id}`,
        referenceId: ref,
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: netBilled,
        varianceCents: variance,
        pricingMethod: 'duplicate_full',
        subKey: `CROSS_INV_${orig.invoice_id}`,
        evidence: {
          subtype: 'CROSS_INVOICE_DOUBLE_BILL',
          referenceId: ref,
          chargeCode: charge.chargeCode,
          creditOffsetCents: creditOffset,
          originalInvoiceId: orig.invoice_id,
          originalInvoiceNumber: orig.invoice_number || orig.invoice_id,
          originalInvoiceDate: orig.invoice_date,
          originalLineNumber: orig.line_number,
          originalBilledCents: Math.round(Number(orig.billed_cents)),
          duplicateInvoiceNumber: dup.invoice_number || dup.invoice_id,
          duplicateInvoiceDate: dup.invoice_date,
          duplicateLineNumber: dup.line_number,
          duplicateBilledCents: netBilled,
          daysBetween,
        },
      }));
    }
  }

  // Emit DUP-002 for split-invoice / cross-invoice duplicate charge ref (e.g., 3PL order fees).
  for (const group of crossInvoiceOrderGroups.values()) {
    if (group.length < 2) {
      continue;
    }
    const orig = group[0];
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      if (dup1Ids.has(dup.id) || dup2Ids.has(dup.id) || dup.invoice_id === orig.invoice_id) {
        continue;
      }
      const daysBetween = (orig.invoice_date && dup.invoice_date)
        ? Math.abs(diffUtcDays(dup.invoice_date, orig.invoice_date))
        : 0;
      const origAmt = Math.round(Number(orig.billed_cents));
      const dupAmt = Math.round(Number(dup.billed_cents));
      const minAmt = Math.min(origAmt, dupAmt);
      const amountDelta = Math.abs(dupAmt - origAmt);
      const fuzzyTol = Math.max(100, mulBpsRoundHalfUp(minAmt, 200)); // max($1.00, 2%)
      if (amountDelta !== 0 && (daysBetween > DEFAULT_FUZZY_DUP_DAYS || amountDelta > fuzzyTol)) {
        continue;
      }
      const creditOffset = netting.creditOffsetByLineId.get(dup.id) || 0;
      const variance = Math.max(0, dupAmt - creditOffset);
      if (variance <= 0) {
        continue;
      }
      dup2Ids.add(dup.id);
      duplicateLineIds.add(dup.id);
      const ref = dup.order_id || linePrimaryRef(dup);
      const charge = resolveLineCharge(dup, vendorsById.get(dup.vendor_id));
      findings.push(makeRawFinding(ctx, dup, {
        ruleCode: 'DUP-002',
        ruleModule: 1,
        severity: 'HIGH',
        title: `Split-invoice duplicate ${charge.chargeCode} fee for ${ref}`,
        referenceId: ref,
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: dupAmt,
        varianceCents: variance,
        pricingMethod: 'duplicate_full',
        subKey: `SPLIT_${orig.invoice_id}`,
        evidence: {
          subtype: amountDelta === 0 ? 'SPLIT_INVOICE_DUPLICATE_FEE' : 'SPLIT_INVOICE_NEAR_DUPLICATE',
          referenceId: ref,
          chargeCode: charge.chargeCode,
          creditOffsetCents: creditOffset,
          originalInvoiceId: orig.invoice_id,
          originalInvoiceNumber: orig.invoice_number || orig.invoice_id,
          originalInvoiceDate: orig.invoice_date,
          originalLineNumber: orig.line_number,
          originalBilledCents: origAmt,
          duplicateInvoiceNumber: dup.invoice_number || dup.invoice_id,
          duplicateInvoiceDate: dup.invoice_date,
          duplicateLineNumber: dup.line_number,
          duplicateBilledCents: dupAmt,
          amountDeltaCents: amountDelta,
          daysBetween,
        },
      }));
    }
  }

  // Emit DUP-002 for cross-invoice near-duplicate amounts with tracking/PRO/BOL.
  for (const group of fuzzyVendorGroups.values()) {
    if (group.length < 2) {
      continue;
    }
    const orig = group[0];
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      if (dup1Ids.has(dup.id) || dup2Ids.has(dup.id) || dup.invoice_id === orig.invoice_id) {
        continue;
      }
      const origAmt = Math.round(Number(orig.billed_cents));
      const dupAmt = Math.round(Number(dup.billed_cents));
      const amountDelta = Math.abs(dupAmt - origAmt);
      if (amountDelta === 0) {
        continue; // Already caught by DUP-001 or split-invoice pass.
      }
      const daysBetween = (orig.invoice_date && dup.invoice_date)
        ? Math.abs(diffUtcDays(dup.invoice_date, orig.invoice_date))
        : 0;
      const fuzzyTol = Math.max(100, mulBpsRoundHalfUp(Math.min(origAmt, dupAmt), 200));
      if (daysBetween > DEFAULT_FUZZY_DUP_DAYS || amountDelta > fuzzyTol) {
        continue;
      }
      const creditOffset = netting.creditOffsetByLineId.get(dup.id) || 0;
      const variance = Math.max(0, dupAmt - creditOffset);
      if (variance <= 0) {
        continue;
      }
      dup2Ids.add(dup.id);
      duplicateLineIds.add(dup.id);
      const ref = linePrimaryRef(dup);
      const charge = resolveLineCharge(dup, vendorsById.get(dup.vendor_id));
      findings.push(makeRawFinding(ctx, dup, {
        ruleCode: 'DUP-002',
        ruleModule: 1,
        severity: 'HIGH',
        title: `Near-duplicate charge ref ${ref} across invoices`,
        referenceId: ref,
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: dupAmt,
        varianceCents: variance,
        pricingMethod: 'duplicate_full',
        subKey: `NEAR_${orig.invoice_id}`,
        evidence: {
          subtype: 'NEAR_DUPLICATE_AMOUNT',
          referenceId: ref,
          chargeCode: charge.chargeCode,
          creditOffsetCents: creditOffset,
          originalInvoiceId: orig.invoice_id,
          originalInvoiceNumber: orig.invoice_number || orig.invoice_id,
          originalInvoiceDate: orig.invoice_date,
          originalLineNumber: orig.line_number,
          originalBilledCents: origAmt,
          duplicateInvoiceNumber: dup.invoice_number || dup.invoice_id,
          duplicateInvoiceDate: dup.invoice_date,
          duplicateLineNumber: dup.line_number,
          duplicateBilledCents: dupAmt,
          amountDeltaCents: amountDelta,
          daysBetween,
        },
      }));
    }
  }

  // Emit DUP-002 for cross-vendor duplicate billing on the same shipment reference.
  for (const group of crossVendorGroups.values()) {
    if (group.length < 2) {
      continue;
    }
    const orig = group[0];
    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      if (dup1Ids.has(dup.id) || dup2Ids.has(dup.id) || dup.vendor_id === orig.vendor_id) {
        continue;
      }
      const daysBetween = (orig.invoice_date && dup.invoice_date)
        ? Math.abs(diffUtcDays(dup.invoice_date, orig.invoice_date))
        : 0;
      const origAmt = Math.round(Number(orig.billed_cents));
      const dupAmt = Math.round(Number(dup.billed_cents));
      const fuzzyTol = Math.max(100, mulBpsRoundHalfUp(Math.min(origAmt, dupAmt), 200));
      if (daysBetween > DEFAULT_FUZZY_DUP_DAYS || Math.abs(dupAmt - origAmt) > fuzzyTol) {
        continue;
      }
      const creditOffset = netting.creditOffsetByLineId.get(dup.id) || 0;
      const variance = Math.max(0, dupAmt - creditOffset);
      if (variance <= 0) {
        continue;
      }
      dup2Ids.add(dup.id);
      duplicateLineIds.add(dup.id);
      const ref = linePrimaryRef(dup);
      const charge = resolveLineCharge(dup, vendorsById.get(dup.vendor_id));
      findings.push(makeRawFinding(ctx, dup, {
        ruleCode: 'DUP-002',
        ruleModule: 1,
        severity: 'HIGH',
        title: `Cross-vendor duplicate charge ref ${ref}`,
        referenceId: ref,
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: dupAmt,
        varianceCents: variance,
        pricingMethod: 'duplicate_full',
        subKey: `XV_${orig.vendor_id}_${orig.invoice_id}`,
        evidence: {
          subtype: 'CROSS_VENDOR_DOUBLE_BILL',
          referenceId: ref,
          chargeCode: charge.chargeCode,
          originalVendorId: orig.vendor_id,
          duplicateVendorId: dup.vendor_id,
          originalInvoiceNumber: orig.invoice_number || orig.invoice_id,
          originalInvoiceDate: orig.invoice_date,
          originalBilledCents: origAmt,
          duplicateInvoiceNumber: dup.invoice_number || dup.invoice_id,
          duplicateInvoiceDate: dup.invoice_date,
          duplicateBilledCents: dupAmt,
          daysBetween,
          verificationNote: 'Verify whether second vendor is an authorized freight pass-through.',
        },
      }));
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Module 2: Parcel Rate-Card & Money-Back Guarantee (PAR-RATE, PAR-MBG)
// ---------------------------------------------------------------------------

/**
 * Module 2 — Reconciles parcel base rates, discounts, minimum charges, fuel
 * surcharges (`PAR-RATE`), and guaranteed late-delivery refunds (`PAR-MBG`).
 * STRICTLY skips `PAR-MBG` whenever `vendor.mbg_waived === 1`.
 *
 * @param {any} ctx
 * @returns {Array<Record<string, any>>}
 */
export function ruleParcelRateCard(ctx) {
  const lines = Array.isArray(ctx?.invoiceLines) ? ctx.invoiceLines : [];
  const vendorsById = ctx?.vendorsById || new Map();
  const rateCardsByVendor = ctx?.rateCardsByVendor || new Map();
  const duplicateLineIds = ctx?.duplicateLineIds instanceof Set ? ctx.duplicateLineIds : new Set();
  const mbgClaimedLineIds = ctx?.mbgClaimedLineIds instanceof Set ? ctx.mbgClaimedLineIds : new Set();
  const nettedLineIds = ctx?.nettedLineIds instanceof Set ? ctx.nettedLineIds : new Set();
  const toleranceCents = Math.max(0, Math.round(readNumOr(ctx?.toleranceCents, 5)));
  const freightWithSeparateFuel = ctx?.freightWithSeparateFuel || buildSeparateFuelIndex(lines);

  /** @type {Map<string, Record<string, any>>} */
  const freightByInvoiceAndTrack = new Map();
  for (const line of lines) {
    if (line.tracking_or_pro && line.charge_type === 'FREIGHT') {
      freightByInvoiceAndTrack.set(`${line.invoice_id}\u001f${normalizeRefId(line.tracking_or_pro)}`, line);
    }
  }

  /** @type {Array<Record<string, any>>} */
  const findings = [];

  for (const line of lines) {
    const vendor = vendorsById.get(line.vendor_id);
    if (!vendor || String(vendor.vendor_type).toLowerCase() !== 'parcel') {
      continue;
    }
    const billed = Math.round(Number(line.billed_cents || 0));
    if (billed <= 0 || duplicateLineIds.has(line.id) || nettedLineIds.has(line.id)) {
      continue;
    }
    if (isTaxLine(line, vendor)) {
      continue;
    }
    const charge = resolveLineCharge(line, vendor);

    // --- PAR-MBG: Late Guaranteed Delivery Refund ---
    // STRICT GUARD: Skip completely when vendor.mbg_waived === 1!
    if (charge.chargeType === 'FREIGHT' && Number(vendor.mbg_waived) !== 1) {
      const promised = line.promised_delivery_date ? parseDateToIso(String(line.promised_delivery_date)) : null;
      const actual = line.actual_delivery_date ? parseDateToIso(String(line.actual_delivery_date)) : null;
      const exceptionCode = extractExceptionCode(line);
      if (promised && actual && !exceptionCode) {
        const daysLate = diffUtcDays(actual, promised);
        if (daysLate > 0) {
          mbgClaimedLineIds.add(line.id);
          findings.push(makeRawFinding(ctx, line, {
            ruleCode: 'PAR-MBG',
            ruleModule: 2,
            severity: 'HIGH',
            title: `Late guaranteed delivery (${daysLate}d past commitment) — ${linePrimaryRef(line) || line.service_code || 'Parcel'}`,
            chargeCode: charge.chargeCode,
            expectedCents: 0,
            billedCents: billed,
            varianceCents: billed,
            pricingMethod: 'exact',
            subKey: 'MBG_LATE',
            evidence: {
              serviceCode: line.service_code || null,
              promisedDeliveryDate: promised,
              actualDeliveryDate: actual,
              daysLate,
              mbgWaived: false,
              mbgWindowDays: resolveClaimWindowDays(vendor, 'PAR-MBG'),
              baseChargeCents: line.base_charge_cents !== null && line.base_charge_cents !== undefined ? Math.round(Number(line.base_charge_cents)) : null,
              fuelChargeCents: line.fuel_charge_cents !== null && line.fuel_charge_cents !== undefined ? Math.round(Number(line.fuel_charge_cents)) : null,
              billedCents: billed,
              note: 'PAR-MBG claims 100% freight refund; PAR-RATE and PAR-DIM are suppressed on this line to avoid double-counting.',
            },
          }));
          continue;
        }
      }
    }

    if (mbgClaimedLineIds.has(line.id)) {
      continue;
    }

    const refDate = line.ship_date || line.invoice_date || ctx.asOfDate || todayUtc();
    const card = findActiveRateCard(rateCardsByVendor, line.vendor_id, line.service_code, refDate);
    if (!card || isCrossCurrencyMismatch(line, card, ctx)) {
      continue;
    }

    // --- PAR-RATE on FREIGHT lines (zone/weight tier * discount, min charge, fuel) ---
    if (charge.chargeType === 'FREIGHT') {
      const billedWeightLb = Number(line.billed_weight_lb || 0);
      const effectiveDiv = Number(line.billed_dim_divisor || card.dim_divisor || vendor.dim_divisor || 139);
      const dimWt = (line.billed_length_in > 0 && line.billed_width_in > 0 && line.billed_height_in > 0)
        ? computeDimWeightLb({
          lengthIn: Number(line.billed_length_in),
          widthIn: Number(line.billed_width_in),
          heightIn: Number(line.billed_height_in),
        }, effectiveDiv)
        : 0;
      const ratedWeightLb = billedWeightLb > 0 ? billedWeightLb : dimWt;
      if (ratedWeightLb <= 0) {
        continue;
      }

      const calc = computeParcelExpectedCents(card, line, ratedWeightLb, freightWithSeparateFuel);
      if (!calc) {
        continue;
      }

      // Counterfactual decomposition: PAR-RATE compares billed vs rate-card price at carrier's BILLED weight;
      // PAR-DIM isolates the pure weight/dimension delta (E_billed - E_true).
      const varianceCents = billed - calc.expectedTotalCents;
      if (varianceCents > toleranceCents) {
        const billedBase = (line.base_charge_cents !== null && line.base_charge_cents !== undefined)
          ? Math.round(Number(line.base_charge_cents))
          : null;
        const billedFuel = (line.fuel_charge_cents !== null && line.fuel_charge_cents !== undefined)
          ? Math.round(Number(line.fuel_charge_cents))
          : null;
        const subtype = calc.usedMinCharge ? 'MIN_CHARGE_OVERBILL' : 'RATE_CARD_DISCOUNT_DRIFT';
        const fuelDriftCents = (billedFuel !== null && calc.includesFuel)
          ? (billedFuel - calc.expectedFuelCents)
          : null;

        findings.push(makeRawFinding(ctx, line, {
          ruleCode: 'PAR-RATE',
          ruleModule: 2,
          severity: varianceCents >= 10000 ? 'HIGH' : 'MEDIUM',
          title: `Parcel rate-card overbill on ${line.service_code || 'parcel'} Zone ${normalizeZone(line.zone) || 'ALL'} (${ratedWeightLb} lb)`,
          chargeCode: charge.chargeCode,
          expectedCents: calc.expectedTotalCents,
          billedCents: billed,
          varianceCents,
          pricingMethod: 'rate_card',
          subKey: subtype,
          evidence: {
            subtype,
            rateCardId: card.id,
            rateCardName: card.name,
            serviceCode: line.service_code || card.service_code,
            zone: normalizeZone(line.zone) || 'ALL',
            billedWeightLb: ratedWeightLb,
            tierMinWeightLb: Number(calc.tier.min_weight_lb),
            tierMaxWeightLb: Number(calc.tier.max_weight_lb),
            rawTierBaseCents: calc.rawTierCents,
            contractDiscountPct: Number(card.discount_pct || 0),
            discountedBaseCents: calc.discountedCents,
            minChargeCents: Math.round(Number(card.min_charge_cents || 0)),
            usedMinCharge: calc.usedMinCharge,
            expectedBaseCents: calc.expectedBaseCents,
            contractFuelPct: Number(card.fuel_surcharge_pct || 0),
            includesFuelInBilled: calc.includesFuel,
            expectedFuelCents: calc.expectedFuelCents,
            expectedTotalCents: calc.expectedTotalCents,
            billedBaseCents: billedBase,
            billedFuelCents: billedFuel,
            fuelDriftCents,
            billedCents: billed,
            varianceCents,
          },
        }));
      }
      continue;
    }

    // --- PAR-RATE on separate FUEL surcharge lines ---
    if (charge.chargeType === 'FUEL' || charge.chargeCode === 'FUEL') {
      const sibling = line.tracking_or_pro
        ? freightByInvoiceAndTrack.get(`${line.invoice_id}\u001f${normalizeRefId(line.tracking_or_pro)}`)
        : null;
      if (!sibling) {
        continue;
      }
      const fuelBps = percentToBps(card.fuel_surcharge_pct || 0);
      const baseRefCents = (sibling.base_charge_cents !== null && sibling.base_charge_cents !== undefined && Number(sibling.base_charge_cents) > 0)
        ? Math.round(Number(sibling.base_charge_cents))
        : Math.round(Number(sibling.billed_cents || 0));
      const expectedFuelCents = mulBpsRoundHalfUp(baseRefCents, fuelBps);
      const varianceCents = billed - expectedFuelCents;
      if (varianceCents > toleranceCents) {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: 'PAR-RATE',
          ruleModule: 2,
          severity: 'MEDIUM',
          title: `Excess fuel surcharge vs. ${Number(card.fuel_surcharge_pct || 0)}% contract rate`,
          chargeCode: 'FUEL',
          expectedCents: expectedFuelCents,
          billedCents: billed,
          varianceCents,
          pricingMethod: 'rate_card',
          subKey: 'FUEL_SURCHARGE_DRIFT',
          evidence: {
            subtype: 'FUEL_SURCHARGE_DRIFT',
            rateCardId: card.id,
            rateCardName: card.name,
            baseFreightCents: baseRefCents,
            contractFuelPct: Number(card.fuel_surcharge_pct || 0),
            expectedFuelCents,
            billedFuelCents: billed,
            varianceCents,
          },
        }));
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Module 3: DIM Weight vs. SKU Box Master (PAR-DIM)
// ---------------------------------------------------------------------------

/**
 * Module 3 — Compares billed box dimensions, carrier DIM divisor (e.g., 139 vs 166),
 * and billed weight against SKU master dimensions and actual weight (`PAR-DIM`).
 *
 * @param {any} ctx
 * @returns {Array<Record<string, any>>}
 */
export function ruleDimWeight(ctx) {
  const lines = Array.isArray(ctx?.invoiceLines) ? ctx.invoiceLines : [];
  const vendorsById = ctx?.vendorsById || new Map();
  const rateCardsByVendor = ctx?.rateCardsByVendor || new Map();
  const skusByCode = ctx?.skusByCode || new Map();
  const wmsOrderLinesByOrderPk = ctx?.wmsOrderLinesByOrderPk || new Map();
  const duplicateLineIds = ctx?.duplicateLineIds instanceof Set ? ctx.duplicateLineIds : new Set();
  const mbgClaimedLineIds = ctx?.mbgClaimedLineIds instanceof Set ? ctx.mbgClaimedLineIds : new Set();
  const nettedLineIds = ctx?.nettedLineIds instanceof Set ? ctx.nettedLineIds : new Set();
  const toleranceCents = Math.max(0, Math.round(readNumOr(ctx?.toleranceCents, 5)));
  const freightWithSeparateFuel = ctx?.freightWithSeparateFuel || buildSeparateFuelIndex(lines);

  /** @type {Array<Record<string, any>>} */
  const findings = [];

  for (const line of lines) {
    const vendor = vendorsById.get(line.vendor_id);
    if (!vendor || String(vendor.vendor_type).toLowerCase() !== 'parcel') {
      continue;
    }
    if (isTaxLine(line, vendor)) {
      continue;
    }
    const charge = resolveLineCharge(line, vendor);
    if (charge.chargeType !== 'FREIGHT') {
      continue;
    }
    const billed = Math.round(Number(line.billed_cents || 0));
    if (billed <= 0 || duplicateLineIds.has(line.id) || mbgClaimedLineIds.has(line.id) || nettedLineIds.has(line.id)) {
      continue;
    }

    const refDate = line.ship_date || line.invoice_date || ctx.asOfDate || todayUtc();
    const card = findActiveRateCard(rateCardsByVendor, line.vendor_id, line.service_code, refDate);
    if (card && isCrossCurrencyMismatch(line, card, ctx)) {
      continue;
    }
    const contractDivisor = Math.max(1, Math.round(readNumOr(card?.dim_divisor ?? vendor.dim_divisor, 139)));
    const billedDivisor = Math.max(1, Math.round(readNumOr(line.billed_dim_divisor, contractDivisor)));

    const bL = Number(line.billed_length_in || 0);
    const bW = Number(line.billed_width_in || 0);
    const bH = Number(line.billed_height_in || 0);
    const hasBilledDims = bL > 0 && bW > 0 && bH > 0;
    const billedDimAtBilledDiv = hasBilledDims
      ? computeDimWeightLb({ lengthIn: bL, widthIn: bW, heightIn: bH }, billedDivisor)
      : 0;
    const billedDimAtContractDiv = hasBilledDims
      ? computeDimWeightLb({ lengthIn: bL, widthIn: bW, heightIn: bH }, contractDivisor)
      : 0;
    const carrierBilledWeightLb = Number(line.billed_weight_lb || 0) > 0
      ? Number(line.billed_weight_lb)
      : billedDimAtBilledDiv;

    if (carrierBilledWeightLb <= 0) {
      continue;
    }

    // Resolve ground-truth SKU master (direct line.sku first, else single-SKU single-unit WMS order).
    let sku = line.sku ? skusByCode.get(normalizeSku(line.sku)) || null : null;
    let truthSource = sku ? 'sku_master' : null;
    if (!sku) {
      const wmsOrder = lookupWmsOrder(ctx, line);
      if (wmsOrder && Number(wmsOrder.is_single_sku) === 1 && Number(wmsOrder.unit_count) === 1) {
        const orderLines = wmsOrderLinesByOrderPk.get(wmsOrder.id) || [];
        if (orderLines.length === 1 && Number(orderLines[0].qty) === 1) {
          const candidate = skusByCode.get(normalizeSku(orderLines[0].sku));
          if (candidate) {
            sku = candidate;
            truthSource = 'wms_single_sku';
          }
        }
        if (!sku && wmsOrder.shipped_length_in > 0 && wmsOrder.shipped_width_in > 0 && wmsOrder.shipped_height_in > 0) {
          sku = {
            sku: orderLines[0]?.sku || line.sku || null,
            length_in: wmsOrder.shipped_length_in,
            width_in: wmsOrder.shipped_width_in,
            height_in: wmsOrder.shipped_height_in,
            actual_weight_lb: wmsOrder.shipped_weight_lb || 0,
          };
          truthSource = 'wms_shipped_dims';
        }
      }
    }

    let trueBillableWeightLb = 0;
    let skuDimWeightLb = 0;
    let skuActualWeightLb = 0;
    let dimInflated = false;
    const divisorMismatch = hasBilledDims && billedDivisor < contractDivisor;

    if (sku) {
      skuDimWeightLb = computeDimWeightLb({
        lengthIn: Number(sku.length_in),
        widthIn: Number(sku.width_in),
        heightIn: Number(sku.height_in),
      }, contractDivisor);
      skuActualWeightLb = Number(sku.actual_weight_lb || 0);
      trueBillableWeightLb = Math.max(Math.ceil(skuActualWeightLb - 1e-9), skuDimWeightLb);
      dimInflated = hasBilledDims && (
        bL * bW * bH > Number(sku.length_in) * Number(sku.width_in) * Number(sku.height_in) + 1e-6
      );
    } else if (divisorMismatch) {
      trueBillableWeightLb = billedDimAtContractDiv;
      truthSource = 'dim_divisor_check';
    } else {
      continue;
    }

    const weightTolLb = Math.max(0.5, readNumOr(vendor.weight_tolerance_lb, 0.5));
    const excessWeightLb = Number((carrierBilledWeightLb - trueBillableWeightLb).toFixed(2));
    if (excessWeightLb <= weightTolLb - 1e-9) {
      continue;
    }

    const subtype = dimInflated && divisorMismatch
      ? 'DIM_INFLATION_AND_DIVISOR'
      : (divisorMismatch ? 'WRONG_DIM_DIVISOR' : 'INFLATED_BOX_DIMS');

    const evidenceBase = {
      subtype,
      truthSource,
      sku: sku?.sku || line.sku || null,
      billedDimsIn: hasBilledDims ? { lengthIn: bL, widthIn: bW, heightIn: bH } : null,
      skuDimsIn: sku ? { lengthIn: Number(sku.length_in), widthIn: Number(sku.width_in), heightIn: Number(sku.height_in) } : null,
      skuActualWeightLb: sku ? skuActualWeightLb : null,
      skuDimWeightLb: sku ? skuDimWeightLb : null,
      billedDimDivisor: billedDivisor,
      contractDimDivisor: contractDivisor,
      divisorMismatch,
      dimInflated,
      billedDimWeightAtContractDivLb: hasBilledDims ? billedDimAtContractDiv : null,
      billedWeightLb: carrierBilledWeightLb,
      trueBillableWeightLb,
      excessWeightLb,
    };

    // Counterfactual waterfall pricing (sum-invariant with PAR-RATE):
    // PAR-DIM claims max(0, min(billed, E_billed) - E_true).
    if (card) {
      const calcBilled = computeParcelExpectedCents(card, line, carrierBilledWeightLb, freightWithSeparateFuel);
      const calcTrue = computeParcelExpectedCents(card, line, trueBillableWeightLb, freightWithSeparateFuel);
      if (calcBilled && calcTrue) {
        const cappedBilled = Math.min(billed, calcBilled.expectedTotalCents);
        const varianceCents = Math.max(0, cappedBilled - calcTrue.expectedTotalCents);
        if (varianceCents <= toleranceCents) {
          continue;
        }
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: 'PAR-DIM',
          ruleModule: 3,
          severity: varianceCents >= 5000 ? 'HIGH' : 'MEDIUM',
          title: `DIM weight overcharge: billed ${carrierBilledWeightLb} lb vs. true ${trueBillableWeightLb} lb (${subtype === 'WRONG_DIM_DIVISOR' ? `${billedDivisor} vs ${contractDivisor}` : (sku?.sku || 'box master')})`,
          sku: sku?.sku || line.sku || null,
          chargeCode: charge.chargeCode,
          expectedCents: calcTrue.expectedTotalCents,
          billedCents: cappedBilled,
          varianceCents,
          pricingMethod: 'rate_card',
          subKey: subtype,
          evidence: {
            ...evidenceBase,
            rateCardId: card.id,
            rateCardName: card.name,
            expectedAtBilledWeightCents: calcBilled.expectedTotalCents,
            expectedAtTrueWeightCents: calcTrue.expectedTotalCents,
            invoiceBilledCents: billed,
            varianceCents,
          },
        }));
        continue;
      }
    }

    // No rate card available: never fabricate dollars — emit documentary weight-delta finding.
    findings.push(makeRawFinding(ctx, line, {
      ruleCode: 'PAR-DIM',
      ruleModule: 3,
      severity: 'MEDIUM',
      title: `DIM weight variance: billed ${carrierBilledWeightLb} lb vs. true ${trueBillableWeightLb} lb (rate card needed for $)`,
      sku: sku?.sku || line.sku || null,
      chargeCode: charge.chargeCode,
      expectedCents: billed,
      billedCents: billed,
      varianceCents: 0,
      pricingMethod: 'weight_delta_only',
      subKey: subtype,
      evidence: {
        ...evidenceBase,
        note: 'No active rate card matched for dollar pricing; reporting exact weight delta only.',
      },
    }));
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Module 4: Address Book & Accessorial Guard (ACC-RESI, ACC-LIFT, ACC-AUTH)
// ---------------------------------------------------------------------------

/**
 * Module 4 — Flags residential surcharges on verified COMMERCIAL_DOCK addresses
 * (`ACC-RESI`), unauthorized liftgate surcharges (`ACC-LIFT`), and excluded or
 * over-cap accessorials (`ACC-AUTH`).
 *
 * @param {any} ctx
 * @returns {Array<Record<string, any>>}
 */
export function ruleAddressAndAccessorials(ctx) {
  const lines = Array.isArray(ctx?.invoiceLines) ? ctx.invoiceLines : [];
  const vendorsById = ctx?.vendorsById || new Map();
  const rateCardsByVendor = ctx?.rateCardsByVendor || new Map();
  const duplicateLineIds = ctx?.duplicateLineIds instanceof Set ? ctx.duplicateLineIds : new Set();
  const nettedLineIds = ctx?.nettedLineIds instanceof Set ? ctx.nettedLineIds : new Set();
  const toleranceCents = Math.max(0, Math.round(readNumOr(ctx?.toleranceCents, 5)));

  /** @type {Array<Record<string, any>>} */
  const findings = [];

  for (const line of lines) {
    const billed = Math.round(Number(line.billed_cents || 0));
    if (billed <= 0 || duplicateLineIds.has(line.id) || nettedLineIds.has(line.id)) {
      continue;
    }
    const vendor = vendorsById.get(line.vendor_id);
    if (!vendor) {
      continue;
    }
    if (isTaxLine(line, vendor)) {
      continue;
    }
    const charge = resolveLineCharge(line, vendor);
    const isAccessorial = charge.chargeType === 'ACCESSORIAL'
      || charge.chargeCode === 'RES'
      || charge.chargeCode === 'LIFT';
    if (!isAccessorial) {
      continue;
    }

    const bolMatch = lookupBolForLine(ctx, line);
    const bol = bolMatch ? bolMatch.bol : null;
    const bolAuthorized = bol ? parseAuthorizedAccessorials(bol.authorized_accessorials_json) : new Set();
    const address = lookupAddressForLine(ctx, line, bol);
    const refDate = line.ship_date || line.invoice_date || ctx.asOfDate || todayUtc();
    const card = findActiveRateCard(rateCardsByVendor, line.vendor_id, line.service_code, refDate, {
      requireAccessorial: charge.chargeCode,
    });
    const safeCard = (card && !isCrossCurrencyMismatch(line, card, ctx)) ? card : null;
    const cardAccMap = getAccessorialMap(safeCard);
    const scheduleEntry = cardAccMap.get(charge.chargeCode) || null;

    // --- ACC-RESI: Residential surcharge billed to verified COMMERCIAL_DOCK ---
    if (charge.chargeCode === 'RES') {
      if (address && address.address_type === 'COMMERCIAL_DOCK') {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: 'ACC-RESI',
          ruleModule: 4,
          severity: 'MEDIUM',
          title: `Residential surcharge on verified COMMERCIAL_DOCK (${address.company_name || address.street1})`,
          chargeCode: 'RES',
          expectedCents: 0,
          billedCents: billed,
          varianceCents: billed,
          pricingMethod: 'accessorial_full',
          subKey: 'RESI_ON_COMMERCIAL_DOCK',
          evidence: {
            subtype: 'RESI_ON_COMMERCIAL_DOCK',
            addressType: address.address_type,
            companyName: address.company_name || '',
            street1: address.street1,
            city: address.city,
            state: address.state,
            postalCode: address.postal_code,
            verificationSource: address.verification_source,
            addressHash: address.address_hash,
            billedCents: billed,
          },
        }));
        continue;
      }
      // Genuine RESIDENTIAL (or UNKNOWN): fall through to ACC-AUTH schedule cap check only!
    }

    // --- ACC-LIFT: Unauthorized liftgate vs. BOL / address_book ---
    if (charge.chargeCode === 'LIFT') {
      const authorizedOnBol = bolAuthorized.has('LIFT') || bolAuthorized.has('LIFTGATE') || bolAuthorized.has('LGT');
      const requiredByAddress = Boolean(address && Number(address.has_liftgate_required) === 1);
      if (authorizedOnBol || requiredByAddress) {
        // Authorized liftgate — only check over-cap against rate card schedule below.
        if (scheduleEntry && !scheduleEntry.excluded && scheduleEntry.capCents !== null) {
          const expectedCents = mulQtyCentsRoundHalfUp(Math.max(1, Number(line.qty || 1)), scheduleEntry.capCents);
          if (billed - expectedCents > toleranceCents) {
            findings.push(makeRawFinding(ctx, line, {
              ruleCode: 'ACC-AUTH',
              ruleModule: 4,
              severity: 'MEDIUM',
              title: `Liftgate fee over schedule cap ($${(billed / 100).toFixed(2)} vs $${(expectedCents / 100).toFixed(2)})`,
              chargeCode: 'LIFT',
              expectedCents,
              billedCents: billed,
              varianceCents: billed - expectedCents,
              pricingMethod: 'schedule',
              subKey: 'OVER_SCHEDULE_CAP',
              evidence: {
                subtype: 'OVER_SCHEDULE_CAP',
                chargeCode: 'LIFT',
                rateCardId: card.id,
                scheduleCapCents: scheduleEntry.capCents,
                qty: Number(line.qty || 1),
                expectedCents,
                billedCents: billed,
                authorizedOnBol,
                requiredByAddress,
              },
            }));
          }
        }
        continue;
      }

      const dockNoLiftgate = Boolean(
        address && address.address_type === 'COMMERCIAL_DOCK' && Number(address.has_liftgate_required) === 0,
      );
      if (bol || dockNoLiftgate) {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: 'ACC-LIFT',
          ruleModule: 4,
          severity: 'MEDIUM',
          title: `Unauthorized liftgate fee${bol ? ` (not on ${bol.bol_number})` : ' on commercial dock'}`,
          chargeCode: 'LIFT',
          expectedCents: 0,
          billedCents: billed,
          varianceCents: billed,
          pricingMethod: 'accessorial_full',
          subKey: 'UNAUTHORIZED_LIFTGATE',
          evidence: {
            subtype: 'UNAUTHORIZED_LIFTGATE',
            bolNumber: bol?.bol_number || null,
            proNumber: bol?.pro_number || line.tracking_or_pro || null,
            bolAuthorizedAccessorials: [...bolAuthorized],
            addressType: address?.address_type || null,
            hasLiftgateRequired: address ? Boolean(address.has_liftgate_required) : null,
            street1: address?.street1 || line.dest_street1 || null,
            billedCents: billed,
            proofRequested: 'Signed delivery receipt confirming liftgate service was requested and performed.',
          },
        }));
        continue;
      }
    }

    // --- ACC-AUTH: Excluded, over-cap, or unapproved accessorial ---
    if (scheduleEntry) {
      if (scheduleEntry.excluded) {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: 'ACC-AUTH',
          ruleModule: 4,
          severity: 'MEDIUM',
          title: `Contract-excluded accessorial billed: ${charge.chargeCode}`,
          chargeCode: charge.chargeCode,
          expectedCents: 0,
          billedCents: billed,
          varianceCents: billed,
          pricingMethod: 'accessorial_full',
          subKey: 'EXCLUDED_ACCESSORIAL',
          evidence: {
            subtype: 'EXCLUDED_ACCESSORIAL',
            chargeCode: charge.chargeCode,
            rateCardId: card.id,
            rateCardName: card.name,
            scheduleStatus: 'EXCLUDED',
            billedCents: billed,
          },
        }));
        continue;
      }
      if (scheduleEntry.capCents !== null) {
        const qty = Math.max(1, Number(line.qty || 1));
        const expectedCents = mulQtyCentsRoundHalfUp(qty, scheduleEntry.capCents);
        if (billed - expectedCents > toleranceCents) {
          findings.push(makeRawFinding(ctx, line, {
            ruleCode: 'ACC-AUTH',
            ruleModule: 4,
            severity: 'MEDIUM',
            title: `Accessorial ${charge.chargeCode} over contract schedule cap`,
            chargeCode: charge.chargeCode,
            expectedCents,
            billedCents: billed,
            varianceCents: billed - expectedCents,
            pricingMethod: 'schedule',
            subKey: 'OVER_SCHEDULE_CAP',
            evidence: {
              subtype: 'OVER_SCHEDULE_CAP',
              chargeCode: charge.chargeCode,
              rateCardId: card.id,
              rateCardName: card.name,
              scheduleCapCents: scheduleEntry.capCents,
              qty,
              expectedCents,
              billedCents: billed,
              varianceCents: billed - expectedCents,
            },
          }));
        }
        continue;
      }
    }

    // Unapproved accessorial (only when rate card defines an accessorial schedule and approval is required).
    if (
      Number(vendor.require_accessorial_approval) === 1
      && card
      && cardAccMap.size > 0
      && !bolAuthorized.has(charge.chargeCode)
      && charge.chargeCode !== 'REWEIGH_FEE'
      && charge.chargeCode !== 'RECLASS_FEE'
      && charge.chargeCode !== 'RES'
    ) {
      findings.push(makeRawFinding(ctx, line, {
        ruleCode: 'ACC-AUTH',
        ruleModule: 4,
        severity: 'MEDIUM',
        title: `Unapproved accessorial ${charge.chargeCode} not on contract schedule or BOL`,
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: billed,
        varianceCents: billed,
        pricingMethod: 'accessorial_full',
        subKey: 'UNAPPROVED_ACCESSORIAL',
        evidence: {
          subtype: 'UNAPPROVED_ACCESSORIAL',
          chargeCode: charge.chargeCode,
          rateCardId: card.id,
          rateCardName: card.name,
          bolNumber: bol?.bol_number || null,
          bolAuthorizedAccessorials: [...bolAuthorized],
          billedCents: billed,
        },
      }));
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Module 5: 3PL Pick / Pack & Kit Double-Count (3PL-PICK, 3PL-KIT)
// ---------------------------------------------------------------------------

/**
 * Module 5 — Catches cancelled orders billed as shipped, single-SKU orders billed
 * as multi-pick, excess pick quantities/rates (`3PL-PICK`), and kit parent +
 * child component double-counts (`3PL-KIT`).
 *
 * @param {any} ctx
 * @returns {Array<Record<string, any>>}
 */
export function rule3plPickAndKit(ctx) {
  const lines = Array.isArray(ctx?.invoiceLines) ? ctx.invoiceLines : [];
  const vendorsById = ctx?.vendorsById || new Map();
  const rateCardsByVendor = ctx?.rateCardsByVendor || new Map();
  const skusByCode = ctx?.skusByCode || new Map();
  const wmsOrderLinesByOrderPk = ctx?.wmsOrderLinesByOrderPk || new Map();
  const duplicateLineIds = ctx?.duplicateLineIds instanceof Set ? ctx.duplicateLineIds : new Set();
  const nettedLineIds = ctx?.nettedLineIds instanceof Set ? ctx.nettedLineIds : new Set();
  const toleranceCents = Math.max(0, Math.round(readNumOr(ctx?.toleranceCents, 5)));

  /** @type {Array<Record<string, any>>} */
  const findings = [];
  const kitHandledLineIds = new Set();

  // Group 3PL pick/kit lines by (invoice_id, order_id) for kit & order-level checks.
  /** @type {Map<string, any[]>} */
  const orderGroups = new Map();
  /** @type {any[]} */
  const pickKitLines = [];

  for (const line of lines) {
    const vendor = vendorsById.get(line.vendor_id);
    if (!vendor || String(vendor.vendor_type).toLowerCase() !== '3pl') {
      continue;
    }
    const billed = Math.round(Number(line.billed_cents || 0));
    if (billed <= 0 || duplicateLineIds.has(line.id) || nettedLineIds.has(line.id)) {
      continue;
    }
    if (isTaxLine(line, vendor)) {
      continue;
    }
    const charge = resolveLineCharge(line, vendor);
    const isPickOrKit = charge.chargeType === 'PICK_PACK'
      || charge.chargeType === 'KIT'
      || charge.chargeCode === 'BASE_PICK'
      || charge.chargeCode === 'ADDITIONAL_PICK'
      || charge.chargeCode === 'KIT_PICK'
      || charge.chargeCode === 'PACK_BOX';
    if (!isPickOrKit) {
      continue;
    }
    pickKitLines.push(line);
    if (line.order_id) {
      const key = `${line.invoice_id}\u001f${normalizeRefId(line.order_id)}`;
      if (!orderGroups.has(key)) {
        orderGroups.set(key, []);
      }
      orderGroups.get(key).push(line);
    }
  }

  // Pass 1: 3PL-KIT — Detect parent kit SKU billed alongside separate child component picks.
  for (const group of orderGroups.values()) {
    if (group.length < 2) {
      continue;
    }
    const wmsOrder = lookupWmsOrder(ctx, group[0]);
    const wmsLines = wmsOrder ? (wmsOrderLinesByOrderPk.get(wmsOrder.id) || []) : [];

    const parentSkus = new Set();
    const childSkus = new Set();

    for (const wLine of wmsLines) {
      const skuNorm = normalizeSku(wLine.sku);
      if (Number(wLine.is_kit_parent) === 1) {
        parentSkus.add(skuNorm);
      }
      if (Number(wLine.is_kit_component) === 1) {
        childSkus.add(skuNorm);
      }
      const master = skusByCode.get(skuNorm);
      if (master && Number(master.is_kit) === 1) {
        parentSkus.add(skuNorm);
        for (const comp of parseKitBomList(master.kit_bom_json)) {
          childSkus.add(comp.sku);
        }
      }
    }

    for (const ln of group) {
      const skuNorm = normalizeSku(ln.sku);
      const master = skuNorm ? skusByCode.get(skuNorm) : null;
      const charge = resolveLineCharge(ln, vendorsById.get(ln.vendor_id));
      if (charge.chargeCode === 'KIT_PICK' || (master && Number(master.is_kit) === 1)) {
        if (skuNorm) {
          parentSkus.add(skuNorm);
        }
        if (master) {
          for (const comp of parseKitBomList(master.kit_bom_json)) {
            childSkus.add(comp.sku);
          }
        }
      }
    }

    const parentLines = group.filter((ln) => {
      const charge = resolveLineCharge(ln, vendorsById.get(ln.vendor_id));
      const skuNorm = normalizeSku(ln.sku);
      return charge.chargeCode === 'KIT_PICK' || (skuNorm && parentSkus.has(skuNorm));
    });
    if (parentLines.length === 0) {
      continue;
    }

    const hasKitFlag = Boolean(wmsOrder && Number(wmsOrder.has_kit) === 1) || parentSkus.size > 0;
    if (!hasKitFlag) {
      continue;
    }

    const parentLineIds = new Set(parentLines.map((ln) => ln.id));
    for (const ln of group) {
      if (parentLineIds.has(ln.id)) {
        continue;
      }
      const skuNorm = normalizeSku(ln.sku);
      const isChildMatch = (skuNorm && childSkus.has(skuNorm))
        || (childSkus.size === 0 && !parentSkus.has(skuNorm));
      if (!isChildMatch) {
        continue;
      }
      const billed = Math.round(Number(ln.billed_cents));
      const charge = resolveLineCharge(ln, vendorsById.get(ln.vendor_id));
      kitHandledLineIds.add(ln.id);
      for (const p of parentLines) {
        kitHandledLineIds.add(p.id);
      }
      findings.push(makeRawFinding(ctx, ln, {
        ruleCode: '3PL-KIT',
        ruleModule: 5,
        severity: 'HIGH',
        title: `Kit double-count: child SKU ${ln.sku || 'component'} billed alongside parent kit on ${ln.order_id}`,
        referenceId: ln.order_id || linePrimaryRef(ln),
        sku: ln.sku || null,
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: billed,
        varianceCents: billed,
        pricingMethod: 'duplicate_full',
        subKey: `KIT_CHILD_${normalizeSku(parentLines[0].sku || 'KIT')}`,
        evidence: {
          subtype: 'KIT_PARENT_AND_CHILDREN_BILLED',
          orderId: ln.order_id,
          parentKitSku: parentLines[0].sku || null,
          parentKitLineId: parentLines[0].id,
          parentKitBilledCents: Math.round(Number(parentLines[0].billed_cents)),
          childSku: ln.sku || null,
          childQty: Number(ln.qty || 1),
          childBilledCents: billed,
          wmsHasKit: Boolean(wmsOrder && Number(wmsOrder.has_kit) === 1),
        },
      }));
    }
  }

  // Pass 2: 3PL-PICK — Cancelled orders, single-SKU multi-pick, excess qty, and rate overbills.
  for (const line of pickKitLines) {
    if (kitHandledLineIds.has(line.id)) {
      continue;
    }
    const vendor = vendorsById.get(line.vendor_id);
    const charge = resolveLineCharge(line, vendor);
    const billed = Math.round(Number(line.billed_cents));
    const qty = Math.max(0, Number(line.qty || 1));
    const refDate = line.ship_date || line.invoice_date || ctx.asOfDate || todayUtc();
    const card = findActiveRateCard(rateCardsByVendor, line.vendor_id, line.service_code, refDate, {
      requireFee: charge.chargeCode,
    });
    const safePickCard = (card && !isCrossCurrencyMismatch(line, card, ctx)) ? card : null;
    const feeEntry = getFeeMap(safePickCard).get(charge.chargeCode) || null;
    const wmsOrder = lookupWmsOrder(ctx, line);

    if (wmsOrder) {
      const status = String(wmsOrder.status || '').toUpperCase();
      // 1. Cancelled or voided order billed as shipped.
      if (status === 'CANCELLED' || status === 'VOID') {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: '3PL-PICK',
          ruleModule: 5,
          severity: 'HIGH',
          title: `Cancelled order ${line.order_id} billed as fulfilled (${charge.chargeCode})`,
          referenceId: line.order_id || linePrimaryRef(line),
          chargeCode: charge.chargeCode,
          expectedCents: 0,
          billedCents: billed,
          varianceCents: billed,
          pricingMethod: 'exact',
          subKey: 'CANCELLED_ORDER_BILLED',
          evidence: {
            subtype: 'CANCELLED_ORDER_BILLED',
            orderId: line.order_id,
            wmsStatus: status,
            wmsOrderDate: wmsOrder.order_date,
            chargeCode: charge.chargeCode,
            billedQty: qty,
            billedCents: billed,
          },
        }));
        continue;
      }

      const unitCount = Math.max(0, Number(wmsOrder.unit_count || 0));
      const isSingleSku = Number(wmsOrder.is_single_sku) === 1 && unitCount <= 1;

      // 2. Single-SKU single-unit order billed an ADDITIONAL_PICK fee.
      if (isSingleSku && charge.chargeCode === 'ADDITIONAL_PICK') {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: '3PL-PICK',
          ruleModule: 5,
          severity: 'HIGH',
          title: `Single-SKU order ${line.order_id} billed extra multi-pick fee`,
          referenceId: line.order_id || linePrimaryRef(line),
          chargeCode: charge.chargeCode,
          expectedCents: 0,
          billedCents: billed,
          varianceCents: billed,
          pricingMethod: 'exact',
          subKey: 'SINGLE_AS_MULTI_PICK',
          evidence: {
            subtype: 'SINGLE_AS_MULTI_PICK',
            orderId: line.order_id,
            wmsLineCount: Number(wmsOrder.line_count || 1),
            wmsUnitCount: unitCount,
            wmsIsSingleSku: true,
            billedChargeCode: charge.chargeCode,
            billedQty: qty,
            billedCents: billed,
          },
        }));
        continue;
      }

      // 3. Excess pick qty vs. WMS unit_count.
      if (charge.chargeCode === 'ADDITIONAL_PICK' && unitCount >= 1 && qty > Math.max(0, unitCount - 1)) {
        const expectedAddlQty = Math.max(0, unitCount - 1);
        const unitRateCents = (feeEntry && !feeEntry.excluded && feeEntry.capCents !== null)
          ? feeEntry.capCents
          : Math.round(billed / Math.max(1, qty));
        const expectedCents = mulQtyCentsRoundHalfUp(expectedAddlQty, unitRateCents);
        const varianceCents = billed - expectedCents;
        if (varianceCents > toleranceCents) {
          findings.push(makeRawFinding(ctx, line, {
            ruleCode: '3PL-PICK',
            ruleModule: 5,
            severity: 'HIGH',
            title: `Excess ADDITIONAL_PICK qty on ${line.order_id}: billed ${qty} vs. WMS ${expectedAddlQty}`,
            referenceId: line.order_id || linePrimaryRef(line),
            chargeCode: charge.chargeCode,
            expectedCents,
            billedCents: billed,
            varianceCents,
            pricingMethod: (feeEntry && feeEntry.capCents !== null) ? 'schedule' : 'exact',
            subKey: 'EXCESS_ADDL_PICK_QTY',
            evidence: {
              subtype: 'EXCESS_PICK_QTY',
              orderId: line.order_id,
              wmsUnitCount: unitCount,
              expectedAddlQty,
              billedQty: qty,
              unitRateCents,
              expectedCents,
              billedCents: billed,
            },
          }));
          continue;
        }
      }

      if (charge.chargeCode === 'BASE_PICK' && qty > 1 && unitCount > 0 && qty > unitCount) {
        const unitRateCents = (feeEntry && !feeEntry.excluded && feeEntry.capCents !== null)
          ? feeEntry.capCents
          : Math.round(billed / Math.max(1, qty));
        const expectedCents = mulQtyCentsRoundHalfUp(unitCount, unitRateCents);
        const varianceCents = billed - expectedCents;
        if (varianceCents > toleranceCents) {
          findings.push(makeRawFinding(ctx, line, {
            ruleCode: '3PL-PICK',
            ruleModule: 5,
            severity: 'HIGH',
            title: `Excess BASE_PICK qty on ${line.order_id}: billed ${qty} vs. WMS ${unitCount}`,
            referenceId: line.order_id || linePrimaryRef(line),
            chargeCode: charge.chargeCode,
            expectedCents,
            billedCents: billed,
            varianceCents,
            pricingMethod: (feeEntry && feeEntry.capCents !== null) ? 'schedule' : 'exact',
            subKey: 'EXCESS_BASE_PICK_QTY',
            evidence: {
              subtype: 'EXCESS_PICK_QTY',
              orderId: line.order_id,
              wmsUnitCount: unitCount,
              billedQty: qty,
              unitRateCents,
              expectedCents,
              billedCents: billed,
            },
          }));
          continue;
        }
      }
    }

    // 4. Rate schedule overbill check for pick/pack fees.
    if (feeEntry && !feeEntry.excluded && feeEntry.capCents !== null) {
      const effectiveQty = Math.max(1, qty);
      const expectedCents = mulQtyCentsRoundHalfUp(effectiveQty, feeEntry.capCents);
      const varianceCents = billed - expectedCents;
      if (varianceCents > toleranceCents) {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: '3PL-PICK',
          ruleModule: 5,
          severity: 'MEDIUM',
          title: `3PL ${charge.chargeCode} over fee schedule on ${line.order_id || linePrimaryRef(line) || 'line'}`,
          referenceId: line.order_id || linePrimaryRef(line),
          chargeCode: charge.chargeCode,
          expectedCents,
          billedCents: billed,
          varianceCents,
          pricingMethod: 'schedule',
          subKey: 'PICK_RATE_OVERBILL',
          evidence: {
            subtype: 'PICK_RATE_OVERBILL',
            orderId: line.order_id || null,
            rateCardId: card.id,
            rateCardName: card.name,
            chargeCode: charge.chargeCode,
            scheduleRateCents: feeEntry.capCents,
            qty: effectiveQty,
            expectedCents,
            billedCents: billed,
            varianceCents,
          },
        }));
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Module 6: 3PL Storage & Ghost VAS (3PL-STOR, 3PL-VAS)
// ---------------------------------------------------------------------------

/**
 * Module 6 — Reconciles billed pallet/bin/cuft storage against WMS
 * `storage_snapshots` (`3PL-STOR`) and catches ghost/over-rate VAS fees
 * lacking authorized WMS `work_order_ref` (`3PL-VAS`).
 *
 * @param {any} ctx
 * @returns {Array<Record<string, any>>}
 */
export function rule3plStorageAndVas(ctx) {
  const lines = Array.isArray(ctx?.invoiceLines) ? ctx.invoiceLines : [];
  const vendorsById = ctx?.vendorsById || new Map();
  const rateCardsByVendor = ctx?.rateCardsByVendor || new Map();
  const storageSnapshotsByVendor = ctx?.storageSnapshotsByVendor || new Map();
  const wmsWorkOrdersSet = ctx?.wmsWorkOrdersSet instanceof Set ? ctx.wmsWorkOrdersSet : new Set();
  const hasWmsWorkOrders = Boolean(ctx?.hasWmsWorkOrders || wmsWorkOrdersSet.size > 0);
  const duplicateLineIds = ctx?.duplicateLineIds instanceof Set ? ctx.duplicateLineIds : new Set();
  const nettedLineIds = ctx?.nettedLineIds instanceof Set ? ctx.nettedLineIds : new Set();
  const toleranceCents = Math.max(0, Math.round(readNumOr(ctx?.toleranceCents, 5)));

  /** @type {Array<Record<string, any>>} */
  const findings = [];

  for (const line of lines) {
    const vendor = vendorsById.get(line.vendor_id);
    if (!vendor || String(vendor.vendor_type).toLowerCase() !== '3pl') {
      continue;
    }
    const billed = Math.round(Number(line.billed_cents || 0));
    if (billed <= 0 || duplicateLineIds.has(line.id) || nettedLineIds.has(line.id)) {
      continue;
    }
    if (isTaxLine(line, vendor)) {
      continue;
    }
    const charge = resolveLineCharge(line, vendor);
    const refDate = line.ship_date || line.invoice_date || ctx.asOfDate || todayUtc();

    // --- 3PL-STOR: Storage snapshot reconciliation ---
    const isStorage = charge.chargeType === 'STORAGE'
      || charge.chargeCode === 'PALLET_STORAGE'
      || charge.chargeCode === 'BIN_STORAGE'
      || charge.chargeCode === 'CUBIC_FT_STORAGE';
    if (isStorage) {
      let storageUnit = String(line.storage_unit || '').trim().toUpperCase();
      if (!VALID_STORAGE_UNITS.has(storageUnit)) {
        if (charge.chargeCode === 'BIN_STORAGE') {
          storageUnit = 'BIN';
        } else if (charge.chargeCode === 'CUBIC_FT_STORAGE') {
          storageUnit = 'CUBIC_FT';
        } else {
          storageUnit = 'PALLET';
        }
      }
      const feeKey = storageUnit === 'BIN'
        ? 'BIN_STORAGE'
        : (storageUnit === 'CUBIC_FT' ? 'CUBIC_FT_STORAGE' : 'PALLET_STORAGE');

      const vendorSnaps = storageSnapshotsByVendor.get(line.vendor_id) || [];
      const globalSnaps = storageSnapshotsByVendor.get('__ALL__') || [];
      const pool = vendorSnaps.length > 0 ? vendorSnaps : globalSnaps;

      const skuNorm = normalizeSku(line.sku);
      const matchingUnitSnaps = pool.filter((s) => {
        if (String(s.storage_unit || '').toUpperCase() !== storageUnit) {
          return false;
        }
        if (line.invoice_date && s.snapshot_date && String(s.snapshot_date) > String(line.invoice_date)) {
          return false;
        }
        if (line.period_start && s.snapshot_date && String(s.snapshot_date) < String(line.period_start)) {
          return false;
        }
        if (line.period_end && s.snapshot_date && String(s.snapshot_date) > String(line.period_end)) {
          return false;
        }
        return true;
      });

      const skuFiltered = skuNorm
        ? matchingUnitSnaps.filter((s) => normalizeSku(s.sku) === skuNorm)
        : matchingUnitSnaps;
      const relevantSnaps = skuFiltered.length > 0 ? skuFiltered : (skuNorm ? [] : matchingUnitSnaps);

      if (relevantSnaps.length === 0) {
        continue;
      }

      // Aggregate per snapshot date so multi-SKU snapshots sum into daily totals.
      /** @type {Map<string, number>} */
      const dailyTotals = new Map();
      for (const snap of relevantSnaps) {
        const dateKey = String(snap.snapshot_date || '');
        dailyTotals.set(dateKey, (dailyTotals.get(dateKey) || 0) + Number(snap.qty || 0));
      }
      const sortedDates = [...dailyTotals.keys()].sort();
      const dailyValues = sortedDates.map((d) => dailyTotals.get(d));
      const basis = normalizeStorageBillingBasis(vendor.storage_billing_basis);

      let expectedQty = 0;
      if (basis === 'peak') {
        expectedQty = Math.max(...dailyValues);
      } else if (basis === 'eom') {
        expectedQty = dailyValues[dailyValues.length - 1];
      } else {
        const sum = dailyValues.reduce((acc, v) => acc + v, 0);
        expectedQty = sum / dailyValues.length;
      }

      const card = findActiveRateCard(rateCardsByVendor, line.vendor_id, line.service_code, refDate, {
        requireFee: feeKey,
      });
      const safeStorCard = (card && !isCrossCurrencyMismatch(line, card, ctx)) ? card : null;
      const feeEntry = getFeeMap(safeStorCard).get(feeKey) || null;
      const billedQty = Math.max(0, Number(line.qty || 0));
      const hasScheduleRate = Boolean(feeEntry && !feeEntry.excluded && feeEntry.capCents !== null);
      const unitRateCents = hasScheduleRate
        ? feeEntry.capCents
        : (billedQty > 0 ? Number(divRoundHalfUpBig(BigInt(billed) * 1000n, BigInt(Math.round(billedQty * 1000)))) : 0);

      const expectedCents = mulQtyCentsRoundHalfUp(expectedQty, unitRateCents);
      const varianceCents = billed - expectedCents;
      if (varianceCents > toleranceCents) {
        const qtyExceeded = billedQty > expectedQty + 1e-6;
        const subtype = qtyExceeded ? 'STORAGE_QTY_OVERBILL' : 'STORAGE_RATE_OVERBILL';
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: '3PL-STOR',
          ruleModule: 6,
          severity: varianceCents >= 25000 ? 'HIGH' : 'MEDIUM',
          title: `3PL ${storageUnit} storage overbill: billed ${billedQty} vs. ${expectedQty.toFixed(1)} (${basis.toUpperCase()})`,
          referenceId: line.sku || `${storageUnit}-${line.invoice_date}`,
          chargeCode: feeKey,
          expectedCents,
          billedCents: billed,
          varianceCents,
          pricingMethod: hasScheduleRate ? 'schedule' : 'exact',
          subKey: `${storageUnit}_${basis.toUpperCase()}`,
          evidence: {
            subtype,
            storageUnit,
            billingBasis: basis,
            snapshotDatesCount: sortedDates.length,
            snapshotSamples: sortedDates.map((d) => ({ date: d, qty: dailyTotals.get(d) })),
            expectedQty: Number(expectedQty.toFixed(3)),
            billedQty,
            excessQty: Number(Math.max(0, billedQty - expectedQty).toFixed(3)),
            unitRateCents,
            rateSource: hasScheduleRate ? 'rate_card_fee_schedule' : 'derived_from_invoice',
            expectedCents,
            billedCents: billed,
            varianceCents,
          },
        }));
      }
      continue;
    }

    // --- 3PL-VAS: Ghost VAS missing authorized work_order_ref or over fee schedule ---
    const isVas = charge.chargeType === 'VAS'
      || charge.chargeCode === 'LABEL'
      || charge.chargeCode === 'REWORK'
      || charge.chargeCode === 'KITTING'
      || charge.chargeCode === 'VAS';
    if (!isVas) {
      continue;
    }

    const wmsOrder = lookupWmsOrder(ctx, line);
    const woRef = normalizeRefId(line.work_order_ref || wmsOrder?.work_order_ref || '');
    const woAuthorized = Boolean(woRef && wmsWorkOrdersSet.has(woRef));
    const card = findActiveRateCard(rateCardsByVendor, line.vendor_id, line.service_code, refDate, {
      requireFee: charge.chargeCode,
    });
    const safeVasCard = (card && !isCrossCurrencyMismatch(line, card, ctx)) ? card : null;
    const feeEntry = getFeeMap(safeVasCard).get(charge.chargeCode) || null;

    if (!woAuthorized && (hasWmsWorkOrders || woRef.length > 0)) {
      findings.push(makeRawFinding(ctx, line, {
        ruleCode: '3PL-VAS',
        ruleModule: 6,
        severity: 'MEDIUM',
        title: `Ghost VAS (${charge.chargeCode}): ${woRef ? `unmatched work order ${woRef}` : 'missing WMS work_order_ref'}`,
        referenceId: line.work_order_ref || line.sku || linePrimaryRef(line),
        chargeCode: charge.chargeCode,
        expectedCents: 0,
        billedCents: billed,
        varianceCents: billed,
        pricingMethod: 'exact',
        subKey: 'GHOST_VAS_NO_WORK_ORDER',
        evidence: {
          subtype: 'GHOST_VAS_NO_WORK_ORDER',
          chargeCode: charge.chargeCode,
          workOrderRef: line.work_order_ref || null,
          sku: line.sku || null,
          qty: Number(line.qty || 1),
          billedCents: billed,
          workOrdersPresentInWorkspace: hasWmsWorkOrders,
          proofRequested: 'Signed WMS work order authorization, completion timestamp, and photo/count confirmation.',
        },
      }));
      continue;
    }

    // Authorized work order (or no WO table loaded yet): check contracted fee schedule cap.
    if (feeEntry && !feeEntry.excluded && feeEntry.capCents !== null) {
      const qty = Math.max(1, Number(line.qty || 1));
      const expectedCents = mulQtyCentsRoundHalfUp(qty, feeEntry.capCents);
      const varianceCents = billed - expectedCents;
      if (varianceCents > toleranceCents) {
        findings.push(makeRawFinding(ctx, line, {
          ruleCode: '3PL-VAS',
          ruleModule: 6,
          severity: 'MEDIUM',
          title: `VAS ${charge.chargeCode} over fee schedule (${woRef || 'no WO'})`,
          referenceId: line.work_order_ref || line.sku || linePrimaryRef(line),
          chargeCode: charge.chargeCode,
          expectedCents,
          billedCents: billed,
          varianceCents,
          pricingMethod: 'schedule',
          subKey: 'VAS_RATE_OVERBILL',
          evidence: {
            subtype: 'VAS_RATE_OVERBILL',
            chargeCode: charge.chargeCode,
            workOrderRef: line.work_order_ref || null,
            rateCardId: card.id,
            scheduleRateCents: feeEntry.capCents,
            qty,
            expectedCents,
            billedCents: billed,
            varianceCents,
          },
        }));
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Module 7: LTL Signed BOL Diff — Re-Weigh & NMFC Re-Class (LTL-REWT, LTL-CLSS)
// ---------------------------------------------------------------------------

/**
 * Module 7 — Flags LTL post-delivery re-weighs over signed BOL weight +
 * vendor tolerance (`LTL-REWT`) and NMFC freight-class bumps above signed BOL
 * or cubic-density class guidelines (`LTL-CLSS`).
 *
 * @param {any} ctx
 * @returns {Array<Record<string, any>>}
 */
export function ruleLtlBolDiff(ctx) {
  const lines = Array.isArray(ctx?.invoiceLines) ? ctx.invoiceLines : [];
  const vendorsById = ctx?.vendorsById || new Map();
  const rateCardsByVendor = ctx?.rateCardsByVendor || new Map();
  const duplicateLineIds = ctx?.duplicateLineIds instanceof Set ? ctx.duplicateLineIds : new Set();
  const nettedLineIds = ctx?.nettedLineIds instanceof Set ? ctx.nettedLineIds : new Set();
  const toleranceCents = Math.max(0, Math.round(readNumOr(ctx?.toleranceCents, 5)));

  /** @type {Array<Record<string, any>>} */
  const findings = [];

  for (const line of lines) {
    const vendor = vendorsById.get(line.vendor_id);
    if (!vendor || String(vendor.vendor_type).toLowerCase() !== 'ltl') {
      continue;
    }
    const billed = Math.round(Number(line.billed_cents || 0));
    if (billed <= 0 || duplicateLineIds.has(line.id) || nettedLineIds.has(line.id)) {
      continue;
    }
    if (isTaxLine(line, vendor)) {
      continue;
    }
    const charge = resolveLineCharge(line, vendor);
    if (charge.chargeType !== 'FREIGHT') {
      continue;
    }

    const bolMatch = lookupBolForLine(ctx, line);
    if (!bolMatch) {
      continue;
    }
    const { bol, matchType } = bolMatch;
    const refDate = line.ship_date || bol.ship_date || line.invoice_date || ctx.asOfDate || todayUtc();
    const card = findActiveRateCard(rateCardsByVendor, line.vendor_id, line.service_code, refDate);
    if (card && isCrossCurrencyMismatch(line, card, ctx)) {
      continue;
    }

    const signedWt = Number(bol.signed_weight_lb || 0);
    const billedWt = Number(line.billed_weight_lb || 0);
    const tolLb = Math.max(
      readNumOr(vendor.weight_tolerance_lb, 10.0),
      (signedWt * readNumOr(vendor.weight_tolerance_pct, 2.0)) / 100,
    );

    const bolClass = normalizeNmfcClass(bol.nmfc_class);
    const billedClass = normalizeNmfcClass(line.billed_nmfc_class);

    // Cubic density check from signed BOL pallet dimensions.
    const palletCount = Math.max(1, Math.round(Number(bol.pallet_count || 1)));
    const densityInfo = (bol.length_in > 0 && bol.width_in > 0 && bol.height_in > 0 && signedWt > 0)
      ? computeCubicDensityPcf(signedWt, {
        lengthIn: Number(bol.length_in) * palletCount,
        widthIn: Number(bol.width_in),
        heightIn: Number(bol.height_in),
      })
      : { cubicFeet: 0, densityPcf: 0, guidelineNmfcClass: null };

    const bolClassNum = bolClass ? Number(bolClass) : null;
    const densityClassNum = densityInfo.guidelineNmfcClass;
    const billedClassNum = billedClass ? Number(billedClass) : null;
    const expectedClassNum = bolClassNum ?? densityClassNum;
    const expectedClassStr = expectedClassNum !== null ? String(expectedClassNum) : null;

    let rewtVarianceCents = 0;
    let eBolForWaterfall = null;
    const reweighTriggered = signedWt > 0 && billedWt > 0 && (billedWt - signedWt) > tolLb + 1e-9;

    // --- LTL-REWT: Post-delivery re-weigh over signed BOL weight + tolerance ---
    if (reweighTriggered) {
      const weightDeltaLb = Number((billedWt - signedWt).toFixed(2));
      const baseClassForWt = bolClass || billedClass || expectedClassStr;

      if (card) {
        const bolCalc = computeLtlTariffCents(card, baseClassForWt, signedWt);
        const wtCalc = computeLtlTariffCents(card, baseClassForWt, billedWt);
        if (bolCalc && wtCalc) {
          eBolForWaterfall = bolCalc.expectedCents;
          const rawDiff = Math.max(0, wtCalc.expectedCents - bolCalc.expectedCents);
          const capped = Math.min(rawDiff, Math.max(0, billed - bolCalc.expectedCents));
          if (capped > toleranceCents) {
            rewtVarianceCents = capped;
            findings.push(makeRawFinding(ctx, line, {
              ruleCode: 'LTL-REWT',
              ruleModule: 7,
              severity: capped >= 15000 ? 'CRITICAL' : 'HIGH',
              title: `LTL re-weigh +${weightDeltaLb} lb over signed ${bol.bol_number} (${signedWt} -> ${billedWt} lb)`,
              referenceId: line.tracking_or_pro || bol.pro_number || bol.bol_number,
              chargeCode: charge.chargeCode,
              expectedCents: bolCalc.expectedCents,
              billedCents: bolCalc.expectedCents + capped,
              varianceCents: capped,
              pricingMethod: 'rate_card',
              subKey: 'BOL_REWEIGH',
              evidence: {
                subtype: 'REWEIGH_OVER_BOL',
                matchType,
                bolNumber: bol.bol_number,
                proNumber: line.tracking_or_pro || bol.pro_number || null,
                signedWeightLb: signedWt,
                billedWeightLb: billedWt,
                weightDeltaLb,
                toleranceLb: Number(tolLb.toFixed(2)),
                nmfcClassUsed: baseClassForWt,
                rateCardId: card.id,
                expectedAtBolWeightCents: bolCalc.expectedCents,
                expectedAtBilledWeightCents: wtCalc.expectedCents,
                invoiceBilledCents: billed,
                varianceCents: capped,
                proofRequested: 'Certified scale ticket showing calibrated weight, date, and PRO number.',
              },
            }));
          }
        }
      } else {
        // Fallback when no LTL CWT tariff table exists: proportional weight delta.
        const deltaMilli = BigInt(Math.round((billedWt - signedWt) * 1000));
        const billedMilli = BigInt(Math.round(billedWt * 1000));
        const propVariance = Number(divRoundHalfUpBig(BigInt(billed) * deltaMilli, billedMilli));
        if (propVariance > toleranceCents) {
          rewtVarianceCents = propVariance;
          findings.push(makeRawFinding(ctx, line, {
            ruleCode: 'LTL-REWT',
            ruleModule: 7,
            severity: 'HIGH',
            title: `LTL re-weigh +${weightDeltaLb} lb over signed ${bol.bol_number} (proportional estimate)`,
            referenceId: line.tracking_or_pro || bol.pro_number || bol.bol_number,
            chargeCode: charge.chargeCode,
            expectedCents: billed - propVariance,
            billedCents: billed,
            varianceCents: propVariance,
            pricingMethod: 'weight_delta_only',
            subKey: 'BOL_REWEIGH_EST',
            evidence: {
              subtype: 'REWEIGH_OVER_BOL_PROPORTIONAL',
              matchType,
              bolNumber: bol.bol_number,
              proNumber: line.tracking_or_pro || bol.pro_number || null,
              signedWeightLb: signedWt,
              billedWeightLb: billedWt,
              weightDeltaLb,
              toleranceLb: Number(tolLb.toFixed(2)),
              invoiceBilledCents: billed,
              varianceCents: propVariance,
              note: 'Estimated proportionally; upload an LTL class/weight tariff for exact contract delta.',
            },
          }));
        }
      }
    }

    // --- LTL-CLSS: Billed NMFC class higher than signed BOL or cubic density class ---
    const reclassTriggered = (
      billedClassNum !== null
      && expectedClassNum !== null
      && billedClassNum > expectedClassNum
    );
    if (reclassTriggered) {
      const effectiveWt = reweighTriggered ? billedWt : (billedWt > 0 ? billedWt : signedWt);
      const subtype = (bolClassNum !== null && billedClassNum > bolClassNum)
        ? 'RECLASS_ABOVE_BOL'
        : 'RECLASS_ABOVE_DENSITY';

      const evidenceBase = {
        subtype,
        matchType,
        bolNumber: bol.bol_number,
        proNumber: line.tracking_or_pro || bol.pro_number || null,
        bolNmfcClass: bolClass,
        billedNmfcClass: billedClass,
        expectedNmfcClass: expectedClassStr,
        signedWeightLb: signedWt,
        billedWeightLb: billedWt || null,
        palletCount,
        palletDimsIn: (bol.length_in > 0 && bol.width_in > 0 && bol.height_in > 0)
          ? { lengthIn: Number(bol.length_in), widthIn: Number(bol.width_in), heightIn: Number(bol.height_in) }
          : null,
        cubicFeet: densityInfo.cubicFeet ? Number(densityInfo.cubicFeet.toFixed(2)) : null,
        densityPcf: densityInfo.densityPcf ? Number(densityInfo.densityPcf.toFixed(2)) : null,
        guidelineNmfcClass: densityClassNum,
        proofRequested: 'W&I inspection report, pallet photos, and written NMFC item justification.',
      };

      if (card) {
        const expectedCalc = computeLtlTariffCents(card, expectedClassStr, effectiveWt);
        const billedCalc = computeLtlTariffCents(card, billedClass, effectiveWt);
        if (expectedCalc && billedCalc) {
          const rawDiff = Math.max(0, billedCalc.expectedCents - expectedCalc.expectedCents);
          const headroom = eBolForWaterfall !== null
            ? Math.max(0, billed - eBolForWaterfall - rewtVarianceCents)
            : Math.max(0, billed - expectedCalc.expectedCents);
          const capped = Math.min(rawDiff, headroom);
          if (capped > toleranceCents) {
            findings.push(makeRawFinding(ctx, line, {
              ruleCode: 'LTL-CLSS',
              ruleModule: 7,
              severity: capped >= 15000 ? 'CRITICAL' : 'HIGH',
              title: `LTL NMFC re-class ${expectedClassStr} -> ${billedClass} on ${bol.bol_number}`,
              referenceId: line.tracking_or_pro || bol.pro_number || bol.bol_number,
              chargeCode: charge.chargeCode,
              expectedCents: expectedCalc.expectedCents,
              billedCents: expectedCalc.expectedCents + capped,
              varianceCents: capped,
              pricingMethod: 'rate_card',
              subKey: `CLSS_${expectedClassStr}_TO_${billedClass}`,
              evidence: {
                ...evidenceBase,
                rateCardId: card.id,
                expectedAtTrueClassCents: expectedCalc.expectedCents,
                expectedAtBilledClassCents: billedCalc.expectedCents,
                invoiceBilledCents: billed,
                varianceCents: capped,
              },
            }));
            continue;
          }
        }
      }

      // No matching tariff: documentary finding with zero fabricated dollars.
      findings.push(makeRawFinding(ctx, line, {
        ruleCode: 'LTL-CLSS',
        ruleModule: 7,
        severity: 'HIGH',
        title: `LTL NMFC re-class ${expectedClassStr} -> ${billedClass} on ${bol.bol_number} (tariff needed for $)`,
        referenceId: line.tracking_or_pro || bol.pro_number || bol.bol_number,
        chargeCode: charge.chargeCode,
        expectedCents: billed,
        billedCents: billed,
        varianceCents: 0,
        pricingMethod: 'weight_delta_only',
        subKey: `CLSS_DOC_${expectedClassStr}_TO_${billedClass}`,
        evidence: {
          ...evidenceBase,
          note: 'No active LTL tariff class table matched; reporting class/density discrepancy only.',
        },
      }));
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Module 8: Claim-Window Enrichment (WIN-ALERT — NO duplicate dollar rows!)
// ---------------------------------------------------------------------------

/**
 * Module 8 (`WIN-ALERT`) — Enriches findings from Modules 1–7 with
 * `claim_deadline_date`, `days_remaining`, and `window_bucket`
 * (`EXPIRED | CRITICAL | URGENT | SOON | OPEN`) using `resolveClaimWindowDays()`.
 *
 * STRICT INVARIANT: NEVER inserts duplicate dollar-bearing rows!
 * `enrichedFindings.length === findings.length` ALWAYS.
 *
 * @param {Array<Record<string, any>>} findings
 * @param {Map<string, Record<string, any>>} vendorsById
 * @param {string} asOfDate
 * @param {{ critical?: number, urgent?: number, soon?: number }} [thresholds]
 * @returns {{ enrichedFindings: Array<Record<string, any>>, windowAlerts: Record<string, any> }}
 */
export function applyClaimWindows(findings, vendorsById, asOfDate, thresholds = {}) {
  const input = Array.isArray(findings) ? findings : [];
  const vendorMap = vendorsById instanceof Map ? vendorsById : new Map();
  const refAsOf = asOfDate && ISO_DATE_RE.test(String(asOfDate).trim()) ? String(asOfDate).trim() : todayUtc();
  const resolvedThresholds = {
    critical: Math.max(0, Math.round(readNumOr(thresholds?.critical, 3))),
    urgent: Math.max(1, Math.round(readNumOr(thresholds?.urgent, 7))),
    soon: Math.max(1, Math.round(readNumOr(thresholds?.soon, 14))),
  };

  /** @type {Record<string, { count: number, varianceCents: number }>} */
  const byBucket = {
    EXPIRED: { count: 0, varianceCents: 0 },
    CRITICAL: { count: 0, varianceCents: 0 },
    URGENT: { count: 0, varianceCents: 0 },
    SOON: { count: 0, varianceCents: 0 },
    OPEN: { count: 0, varianceCents: 0 },
  };

  /** @type {Array<Record<string, any>>} */
  const alertMeta = [];
  /** @type {Array<Record<string, any>>} */
  const enrichedFindings = [];

  for (const f of input) {
    const vendorId = f.vendorId ?? f.vendor_id;
    const ruleCode = String(f.ruleCode ?? f.rule_code ?? '');
    const invoiceDateRaw = f.invoiceDate ?? f.invoice_date ?? refAsOf;
    const invoiceDate = (typeof invoiceDateRaw === 'string' && ISO_DATE_RE.test(invoiceDateRaw))
      ? invoiceDateRaw
      : refAsOf;
    const varianceCents = Math.round(Number(f.varianceCents ?? f.variance_cents ?? 0));
    const status = String(f.status || 'OPEN').toUpperCase();
    const vendor = vendorMap.get(vendorId);

    const claimWindowDays = resolveClaimWindowDays(vendor, ruleCode, {
      chargeCategory: f.chargeCategory ?? f.charge_category ?? null,
    });
    const claimDeadlineDate = addUtcDays(invoiceDate, claimWindowDays);
    const daysRemaining = diffUtcDays(claimDeadlineDate, refAsOf);
    const windowBucket = classifyWindowBucket(daysRemaining, resolvedThresholds);

    const enriched = {
      ...f,
      claimWindowDays,
      claimDeadlineDate,
      daysRemaining,
      windowBucket,
      claim_window_days: claimWindowDays,
      claim_deadline_date: claimDeadlineDate,
      days_remaining: daysRemaining,
      window_bucket: windowBucket,
      windowAlert: {
        ruleCode: 'WIN-ALERT',
        atRiskCents: varianceCents,
        windowBucket,
        daysRemaining,
        claimDeadlineDate,
        claimWindowDays,
        metadataOnly: true,
      },
    };
    enrichedFindings.push(enriched);

    // Count bucket totals across active/open findings (or all findings passed before DB status merge).
    if (status === 'OPEN' || f.status === undefined) {
      byBucket[windowBucket].count += 1;
      byBucket[windowBucket].varianceCents += varianceCents;
      if (windowBucket === 'CRITICAL' || windowBucket === 'URGENT' || windowBucket === 'SOON' || windowBucket === 'EXPIRED') {
        alertMeta.push({
          ruleCode,
          findingFingerprint: f.findingFingerprint ?? f.finding_fingerprint ?? null,
          windowBucket,
          daysRemaining,
          claimDeadlineDate,
          atRiskCents: varianceCents,
        });
      }
    }
  }

  return {
    enrichedFindings,
    windowAlerts: {
      ruleCode: 'WIN-ALERT',
      metadataOnly: true,
      asOfDate: refAsOf,
      thresholds: resolvedThresholds,
      byBucket,
      criticalCount: byBucket.CRITICAL.count,
      criticalCents: byBucket.CRITICAL.varianceCents,
      urgentCount: byBucket.URGENT.count,
      urgentCents: byBucket.URGENT.varianceCents,
      soonCount: byBucket.SOON.count,
      soonCents: byBucket.SOON.varianceCents,
      expiredCount: byBucket.EXPIRED.count,
      expiredCents: byBucket.EXPIRED.varianceCents,
      openCount: byBucket.OPEN.count,
      openCents: byBucket.OPEN.varianceCents,
      alertsCount: alertMeta.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Module 9: Recovery & ROI Ledger (REC-TRACK)
// ---------------------------------------------------------------------------

/**
 * Module 9 (`REC-TRACK`) — Computes open/disputed/credited/forfeited recovery
 * ledger metrics, incumbent contingency fee benchmark saved (default 40%),
 * and net ROI vs. FreightParity flat subscription.
 *
 * @param {Array<Record<string, any>>} findings
 * @param {{
 *   monthlySpendCents?: number,
 *   subscriptionMonthlyCents?: number,
 *   benchmarkContingencyPct?: number,
 * }} [opts]
 * @returns {Record<string, any>}
 */
export function computeRecoveryRoi(findings, opts = {}) {
  const rows = Array.isArray(findings) ? findings : [];
  const monthlySpendCents = Math.max(0, Math.round(readNumOr(opts?.monthlySpendCents, 0)));
  const subscriptionMonthlyCents = Math.max(0, Math.round(readNumOr(opts?.subscriptionMonthlyCents, PRICING_TIERS.starter.monthlyCents)));
  const benchmarkContingencyPct = Math.max(0, Math.min(100, readNumOr(opts?.benchmarkContingencyPct, 40.0)));
  const contingencyBps = percentToBps(benchmarkContingencyPct);

  let openCents = 0;
  let disputedCents = 0;
  let creditedCents = 0;
  let rejectedCents = 0;
  let waivedCents = 0;
  let forfeitedCents = 0;
  let totalIdentifiedCents = 0;

  let openCount = 0;
  let disputedCount = 0;
  let creditedCount = 0;
  let rejectedCount = 0;
  let waivedCount = 0;
  let forfeitedCount = 0;
  let totalCount = 0;

  for (const row of rows) {
    const ruleCode = String(row.ruleCode ?? row.rule_code ?? '');
    if (ruleCode === 'WIN-ALERT' || ruleCode === 'REC-TRACK') {
      continue;
    }
    const status = String(row.status || 'OPEN').toUpperCase();
    const bucket = String(row.windowBucket ?? row.window_bucket ?? 'OPEN').toUpperCase();
    const varianceCents = Math.max(0, Math.round(Number(row.varianceCents ?? row.variance_cents ?? 0)));
    const rowCredited = Math.max(0, Math.round(Number(row.creditedCents ?? row.credited_cents ?? 0)));

    totalIdentifiedCents += varianceCents;
    totalCount += 1;

    if (status === 'OPEN') {
      if (bucket === 'EXPIRED') {
        forfeitedCents += varianceCents;
        forfeitedCount += 1;
      } else {
        openCents += varianceCents;
        openCount += 1;
      }
    } else if (status === 'DISPUTED') {
      disputedCents += varianceCents;
      disputedCount += 1;
    } else if (status === 'CREDITED') {
      creditedCents += rowCredited;
      creditedCount += 1;
    } else if (status === 'REJECTED') {
      rejectedCents += varianceCents;
      rejectedCount += 1;
    } else if (status === 'WAIVED') {
      waivedCents += varianceCents;
      waivedCount += 1;
    }
  }

  const activeRecoverableCents = openCents + disputedCents;
  const subscriptionAnnualizedCents = subscriptionMonthlyCents * 12;

  const benchmarkBasis = creditedCents > 0 ? 'credited' : 'active_pipeline';
  const benchmarkBaseCents = creditedCents > 0 ? creditedCents : activeRecoverableCents;
  const contingencyFeeOnCreditedCents = mulBpsRoundHalfUp(creditedCents, contingencyBps);
  const contingencyFeeOnIdentifiedCents = mulBpsRoundHalfUp(totalIdentifiedCents, contingencyBps);
  const contingencyFeeSavedCents = mulBpsRoundHalfUp(benchmarkBaseCents, contingencyBps);

  const netRoiOnCreditedCents = creditedCents - subscriptionAnnualizedCents;
  const netRoiCents = benchmarkBaseCents - subscriptionAnnualizedCents;
  const netSavingsVsContingencyCents = contingencyFeeSavedCents - subscriptionAnnualizedCents;
  const paybackMultiple = subscriptionAnnualizedCents > 0
    ? Number((benchmarkBaseCents / subscriptionAnnualizedCents).toFixed(2))
    : null;
  const errorRatePct = monthlySpendCents > 0
    ? Number(((totalIdentifiedCents * 100) / monthlySpendCents).toFixed(2))
    : null;

  return {
    ruleCode: 'REC-TRACK',
    metadataOnly: true,
    totalCount,
    openCount,
    disputedCount,
    creditedCount,
    rejectedCount,
    waivedCount,
    forfeitedCount,
    totalIdentifiedCents,
    openCents,
    disputedCents,
    creditedCents,
    rejectedCents,
    waivedCents,
    forfeitedCents,
    activeRecoverableCents,
    monthlySpendCents,
    errorRatePct,
    benchmarkContingencyPct,
    benchmarkBasis,
    contingencyFeeOnCreditedCents,
    contingencyFeeOnIdentifiedCents,
    contingencyFeeSavedCents,
    subscriptionMonthlyCents,
    subscriptionAnnualizedCents,
    netRoiOnCreditedCents,
    netRoiCents,
    netSavingsVsContingencyCents,
    paybackMultiple,
    isEstimate: true,
  };
}

// ---------------------------------------------------------------------------
// Rollup & Orchestration Helpers
// ---------------------------------------------------------------------------

/**
 * Aggregate findings by rule code (Modules 1–7 only).
 * @param {Array<Record<string, any>>} rows
 * @returns {Array<{ ruleCode: string, ruleModule: number, title: string, count: number, varianceCents: number }>}
 */
function buildByRuleRollup(rows) {
  /** @type {Map<string, { ruleCode: string, ruleModule: number, title: string, count: number, varianceCents: number }>} */
  const map = new Map();
  for (const row of rows) {
    const ruleCode = String(row.ruleCode ?? row.rule_code ?? '');
    if (ruleCode === 'WIN-ALERT' || ruleCode === 'REC-TRACK') {
      continue;
    }
    const meta = RULE_CATALOG_MAP[ruleCode];
    const varianceCents = Math.round(Number(row.varianceCents ?? row.variance_cents ?? 0));
    if (!map.has(ruleCode)) {
      map.set(ruleCode, {
        ruleCode,
        ruleModule: Number(row.ruleModule ?? row.rule_module ?? meta?.ruleModule ?? 1),
        title: meta?.title || ruleCode,
        count: 0,
        varianceCents: 0,
      });
    }
    const entry = map.get(ruleCode);
    entry.count += 1;
    entry.varianceCents += varianceCents;
  }
  return [...map.values()].sort((a, b) => b.varianceCents - a.varianceCents || a.ruleCode.localeCompare(b.ruleCode));
}

/**
 * Aggregate findings & billed spend by vendor.
 * @param {Array<Record<string, any>>} rows
 * @param {Map<string, Record<string, any>>} vendorsById
 * @param {Map<string, number>} billedByVendor
 * @returns {Array<Record<string, any>>}
 */
function buildByVendorRollup(rows, vendorsById, billedByVendor) {
  /** @type {Map<string, { vendorId: string, vendorCode: string, vendorName: string, vendorType: string, billedCents: number, varianceCents: number, count: number, openCount: number, criticalCount: number }>} */
  const map = new Map();
  for (const [vendorId, vendor] of vendorsById.entries()) {
    map.set(vendorId, {
      vendorId,
      vendorCode: String(vendor.code || ''),
      vendorName: String(vendor.name || ''),
      vendorType: String(vendor.vendor_type || 'parcel'),
      billedCents: Math.round(billedByVendor.get(vendorId) || 0),
      varianceCents: 0,
      count: 0,
      openCount: 0,
      criticalCount: 0,
    });
  }
  for (const row of rows) {
    const vendorId = String(row.vendorId ?? row.vendor_id ?? '');
    if (!map.has(vendorId)) {
      continue;
    }
    const entry = map.get(vendorId);
    const varianceCents = Math.round(Number(row.varianceCents ?? row.variance_cents ?? 0));
    const status = String(row.status || 'OPEN').toUpperCase();
    const bucket = String(row.windowBucket ?? row.window_bucket ?? 'OPEN').toUpperCase();
    entry.count += 1;
    entry.varianceCents += varianceCents;
    if (status === 'OPEN') {
      entry.openCount += 1;
      if (bucket === 'CRITICAL') {
        entry.criticalCount += 1;
      }
    }
  }
  return [...map.values()]
    .map((entry) => ({
      ...entry,
      errorRatePct: entry.billedCents > 0
        ? Number(((entry.varianceCents * 100) / entry.billedCents).toFixed(2))
        : 0,
    }))
    .sort((a, b) => b.varianceCents - a.varianceCents || a.vendorName.localeCompare(b.vendorName));
}

/**
 * Deduplicate raw findings deterministically by `finding_fingerprint`.
 * @param {Array<Record<string, any>>} rawFindings
 * @returns {Array<Record<string, any>>}
 */
function deduplicateFindingsByFingerprint(rawFindings) {
  /** @type {Map<string, Record<string, any>>} */
  const seen = new Map();
  for (const finding of rawFindings) {
    const fp = finding.findingFingerprint || finding.finding_fingerprint;
    if (!fp) {
      continue;
    }
    const ruleCode = String(finding.ruleCode ?? finding.rule_code ?? '');
    if (ruleCode === 'WIN-ALERT' || ruleCode === 'REC-TRACK') {
      continue;
    }
    const existing = seen.get(fp);
    if (!existing) {
      seen.set(fp, finding);
    } else if (Number(finding.varianceCents || 0) > Number(existing.varianceCents || 0)) {
      seen.set(fp, finding);
    }
  }
  return [...seen.values()];
}

/**
 * Build an in-memory AuditContext from SQLite rows for a workspace.
 * Every query is strictly parameterized and scoped by `workspace_id = ?`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {{ asOfDate: string, toleranceCents: number, vendorFilterSet: Set<string> | null }} opts
 */
function loadAuditContextFromDb(db, workspaceId, opts) {
  const vendorRows = rowsToArr(
    db.prepare('SELECT * FROM vendors WHERE workspace_id = ? ORDER BY code ASC').all(workspaceId),
  );
  /** @type {Map<string, Record<string, any>>} */
  const vendorsById = new Map();
  for (const v of vendorRows) {
    vendorsById.set(String(v.id), v);
  }

  const invoiceRows = rowsToArr(
    db.prepare('SELECT * FROM invoices WHERE workspace_id = ? ORDER BY invoice_date ASC, id ASC').all(workspaceId),
  );
  /** @type {Map<string, Record<string, any>>} */
  const invoicesById = new Map();
  for (const inv of invoiceRows) {
    invoicesById.set(String(inv.id), inv);
  }

  const lineRows = rowsToArr(
    db.prepare(`
      SELECT
        il.*,
        i.invoice_number,
        i.invoice_date,
        i.due_date,
        i.period_start,
        i.period_end,
        i.currency
      FROM invoice_lines il
      INNER JOIN invoices i ON i.id = il.invoice_id AND i.workspace_id = il.workspace_id
      WHERE il.workspace_id = ?
      ORDER BY i.invoice_date ASC, il.invoice_id ASC, il.line_number ASC, il.id ASC
    `).all(workspaceId),
  );

  const filteredLines = opts.vendorFilterSet
    ? lineRows.filter((ln) => opts.vendorFilterSet.has(String(ln.vendor_id)))
    : lineRows;

  // Rate cards + tiers
  const cardRows = rowsToArr(
    db.prepare('SELECT * FROM rate_cards WHERE workspace_id = ? ORDER BY effective_from DESC').all(workspaceId),
  );
  const tierRows = rowsToArr(
    db.prepare('SELECT * FROM rate_card_tiers WHERE workspace_id = ? ORDER BY min_weight_lb ASC').all(workspaceId),
  );
  /** @type {Map<string, any[]>} */
  const tiersByCard = new Map();
  for (const t of tierRows) {
    const cid = String(t.rate_card_id);
    if (!tiersByCard.has(cid)) {
      tiersByCard.set(cid, []);
    }
    tiersByCard.get(cid).push(t);
  }
  /** @type {Map<string, any[]>} */
  const rateCardsByVendor = new Map();
  for (const card of cardRows) {
    const enrichedCard = {
      ...card,
      tiers: tiersByCard.get(String(card.id)) || [],
      _accessorialMap: parseScheduleMap(card.accessorial_schedule_json),
      _feeMap: parseScheduleMap(card.fee_schedule_json),
    };
    const vid = String(card.vendor_id);
    if (!rateCardsByVendor.has(vid)) {
      rateCardsByVendor.set(vid, []);
    }
    rateCardsByVendor.get(vid).push(enrichedCard);
  }

  // SKU master
  const skuRows = rowsToArr(db.prepare('SELECT * FROM sku_master WHERE workspace_id = ?').all(workspaceId));
  /** @type {Map<string, Record<string, any>>} */
  const skusByCode = new Map();
  for (const sku of skuRows) {
    skusByCode.set(normalizeSku(sku.sku), sku);
  }

  // Address book
  const addrRows = rowsToArr(db.prepare('SELECT * FROM address_book WHERE workspace_id = ?').all(workspaceId));
  /** @type {Map<string, Record<string, any>>} */
  const addressesByHash = new Map();
  for (const addr of addrRows) {
    addressesByHash.set(String(addr.address_hash), addr);
  }

  // WMS orders & lines
  const wmsRows = rowsToArr(db.prepare('SELECT * FROM wms_orders WHERE workspace_id = ?').all(workspaceId));
  const wmsLineRows = rowsToArr(db.prepare('SELECT * FROM wms_order_lines WHERE workspace_id = ?').all(workspaceId));
  /** @type {Map<string, Record<string, any>[]>} */
  const wmsOrdersByOrderId = new Map();
  const wmsWorkOrdersSet = new Set();
  for (const ord of wmsRows) {
    const key = normalizeRefId(ord.order_id);
    if (key) {
      if (!wmsOrdersByOrderId.has(key)) {
        wmsOrdersByOrderId.set(key, []);
      }
      wmsOrdersByOrderId.get(key).push(ord);
    }
    const wo = normalizeRefId(ord.work_order_ref);
    if (wo) {
      wmsWorkOrdersSet.add(wo);
    }
  }
  /** @type {Map<string, Record<string, any>[]>} */
  const wmsOrderLinesByOrderPk = new Map();
  for (const wl of wmsLineRows) {
    const pk = String(wl.wms_order_pk);
    if (!wmsOrderLinesByOrderPk.has(pk)) {
      wmsOrderLinesByOrderPk.set(pk, []);
    }
    wmsOrderLinesByOrderPk.get(pk).push(wl);
  }

  // Storage snapshots
  const snapRows = rowsToArr(
    db.prepare('SELECT * FROM storage_snapshots WHERE workspace_id = ? ORDER BY snapshot_date ASC').all(workspaceId),
  );
  /** @type {Map<string, Record<string, any>[]>} */
  const storageSnapshotsByVendor = new Map();
  for (const snap of snapRows) {
    const key = snap.vendor_id ? String(snap.vendor_id) : '__ALL__';
    if (!storageSnapshotsByVendor.has(key)) {
      storageSnapshotsByVendor.set(key, []);
    }
    storageSnapshotsByVendor.get(key).push(snap);
    if (key !== '__ALL__') {
      if (!storageSnapshotsByVendor.has('__ALL__')) {
        storageSnapshotsByVendor.set('__ALL__', []);
      }
      storageSnapshotsByVendor.get('__ALL__').push(snap);
    }
    const wo = normalizeRefId(snap.work_order_ref);
    if (wo) {
      wmsWorkOrdersSet.add(wo);
    }
  }

  // Signed LTL BOLs
  const bolRows = rowsToArr(db.prepare('SELECT * FROM ltl_bols WHERE workspace_id = ?').all(workspaceId));
  /** @type {Map<string, Record<string, any>[]>} */
  const bolsByPro = new Map();
  /** @type {Map<string, Record<string, any>[]>} */
  const bolsByBol = new Map();
  const pushIndex = (map, key, val) => {
    if (!key) {
      return;
    }
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key).push(val);
  };
  for (const bol of bolRows) {
    if (bol.pro_number) {
      const pNorm = normalizeRefId(bol.pro_number);
      pushIndex(bolsByPro, pNorm, bol);
      pushIndex(bolsByPro, `Z:${stripLeadingZeros(pNorm)}`, bol);
    }
    if (bol.bol_number) {
      const bNorm = normalizeRefId(bol.bol_number);
      pushIndex(bolsByBol, bNorm, bol);
      pushIndex(bolsByBol, `Z:${stripLeadingZeros(bNorm)}`, bol);
    }
  }

  const netting = computeCreditNetting(filteredLines);
  const freightWithSeparateFuel = buildSeparateFuelIndex(filteredLines);

  return {
    workspaceId,
    workspaceCurrency: normalizeIsoCurrency(opts.workspaceCurrency) || 'USD',
    asOfDate: opts.asOfDate,
    toleranceCents: opts.toleranceCents,
    warnings: [],
    vendorsById,
    invoicesById,
    invoiceLines: filteredLines,
    rateCardsByVendor,
    skusByCode,
    addressesByHash,
    wmsOrdersByOrderId,
    wmsOrderLinesByOrderPk,
    wmsWorkOrdersSet,
    hasWmsWorkOrders: wmsWorkOrdersSet.size > 0,
    storageSnapshotsByVendor,
    bolsByPro,
    bolsByBol,
    nettedLineIds: netting.nettedLineIds,
    creditOffsetByLineId: netting.creditOffsetByLineId,
    freightWithSeparateFuel,
    duplicateLineIds: new Set(),
    mbgClaimedLineIds: new Set(),
  };
}

// ---------------------------------------------------------------------------
// Primary SQLite-Backed Audit Orchestrator
// ---------------------------------------------------------------------------

/**
 * Execute the full 9-module deterministic audit engine against a workspace
 * inside a single `withTransaction(db)` block.
 *
 * - Deduplicates findings deterministically by `finding_fingerprint`.
 * - Preserves non-OPEN dispositions (`DISPUTED`, `CREDITED`, `REJECTED`, `WAIVED`),
 *   `credited_cents`, `dispute_ref`, and `notes` across re-audits.
 * - Removes stale `OPEN` findings inside the executed rule/vendor scope that are
 *   no longer triggered.
 * - Writes an `audit_runs` record and returns the complete `AuditRunResult`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {{
 *   asOfDate?: string,
 *   toleranceCents?: number,
 *   ruleCodes?: string[] | null,
 *   vendorIds?: string[] | null,
 *   preserveDispositions?: boolean,
 * }} [opts={}]
 */
export function runAuditEngine(db, workspaceId, opts = {}) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
  if (!workspaceId || typeof workspaceId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'workspaceId is required.');
  }

  const startedAtMs = Date.now();
  const workspace = rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(workspaceId));
  if (!workspace) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }

  const rawAsOf = opts.asOfDate !== undefined && opts.asOfDate !== null && String(opts.asOfDate).trim() !== ''
    ? String(opts.asOfDate).trim()
    : todayUtc();
  parseIsoDateToUtcMs(rawAsOf, 'asOfDate');
  const asOfDate = rawAsOf;

  const toleranceCents = opts.toleranceCents !== undefined && opts.toleranceCents !== null
    ? Math.max(0, Math.round(Number(opts.toleranceCents)))
    : Math.max(0, Math.round(Number(workspace.default_tolerance_cents ?? 5)));
  if (!Number.isFinite(toleranceCents)) {
    throw new AppError('VALIDATION_ERROR', 400, 'toleranceCents must be a non-negative integer.');
  }

  const preserveDispositions = opts.preserveDispositions !== false;
  const vendorFilterSet = Array.isArray(opts.vendorIds) && opts.vendorIds.length > 0
    ? new Set(opts.vendorIds.map((v) => String(v)))
    : null;
  const requestedRules = Array.isArray(opts.ruleCodes) && opts.ruleCodes.length > 0
    ? new Set(opts.ruleCodes.map((r) => String(r).trim().toUpperCase()))
    : null;
  const enabledRules = requestedRules
    ? DOLLAR_BEARING_RULE_CODES.filter((code) => requestedRules.has(code))
    : [...DOLLAR_BEARING_RULE_CODES];
  const enabledRuleSet = new Set(enabledRules);

  const thresholds = {
    critical: Math.max(0, Math.round(Number(workspace.critical_window_days ?? 3))),
    urgent: Math.max(1, Math.round(Number(workspace.urgent_window_days ?? 7))),
    soon: Math.max(1, Math.round(Number(workspace.soon_window_days ?? 14))),
  };

  return withTransaction(db, () => {
    const ctx = loadAuditContextFromDb(db, workspaceId, {
      asOfDate,
      toleranceCents,
      vendorFilterSet,
      workspaceCurrency: workspace.currency,
    });
    const totalTaxExcludedCents = ctx.invoiceLines.reduce((acc, line) => {
      const vendor = ctx.vendorsById.get(line.vendor_id);
      if (isTaxLine(line, vendor)) {
        return acc + Math.round(Number(line.billed_cents || 0));
      }
      return acc;
    }, 0);

    /** @type {Array<Record<string, any>>} */
    const rawFindings = [];

    // Module 1 (always run first so duplicateLineIds suppresses duplicate double-counts).
    if (enabledRuleSet.has('DUP-001') || enabledRuleSet.has('DUP-002')) {
      const m1 = ruleDuplicates(ctx).filter((f) => enabledRuleSet.has(f.ruleCode));
      rawFindings.push(...m1);
    }
    // Module 2 (runs before Module 3 so mbgClaimedLineIds suppresses overlapping DIM findings).
    if (enabledRuleSet.has('PAR-RATE') || enabledRuleSet.has('PAR-MBG')) {
      const m2 = ruleParcelRateCard(ctx).filter((f) => enabledRuleSet.has(f.ruleCode));
      rawFindings.push(...m2);
    }
    // Module 3
    if (enabledRuleSet.has('PAR-DIM')) {
      rawFindings.push(...ruleDimWeight(ctx));
    }
    // Module 4
    if (enabledRuleSet.has('ACC-RESI') || enabledRuleSet.has('ACC-LIFT') || enabledRuleSet.has('ACC-AUTH')) {
      const m4 = ruleAddressAndAccessorials(ctx).filter((f) => enabledRuleSet.has(f.ruleCode));
      rawFindings.push(...m4);
    }
    // Module 5
    if (enabledRuleSet.has('3PL-PICK') || enabledRuleSet.has('3PL-KIT')) {
      const m5 = rule3plPickAndKit(ctx).filter((f) => enabledRuleSet.has(f.ruleCode));
      rawFindings.push(...m5);
    }
    // Module 6
    if (enabledRuleSet.has('3PL-STOR') || enabledRuleSet.has('3PL-VAS')) {
      const m6 = rule3plStorageAndVas(ctx).filter((f) => enabledRuleSet.has(f.ruleCode));
      rawFindings.push(...m6);
    }
    // Module 7
    if (enabledRuleSet.has('LTL-REWT') || enabledRuleSet.has('LTL-CLSS')) {
      const m7 = ruleLtlBolDiff(ctx).filter((f) => enabledRuleSet.has(f.ruleCode));
      rawFindings.push(...m7);
    }

    const dedupedRaw = deduplicateFindingsByFingerprint(rawFindings);

    // Module 8: WIN-ALERT enrichment ONLY (never inserts duplicate dollar-bearing rows!).
    const { enrichedFindings } = applyClaimWindows(dedupedRaw, ctx.vendorsById, asOfDate, thresholds);

    const runId = newId('run');
    const ts = nowIso();
    const rulesExecuted = [...enabledRules, 'WIN-ALERT', 'REC-TRACK'];

    // Insert audit_runs header first so audit_findings FK references are valid.
    db.prepare(`
      INSERT INTO audit_runs (
        id, workspace_id, as_of_date, tolerance_cents, rules_executed_json,
        lines_evaluated, findings_count, total_variance_cents, critical_count,
        critical_cents, summary_json, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, '{}', 0, ?)
    `).run(
      runId,
      workspaceId,
      asOfDate,
      toleranceCents,
      JSON.stringify(rulesExecuted),
      ctx.invoiceLines.length,
      ts,
    );

    const existingRows = rowsToArr(
      db.prepare('SELECT * FROM audit_findings WHERE workspace_id = ?').all(workspaceId),
    );
    /** @type {Map<string, Record<string, any>>} */
    const existingByFingerprint = new Map();
    for (const row of existingRows) {
      existingByFingerprint.set(String(row.finding_fingerprint), row);
    }

    const insertFindingStmt = db.prepare(`
      INSERT INTO audit_findings (
        id, workspace_id, audit_run_id, vendor_id, invoice_id, invoice_line_id,
        finding_fingerprint, rule_code, rule_module, severity, title,
        reference_id, sku, charge_code, expected_cents, billed_cents,
        variance_cents, credited_cents, pricing_method, invoice_date,
        claim_deadline_date, days_remaining, window_bucket, status,
        dispute_ref, notes, evidence_json, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, 0, ?, ?,
        ?, ?, ?, 'OPEN',
        NULL, '', ?, ?, ?
      )
    `);

    const updatePreservedStmt = db.prepare(`
      UPDATE audit_findings
      SET audit_run_id = ?,
          vendor_id = ?,
          invoice_id = ?,
          invoice_line_id = ?,
          severity = ?,
          title = ?,
          reference_id = ?,
          sku = ?,
          charge_code = ?,
          expected_cents = ?,
          billed_cents = ?,
          variance_cents = ?,
          pricing_method = ?,
          invoice_date = ?,
          claim_deadline_date = ?,
          days_remaining = ?,
          window_bucket = ?,
          evidence_json = ?,
          updated_at = ?
      WHERE id = ? AND workspace_id = ?
    `);

    const updateResetStmt = db.prepare(`
      UPDATE audit_findings
      SET audit_run_id = ?,
          vendor_id = ?,
          invoice_id = ?,
          invoice_line_id = ?,
          severity = ?,
          title = ?,
          reference_id = ?,
          sku = ?,
          charge_code = ?,
          expected_cents = ?,
          billed_cents = ?,
          variance_cents = ?,
          credited_cents = 0,
          pricing_method = ?,
          invoice_date = ?,
          claim_deadline_date = ?,
          days_remaining = ?,
          window_bucket = ?,
          status = 'OPEN',
          dispute_ref = NULL,
          notes = '',
          evidence_json = ?,
          updated_at = ?
      WHERE id = ? AND workspace_id = ?
    `);

    const seenFingerprints = new Set();

    for (const f of enrichedFindings) {
      const fp = f.findingFingerprint;
      seenFingerprints.add(fp);
      const evidenceJson = JSON.stringify(f.evidence || {});
      const existing = existingByFingerprint.get(fp);

      if (existing) {
        const shouldPreserve = preserveDispositions && (
          NON_OPEN_STATUSES.has(String(existing.status).toUpperCase())
          || (existing.notes && String(existing.notes).length > 0)
          || existing.dispute_ref !== null
        );
        if (shouldPreserve) {
          // Preserve status, credited_cents, dispute_ref, notes, and created_at.
          updatePreservedStmt.run(
            runId,
            f.vendorId,
            f.invoiceId,
            f.invoiceLineId,
            f.severity,
            f.title,
            f.referenceId,
            f.sku,
            f.chargeCode,
            f.expectedCents,
            f.billedCents,
            f.varianceCents,
            f.pricingMethod,
            f.invoiceDate,
            f.claimDeadlineDate,
            f.daysRemaining,
            f.windowBucket,
            evidenceJson,
            ts,
            existing.id,
            workspaceId,
          );
        } else {
          updateResetStmt.run(
            runId,
            f.vendorId,
            f.invoiceId,
            f.invoiceLineId,
            f.severity,
            f.title,
            f.referenceId,
            f.sku,
            f.chargeCode,
            f.expectedCents,
            f.billedCents,
            f.varianceCents,
            f.pricingMethod,
            f.invoiceDate,
            f.claimDeadlineDate,
            f.daysRemaining,
            f.windowBucket,
            evidenceJson,
            ts,
            existing.id,
            workspaceId,
          );
        }
      } else {
        insertFindingStmt.run(
          newId('fnd'),
          workspaceId,
          runId,
          f.vendorId,
          f.invoiceId,
          f.invoiceLineId,
          fp,
          f.ruleCode,
          f.ruleModule,
          f.severity,
          f.title,
          f.referenceId,
          f.sku,
          f.chargeCode,
          f.expectedCents,
          f.billedCents,
          f.varianceCents,
          f.pricingMethod,
          f.invoiceDate,
          f.claimDeadlineDate,
          f.daysRemaining,
          f.windowBucket,
          evidenceJson,
          ts,
          ts,
        );
      }
    }

    // Delete stale OPEN findings inside the executed rule/vendor scope that no longer triggered.
    // Non-OPEN findings (DISPUTED, CREDITED, REJECTED, WAIVED) are always preserved!
    const deleteStaleStmt = db.prepare('DELETE FROM audit_findings WHERE id = ? AND workspace_id = ?');
    for (const existing of existingRows) {
      const fp = String(existing.finding_fingerprint);
      if (seenFingerprints.has(fp)) {
        continue;
      }
      if (String(existing.status).toUpperCase() !== 'OPEN') {
        continue;
      }
      if (vendorFilterSet && !vendorFilterSet.has(String(existing.vendor_id))) {
        continue;
      }
      if (requestedRules && !enabledRuleSet.has(String(existing.rule_code).toUpperCase())) {
        continue;
      }
      deleteStaleStmt.run(existing.id, workspaceId);
    }

    // Refresh window countdowns on any preserved non-OPEN rows not re-triggered above.
    const allCurrentFindings = rowsToArr(
      db.prepare('SELECT * FROM audit_findings WHERE workspace_id = ?').all(workspaceId),
    );
    const updateWindowOnlyStmt = db.prepare(`
      UPDATE audit_findings
      SET claim_deadline_date = ?, days_remaining = ?, window_bucket = ?
      WHERE id = ? AND workspace_id = ?
    `);
    for (const row of allCurrentFindings) {
      if (seenFingerprints.has(String(row.finding_fingerprint))) {
        continue;
      }
      const vendor = ctx.vendorsById.get(String(row.vendor_id));
      const daysWin = resolveClaimWindowDays(vendor, String(row.rule_code));
      const deadline = addUtcDays(String(row.invoice_date), daysWin);
      const daysRem = diffUtcDays(deadline, asOfDate);
      const bucket = classifyWindowBucket(daysRem, thresholds);
      if (
        row.claim_deadline_date !== deadline
        || Number(row.days_remaining) !== daysRem
        || row.window_bucket !== bucket
      ) {
        updateWindowOnlyStmt.run(deadline, daysRem, bucket, row.id, workspaceId);
        row.claim_deadline_date = deadline;
        row.days_remaining = daysRem;
        row.window_bucket = bucket;
      }
    }

    // Compute billed spend by vendor for error rate percentages.
    /** @type {Map<string, number>} */
    const billedByVendor = new Map();
    const spendRows = rowsToArr(
      db.prepare(`
        SELECT vendor_id, COALESCE(SUM(billed_cents), 0) AS total_billed
        FROM invoice_lines
        WHERE workspace_id = ?
        GROUP BY vendor_id
      `).all(workspaceId),
    );
    for (const sr of spendRows) {
      billedByVendor.set(String(sr.vendor_id), Math.round(Number(sr.total_billed || 0)));
    }

    const { windowAlerts } = applyClaimWindows(allCurrentFindings, ctx.vendorsById, asOfDate, thresholds);
    const byRule = buildByRuleRollup(allCurrentFindings);
    const byVendor = buildByVendorRollup(allCurrentFindings, ctx.vendorsById, billedByVendor);
    const roi = computeRecoveryRoi(allCurrentFindings, {
      monthlySpendCents: Number(workspace.monthly_freight_spend_cents || 0),
      subscriptionMonthlyCents: PRICING_TIERS.starter.monthlyCents,
      benchmarkContingencyPct: Number(workspace.benchmark_contingency_pct ?? 40.0),
    });

    const findingsCount = allCurrentFindings.length;
    const totalVarianceCents = allCurrentFindings.reduce((acc, r) => acc + Math.round(Number(r.variance_cents || 0)), 0);
    const criticalCount = windowAlerts.criticalCount;
    const criticalCents = windowAlerts.criticalCents;
    const durationMs = Math.max(0, Date.now() - startedAtMs);

    const summary = {
      byRule,
      byVendor,
      windowAlerts,
      roi,
      rulesExecuted,
      linesEvaluated: ctx.invoiceLines.length,
      totalTaxExcludedCents,
      warnings: ctx.warnings || [],
    };

    db.prepare(`
      UPDATE audit_runs
      SET findings_count = ?,
          total_variance_cents = ?,
          critical_count = ?,
          critical_cents = ?,
          summary_json = ?,
          duration_ms = ?
      WHERE id = ? AND workspace_id = ?
    `).run(
      findingsCount,
      totalVarianceCents,
      criticalCount,
      criticalCents,
      JSON.stringify(summary),
      durationMs,
      runId,
      workspaceId,
    );

    return {
      run: {
        id: runId,
        workspaceId,
        asOfDate,
        toleranceCents,
        rulesExecuted,
        linesEvaluated: ctx.invoiceLines.length,
        findingsCount,
        totalVarianceCents,
        totalTaxExcludedCents,
        criticalCount,
        criticalCents,
        summary,
        durationMs,
        createdAt: ts,
      },
      findingsCount,
      totalVarianceCents,
      totalTaxExcludedCents,
      criticalCount,
      criticalCents,
      windowAlerts,
      byRule,
      byVendor,
      roi,
      warnings: ctx.warnings || [],
    };
  });
}

// ---------------------------------------------------------------------------
// Stateless Landing Page Preview Analyzer (Zero DB Writes, Redacted Output)
// ---------------------------------------------------------------------------

/**
 * Infer vendor type (`parcel` | `ltl` | `3pl`) from parsed headers & sample rows.
 * @param {string[]} headers
 * @param {Array<Record<string, unknown>>} rows
 * @returns {'parcel' | 'ltl' | '3pl'}
 */
function inferPreviewVendorType(headers, rows) {
  const joinedHeaders = headers.join(' ').toLowerCase();
  if (/(nmfc|bol_number|bill of lading|pro_number|pro #|pallet_count|freight class|reweigh|reclass)/i.test(joinedHeaders)) {
    return 'ltl';
  }
  if (/(storage_unit|work_order|pick_pack|additional_pick|base_pick|kit_pick|bin_storage|pallet_storage)/i.test(joinedHeaders)) {
    return '3pl';
  }
  const sample = rows.slice(0, 50);
  for (const row of sample) {
    const vals = Object.values(row).map((v) => String(v ?? '').toUpperCase()).join(' ');
    if (/\b1Z[A-Z0-9]{10,}\b/.test(vals)) {
      return 'parcel';
    }
    if (/\b(PALLET_STORAGE|BIN_STORAGE|BASE_PICK|ADDITIONAL_PICK|KIT_PICK)\b/.test(vals)) {
      return '3pl';
    }
    if (/\b(REWEIGH|RECLASS|LIFTGATE|PRO-?\d+)\b/.test(vals)) {
      return 'ltl';
    }
  }
  return 'parcel';
}

/**
 * Extract a mapped value from a preview row using canonical field key or aliases.
 * @param {Record<string, unknown>} row
 * @param {Record<string, string>} colMap
 * @param {string} key
 * @param {string[]} fallbacks
 * @returns {unknown}
 */
function getPreviewCell(row, colMap, key, fallbacks = []) {
  const mappedHeader = colMap[key];
  if (mappedHeader && Object.prototype.hasOwnProperty.call(row, mappedHeader)) {
    return row[mappedHeader];
  }
  if (Object.prototype.hasOwnProperty.call(row, key)) {
    return row[key];
  }
  for (const fb of fallbacks) {
    if (Object.prototype.hasOwnProperty.call(row, fb)) {
      return row[fb];
    }
  }
  return null;
}

/**
 * Run a completely stateless in-memory preview audit for the landing page lead
 * magnet. Zero DB writes, zero filesystem writes. Redacts all line-level
 * tracking numbers, PROs, BOLs, order IDs, and addresses — returning ONLY
 * aggregate counts, window buckets, rule summary totals, and ROI estimates.
 *
 * @param {{
 *   content: string,
 *   filename?: string,
 *   format?: 'auto' | 'csv' | 'tsv' | 'json' | 'edi210',
 *   vendorType?: 'parcel' | 'ltl' | '3pl' | 'auto',
 *   asOfDate?: string,
 *   monthlySpendCents?: number,
 *   contingencyPct?: number,
 * }} input
 */
export function runPreviewAnalysis(input) {
  if (!input || typeof input.content !== 'string' || input.content.trim().length === 0) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Preview content is required and cannot be empty.');
  }

  const rawAsOf = input.asOfDate ? String(input.asOfDate).trim() : todayUtc();
  parseIsoDateToUtcMs(rawAsOf, 'asOfDate');
  const asOfDate = rawAsOf;

  const parsed = parseDocument(input.content, {
    format: input.format || 'auto',
    filename: input.filename || '',
  });
  const headers = Array.isArray(parsed.headers) ? parsed.headers : [];
  const rows = Array.isArray(parsed.rows) ? parsed.rows : [];
  const detectedFormat = parsed.format;

  const requestedVt = String(input.vendorType || 'auto').trim().toLowerCase();
  const detectedVendorType = (requestedVt === 'parcel' || requestedVt === 'ltl' || requestedVt === '3pl')
    ? requestedVt
    : inferPreviewVendorType(headers, rows);

  const suggestion = suggestPresetAndMap(headers, 'invoices', []);
  const colMap = suggestion.columnMap || {};

  const defaults = DEFAULT_VENDOR_POLICIES[detectedVendorType] || DEFAULT_VENDOR_POLICIES.parcel;
  const previewVendorId = 'preview_vendor';
  const previewVendor = {
    id: previewVendorId,
    vendor_type: detectedVendorType,
    dispute_window_days: defaults.disputeWindowDays,
    mbg_window_days: defaults.mbgWindowDays,
    damage_window_days: defaults.damageWindowDays,
    prepay_window_days: defaults.prepayWindowDays,
    mbg_waived: defaults.mbgWaived ? 1 : 0,
    dim_divisor: defaults.dimDivisor,
    weight_tolerance_lb: defaults.weightToleranceLb,
    weight_tolerance_pct: defaults.weightTolerancePct,
    storage_billing_basis: defaults.storageBillingBasis,
    require_accessorial_approval: 1,
  };

  /** @type {Array<Record<string, any>>} */
  const memLines = [];
  let totalBilledCents = 0;
  let totalTaxExcludedCents = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    let billedCents = 0;
    const rawBilled = getPreviewCell(row, colMap, 'billedAmount', ['billed_amount', 'Net Amount', 'Net Charge Amount', 'amount']);
    const rawBilledCents = getPreviewCell(row, colMap, 'billedCents', ['billed_cents']);
    const rawBase = getPreviewCell(row, colMap, 'baseAmount', ['base_amount', 'Published Charge', 'Transportation Charge Amount']);
    const rawFuel = getPreviewCell(row, colMap, 'fuelAmount', ['fuel_amount']);
    const rawInc = getPreviewCell(row, colMap, 'incentiveAmount', ['incentive_amount', 'Incentive Amount']);

    try {
      if (rawBilled !== null && rawBilled !== undefined && String(rawBilled).trim() !== '') {
        billedCents = parseCurrencyToCents(/** @type {any} */ (rawBilled));
      } else if (rawBilledCents !== null && rawBilledCents !== undefined && String(rawBilledCents).trim() !== '') {
        billedCents = Math.round(Number(rawBilledCents));
      } else if (rawBase !== null && rawBase !== undefined && String(rawBase).trim() !== '') {
        billedCents = parseCurrencyToCents(/** @type {any} */ (rawBase))
          + (rawInc ? parseCurrencyToCents(/** @type {any} */ (rawInc)) : 0)
          + (rawFuel ? parseCurrencyToCents(/** @type {any} */ (rawFuel)) : 0);
      } else {
        continue;
      }
    } catch {
      continue;
    }

    totalBilledCents += billedCents;

    const invNumRaw = getPreviewCell(row, colMap, 'invoiceNumber', ['invoice_number', 'Invoice Number']);
    const invNumber = invNumRaw ? String(invNumRaw).trim() : 'PREVIEW-INV';
    const invDateRaw = getPreviewCell(row, colMap, 'invoiceDate', ['invoice_date', 'Invoice Date']);
    const shipDateRaw = getPreviewCell(row, colMap, 'shipDate', ['ship_date', 'Shipment Date']);
    const shipDate = shipDateRaw ? parseDateToIso(/** @type {any} */ (shipDateRaw)) : null;
    const invoiceDate = (invDateRaw ? parseDateToIso(/** @type {any} */ (invDateRaw)) : null) || shipDate || asOfDate;
    const promisedRaw = getPreviewCell(row, colMap, 'promisedDeliveryDate', ['promised_delivery_date', 'Guaranteed Delivery Date']);
    const actualRaw = getPreviewCell(row, colMap, 'actualDeliveryDate', ['actual_delivery_date', 'Delivery Date', 'POD Delivery Date']);
    const trackingRaw = getPreviewCell(row, colMap, 'trackingOrPro', ['tracking_or_pro', 'tracking_number', 'Tracking Number', 'pro_number']);
    const bolRaw = getPreviewCell(row, colMap, 'bolNumber', ['bol_number']);
    const orderRaw = getPreviewCell(row, colMap, 'orderId', ['order_id', 'Reference Number 1', 'Original Customer Reference']);
    const woRaw = getPreviewCell(row, colMap, 'workOrderRef', ['work_order_ref']);
    const skuRaw = getPreviewCell(row, colMap, 'sku', ['sku']);
    const descRaw = getPreviewCell(row, colMap, 'description', ['description', 'Charge Description']);
    const chargeCodeRaw = getPreviewCell(row, colMap, 'chargeCode', ['charge_code']);
    const chargeTypeRaw = getPreviewCell(row, colMap, 'chargeType', ['charge_type']);
    const normalized = normalizeChargeCode(
      chargeCodeRaw ? String(chargeCodeRaw) : (descRaw ? String(descRaw) : ''),
      detectedVendorType,
    );
    const rawExplicitType = chargeTypeRaw ? String(chargeTypeRaw).trim().toUpperCase() : '';
    const chargeType = (rawExplicitType === 'TAX' || (normalized.chargeType === 'TAX' && (!rawExplicitType || rawExplicitType === 'OTHER')))
      ? 'TAX'
      : (rawExplicitType || normalized.chargeType);
    const chargeCode = chargeType === 'TAX' ? 'TAX' : normalized.chargeCode;
    if (chargeType === 'TAX') {
      totalTaxExcludedCents += billedCents;
    }

    const qty = parseNumber(getPreviewCell(row, colMap, 'qty', ['qty'])) ?? 1;
    const billedWt = parseNumber(getPreviewCell(row, colMap, 'billedWeightLb', ['billed_weight_lb', 'Billed Weight', 'Rated Weight Amount']));
    const bL = parseNumber(getPreviewCell(row, colMap, 'billedLengthIn', ['billed_length_in', 'Length', 'Dim Length']));
    const bW = parseNumber(getPreviewCell(row, colMap, 'billedWidthIn', ['billed_width_in', 'Width', 'Dim Width']));
    const bH = parseNumber(getPreviewCell(row, colMap, 'billedHeightIn', ['billed_height_in', 'Height', 'Dim Height']));
    const bDiv = parseNumber(getPreviewCell(row, colMap, 'billedDimDivisor', ['billed_dim_divisor', 'Dim Divisor']));

    memLines.push({
      id: `pv_${i + 1}`,
      workspace_id: 'preview',
      invoice_id: `pvinv_${invNumber}`,
      invoice_number: invNumber,
      invoice_date: invoiceDate,
      vendor_id: previewVendorId,
      line_number: i + 1,
      tracking_or_pro: trackingRaw ? String(trackingRaw).trim() : null,
      bol_number: bolRaw ? String(bolRaw).trim() : null,
      order_id: orderRaw ? String(orderRaw).trim() : null,
      work_order_ref: woRaw ? String(woRaw).trim() : null,
      sku: skuRaw ? String(skuRaw).trim() : null,
      ship_date: shipDate,
      promised_delivery_date: promisedRaw ? parseDateToIso(/** @type {any} */ (promisedRaw)) : null,
      actual_delivery_date: actualRaw ? parseDateToIso(/** @type {any} */ (actualRaw)) : null,
      service_code: null,
      zone: null,
      charge_type: chargeType,
      charge_code: chargeCode,
      description: descRaw ? String(descRaw).trim() : '',
      qty,
      billed_weight_lb: billedWt,
      billed_length_in: bL,
      billed_width_in: bW,
      billed_height_in: bH,
      billed_dim_divisor: bDiv ? Math.round(bDiv) : null,
      billed_cents: billedCents,
      raw_json: '{}',
    });
  }

  const vendorsById = new Map([[previewVendorId, previewVendor]]);
  const netting = computeCreditNetting(memLines);
  const ctx = {
    workspaceId: 'preview',
    asOfDate,
    toleranceCents: 5,
    vendorsById,
    invoiceLines: memLines,
    rateCardsByVendor: new Map(),
    skusByCode: new Map(),
    addressesByHash: new Map(),
    wmsOrdersByOrderId: new Map(),
    wmsOrderLinesByOrderPk: new Map(),
    wmsWorkOrdersSet: new Set(),
    hasWmsWorkOrders: false,
    storageSnapshotsByVendor: new Map(),
    bolsByPro: new Map(),
    bolsByBol: new Map(),
    nettedLineIds: netting.nettedLineIds,
    creditOffsetByLineId: netting.creditOffsetByLineId,
    duplicateLineIds: new Set(),
    mbgClaimedLineIds: new Set(),
  };

  /** @type {Array<Record<string, any>>} */
  const previewFindings = [];

  // 1. Exact & split-invoice duplicates.
  previewFindings.push(...ruleDuplicates(ctx));

  // 2. Stateless checks that do not require external master tables (clearly marked estimates).
  for (const line of memLines) {
    if (ctx.duplicateLineIds.has(line.id) || netting.nettedLineIds.has(line.id) || line.billed_cents <= 0 || isTaxLine(line, previewVendor)) {
      continue;
    }

    // Late guaranteed parcel delivery (estimate pending contract MBG waiver verification).
    if (
      detectedVendorType === 'parcel'
      && line.charge_type === 'FREIGHT'
      && line.promised_delivery_date
      && line.actual_delivery_date
      && diffUtcDays(line.actual_delivery_date, line.promised_delivery_date) > 0
    ) {
      previewFindings.push(makeRawFinding(ctx, line, {
        ruleCode: 'PAR-MBG',
        ruleModule: 2,
        severity: 'HIGH',
        expectedCents: 0,
        billedCents: line.billed_cents,
        varianceCents: line.billed_cents,
        pricingMethod: 'exact',
        subKey: 'PREVIEW_MBG',
      }));
      continue;
    }

    // DIM divisor check (139 vs 166 retail benchmark) when dimensions are supplied.
    if (
      detectedVendorType === 'parcel'
      && line.charge_type === 'FREIGHT'
      && line.billed_length_in > 0
      && line.billed_width_in > 0
      && line.billed_height_in > 0
      && line.billed_dim_divisor > 0
      && line.billed_dim_divisor < 166
    ) {
      const dims = { lengthIn: line.billed_length_in, widthIn: line.billed_width_in, heightIn: line.billed_height_in };
      const wt139 = computeDimWeightLb(dims, line.billed_dim_divisor);
      const wt166 = computeDimWeightLb(dims, 166);
      const effectiveBilledWt = line.billed_weight_lb > 0 ? line.billed_weight_lb : wt139;
      if (effectiveBilledWt > wt166 + 0.5) {
        const estVariance = Number(divRoundHalfUpBig(
          BigInt(line.billed_cents) * BigInt(Math.round((effectiveBilledWt - wt166) * 1000)),
          BigInt(Math.round(effectiveBilledWt * 1000)),
        ));
        previewFindings.push(makeRawFinding(ctx, line, {
          ruleCode: 'PAR-DIM',
          ruleModule: 3,
          severity: 'MEDIUM',
          expectedCents: Math.max(0, line.billed_cents - estVariance),
          billedCents: line.billed_cents,
          varianceCents: estVariance,
          pricingMethod: 'weight_delta_only',
          subKey: 'PREVIEW_DIM_DIVISOR',
        }));
      }
    }

    // Residential / Liftgate / Reweigh / Reclass reviewable accessorial flags.
    if (line.charge_code === 'RES' || line.charge_code === 'LIFT' || line.charge_code === 'INSIDE') {
      const ruleCode = line.charge_code === 'RES' ? 'ACC-RESI' : (line.charge_code === 'LIFT' ? 'ACC-LIFT' : 'ACC-AUTH');
      previewFindings.push(makeRawFinding(ctx, line, {
        ruleCode,
        ruleModule: 4,
        severity: 'MEDIUM',
        expectedCents: 0,
        billedCents: line.billed_cents,
        varianceCents: line.billed_cents,
        pricingMethod: 'accessorial_full',
        subKey: `PREVIEW_${line.charge_code}`,
      }));
    } else if (line.charge_code === 'REWEIGH_FEE' || /re-?weigh/i.test(line.description)) {
      previewFindings.push(makeRawFinding(ctx, line, {
        ruleCode: 'LTL-REWT',
        ruleModule: 7,
        severity: 'HIGH',
        expectedCents: 0,
        billedCents: line.billed_cents,
        varianceCents: line.billed_cents,
        pricingMethod: 'exact',
        subKey: 'PREVIEW_REWEIGH',
      }));
    } else if (line.charge_code === 'RECLASS_FEE' || /re-?class/i.test(line.description)) {
      previewFindings.push(makeRawFinding(ctx, line, {
        ruleCode: 'LTL-CLSS',
        ruleModule: 7,
        severity: 'HIGH',
        expectedCents: 0,
        billedCents: line.billed_cents,
        varianceCents: line.billed_cents,
        pricingMethod: 'exact',
        subKey: 'PREVIEW_RECLASS',
      }));
    } else if (detectedVendorType === '3pl' && line.charge_type === 'VAS' && !line.work_order_ref) {
      previewFindings.push(makeRawFinding(ctx, line, {
        ruleCode: '3PL-VAS',
        ruleModule: 6,
        severity: 'MEDIUM',
        expectedCents: 0,
        billedCents: line.billed_cents,
        varianceCents: line.billed_cents,
        pricingMethod: 'exact',
        subKey: 'PREVIEW_VAS',
      }));
    }
  }

  const deduped = deduplicateFindingsByFingerprint(previewFindings);
  const { enrichedFindings, windowAlerts } = applyClaimWindows(deduped, vendorsById, asOfDate, {
    critical: 3,
    urgent: 7,
    soon: 14,
  });

  const byRuleSummary = buildByRuleRollup(enrichedFindings).map(({ ruleCode, title, count, varianceCents }) => ({
    ruleCode,
    title,
    count,
    varianceCents,
  }));

  const totalEstimatedVarianceCents = enrichedFindings.reduce(
    (acc, f) => acc + Math.round(Number(f.varianceCents || 0)),
    0,
  );

  const monthlySpendCents = input.monthlySpendCents !== undefined && input.monthlySpendCents !== null
    ? Math.max(0, Math.round(Number(input.monthlySpendCents)))
    : Math.max(0, totalBilledCents);

  const roi = computeRecoveryRoi(enrichedFindings, {
    monthlySpendCents,
    subscriptionMonthlyCents: PRICING_TIERS.starter.monthlyCents,
    benchmarkContingencyPct: readNumOr(input.contingencyPct, 40.0),
  });

  // Strict redaction: NO tracking numbers, PROs, BOLs, order IDs, addresses, or line items!
  return {
    format: detectedFormat,
    detectedVendorType,
    rowsAnalyzed: memLines.length,
    totalBilledCents,
    totalTaxExcludedCents,
    varianceCount: enrichedFindings.length,
    totalEstimatedVarianceCents,
    windowBuckets: windowAlerts.byBucket,
    byRuleSummary,
    roi,
    lockedFieldsNote: 'Itemized line-level dispute packets require Audit Pack or active plan.',
    isEstimate: true,
  };
}
