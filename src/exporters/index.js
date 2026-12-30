/**
 * FreightParity — Exporters, Email Drafts & White-Label Offline Print-to-PDF Reports
 *
 * Pure ESM, zero external dependencies. Uses built-in node:crypto plus sibling
 * modules ../config.js, ../db.js, and ../engine/rules.js.
 *
 * Matches docs/ARCHITECTURE.md §7.5 and docs/DESIGN_SYSTEM.md ('Ledger & Bill of Lading').
 *
 * NON-NEGOTIABLE INVARIANTS:
 * 1. Integer cents ONLY for money (*_cents / *Cents). Zero float dollar arithmetic.
 * 2. Pure offline HTML: ZERO external http:// or https:// CDNs, fonts, scripts, or images.
 * 3. Strict HTML escaping and RFC-4180 CSV formula-injection neutralization.
 * 4. Parameterized SQL (?) ONLY with static allowlisted sort orders.
 * 5. Demo workspaces (is_demo === 1) ALWAYS display 'SAMPLE — DEMO DATA' in every export.
 * 6. WIN-ALERT / REC-TRACK metadata rows never double-count dollar totals.
 */

import crypto from 'node:crypto';
import { AppError, PRICING_TIERS, RULE_CATALOG } from '../config.js';
import { DISCLAIMERS } from '../contracts.js';
import { nowIso, rowToObj, rowsToArr, todayUtc } from '../db.js';
import { computeRecoveryRoi } from '../engine/rules.js';

// ---------------------------------------------------------------------------
// Constants & Lookup Maps
// ---------------------------------------------------------------------------

const CURRENCY_PREFIX_MAP = Object.freeze({
  USD: '$',
  CAD: 'CA$',
  EUR: '€',
  GBP: '£',
  INR: '₹',
  AUD: 'A$',
  NZD: 'NZ$',
  MXN: 'MX$',
});

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

const RULE_MAP = Object.freeze(
  Object.fromEntries(RULE_CATALOG.map((entry) => [entry.ruleCode, entry])),
);

const VALID_EXPORT_FORMATS = new Set(['csv', 'md', 'html', 'json']);
const VALID_REPORT_TYPES = new Set(['executive', 'disputes', 'findings', 'roi']);
const VALID_FINDING_STATUSES = new Set(['OPEN', 'DISPUTED', 'CREDITED', 'REJECTED', 'WAIVED']);
const VALID_PACKET_STATUSES = new Set(['DRAFT', 'SUBMITTED', 'CLOSED']);
const WINDOW_BUCKET_ORDER = Object.freeze(['CRITICAL', 'URGENT', 'SOON', 'OPEN', 'EXPIRED']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FORMULA_PREFIX_RE = /^(?:[=+\-@\t\r\n]|\s+[=+\-@])/;
const EXPORT_DISCLAIMER_TEXT = `${DISCLAIMERS.automatedEstimate} ${DISCLAIMERS.asIsNoSla}`;
const PLAIN_NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
const GROUPED_NUMERIC_RE = /^-?\d{1,3}(?:,\d{3})*(?:\.\d+)?$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const BASE64_RASTER_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i;
const BASE64_SVG_RE = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/i;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_LOGO_DATA_URL_LEN = 262_144;
const DEFAULT_BRAND_HEX = '#0D5C4B';
const DEMO_BANNER_TEXT = 'SAMPLE — DEMO DATA';

const FORMAT_CONTENT_TYPES = Object.freeze({
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
});

const BUCKET_META = Object.freeze({
  CRITICAL: Object.freeze({ symbol: '▲', tag: 'CRIT', label: 'Critical (<=3d)', cls: 'badge-critical', color: '#B42A24' }),
  URGENT: Object.freeze({ symbol: '◆', tag: 'URG', label: 'Urgent (4–7d)', cls: 'badge-warning', color: '#945000' }),
  SOON: Object.freeze({ symbol: '●', tag: 'SOON', label: 'Soon (8–14d)', cls: 'badge-soon', color: '#6B4D00' }),
  OPEN: Object.freeze({ symbol: '○', tag: 'OPEN', label: 'Open (>14d)', cls: 'badge-neutral', color: '#52626A' }),
  EXPIRED: Object.freeze({ symbol: '✕', tag: 'EXP', label: 'Expired', cls: 'badge-expired', color: '#6C787E' }),
});

const STATUS_META = Object.freeze({
  OPEN: Object.freeze({ symbol: '○', cls: 'badge-neutral' }),
  DISPUTED: Object.freeze({ symbol: '→', cls: 'badge-info' }),
  CREDITED: Object.freeze({ symbol: '✓', cls: 'badge-positive' }),
  REJECTED: Object.freeze({ symbol: '✕', cls: 'badge-critical' }),
  WAIVED: Object.freeze({ symbol: '⊘', cls: 'badge-expired' }),
  DRAFT: Object.freeze({ symbol: '○', cls: 'badge-neutral' }),
  SUBMITTED: Object.freeze({ symbol: '→', cls: 'badge-info' }),
  CLOSED: Object.freeze({ symbol: '✓', cls: 'badge-positive' }),
});

// ---------------------------------------------------------------------------
// Core Security, Formatting & Parsing Helpers
// ---------------------------------------------------------------------------

/**
 * Compute SHA-256 hex digest for UTF-8 text.
 * @param {string} input
 * @returns {string}
 */
function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input ?? ''), 'utf8').digest('hex');
}

/**
 * Safely parse JSON while stripping prototype-pollution keys.
 * @template T
 * @param {unknown} raw
 * @param {T} fallback
 * @returns {T}
 */
function safeParseJson(raw, fallback) {
  if (raw === null || raw === undefined) {
    return fallback;
  }
  if (typeof raw === 'object') {
    return /** @type {T} */ (raw);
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
    return parsed === null || parsed === undefined ? fallback : /** @type {T} */ (parsed);
  } catch {
    return fallback;
  }
}

/**
 * Convert an arbitrary numeric/cent input into a safe integer cent value.
 * Never performs floating-point dollar multiplication.
 * @param {unknown} raw
 * @returns {number}
 */
function toIntCents(raw) {
  if (typeof raw === 'bigint') {
    return Number(raw);
  }
  if (raw === null || raw === undefined || raw === '') {
    return 0;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return 0;
  }
  return Math.trunc(n);
}

/**
 * Format integer cents as plain decimal string (e.g. 123456 -> '1234.56', -500 -> '-5.00').
 * Pure BigInt integer arithmetic — zero float division.
 * @param {number | bigint | null | undefined} cents
 * @returns {string}
 */
function centsToPlainDecimal(cents) {
  let val = 0n;
  if (typeof cents === 'bigint') {
    val = cents;
  } else if (cents !== null && cents !== undefined && cents !== '') {
    const n = Number(cents);
    if (Number.isFinite(n)) {
      val = BigInt(Math.trunc(n));
    }
  }
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/**
 * Compute exact rounded basis-point ratio using BigInt arithmetic.
 * @param {number | bigint} numerator
 * @param {number | bigint} denominator
 * @returns {number | null}
 */
function computePctNumber(numerator, denominator) {
  const num = typeof numerator === 'bigint' ? numerator : BigInt(toIntCents(numerator));
  const den = typeof denominator === 'bigint' ? denominator : BigInt(toIntCents(denominator));
  if (den <= 0n) {
    return null;
  }
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const bps = (absNum * 10000n * 2n + den) / (2n * den);
  const whole = bps / 100n;
  const frac = (bps % 100n).toString().padStart(2, '0');
  return Number(`${neg ? '-' : ''}${whole}.${frac}`);
}

/**
 * Format integer-cent ratio as human-readable percentage string.
 * @param {number | bigint} numerator
 * @param {number | bigint} denominator
 * @returns {string}
 */
function formatPctRatio(numerator, denominator) {
  const pct = computePctNumber(numerator, denominator);
  if (pct === null) {
    return '—';
  }
  return `${pct.toFixed(2)}%`;
}

/**
 * Format integer cents into a localized display currency string using pure
 * integer arithmetic (never `cents / 100`).
 *
 * Examples:
 *   formatCents(123456, 'USD') -> '$1,234.56'
 *   formatCents(-500, 'USD')   -> '-$5.00'
 *   formatCents(2500, 'EUR')   -> '€25.00'
 *   formatCents(2500, 'GBP')   -> '£25.00'
 *   formatCents(2500, 'CAD')   -> 'CA$25.00'
 *
 * @param {number | bigint | null | undefined} cents
 * @param {string} [currency='USD']
 * @returns {string}
 */
export function formatCents(cents, currency = 'USD') {
  let val = 0n;
  if (typeof cents === 'bigint') {
    val = cents;
  } else if (cents !== null && cents !== undefined && cents !== '') {
    const n = Number(cents);
    if (Number.isFinite(n)) {
      val = BigInt(Math.trunc(n));
    }
  }

  const isNegative = val < 0n;
  const abs = isNegative ? -val : val;
  const whole = abs / 100n;
  const frac = abs % 100n;

  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fracStr = frac.toString().padStart(2, '0');

  const code = String(currency || 'USD').trim().toUpperCase() || 'USD';
  const prefix = Object.prototype.hasOwnProperty.call(CURRENCY_PREFIX_MAP, code)
    ? CURRENCY_PREFIX_MAP[code]
    : `${code} `;

  return `${isNegative ? '-' : ''}${prefix}${wholeStr}.${fracStr}`;
}

/**
 * Strictly escape text for safe HTML element and quoted-attribute insertion.
 * Escapes `&`, `<`, `>`, `"`, and `'`.
 *
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) {
    return '';
  }
  return String(str).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Escape text for safe single-line Markdown table cell output.
 * @param {unknown} value
 * @returns {string}
 */
function escapeMdCell(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value)
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .trim();
}

/**
 * Escape a single CSV cell per RFC-4180 with spreadsheet formula-injection
 * neutralization: any non-numeric string starting with `=`, `+`, `-`, `@`,
 * `\t`, or `\r` is prefixed with a single quote (`'`).
 *
 * @param {unknown} value
 * @param {{ numeric?: boolean }} [opts]
 * @returns {string}
 */
export function csvEscapeCell(value, opts = {}) {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'bigint') {
    return String(value);
  }

  let str;
  if (value instanceof Date) {
    str = Number.isNaN(value.getTime()) ? '' : value.toISOString();
  } else if (typeof value === 'object') {
    str = JSON.stringify(value);
  } else {
    str = String(value);
  }

  const isPlainNumeric = PLAIN_NUMERIC_RE.test(str);
  const isGroupedNumeric = opts.numeric === true && GROUPED_NUMERIC_RE.test(str);

  if (FORMULA_PREFIX_RE.test(str) && !isPlainNumeric && !isGroupedNumeric) {
    str = `'${str}`;
  }

  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

/**
 * Encode rows into RFC-4180 CSV with CRLF line endings.
 * @param {string[]} headers
 * @param {Array<Array<{ value: unknown, numeric?: boolean } | unknown>>} rows
 * @returns {string}
 */
function buildCsv(headers, rows) {
  const lines = [headers.map((h) => csvEscapeCell(h)).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => {
      if (cell && typeof cell === 'object' && !Array.isArray(cell) && !(cell instanceof Date) && Object.prototype.hasOwnProperty.call(cell, 'value')) {
        return csvEscapeCell(cell.value, { numeric: Boolean(cell.numeric) });
      }
      return csvEscapeCell(cell);
    }).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Normalize an export format token ('csv' | 'md' | 'html' | 'json').
 * @param {unknown} raw
 * @returns {'csv' | 'md' | 'html' | 'json'}
 */
function normalizeFormat(raw) {
  const fmt = String(raw || '').trim().toLowerCase();
  if (fmt === 'markdown') {
    return 'md';
  }
  if (!VALID_EXPORT_FORMATS.has(fmt)) {
    throw new AppError('VALIDATION_ERROR', 400, `Unsupported export format "${String(raw)}". Expected csv, md, html, or json.`);
  }
  return /** @type {'csv' | 'md' | 'html' | 'json'} */ (fmt);
}

/**
 * Sanitize a string for safe inclusion in a Content-Disposition filename.
 * @param {unknown} raw
 * @param {string} fallback
 * @returns {string}
 */
function sanitizeFilenameSegment(raw, fallback) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

/**
 * Build canonical ExportArtifact envelope with SHA-256 over final content bytes.
 * @param {string} content
 * @param {'csv' | 'md' | 'html' | 'json'} format
 * @param {string} filename
 * @returns {{ content: string, contentType: string, filename: string, sha256: string }}
 */
function makeArtifact(content, format, filename) {
  return {
    content,
    contentType: FORMAT_CONTENT_TYPES[format],
    filename,
    sha256: sha256Hex(content),
  };
}

// ---------------------------------------------------------------------------
// WCAG Contrast & White-Label Branding Sanitizers
// ---------------------------------------------------------------------------

/**
 * Convert an sRGB channel (0..255) to linearized relative luminance channel.
 * @param {number} channel
 * @returns {number}
 */
function srgbToLinear(channel) {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Compute WCAG 2.2 contrast ratio of a #RRGGBB hex color against #FFFFFF.
 * @param {string} hex
 * @returns {number}
 */
function contrastAgainstWhite(hex) {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  const lum = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
  return 1.05 / (lum + 0.05);
}

/**
 * Validate accent hex against #RRGGBB and >= 4.5:1 contrast on white.
 * Falls back to Maritime Cargo Green (#0D5C4B) when invalid or low contrast.
 * @param {unknown} raw
 * @returns {string}
 */
function sanitizeAccentHex(raw) {
  const hex = String(raw || '').trim();
  if (!HEX_COLOR_RE.test(hex)) {
    return DEFAULT_BRAND_HEX;
  }
  return contrastAgainstWhite(hex) >= 4.5 ? hex.toUpperCase() : DEFAULT_BRAND_HEX;
}

/**
 * Darken a validated #RRGGBB hex color slightly for hover/accent border depth.
 * @param {string} hex
 * @returns {string}
 */
function darkenHex(hex) {
  const r = Math.max(0, Math.round(Number.parseInt(hex.slice(1, 3), 16) * 0.78));
  const g = Math.max(0, Math.round(Number.parseInt(hex.slice(3, 5), 16) * 0.78));
  const b = Math.max(0, Math.round(Number.parseInt(hex.slice(5, 7), 16) * 0.78));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/**
 * Validate an inline data:image/*;base64,... logo URI. Strictly rejects external
 * URLs (http/https), scripts, event handlers, and oversized payloads.
 * @param {unknown} raw
 * @returns {string | null}
 */
function sanitizeLogoDataUrl(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LOGO_DATA_URL_LEN) {
    return null;
  }
  const rasterMatch = BASE64_RASTER_RE.exec(trimmed);
  if (rasterMatch) {
    return `data:image/${rasterMatch[1].toLowerCase()};base64,${rasterMatch[2]}`;
  }
  const svgMatch = BASE64_SVG_RE.exec(trimmed);
  if (svgMatch) {
    try {
      const decoded = Buffer.from(svgMatch[1], 'base64').toString('utf8');
      if (/<script|<foreignObject|<iframe|<embed|<object|\bon[a-z]+\s*=|javascript:|https?:\/\//i.test(decoded)) {
        return null;
      }
      if (!/<svg[\s>]/i.test(decoded)) {
        return null;
      }
      return `data:image/svg+xml;base64,${svgMatch[1]}`;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Resolve effective workspace branding honoring whiteLabelAllowed entitlement.
 * @param {Record<string, any>} workspace
 * @param {boolean} whiteLabelAllowed
 * @returns {{
 *   whiteLabelActive: boolean,
 *   companyName: string,
 *   logoDataUrl: string | null,
 *   accentHex: string,
 *   accentDarkHex: string,
 *   footerNote: string,
 *   hideFreightParity: boolean,
 * }}
 */
function resolveBranding(workspace, whiteLabelAllowed) {
  const defaultFooter = 'Prepared locally with FreightParity · Zero cloud uploads · Confidential Commercial Audit';
  if (!whiteLabelAllowed) {
    return {
      whiteLabelActive: false,
      companyName: 'FreightParity',
      logoDataUrl: null,
      accentHex: DEFAULT_BRAND_HEX,
      accentDarkHex: '#094538',
      footerNote: defaultFooter,
      hideFreightParity: false,
    };
  }

  const rawBranding = workspace?.branding ?? safeParseJson(workspace?.branding_json, {});
  const obj = rawBranding && typeof rawBranding === 'object' && !Array.isArray(rawBranding) ? rawBranding : {};
  const companyName = String(obj.companyName ?? obj.company_name ?? '').trim();
  const logoDataUrl = sanitizeLogoDataUrl(obj.logoDataUrl ?? obj.logo_data_url);
  const accentHex = sanitizeAccentHex(obj.accentHex ?? obj.accent_hex);
  const hideFreightParity = Boolean(obj.hideFreightParity ?? obj.hide_freight_parity);
  const customFooter = String(obj.footerNote ?? obj.footer_note ?? '').trim();

  const hasCustom = Boolean(companyName || logoDataUrl || customFooter || accentHex !== DEFAULT_BRAND_HEX || hideFreightParity);
  const resolvedName = companyName || (hideFreightParity ? String(workspace?.name || 'Freight Audit Report') : 'FreightParity');
  const resolvedFooter = customFooter
    || (hideFreightParity
      ? `Prepared locally for ${workspace?.name || resolvedName} · Confidential Commercial Audit`
      : defaultFooter);

  return {
    whiteLabelActive: hasCustom,
    companyName: resolvedName,
    logoDataUrl,
    accentHex,
    accentDarkHex: darkenHex(accentHex),
    footerNote: resolvedFooter,
    hideFreightParity,
  };
}

// ---------------------------------------------------------------------------
// Record Normalization (Accepts both camelCase DTOs & snake_case DB Rows)
// ---------------------------------------------------------------------------

/**
 * Normalize workspace record fields.
 * @param {Record<string, any> | null | undefined} ws
 */
function normalizeWorkspace(ws) {
  const src = ws && typeof ws === 'object' ? ws : {};
  const rawDemo = src.isDemo ?? src.is_demo ?? 0;
  return {
    id: String(src.id ?? ''),
    slug: String(src.slug ?? 'workspace'),
    name: String(src.name ?? 'FreightParity Workspace'),
    currency: String(src.currency ?? 'USD').trim().toUpperCase() || 'USD',
    isDemo: rawDemo === true || Number(rawDemo) === 1,
    defaultToleranceCents: toIntCents(src.defaultToleranceCents ?? src.default_tolerance_cents ?? 5),
    criticalWindowDays: toIntCents(src.criticalWindowDays ?? src.critical_window_days ?? 3),
    urgentWindowDays: toIntCents(src.urgentWindowDays ?? src.urgent_window_days ?? 7),
    soonWindowDays: toIntCents(src.soonWindowDays ?? src.soon_window_days ?? 14),
    monthlyFreightSpendCents: Math.max(0, toIntCents(src.monthlyFreightSpendCents ?? src.monthly_freight_spend_cents ?? 0)),
    benchmarkContingencyPct: Number.isFinite(Number(src.benchmarkContingencyPct ?? src.benchmark_contingency_pct))
      ? Number(src.benchmarkContingencyPct ?? src.benchmark_contingency_pct)
      : 40.0,
    branding: src.branding ?? safeParseJson(src.branding_json, {}),
    branding_json: src.branding_json ?? JSON.stringify(src.branding || {}),
  };
}

/**
 * Normalize vendor record fields.
 * @param {Record<string, any> | null | undefined} vendor
 */
function normalizeVendor(vendor) {
  if (!vendor || typeof vendor !== 'object') {
    return null;
  }
  return {
    id: String(vendor.id ?? ''),
    code: String(vendor.code ?? ''),
    name: String(vendor.name ?? vendor.code ?? 'Vendor'),
    vendorType: String(vendor.vendorType ?? vendor.vendor_type ?? '').trim().toLowerCase(),
    paymentTermsDays: toIntCents(vendor.paymentTermsDays ?? vendor.payment_terms_days ?? 30),
    disputeWindowDays: toIntCents(vendor.disputeWindowDays ?? vendor.dispute_window_days ?? 180),
    mbgWindowDays: toIntCents(vendor.mbgWindowDays ?? vendor.mbg_window_days ?? 15),
    damageWindowDays: toIntCents(vendor.damageWindowDays ?? vendor.damage_window_days ?? 60),
    prepayWindowDays: toIntCents(vendor.prepayWindowDays ?? vendor.prepay_window_days ?? 14),
    mbgWaived: Boolean(vendor.mbgWaived ?? (Number(vendor.mbg_waived) === 1)),
  };
}

/**
 * Summarize structured finding evidence into a concise single-line proof string.
 * @param {Record<string, any>} evidence
 * @param {Record<string, any>} finding
 * @returns {string}
 */
function summarizeEvidence(evidence, finding) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    return String(finding.title || '');
  }
  if (typeof evidence.summary === 'string' && evidence.summary.trim().length > 0) {
    return evidence.summary.trim();
  }
  if (typeof evidence.reason === 'string' && evidence.reason.trim().length > 0) {
    return evidence.reason.trim();
  }

  const parts = [];
  if (evidence.billedDims && evidence.skuDims) {
    parts.push(`Billed ${evidence.billedDims} vs SKU ${evidence.skuDims}`);
  }
  if (evidence.billedDimWeightLb !== undefined && evidence.expectedDimWeightLb !== undefined) {
    parts.push(`DIM ${evidence.billedDimWeightLb} lb vs ${evidence.expectedDimWeightLb} lb`);
  }
  if (evidence.dimDivisor !== undefined) {
    parts.push(`Divisor ${evidence.dimDivisor}`);
  }
  if (evidence.billedWeightLb !== undefined && evidence.signedWeightLb !== undefined) {
    parts.push(`Weight ${evidence.billedWeightLb} lb vs BOL ${evidence.signedWeightLb} lb`);
  }
  if (evidence.billedClass !== undefined && evidence.bolClass !== undefined) {
    parts.push(`Class ${evidence.billedClass} vs BOL ${evidence.bolClass}`);
  }
  if (evidence.densityPcf !== undefined) {
    parts.push(`Density ${evidence.densityPcf} PCF`);
  }
  if (evidence.addressType) {
    parts.push(`Addr ${evidence.addressType}`);
  }
  if (evidence.duplicateOfInvoice || evidence.originalInvoiceNumber) {
    parts.push(`Dup of ${evidence.duplicateOfInvoice || evidence.originalInvoiceNumber}`);
  }
  if (evidence.wmsStatus) {
    parts.push(`WMS ${evidence.wmsStatus}`);
  }
  if (evidence.billedQty !== undefined && evidence.snapshotQty !== undefined) {
    parts.push(`Qty ${evidence.billedQty} vs snapshot ${evidence.snapshotQty}`);
  }
  if (evidence.promisedDeliveryDate && evidence.actualDeliveryDate) {
    parts.push(`Promised ${evidence.promisedDeliveryDate}, delivered ${evidence.actualDeliveryDate}`);
  }
  if (parts.length > 0) {
    return parts.join('; ');
  }

  // Generic fallback over concise scalar fields
  const scalarPairs = [];
  for (const [k, v] of Object.entries(evidence)) {
    if (v === null || v === undefined || v === '' || typeof v === 'object') {
      continue;
    }
    if (scalarPairs.length >= 4) {
      break;
    }
    scalarPairs.push(`${k}: ${String(v)}`);
  }
  return scalarPairs.length > 0 ? scalarPairs.join('; ') : String(finding.title || '');
}

/**
 * Normalize a finding DTO or DB row into a consistent camelCase shape.
 * @param {Record<string, any>} row
 * @param {Map<string, any>} [vendorsById]
 * @returns {Record<string, any>}
 */
function normalizeFinding(row, vendorsById) {
  const src = row && typeof row === 'object' ? row : {};
  const evidence = src.evidence && typeof src.evidence === 'object'
    ? src.evidence
    : safeParseJson(src.evidence_json, {});
  const ruleCode = String(src.ruleCode ?? src.rule_code ?? 'UNKNOWN').trim().toUpperCase();
  const ruleMeta = RULE_MAP[ruleCode];
  const vendorId = String(src.vendorId ?? src.vendor_id ?? '');
  const vendorFromMap = vendorsById && vendorId ? vendorsById.get(vendorId) : null;

  const expectedCents = toIntCents(src.expectedCents ?? src.expected_cents ?? 0);
  const billedCents = toIntCents(src.billedCents ?? src.billed_cents ?? 0);
  const varianceCents = src.varianceCents !== undefined || src.variance_cents !== undefined
    ? toIntCents(src.varianceCents ?? src.variance_cents)
    : billedCents - expectedCents;
  const creditedCents = toIntCents(src.creditedCents ?? src.credited_cents ?? 0);
  const daysRemaining = toIntCents(src.daysRemaining ?? src.days_remaining ?? 0);

  const invoiceNumber = String(
    src.invoiceNumber
    ?? src.invoice_number
    ?? evidence?.invoiceNumber
    ?? evidence?.invoice_number
    ?? src.invoiceId
    ?? src.invoice_id
    ?? '—',
  );
  const lineNumberRaw = src.lineNumber ?? src.line_number ?? evidence?.lineNumber ?? evidence?.line_number ?? null;
  const lineNumber = lineNumberRaw !== null && lineNumberRaw !== undefined && lineNumberRaw !== ''
    ? toIntCents(lineNumberRaw)
    : null;

  const normalized = {
    id: String(src.id ?? ''),
    vendorId,
    vendorCode: String(src.vendorCode ?? src.vendor_code ?? vendorFromMap?.code ?? ''),
    vendorName: String(src.vendorName ?? src.vendor_name ?? vendorFromMap?.name ?? vendorId ?? '—'),
    vendorType: String(src.vendorType ?? src.vendor_type ?? vendorFromMap?.vendorType ?? ''),
    invoiceId: String(src.invoiceId ?? src.invoice_id ?? ''),
    invoiceNumber,
    invoiceLineId: src.invoiceLineId ?? src.invoice_line_id ?? null,
    lineNumber,
    ruleCode,
    ruleModule: toIntCents(src.ruleModule ?? src.rule_module ?? ruleMeta?.ruleModule ?? 0),
    ruleTitle: ruleMeta?.shortLabel || ruleMeta?.title || ruleCode,
    severity: String(src.severity ?? ruleMeta?.defaultSeverity ?? 'MEDIUM').toUpperCase(),
    title: String(src.title ?? ruleMeta?.title ?? ruleCode),
    referenceId: String(src.referenceId ?? src.reference_id ?? evidence?.referenceId ?? evidence?.trackingOrPro ?? evidence?.bolNumber ?? evidence?.orderId ?? '—'),
    sku: String(src.sku ?? evidence?.sku ?? ''),
    chargeCode: String(src.chargeCode ?? src.charge_code ?? ''),
    expectedCents,
    billedCents,
    varianceCents,
    creditedCents,
    pricingMethod: String(src.pricingMethod ?? src.pricing_method ?? 'exact'),
    invoiceDate: String(src.invoiceDate ?? src.invoice_date ?? ''),
    claimDeadlineDate: String(src.claimDeadlineDate ?? src.claim_deadline_date ?? ''),
    daysRemaining,
    windowBucket: String(src.windowBucket ?? src.window_bucket ?? 'OPEN').toUpperCase(),
    status: String(src.status ?? 'OPEN').toUpperCase(),
    disputeRef: String(src.disputeRef ?? src.dispute_ref ?? ''),
    notes: String(src.notes ?? ''),
    evidence,
  };
  normalized.evidenceSummary = summarizeEvidence(evidence, normalized);
  return normalized;
}

/**
 * Unwrap a DisputePacketDetailDto whether flat (`{ ...packet, findings }`) or
 * wrapped (`{ packet: { ... }, findings, vendor? }`).
 * @param {Record<string, any>} packetDetail
 * @param {Record<string, any> | null | undefined} explicitVendor
 */
function normalizePacketDetail(packetDetail, explicitVendor) {
  const root = packetDetail && typeof packetDetail === 'object' ? packetDetail : {};
  const pkt = root.packet && typeof root.packet === 'object' ? root.packet : root;
  const rawFindings = Array.isArray(root.findings)
    ? root.findings
    : (Array.isArray(pkt.findings) ? pkt.findings : []);

  const rawVendor = explicitVendor ?? root.vendor ?? pkt.vendor ?? null;
  const vendor = normalizeVendor(rawVendor);
  const vendorMap = vendor && vendor.id ? new Map([[vendor.id, vendor]]) : new Map();

  const findings = rawFindings
    .filter((f) => {
      const code = String(f?.ruleCode ?? f?.rule_code ?? '').toUpperCase();
      return code !== 'WIN-ALERT' && code !== 'REC-TRACK';
    })
    .map((f) => normalizeFinding(f, vendorMap));

  const summedClaimedCents = findings.reduce((acc, f) => acc + f.varianceCents, 0);
  const summedCreditedCents = findings.reduce((acc, f) => acc + f.creditedCents, 0);

  const packet = {
    id: String(pkt.id ?? ''),
    packetNumber: String(pkt.packetNumber ?? pkt.packet_number ?? 'PKT-DRAFT'),
    title: String(pkt.title ?? 'Freight Audit Credit-Memo Dispute Packet'),
    groupBy: ['invoice', 'rule', 'vendor'].includes(String(pkt.groupBy ?? pkt.group_by))
      ? String(pkt.groupBy ?? pkt.group_by)
      : 'rule',
    findingsCount: findings.length > 0
      ? findings.length
      : toIntCents(pkt.findingsCount ?? pkt.findings_count ?? 0),
    totalClaimedCents: pkt.totalClaimedCents !== undefined || pkt.total_claimed_cents !== undefined
      ? toIntCents(pkt.totalClaimedCents ?? pkt.total_claimed_cents)
      : summedClaimedCents,
    totalCreditedCents: pkt.totalCreditedCents !== undefined || pkt.total_credited_cents !== undefined
      ? toIntCents(pkt.totalCreditedCents ?? pkt.total_credited_cents)
      : summedCreditedCents,
    snapshotSha256: String(pkt.snapshotSha256 ?? pkt.snapshot_sha256 ?? sha256Hex(JSON.stringify(findings.map((f) => f.id).sort()))),
    status: String(pkt.status ?? 'DRAFT').toUpperCase(),
    carrierTicketRef: String(pkt.carrierTicketRef ?? pkt.carrier_ticket_ref ?? ''),
    submittedAt: String(pkt.submittedAt ?? pkt.submitted_at ?? ''),
    notes: String(pkt.notes ?? ''),
    createdAt: String(pkt.createdAt ?? pkt.created_at ?? nowIso()),
    updatedAt: String(pkt.updatedAt ?? pkt.updated_at ?? nowIso()),
  };

  // Resolve earliest deadline and distinct invoice numbers
  const deadlines = findings
    .map((f) => f.claimDeadlineDate)
    .filter((d) => ISO_DATE_RE.test(d))
    .sort();
  const earliestDeadline = deadlines.length > 0 ? deadlines[0] : '';

  const invoiceNumbers = Array.from(new Set(
    findings
      .map((f) => f.invoiceNumber)
      .filter((inv) => inv && inv !== '—'),
  )).sort();

  const resolvedVendor = vendor || (findings.length > 0 ? {
    id: findings[0].vendorId,
    code: findings[0].vendorCode,
    name: findings[0].vendorName !== '—' ? findings[0].vendorName : 'Carrier / 3PL Vendor',
    vendorType: findings[0].vendorType,
    paymentTermsDays: 30,
    disputeWindowDays: 180,
    mbgWindowDays: 15,
    damageWindowDays: 60,
    prepayWindowDays: 14,
    mbgWaived: false,
  } : null);

  return {
    packet,
    findings,
    vendor: resolvedVendor,
    earliestDeadline,
    invoiceNumbers,
    summedClaimedCents,
    summedCreditedCents,
  };
}

// ---------------------------------------------------------------------------
// Rollup & Grouping Helpers
// ---------------------------------------------------------------------------

/**
 * Aggregate findings by rule code sorted descending by variance cents.
 * @param {Array<Record<string, any>>} findings
 */
function summarizeByRule(findings) {
  /** @type {Map<string, Record<string, any>>} */
  const map = new Map();
  for (const f of findings) {
    const code = f.ruleCode;
    let entry = map.get(code);
    if (!entry) {
      const meta = RULE_MAP[code];
      entry = {
        ruleCode: code,
        ruleModule: meta?.ruleModule ?? f.ruleModule ?? 0,
        title: meta?.shortLabel || meta?.title || f.title || code,
        count: 0,
        varianceCents: 0,
        creditedCents: 0,
        openCount: 0,
        criticalCount: 0,
      };
      map.set(code, entry);
    }
    entry.count += 1;
    entry.varianceCents += f.varianceCents;
    entry.creditedCents += f.creditedCents;
    if (f.status === 'OPEN') {
      entry.openCount += 1;
      if (f.windowBucket === 'CRITICAL') {
        entry.criticalCount += 1;
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.varianceCents - a.varianceCents || a.ruleCode.localeCompare(b.ruleCode));
}

/**
 * Aggregate findings by claim-window urgency bucket in canonical display order.
 * @param {Array<Record<string, any>>} findings
 */
function summarizeByWindowBucket(findings) {
  /** @type {Map<string, { bucket: string, count: number, varianceCents: number }>} */
  const map = new Map(WINDOW_BUCKET_ORDER.map((b) => [b, { bucket: b, count: 0, varianceCents: 0 }]));
  for (const f of findings) {
    const bucket = map.has(f.windowBucket) ? f.windowBucket : 'OPEN';
    const entry = map.get(bucket);
    entry.count += 1;
    entry.varianceCents += f.varianceCents;
  }
  return WINDOW_BUCKET_ORDER.map((b) => map.get(b));
}

/**
 * Group packet findings by invoice, rule, or vendor.
 * @param {Array<Record<string, any>>} findings
 * @param {'invoice' | 'rule' | 'vendor'} groupBy
 */
function groupFindings(findings, groupBy) {
  /** @type {Map<string, { key: string, label: string, count: number, totalVarianceCents: number, findings: Array<Record<string, any>> }>} */
  const groups = new Map();
  for (const f of findings) {
    let key;
    let label;
    if (groupBy === 'invoice') {
      key = f.invoiceNumber || 'UNKNOWN';
      label = `Invoice ${key}`;
    } else if (groupBy === 'vendor') {
      key = f.vendorCode || f.vendorName || 'VENDOR';
      label = f.vendorName && f.vendorName !== '—' ? f.vendorName : key;
    } else {
      key = f.ruleCode;
      label = `${f.ruleCode} — ${f.ruleTitle}`;
    }
    let grp = groups.get(key);
    if (!grp) {
      grp = { key, label, count: 0, totalVarianceCents: 0, findings: [] };
      groups.set(key, grp);
    }
    grp.count += 1;
    grp.totalVarianceCents += f.varianceCents;
    grp.findings.push(f);
  }
  return Array.from(groups.values()).sort((a, b) => b.totalVarianceCents - a.totalVarianceCents || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------
// Email Draft Generator (ARCHITECTURE.md §7.5)
// ---------------------------------------------------------------------------

/**
 * Generate a professional, firm, evidence-cited carrier/3PL credit-memo claim
 * email draft referencing packet number, SHA-256 digest, invoice #s, line
 * references, and earliest contractual claim deadline.
 *
 * @param {Record<string, any>} packetDetail
 * @param {Record<string, any> | null} vendor
 * @param {Record<string, any>} workspace
 * @param {{ whiteLabelAllowed?: boolean }} [opts]
 * @returns {{ subject: string, body: string }}
 */
export function generateEmailDraft(packetDetail, vendor, workspace, opts = {}) {
  const ws = normalizeWorkspace(workspace);
  const branding = resolveBranding(ws, Boolean(opts?.whiteLabelAllowed));
  const ctx = normalizePacketDetail(packetDetail, vendor);
  const { packet, findings, earliestDeadline, invoiceNumbers } = ctx;
  const vendorName = ctx.vendor?.name || 'Billing & Disputes';
  const vendorCode = ctx.vendor?.code ? ` (${ctx.vendor.code})` : '';
  const totalFormatted = formatCents(packet.totalClaimedCents, ws.currency);
  const invoiceSummary = invoiceNumbers.length > 0 ? invoiceNumbers.join(', ') : 'See itemized schedule';
  const shortInvoiceSubject = invoiceNumbers.length > 2
    ? `${invoiceNumbers.slice(0, 2).join(', ')} +${invoiceNumbers.length - 2} more`
    : invoiceSummary;

  const subjectParts = [];
  if (ws.isDemo) {
    subjectParts.push(`[${DEMO_BANNER_TEXT}]`);
  }
  subjectParts.push(`Credit Memo Request — Packet ${packet.packetNumber}`);
  subjectParts.push(vendorName);
  subjectParts.push(totalFormatted);
  if (earliestDeadline) {
    subjectParts.push(`Deadline ${earliestDeadline}`);
  } else if (shortInvoiceSubject) {
    subjectParts.push(`Inv ${shortInvoiceSubject}`);
  }
  const subject = subjectParts.join(' | ');

  const criticalCount = findings.filter((f) => f.windowBucket === 'CRITICAL').length;
  const urgentCount = findings.filter((f) => f.windowBucket === 'URGENT').length;
  const expiredCount = findings.filter((f) => f.windowBucket === 'EXPIRED').length;
  const senderName = branding.whiteLabelActive ? branding.companyName : ws.name;

  /** @type {string[]} */
  const lines = [];
  if (ws.isDemo) {
    lines.push('================================================================');
    lines.push(`${DEMO_BANNER_TEXT} — SYNTHETIC AUDIT PACKET`);
    lines.push('DO NOT SEND TO ANY CARRIER OR 3PL VENDOR.');
    lines.push('================================================================');
    lines.push('');
  }

  lines.push(`Dear ${vendorName}${vendorCode} Billing & Disputes Team,`);
  lines.push('');
  lines.push(
    `We are submitting formal dispute packet ${packet.packetNumber} requesting credit memo(s) totaling ${totalFormatted} `
    + `across ${packet.findingsCount} audited billing ${packet.findingsCount === 1 ? 'discrepancy' : 'discrepancies'} `
    + `identified against our contracted rate cards, SKU master, verified address book, WMS records, and/or signed BOLs.`,
  );
  lines.push('');
  lines.push('CLAIM SUMMARY');
  lines.push(`  Packet Number:        ${packet.packetNumber}`);
  lines.push(`  Total Credit Claimed: ${totalFormatted}`);
  lines.push(`  Invoices Covered:     ${invoiceSummary}`);
  lines.push(`  Line Items Cited:     ${packet.findingsCount}`);
  lines.push(`  Snapshot SHA-256:     ${packet.snapshotSha256}`);
  if (earliestDeadline) {
    const urgencyTags = [];
    if (criticalCount > 0) {
      urgencyTags.push(`${criticalCount} CRITICAL <=3d`);
    }
    if (urgentCount > 0) {
      urgencyTags.push(`${urgentCount} URGENT 4-7d`);
    }
    if (expiredCount > 0) {
      urgencyTags.push(`${expiredCount} past standard window`);
    }
    lines.push(`  Earliest Deadline:    ${earliestDeadline}${urgencyTags.length > 0 ? ` (${urgencyTags.join(', ')})` : ''}`);
  }
  if (packet.carrierTicketRef) {
    lines.push(`  Carrier Ticket Ref:   ${packet.carrierTicketRef}`);
  }
  lines.push('');
  lines.push('ITEMIZED LINE REFERENCES & SUPPORTING EVIDENCE');
  if (findings.length === 0) {
    lines.push('  (No itemized discrepancy lines attached to this draft packet.)');
  } else {
    findings.forEach((f, idx) => {
      const seq = String(idx + 1).padStart(2, '0');
      const lineRef = f.lineNumber !== null ? `Line #${f.lineNumber}` : 'Line N/A';
      const skuBit = f.sku ? ` | SKU ${f.sku}` : '';
      const chargeBit = f.chargeCode ? ` | Code ${f.chargeCode}` : '';
      const dlBit = f.claimDeadlineDate ? ` | Deadline ${f.claimDeadlineDate} (${f.windowBucket})` : '';
      lines.push(
        `  ${seq}. [${f.ruleCode}] Inv ${f.invoiceNumber} (${lineRef}) | Ref: ${f.referenceId}${skuBit}${chargeBit}`,
      );
      lines.push(
        `      Billed ${formatCents(f.billedCents, ws.currency)} vs. Expected ${formatCents(f.expectedCents, ws.currency)} `
        + `= Claim ${formatCents(f.varianceCents, ws.currency)}${dlBit}`,
      );
      if (f.evidenceSummary) {
        lines.push(`      Evidence: ${f.evidenceSummary}`);
      }
      if (f.notes) {
        lines.push(`      Note: ${f.notes}`);
      }
    });
  }

  lines.push('');
  lines.push('REQUESTED ACTION');
  lines.push(
    `1. Confirm receipt of packet ${packet.packetNumber} and provide a claim/ticket reference number.`,
  );
  lines.push(
    `2. Issue credit memo(s) totaling ${totalFormatted} referencing each invoice and line item above, `
    + `or provide line-level contractual justification with source tariff documentation for any contested line.`,
  );
  lines.push(
    earliestDeadline
      ? `3. Please respond within 10 business days and prior to the earliest claim deadline of ${earliestDeadline}.`
      : '3. Please respond within 10 business days with credit memo confirmation and expected posting date.',
  );
  lines.push('');
  lines.push(
    'Supporting CSV line schedule and frozen print-ready dispute packet are attached. '
    + `The SHA-256 digest above cryptographically identifies the canonical finding snapshot for audit integrity. `
    + 'All rights and contractual remedies remain reserved pending resolution.',
  );
  lines.push('');
  lines.push('Regards,');
  lines.push(senderName);
  if (ws.name && senderName !== ws.name) {
    lines.push(`Client Ledger: ${ws.name}`);
  }
  lines.push(`Packet Reference: ${packet.packetNumber} (Generated ${todayUtc()})`);

  return {
    subject,
    body: lines.join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Offline HTML/CSS Visual Components (Zero SVG Charts / Zero External URLs)
// ---------------------------------------------------------------------------

/**
 * Determine semantic CSS color & print-safe pattern class for a rule code.
 * Matches DESIGN_SYSTEM.md §6.2 colorblind-safe pattern matrix.
 * @param {string} ruleCode
 * @param {string} brandHex
 */
function ruleVisualStyle(ruleCode, brandHex) {
  const code = String(ruleCode || '').toUpperCase();
  if (code.startsWith('LTL-')) {
    return { color: '#285E7A', fillClass: 'meter-fill-ltl', fillStyle: '', label: 'LTL' };
  }
  if (code.startsWith('3PL-')) {
    return { color: '#9A5B0A', fillClass: 'meter-fill-3pl', fillStyle: '', label: '3PL' };
  }
  if (code.startsWith('ACC-')) {
    return { color: '#B42A24', fillClass: 'meter-fill-acc', fillStyle: '', label: 'ACC' };
  }
  if (code.startsWith('DUP-')) {
    return { color: '#1D2B30', fillClass: 'meter-fill-dup', fillStyle: '', label: 'DUP' };
  }
  return { color: brandHex, fillClass: 'meter-fill-par', fillStyle: `background:${escapeHtml(brandHex)};`, label: 'PAR' };
}

/**
 * Clamp a bar percentage width cleanly between 0 and 100 using exact integer ratios.
 * @param {number | bigint} value
 * @param {number | bigint} maxVal
 * @returns {number}
 */
function computeBarWidthPct(value, maxVal) {
  const valNum = typeof value === 'bigint' ? value : BigInt(Math.max(0, toIntCents(value)));
  const maxNum = typeof maxVal === 'bigint' ? maxVal : BigInt(Math.max(1, toIntCents(maxVal)));
  if (valNum <= 0n || maxNum <= 0n) {
    return 0;
  }
  const pct = computePctNumber(valNum, maxNum);
  if (pct === null || pct <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(2, Number(pct.toFixed(1))));
}

/**
 * Render inline CSS FreightParity monogram mark (or white-label logo).
 * Zero SVG elements and zero external URLs.
 * @param {ReturnType<typeof resolveBranding>} branding
 * @returns {string}
 */
function renderBrandHeaderHtml(branding) {
  if (branding.logoDataUrl) {
    return `<div class="brand-lockup">`
      + `<img class="brand-logo" src="${escapeHtml(branding.logoDataUrl)}" alt="${escapeHtml(branding.companyName)} logo">`
      + `<span class="brand-title">${escapeHtml(branding.companyName)}</span>`
      + `</div>`;
  }
  if (branding.whiteLabelActive && branding.hideFreightParity) {
    const monogram = escapeHtml((branding.companyName || 'FA').slice(0, 2).toUpperCase());
    return `<div class="brand-lockup">`
      + `<span class="brand-mark" aria-hidden="true" style="background:${escapeHtml(branding.accentHex)}">${monogram}</span>`
      + `<span class="brand-title">${escapeHtml(branding.companyName)}</span>`
      + `</div>`;
  }
  return `<div class="brand-lockup">`
    + `<span class="brand-mark" aria-hidden="true" style="background:${escapeHtml(branding.accentHex)}">FP</span>`
    + `<span class="brand-wordmark">`
    + (branding.whiteLabelActive && branding.companyName !== 'FreightParity'
      ? `<strong>${escapeHtml(branding.companyName)}</strong>`
      : `<strong>Freight</strong><span class="brand-accent">Parity</span>`)
    + `</span>`
    + `</div>`;
}

/**
 * Render a responsive, print-safe HTML/CSS horizontal bar meter table of variance by rule.
 * @param {Array<Record<string, any>>} byRule
 * @param {string} currency
 * @param {string} brandHex
 * @param {string} chartId
 * @returns {string}
 */
function renderRuleBarChartHtml(byRule, currency, brandHex, chartId) {
  const rows = Array.isArray(byRule) ? byRule.slice(0, 14) : [];
  if (rows.length === 0) {
    return `<figure class="chart-figure print-card" id="${escapeHtml(chartId)}">`
      + `<figcaption class="chart-title">Variance by Audit Rule</figcaption>`
      + `<p class="muted" style="margin:6px 0 0">No variances recorded in this scope.</p>`
      + `</figure>`;
  }

  const maxVar = Math.max(1, ...rows.map((r) => Math.max(0, toIntCents(r.varianceCents))));
  const totalVar = rows.reduce((acc, r) => acc + toIntCents(r.varianceCents), 0);

  const bodyRows = rows.map((r) => {
    const varCents = Math.max(0, toIntCents(r.varianceCents));
    const widthPct = computeBarWidthPct(varCents, maxVar);
    const sharePct = formatPctRatio(varCents, totalVar);
    const style = ruleVisualStyle(r.ruleCode, brandHex);
    return `<tr>`
      + `<td style="white-space:nowrap"><span class="rule-chip">${escapeHtml(r.ruleCode)}</span></td>`
      + `<td>${escapeHtml(r.title)}</td>`
      + `<td class="meter-cell"><div class="bar-track" role="progressbar" aria-label="${escapeHtml(r.ruleCode)} share" aria-valuenow="${widthPct}" aria-valuemin="0" aria-valuemax="100">`
      + `<div class="bar-fill ${style.fillClass}" style="width:${widthPct}%;${style.fillStyle}"></div></div></td>`
      + `<td class="num">${r.count}</td>`
      + `<td class="num"><strong>${escapeHtml(formatCents(varCents, currency))}</strong></td>`
      + `<td class="num muted">${escapeHtml(sharePct)}</td>`
      + `</tr>`;
  }).join('');

  return `<figure class="chart-figure print-card" id="${escapeHtml(chartId)}">`
    + `<figcaption class="chart-header">`
    + `<span class="chart-title">Variance by Audit Rule Module</span>`
    + `<span class="chart-sub mono">Total: ${escapeHtml(formatCents(totalVar, currency))}</span>`
    + `</figcaption>`
    + `<div class="table-wrap"><table class="ledger ledger-compact meter-table">`
    + `<thead><tr><th>Rule</th><th>Category</th><th>Relative Magnitude</th><th class="num">Count</th><th class="num">Variance</th><th class="num">Share</th></tr></thead>`
    + `<tbody>${bodyRows}</tbody>`
    + `</table></div>`
    + `<div class="chart-legend">`
    + `<span class="legend-item"><i class="swatch" style="background:${escapeHtml(brandHex)}"></i>Parcel (PAR-*)</span>`
    + `<span class="legend-item"><i class="swatch swatch-hatch-ltl"></i>LTL (LTL-*)</span>`
    + `<span class="legend-item"><i class="swatch swatch-stripe-3pl"></i>3PL (3PL-*)</span>`
    + `<span class="legend-item"><i class="swatch swatch-cross-acc"></i>Accessorial (ACC-*)</span>`
    + `<span class="legend-item"><i class="swatch" style="background:#1D2B30"></i>Duplicate (DUP-*)</span>`
    + `</div>`
    + `</figure>`;
}

/**
 * Render a responsive, print-safe HTML/CSS horizontal bar meter table of Claim-Window Cliffs.
 * @param {Array<{ bucket: string, count: number, varianceCents: number }>} buckets
 * @param {string} currency
 * @param {string} chartId
 * @returns {string}
 */
function renderWindowBucketChartHtml(buckets, currency, chartId) {
  const rows = Array.isArray(buckets) ? buckets : [];
  const maxVar = Math.max(1, ...rows.map((b) => Math.max(0, toIntCents(b.varianceCents))));
  const totalVar = rows.reduce((acc, b) => acc + toIntCents(b.varianceCents), 0);

  const bodyRows = rows.map((b) => {
    const meta = BUCKET_META[b.bucket] || BUCKET_META.OPEN;
    const varCents = Math.max(0, toIntCents(b.varianceCents));
    const widthPct = computeBarWidthPct(varCents, maxVar);
    return `<tr>`
      + `<td style="white-space:nowrap"><span class="badge ${meta.cls}">${escapeHtml(`${meta.symbol} ${meta.tag}`)}</span></td>`
      + `<td>${escapeHtml(meta.label)}</td>`
      + `<td class="meter-cell"><div class="bar-track" role="progressbar" aria-label="${escapeHtml(meta.label)}" aria-valuenow="${widthPct}" aria-valuemin="0" aria-valuemax="100">`
      + `<div class="bar-fill" style="width:${widthPct}%;background:${escapeHtml(meta.color)};"></div></div></td>`
      + `<td class="num">${b.count}</td>`
      + `<td class="num"><strong>${escapeHtml(formatCents(varCents, currency))}</strong></td>`
      + `<td class="num muted">${escapeHtml(formatPctRatio(varCents, totalVar))}</td>`
      + `</tr>`;
  }).join('');

  return `<figure class="chart-figure print-card" id="${escapeHtml(chartId)}">`
    + `<figcaption class="chart-header">`
    + `<span class="chart-title">Claim-Window Cliff Horizon (WIN-ALERT Metadata)</span>`
    + `<span class="chart-sub mono">Total: ${escapeHtml(formatCents(totalVar, currency))}</span>`
    + `</figcaption>`
    + `<div class="table-wrap"><table class="ledger ledger-compact meter-table">`
    + `<thead><tr><th>Bucket</th><th>Window</th><th>Exposure Meter</th><th class="num">Findings</th><th class="num">Variance</th><th class="num">Share</th></tr></thead>`
    + `<tbody>${bodyRows}</tbody>`
    + `</table></div>`
    + `</figure>`;
}

/**
 * Render a responsive, print-safe HTML/CSS horizontal bar meter table comparing
 * recovery pipeline buckets against annualized flat-fee subscription cost.
 * @param {Record<string, any>} roi
 * @param {string} currency
 * @param {string} chartId
 * @returns {string}
 */
function renderRoiChartHtml(roi, currency, chartId) {
  const subCents = Math.max(0, toIntCents(roi.subscriptionAnnualizedCents));
  const series = [
    { label: 'Identified Variance', cents: Math.max(0, toIntCents(roi.totalIdentifiedCents)), color: '#B42A24', symbol: '▲' },
    { label: 'Open Recoverable', cents: Math.max(0, toIntCents(roi.openCents)), color: '#9A5B0A', symbol: '●' },
    { label: 'Disputed Pipeline', cents: Math.max(0, toIntCents(roi.disputedCents)), color: '#7A4F2B', symbol: '→' },
    { label: 'Credited Cash', cents: Math.max(0, toIntCents(roi.creditedCents)), color: '#166E4D', symbol: '✓' },
    { label: 'Contingency Benchmark*', cents: Math.max(0, toIntCents(roi.contingencyFeeOnIdentifiedCents)), color: '#52626A', symbol: '◆' },
    { label: 'Flat-Fee Subscription/yr*', cents: subCents, color: '#0D5C4B', symbol: '■' },
  ];
  const maxVal = Math.max(1, ...series.map((s) => s.cents));
  const baseTotal = Math.max(1, toIntCents(roi.totalIdentifiedCents));

  const bodyRows = series.map((s) => {
    const widthPct = computeBarWidthPct(s.cents, maxVal);
    return `<tr>`
      + `<td><span class="mono" aria-hidden="true">${escapeHtml(s.symbol)}</span> ${escapeHtml(s.label)}</td>`
      + `<td class="meter-cell"><div class="bar-track" role="progressbar" aria-label="${escapeHtml(s.label)}" aria-valuenow="${widthPct}" aria-valuemin="0" aria-valuemax="100">`
      + `<div class="bar-fill" style="width:${widthPct}%;background:${escapeHtml(s.color)};"></div></div></td>`
      + `<td class="num"><strong>${escapeHtml(formatCents(s.cents, currency))}</strong></td>`
      + `<td class="num muted">${toIntCents(roi.totalIdentifiedCents) > 0 ? escapeHtml(formatPctRatio(s.cents, baseTotal)) : '—'}</td>`
      + `</tr>`;
  }).join('');

  return `<figure class="chart-figure print-card" id="${escapeHtml(chartId)}">`
    + `<figcaption class="chart-header">`
    + `<span class="chart-title">Recovery Pipeline vs. Flat-Fee Benchmark [Estimate]</span>`
    + `<span class="chart-sub mono">Annualized flat fee*: ${escapeHtml(formatCents(subCents, currency))}</span>`
    + `</figcaption>`
    + `<div class="table-wrap"><table class="ledger ledger-compact meter-table">`
    + `<thead><tr><th>Stage / Benchmark</th><th>Comparison Meter</th><th class="num">Amount</th><th class="num">vs. Identified</th></tr></thead>`
    + `<tbody>${bodyRows}</tbody>`
    + `</table></div>`
    + `<p class="chart-footnote">*Contingency benchmark (${escapeHtml(roi.benchmarkContingencyPct)}%) and flat-fee subscription comparison are [Estimate] figures (incumbent contingency range 35%–50%).</p>`
    + `</figure>`;
}

// ---------------------------------------------------------------------------
// Shared HTML Document Shell & Ledger CSS (DESIGN_SYSTEM.md)
// ---------------------------------------------------------------------------

/**
 * Wrap report body HTML inside a complete, standalone offline print-to-PDF HTML5 document.
 * Guarantees zero external http:// or https:// references and WCAG 2.2 AA contrast.
 *
 * @param {{
 *   title: string,
 *   workspace: ReturnType<typeof normalizeWorkspace>,
 *   branding: ReturnType<typeof resolveBranding>,
 *   bodyHtml: string,
 *   stampText: string,
 * }} opts
 * @returns {string}
 */
function wrapStandaloneHtml({ title, workspace, branding, bodyHtml, stampText }) {
  const demoBanner = workspace.isDemo
    ? `<div class="demo-banner" role="note">`
      + `<strong>◆ ${DEMO_BANNER_TEXT}</strong> — Synthetic 3PL, LTL &amp; Parcel invoice audit output. `
      + `Do not submit to carriers or mix with real client records.`
      + `</div>`
    : '';
  const disclaimerBanner = `<div class="disclaimer-box" role="note">`
    + `<strong>Disclaimer:</strong> ${escapeHtml(DISCLAIMERS.automatedEstimate)} ${escapeHtml(DISCLAIMERS.asIsNoSla)}`
    + `</div>`;

  const css = `
:root {
  color-scheme: light;
  --bg-canvas: #F6F7F5;
  --bg-surface: #FFFFFF;
  --bg-subtle: #EDF0ED;
  --bg-thead: #EEF1EE;
  --bg-row-critical: #FDF2F1;
  --text-primary: #0F171A;
  --text-secondary: #2E3A40;
  --text-muted: #4B585F;
  --text-thead: #47545B;
  --brand-solid: ${branding.accentHex};
  --brand-dark: ${branding.accentDarkHex};
  --brand-soft: #E4F2EE;
  --border-default: #D3DAD6;
  --border-subtle: #E2E7E4;
  --border-strong: #6B7A80;
  --positive-bg: #E3F3EC;
  --positive-text: #0F593E;
  --positive-border: #7BB79F;
  --warning-bg: #FDF1DC;
  --warning-text: #7C4300;
  --warning-border: #D5A35A;
  --soon-bg: #F8F2D6;
  --soon-text: #6B4D00;
  --soon-border: #C8B25D;
  --critical-bg: #FBE7E6;
  --critical-text: #961C18;
  --critical-border: #D7817D;
  --info-bg: #E4EEF3;
  --info-text: #1F4B63;
  --info-border: #82ADC2;
  --neutral-bg: #EBEEF0;
  --neutral-text: #37444B;
  --neutral-border: #9AA6AC;
  --demo-bg: #FBF4DC;
  --demo-text: #5E4200;
  --demo-border: #C9A63B;
  --font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --font-mono: ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, "Courier New", monospace;
}
[data-theme="dark"] {
  color-scheme: dark;
  --bg-canvas: #0B1012;
  --bg-surface: #131B1E;
  --bg-subtle: #1A2428;
  --bg-thead: #182226;
  --bg-row-critical: #2B1514;
  --text-primary: #F0F4F3;
  --text-secondary: #C6D2D6;
  --text-muted: #92A3A9;
  --text-thead: #99AAB0;
  --border-default: #273439;
  --border-subtle: #1E292D;
  --border-strong: #62747B;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg-canvas); color: var(--text-primary); font-family: var(--font-sans); font-size: 13.5px; line-height: 1.48; }
.page-shell { max-width: 1040px; margin: 0 auto; padding: 24px 20px 36px; }
.demo-banner { background: var(--demo-bg); color: var(--demo-text); border: 1.5px solid var(--demo-border); border-radius: 6px; padding: 10px 14px; margin-bottom: 12px; font-size: 12.5px; letter-spacing: 0.01em; }
.disclaimer-box { background: var(--bg-subtle); color: var(--text-secondary); border: 1px solid var(--border-strong); border-left: 4px solid var(--brand-solid); border-radius: 6px; padding: 9px 13px; margin-bottom: 16px; font-size: 11.5px; line-height: 1.45; }
.brand-mark { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 6px; color: #FFFFFF; font-family: var(--font-mono); font-size: 12px; font-weight: 700; letter-spacing: -0.02em; }
.meter-table td.meter-cell { width: 34%; min-width: 140px; vertical-align: middle; }
.bar-track { width: 100%; height: 12px; background: var(--bg-subtle); border: 1px solid var(--border-default); border-radius: 9999px; overflow: hidden; }
.bar-fill { height: 100%; border-radius: 9999px; background: var(--brand-solid); }
.meter-fill-par { background: var(--brand-solid); }
.meter-fill-ltl { background: repeating-linear-gradient(45deg, #285E7A, #285E7A 4px, #52849C 4px, #52849C 7px); }
.meter-fill-3pl { background: repeating-linear-gradient(0deg, #9A5B0A, #9A5B0A 3px, #C48A3B 3px, #C48A3B 5px); }
.meter-fill-acc { background: #B42A24; background-image: linear-gradient(45deg, rgba(255,255,255,.3) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,.3) 25%, transparent 25%); background-size: 6px 6px; }
.meter-fill-dup { background: #1D2B30; }
.doc-header { background: var(--bg-surface); border: 1px solid var(--border-default); border-top: 4px solid var(--brand-solid); border-radius: 8px; padding: 18px 22px; margin-bottom: 16px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 16px; }
.brand-lockup { display: inline-flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.brand-logo { max-height: 36px; max-width: 160px; object-fit: contain; display: block; }
.brand-wordmark, .brand-title { font-size: 18px; letter-spacing: -0.02em; color: var(--text-primary); }
.brand-accent { color: var(--brand-solid); font-weight: 600; }
.doc-title { margin: 4px 0 4px; font-size: 22px; line-height: 1.2; letter-spacing: -0.02em; color: var(--text-primary); }
.doc-subtitle { margin: 0; font-size: 12.5px; color: var(--text-muted); }
.doc-meta-box { text-align: right; font-size: 12px; color: var(--text-secondary); min-width: 240px; }
.doc-meta-row { margin: 2px 0; }
.hash-box { margin-top: 6px; padding: 4px 8px; background: var(--bg-subtle); border: 1px solid var(--border-default); border-radius: 4px; font-family: var(--font-mono); font-size: 11px; word-break: break-all; text-align: left; color: var(--text-primary); }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 16px; }
.kpi-card { background: var(--bg-surface); border: 1px solid var(--border-default); border-radius: 8px; padding: 12px 14px; }
.kpi-card.kpi-accent { border-left: 4px solid var(--brand-solid); }
.kpi-card.kpi-critical { border-left: 4px solid #A8201A; }
.kpi-card.kpi-positive { border-left: 4px solid #0F593E; }
.kpi-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); margin-bottom: 4px; }
.kpi-value { font-family: var(--font-mono); font-variant-numeric: tabular-nums lining-nums; font-size: 21px; font-weight: 700; color: var(--text-primary); line-height: 1.15; }
.kpi-note { font-size: 11.5px; color: var(--text-muted); margin-top: 4px; }
.section-card, .chart-figure { background: var(--bg-surface); border: 1px solid var(--border-default); border-radius: 8px; padding: 16px 18px; margin: 0 0 16px; }
.section-title, .chart-title { margin: 0 0 10px; font-size: 14.5px; font-weight: 700; color: var(--text-primary); letter-spacing: -0.01em; }
.chart-header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
.chart-header .chart-title { margin: 0; }
.chart-sub { font-size: 12px; color: var(--text-muted); }
.chart-legend { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; font-size: 11.5px; color: var(--text-secondary); }
.legend-item { display: inline-flex; align-items: center; gap: 5px; }
.swatch { display: inline-block; width: 12px; height: 10px; border-radius: 2px; border: 1px solid rgba(15,23,26,0.2); }
.swatch-hatch-ltl { background: repeating-linear-gradient(45deg, #285E7A, #285E7A 3px, #52849C 3px, #52849C 5px); }
.swatch-stripe-3pl { background: repeating-linear-gradient(0deg, #9A5B0A, #9A5B0A 2px, #C48A3B 2px, #C48A3B 4px); }
.swatch-cross-acc { background: #B42A24; background-image: linear-gradient(45deg, rgba(255,255,255,.3) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,.3) 25%, transparent 25%); background-size: 6px 6px; }
.chart-footnote { font-size: 11px; color: var(--text-muted); margin: 8px 0 0; }
.sr-data-table { margin-top: 10px; font-size: 12px; color: var(--text-secondary); }
.sr-data-table summary { cursor: pointer; font-weight: 600; color: var(--brand-solid); }
.table-wrap { overflow-x: auto; border: 1px solid var(--border-default); border-radius: 6px; }
table.ledger { width: 100%; border-collapse: collapse; font-size: 12.5px; background: var(--bg-surface); }
table.ledger-compact { font-size: 11.5px; }
table.ledger thead { display: table-header-group; }
table.ledger th { background: var(--bg-thead); color: var(--text-thead); border-bottom: 1.5px solid var(--border-strong); padding: 7px 9px; text-align: left; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; white-space: nowrap; }
table.ledger td { border-bottom: 1px solid var(--border-subtle); padding: 7px 9px; vertical-align: top; color: var(--text-primary); }
table.ledger tr.row-critical td { background: var(--bg-row-critical); }
table.ledger tr.row-total td { border-top: 1.5px solid var(--border-strong); background: var(--bg-subtle); font-weight: 700; }
.num, th.num, td.num { font-family: var(--font-mono); font-variant-numeric: tabular-nums lining-nums; text-align: right; white-space: nowrap; }
.mono, .code-id { font-family: var(--font-mono); font-variant-numeric: tabular-nums lining-nums; }
.rule-chip { display: inline-block; background: #1D2B30; color: #E7EFEC; font-family: var(--font-mono); font-size: 10.5px; font-weight: 600; padding: 2px 6px; border-radius: 3px; letter-spacing: 0.03em; white-space: nowrap; }
.badge { display: inline-block; padding: 2px 7px; border-radius: 9999px; font-family: var(--font-mono); font-size: 10.5px; font-weight: 700; border: 1px solid transparent; white-space: nowrap; }
.badge-critical { background: var(--critical-bg); color: var(--critical-text); border-color: var(--critical-border); }
.badge-warning { background: var(--warning-bg); color: var(--warning-text); border-color: var(--warning-border); }
.badge-soon { background: var(--soon-bg); color: var(--soon-text); border-color: var(--soon-border); }
.badge-positive { background: var(--positive-bg); color: var(--positive-text); border-color: var(--positive-border); }
.badge-info { background: var(--info-bg); color: var(--info-text); border-color: var(--info-border); }
.badge-neutral { background: var(--neutral-bg); color: var(--neutral-text); border-color: var(--neutral-border); }
.badge-expired { background: var(--bg-subtle); color: var(--text-muted); border-color: var(--border-strong); text-decoration: line-through; }
.group-banner { background: var(--bg-subtle); border-left: 3px solid var(--brand-solid); padding: 7px 12px; margin: 14px 0 6px; display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 12.5px; border-radius: 3px; }
.email-draft { background: var(--bg-subtle); border: 1px solid var(--border-strong); border-radius: 6px; padding: 14px 16px; }
.email-subject { font-weight: 700; padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px solid var(--border-default); color: var(--text-primary); }
.email-body { margin: 0; font-family: var(--font-mono); font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; color: var(--text-primary); }
.methodology-note { font-size: 11.5px; color: var(--text-muted); margin: 12px 0 0; }
.packet-audit-stamp { margin-top: 18px; padding-top: 10px; border-top: 1.5px solid var(--border-strong); font-family: var(--font-mono); font-size: 10.5px; color: var(--text-secondary); display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
.evidence-sub { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
.muted { color: var(--text-muted); }
.strike { text-decoration: line-through; color: var(--text-muted); }

@media print {
  @page {
    size: letter portrait;
    margin: 0.5in 0.45in 0.6in 0.45in;
    @bottom-left {
      content: "Prepared locally · Confidential Commercial Audit";
      font: 8pt ui-sans-serif, system-ui, sans-serif;
      color: #4B585F;
    }
    @bottom-right {
      content: "Page " counter(page) " of " counter(pages);
      font: 8pt ui-monospace, Consolas, monospace;
      color: #4B585F;
    }
  }
  @page wide {
    size: letter landscape;
    margin: 0.4in;
  }
  :root, [data-theme="dark"], [data-theme="light"] {
    --bg-canvas: #FFFFFF !important;
    --bg-surface: #FFFFFF !important;
    --bg-subtle: #F2F4F3 !important;
    --bg-thead: #E9ECEA !important;
    --text-primary: #000000 !important;
    --text-secondary: #1F292E !important;
    --text-muted: #3F4B51 !important;
    --border-default: #9AA6AC !important;
    --border-strong: #1F292E !important;
  }
  html, body {
    background: #FFFFFF !important;
    color: #000000 !important;
    font-size: 9pt !important;
    line-height: 1.35 !important;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page-shell { max-width: none !important; margin: 0 !important; padding: 0 !important; }
  .print-card, .kpi-grid, .chart-figure, .email-draft, .packet-audit-stamp, tr { break-inside: avoid; page-break-inside: avoid; }
  .print-annex-wide { page: wide; break-before: page; page-break-before: always; }
  .section-card, .chart-figure, .doc-header, .kpi-card { box-shadow: none !important; }
  .table-wrap { overflow: visible !important; border-color: #6B7A80 !important; }
  table.ledger { font-size: 8pt !important; }
  table.ledger th { background: #E9ECEA !important; color: #000000 !important; border-top: 1pt solid #000000; border-bottom: 1pt solid #000000; padding: 4pt 5pt; }
  table.ledger td { border-bottom: 0.5pt solid #B8C1C5; padding: 3.5pt 5pt; }
  .rule-chip { background: #FFFFFF !important; color: #000000 !important; border: 0.75pt solid #000000 !important; }
  .sr-data-table { display: none !important; }
  /* Keep disclosure banners and bar meters visible in print */
  .demo-banner { display: block !important; background: #FBF4DC !important; color: #5E4200 !important; border: 1.25pt solid #C9A63B !important; }
  .disclaimer-box { display: block !important; background: #F2F4F3 !important; color: #1F292E !important; border: 0.75pt solid #6B7A80 !important; border-left: 3pt solid #0D5C4B !important; }
  .bar-track, .bar-fill, .brand-mark { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
`;

  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(title)}</title>
<style>${css}</style>
</head>
<body>
<main class="page-shell">
${demoBanner}
${disclaimerBanner}
${bodyHtml}
<footer class="packet-audit-stamp">
  <span>${escapeHtml(branding.footerNote)}</span>
  <span>${escapeHtml(stampText)}</span>
</footer>
</main>
</body>
</html>
`;
}

/**
 * Render a claim-window cliff badge with non-color geometric symbol (SC 1.4.1).
 * @param {string} bucket
 * @param {number} daysRemaining
 */
function renderCliffBadge(bucket, daysRemaining) {
  const meta = BUCKET_META[bucket] || BUCKET_META.OPEN;
  const text = bucket === 'EXPIRED'
    ? `${meta.symbol} EXPIRED`
    : `${meta.symbol} ${daysRemaining}d · ${meta.tag}`;
  return `<span class="badge ${meta.cls}">${escapeHtml(text)}</span>`;
}

/**
 * Render a disposition/packet status badge with non-color geometric symbol (SC 1.4.1).
 * @param {string} status
 */
function renderStatusBadge(status) {
  const meta = STATUS_META[status] || STATUS_META.OPEN;
  return `<span class="badge ${meta.cls}">${escapeHtml(`${meta.symbol} ${status}`)}</span>`;
}

// ---------------------------------------------------------------------------
// Dispute Packet Exporter (ARCHITECTURE.md §7.5)
// ---------------------------------------------------------------------------

/**
 * Export a frozen dispute packet in CSV, Markdown, standalone offline HTML
 * (print-to-PDF ready with inline SVG chart & email draft), or JSON.
 *
 * @param {Record<string, any>} packetDetail
 * @param {Record<string, any>} workspace
 * @param {'csv' | 'md' | 'html' | 'json'} format
 * @param {{ whiteLabelAllowed?: boolean }} [opts]
 * @returns {{ content: string, contentType: string, filename: string, sha256: string }}
 */
export function exportDisputePacket(packetDetail, workspace, format, opts = {}) {
  const fmt = normalizeFormat(format);
  const ws = normalizeWorkspace(workspace);
  const whiteLabelAllowed = Boolean(opts?.whiteLabelAllowed);
  const branding = resolveBranding(ws, whiteLabelAllowed);
  const ctx = normalizePacketDetail(packetDetail, null);
  const { packet, findings, vendor, earliestDeadline, invoiceNumbers } = ctx;
  const byRule = summarizeByRule(findings);
  const grouped = groupFindings(findings, packet.groupBy);
  const emailDraft = generateEmailDraft(packetDetail, vendor, ws, { whiteLabelAllowed });
  const exportedAt = nowIso();
  const baseName = `${sanitizeFilenameSegment(ws.slug, 'workspace')}-${sanitizeFilenameSegment(packet.packetNumber, 'packet')}`;
  const dataClass = ws.isDemo ? DEMO_BANNER_TEXT : 'PRODUCTION';

  if (fmt === 'csv') {
    const headers = [
      'packet_number',
      'packet_status',
      'snapshot_sha256',
      'vendor_code',
      'vendor_name',
      'invoice_number',
      'line_number',
      'invoice_date',
      'rule_code',
      'rule_module',
      'severity',
      'reference_id',
      'sku',
      'charge_code',
      'title',
      'expected_amount',
      'billed_amount',
      'variance_amount',
      'credited_amount',
      'expected_cents',
      'billed_cents',
      'variance_cents',
      'credited_cents',
      'currency',
      'pricing_method',
      'claim_deadline_date',
      'days_remaining',
      'window_bucket',
      'status',
      'dispute_ref',
      'notes',
      'evidence_summary',
      'data_classification',
      'disclaimer',
    ];

    const rows = findings.map((f) => [
      packet.packetNumber,
      packet.status,
      packet.snapshotSha256,
      f.vendorCode || vendor?.code || '',
      f.vendorName !== '—' ? f.vendorName : (vendor?.name || ''),
      f.invoiceNumber,
      { value: f.lineNumber === null ? '' : f.lineNumber, numeric: true },
      f.invoiceDate,
      f.ruleCode,
      { value: f.ruleModule, numeric: true },
      f.severity,
      f.referenceId,
      f.sku,
      f.chargeCode,
      f.title,
      { value: centsToPlainDecimal(f.expectedCents), numeric: true },
      { value: centsToPlainDecimal(f.billedCents), numeric: true },
      { value: centsToPlainDecimal(f.varianceCents), numeric: true },
      { value: centsToPlainDecimal(f.creditedCents), numeric: true },
      { value: f.expectedCents, numeric: true },
      { value: f.billedCents, numeric: true },
      { value: f.varianceCents, numeric: true },
      { value: f.creditedCents, numeric: true },
      ws.currency,
      f.pricingMethod,
      f.claimDeadlineDate,
      { value: f.daysRemaining, numeric: true },
      f.windowBucket,
      f.status,
      f.disputeRef,
      f.notes,
      f.evidenceSummary,
      dataClass,
      EXPORT_DISCLAIMER_TEXT,
    ]);

    if (rows.length === 0) {
      rows.push([
        packet.packetNumber, packet.status, packet.snapshotSha256,
        vendor?.code || '', vendor?.name || '', '', '', '', '', '', '', '', '', '',
        'No findings in packet', '0.00', '0.00', '0.00', '0.00', 0, 0, 0, 0,
        ws.currency, '', '', '', '', '', '', '', '', dataClass, EXPORT_DISCLAIMER_TEXT,
      ]);
    }

    return makeArtifact(buildCsv(headers, rows), 'csv', `${baseName}.csv`);
  }

  if (fmt === 'json') {
    const payload = {
      schemaVersion: '1.0',
      exportedAt,
      isDemo: ws.isDemo,
      demoNotice: ws.isDemo ? `${DEMO_BANNER_TEXT} — Synthetic demo data; do not submit to carriers.` : null,
      disclaimers: {
        automatedEstimate: DISCLAIMERS.automatedEstimate,
        asIsNoSla: DISCLAIMERS.asIsNoSla,
      },
      branding: {
        whiteLabel: branding.whiteLabelActive,
        companyName: branding.companyName,
        accentHex: branding.accentHex,
        footerNote: branding.footerNote,
        hideFreightParity: branding.hideFreightParity,
      },
      workspace: {
        id: ws.id,
        slug: ws.slug,
        name: ws.name,
        currency: ws.currency,
        isDemo: ws.isDemo,
        defaultToleranceCents: ws.defaultToleranceCents,
      },
      packet,
      vendor,
      earliestClaimDeadlineDate: earliestDeadline || null,
      invoiceNumbers,
      summaryByRule: byRule,
      groupedFindings: grouped.map((g) => ({
        key: g.key,
        label: g.label,
        count: g.count,
        totalVarianceCents: g.totalVarianceCents,
        findingIds: g.findings.map((f) => f.id),
      })),
      findings,
      emailDraft,
      methodology: `All variances computed deterministically offline using integer-cent arithmetic against imported rate cards, SKU master, address book, WMS records, and signed BOLs. Tolerance: ${formatCents(ws.defaultToleranceCents, ws.currency)}.`,
    };
    return makeArtifact(`${JSON.stringify(payload, null, 2)}\n`, 'json', `${baseName}.json`);
  }

  if (fmt === 'md') {
    const lines = [];
    if (ws.isDemo) {
      lines.push(`> **${DEMO_BANNER_TEXT}** — Synthetic 3PL, LTL & Parcel invoice audit packet. Do NOT submit to carriers or mix with client records.`);
      lines.push('');
    }
    lines.push(`> **Disclaimer:** ${EXPORT_DISCLAIMER_TEXT}`);
    lines.push('');
    lines.push(`# ${branding.companyName} — Credit-Memo Dispute Packet ${packet.packetNumber}`);
    lines.push('');
    lines.push(`**${packet.title}**`);
    lines.push('');
    lines.push('| Field | Value |');
    lines.push('| :--- | :--- |');
    lines.push(`| Packet Number | \`${escapeMdCell(packet.packetNumber)}\` |`);
    lines.push(`| Status | ${escapeMdCell(packet.status)} |`);
    lines.push(`| Workspace | ${escapeMdCell(ws.name)} (${escapeMdCell(ws.currency)}) |`);
    lines.push(`| Vendor | ${escapeMdCell(vendor?.name || 'Multiple / All')} ${vendor?.code ? `(\`${escapeMdCell(vendor.code)}\`)` : ''} |`);
    lines.push(`| Findings Count | ${packet.findingsCount} |`);
    lines.push(`| Total Claimed | ${formatCents(packet.totalClaimedCents, ws.currency)} |`);
    lines.push(`| Total Credited | ${formatCents(packet.totalCreditedCents, ws.currency)} |`);
    lines.push(`| Earliest Claim Deadline | ${escapeMdCell(earliestDeadline || '—')} |`);
    lines.push(`| Grouped By | \`${escapeMdCell(packet.groupBy)}\` |`);
    lines.push(`| Invoices Covered | ${escapeMdCell(invoiceNumbers.join(', ') || '—')} |`);
    lines.push(`| Snapshot SHA-256 | \`${escapeMdCell(packet.snapshotSha256)}\` |`);
    if (packet.carrierTicketRef) {
      lines.push(`| Carrier Ticket Ref | \`${escapeMdCell(packet.carrierTicketRef)}\` |`);
    }
    lines.push(`| Exported At (UTC) | \`${exportedAt}\` |`);
    lines.push('');

    lines.push('## Variance by Audit Rule');
    lines.push('');
    lines.push('| Rule | Category | Findings | Variance |');
    lines.push('| :--- | :--- | ---: | ---: |');
    if (byRule.length === 0) {
      lines.push('| — | No findings | 0 | $0.00 |');
    } else {
      for (const r of byRule) {
        lines.push(`| \`${escapeMdCell(r.ruleCode)}\` | ${escapeMdCell(r.title)} | ${r.count} | ${formatCents(r.varianceCents, ws.currency)} |`);
      }
    }
    lines.push('');

    lines.push(`## Itemized Dispute Schedule (Grouped by ${packet.groupBy})`);
    lines.push('');
    for (const grp of grouped) {
      lines.push(`### ${escapeMdCell(grp.label)} — ${grp.count} line(s) · ${formatCents(grp.totalVarianceCents, ws.currency)}`);
      lines.push('');
      lines.push('| Inv # | Rule | Ref / PRO / BOL | Expected | Billed | Variance | Deadline | Status | Evidence |');
      lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- | :--- |');
      for (const f of grp.findings) {
        const lineTag = f.lineNumber !== null ? ` #${f.lineNumber}` : '';
        lines.push(
          `| ${escapeMdCell(f.invoiceNumber + lineTag)} `
          + `| \`${escapeMdCell(f.ruleCode)}\` `
          + `| \`${escapeMdCell(f.referenceId)}\` `
          + `| ${formatCents(f.expectedCents, ws.currency)} `
          + `| ${formatCents(f.billedCents, ws.currency)} `
          + `| ${formatCents(f.varianceCents, ws.currency)} `
          + `| ${escapeMdCell(f.claimDeadlineDate || '—')} (${f.windowBucket}) `
          + `| ${escapeMdCell(f.status)} `
          + `| ${escapeMdCell(f.evidenceSummary)} |`,
        );
      }
      lines.push('');
    }

    lines.push('## Ready-to-Send Email / Credit-Memo Claim Draft');
    lines.push('');
    lines.push(`**Subject:** ${emailDraft.subject}`);
    lines.push('');
    lines.push('```text');
    lines.push(emailDraft.body);
    lines.push('```');
    lines.push('');
    lines.push(`---`);
    lines.push(`*Methodology: Deterministic offline integer-cent audit vs. imported rate cards, SKU master, address book, WMS orders, storage snapshots, and signed BOLs. Tolerance: ${formatCents(ws.defaultToleranceCents, ws.currency)}.*`);
    lines.push('');
    lines.push(`*${branding.footerNote}*`);

    return makeArtifact(`${lines.join('\n')}\n`, 'md', `${baseName}.md`);
  }

  // Standalone offline HTML print-to-PDF packet
  const headerHtml = `<header class="doc-header print-card">`
    + `<div>`
    + renderBrandHeaderHtml(branding)
    + `<h1 class="doc-title">Credit-Memo Dispute Packet</h1>`
    + `<p class="doc-subtitle">${escapeHtml(packet.title)} · ${escapeHtml(ws.name)}${vendor ? ` · ${escapeHtml(vendor.name)}` : ''}</p>`
    + `</div>`
    + `<div class="doc-meta-box">`
    + `<div class="doc-meta-row"><strong>Packet #:</strong> <span class="mono">${escapeHtml(packet.packetNumber)}</span></div>`
    + `<div class="doc-meta-row"><strong>Status:</strong> ${renderStatusBadge(packet.status)}</div>`
    + `<div class="doc-meta-row"><strong>Generated:</strong> <span class="mono">${escapeHtml(exportedAt.slice(0, 19).replace('T', ' '))} UTC</span></div>`
    + `<div class="doc-meta-row"><strong>Invoices:</strong> <span class="mono">${escapeHtml(invoiceNumbers.join(', ') || '—')}</span></div>`
    + (packet.carrierTicketRef ? `<div class="doc-meta-row"><strong>Ticket Ref:</strong> <span class="mono">${escapeHtml(packet.carrierTicketRef)}</span></div>` : '')
    + `<div class="hash-box" title="Frozen canonical findings SHA-256">SHA-256: ${escapeHtml(packet.snapshotSha256)}</div>`
    + `</div>`
    + `</header>`;

  const hasCritical = findings.some((f) => f.windowBucket === 'CRITICAL');
  const kpiHtml = `<section class="kpi-grid print-card" aria-label="Dispute packet summary">`
    + `<div class="kpi-card kpi-accent"><div class="kpi-label">Total Claimed</div><div class="kpi-value">${escapeHtml(formatCents(packet.totalClaimedCents, ws.currency))}</div><div class="kpi-note">${escapeHtml(ws.currency)} integer-cent total</div></div>`
    + `<div class="kpi-card"><div class="kpi-label">Discrepancy Lines</div><div class="kpi-value">${packet.findingsCount}</div><div class="kpi-note">Grouped by ${escapeHtml(packet.groupBy)}</div></div>`
    + `<div class="kpi-card${hasCritical ? ' kpi-critical' : ''}"><div class="kpi-label">Earliest Deadline</div><div class="kpi-value" style="font-size:18px">${escapeHtml(earliestDeadline || '—')}</div><div class="kpi-note">${hasCritical ? '▲ Contains <=3d critical claims' : 'Contractual claim cliff'}</div></div>`
    + `<div class="kpi-card kpi-positive"><div class="kpi-label">Credited To Date</div><div class="kpi-value">${escapeHtml(formatCents(packet.totalCreditedCents, ws.currency))}</div><div class="kpi-note">Recovery posted</div></div>`
    + `</section>`;

  const ruleChartHtml = renderRuleBarChartHtml(byRule, ws.currency, branding.accentHex, 'pkt-rule-chart');

  const scheduleGroupsHtml = grouped.length === 0
    ? `<p class="muted">No itemized discrepancy lines attached to this dispute packet.</p>`
    : grouped.map((grp) => {
      const rowsHtml = grp.findings.map((f) => {
        const lineTag = f.lineNumber !== null ? ` · Line #${f.lineNumber}` : '';
        const isCrit = f.windowBucket === 'CRITICAL' && f.status === 'OPEN';
        const isExp = f.windowBucket === 'EXPIRED' && f.status === 'OPEN';
        const metaParts = [];
        if (f.sku) {
          metaParts.push(`SKU ${f.sku}`);
        }
        if (f.chargeCode) {
          metaParts.push(f.chargeCode);
        }
        if (f.pricingMethod && f.pricingMethod !== 'exact') {
          metaParts.push(`method: ${f.pricingMethod}`);
        }
        return `<tr class="${isCrit ? 'row-critical' : ''}">`
          + `<td><div class="mono">${escapeHtml(f.invoiceNumber)}</div><div class="evidence-sub mono">${escapeHtml(f.invoiceDate || '—')}${escapeHtml(lineTag)}</div></td>`
          + `<td><span class="rule-chip">${escapeHtml(f.ruleCode)}</span><div class="evidence-sub">${escapeHtml(f.title)}</div></td>`
          + `<td><div class="mono">${escapeHtml(f.referenceId)}</div>${metaParts.length > 0 ? `<div class="evidence-sub mono">${escapeHtml(metaParts.join(' · '))}</div>` : ''}</td>`
          + `<td>${escapeHtml(f.evidenceSummary)}${f.notes ? `<div class="evidence-sub"><strong>Note:</strong> ${escapeHtml(f.notes)}</div>` : ''}</td>`
          + `<td class="num">${escapeHtml(formatCents(f.expectedCents, ws.currency))}</td>`
          + `<td class="num">${escapeHtml(formatCents(f.billedCents, ws.currency))}</td>`
          + `<td class="num${isExp ? ' strike' : ''}"><strong>${escapeHtml(formatCents(f.varianceCents, ws.currency))}</strong></td>`
          + `<td>${renderCliffBadge(f.windowBucket, f.daysRemaining)}<div class="evidence-sub mono">${escapeHtml(f.claimDeadlineDate || '—')}</div></td>`
          + `<td>${renderStatusBadge(f.status)}</td>`
          + `</tr>`;
      }).join('');

      return `<div class="group-banner">`
        + `<span>${escapeHtml(grp.label)}</span>`
        + `<span class="mono">${grp.count} line${grp.count === 1 ? '' : 's'} · ${escapeHtml(formatCents(grp.totalVarianceCents, ws.currency))}</span>`
        + `</div>`
        + `<div class="table-wrap">`
        + `<table class="ledger">`
        + `<thead><tr>`
        + `<th>Invoice / Line</th><th>Rule</th><th>Ref / PRO / BOL</th><th>Evidence Summary</th>`
        + `<th class="num">Expected</th><th class="num">Billed</th><th class="num">Variance</th>`
        + `<th>Claim Cliff</th><th>Status</th>`
        + `</tr></thead>`
        + `<tbody>${rowsHtml}`
        + `<tr class="row-total"><td colspan="6">Group Subtotal (${escapeHtml(grp.key)})</td><td class="num">${escapeHtml(formatCents(grp.totalVarianceCents, ws.currency))}</td><td colspan="2"></td></tr>`
        + `</tbody></table></div>`;
    }).join('');

  const emailHtml = `<section class="section-card print-card">`
    + `<h2 class="section-title">Ready-to-Send Carrier / 3PL Credit-Memo Email Draft</h2>`
    + `<div class="email-draft">`
    + `<div class="email-subject">Subject: ${escapeHtml(emailDraft.subject)}</div>`
    + `<pre class="email-body">${escapeHtml(emailDraft.body)}</pre>`
    + `</div>`
    + `</section>`;

  const methodologyHtml = `<p class="methodology-note">`
    + `Methodology: All variances computed deterministically offline using integer-cent arithmetic against user-imported contracted rate cards, `
    + `SKU box-master, verified address book, WMS logs, storage snapshots, and signed BOLs. Rounded audit tolerance: `
    + `<span class="mono">${escapeHtml(formatCents(ws.defaultToleranceCents, ws.currency))}</span>. `
    + `Claim-window alerts (WIN-ALERT) enrich findings with deadline metadata and never insert duplicate dollar rows.`
    + `</p>`;

  const bodyHtml = headerHtml
    + kpiHtml
    + ruleChartHtml
    + emailHtml
    + `<section class="section-card print-annex-wide">`
    + `<h2 class="section-title">Itemized Dispute Schedule (${packet.findingsCount} Line${packet.findingsCount === 1 ? '' : 's'})</h2>`
    + scheduleGroupsHtml
    + methodologyHtml
    + `</section>`;

  const titlePrefix = ws.isDemo ? `[${DEMO_BANNER_TEXT}] ` : '';
  const html = wrapStandaloneHtml({
    title: `${titlePrefix}Dispute Packet ${packet.packetNumber} — ${branding.companyName}`,
    workspace: ws,
    branding,
    bodyHtml,
    stampText: `Packet ${packet.packetNumber} · SHA-256 ${packet.snapshotSha256.slice(0, 16)}...`,
  });

  return makeArtifact(html, 'html', `${baseName}.html`);
}

// ---------------------------------------------------------------------------
// Workspace Report Exporter (ARCHITECTURE.md §7.5)
// ---------------------------------------------------------------------------

/**
 * Determine active subscription monthly cost (cents) for ROI comparison using
 * parameterized read-only lookup of owner entitlements & active licenses.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} ownerUserId
 * @param {number | undefined} overrideCents
 * @returns {{ subscriptionMonthlyCents: number, tierId: string, tierLabel: string, isDefaultBenchmark: boolean }}
 */
function resolveSubscriptionCostCents(db, ownerUserId, overrideCents) {
  if (overrideCents !== undefined && Number.isFinite(Number(overrideCents)) && Number(overrideCents) >= 0) {
    return {
      subscriptionMonthlyCents: Math.trunc(Number(overrideCents)),
      tierId: 'custom',
      tierLabel: 'Configured Plan',
      isDefaultBenchmark: false,
    };
  }

  let bestTier = PRICING_TIERS.free_preview;
  try {
    const entRow = rowToObj(db.prepare(
      'SELECT tier_id, status FROM entitlements WHERE user_id = ? LIMIT 1',
    ).get(ownerUserId));
    if (entRow && entRow.status === 'active' && PRICING_TIERS[entRow.tier_id]) {
      bestTier = PRICING_TIERS[entRow.tier_id];
    }

    const now = nowIso();
    const licRows = rowsToArr(db.prepare(
      'SELECT tier_id FROM licenses WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)',
    ).all(ownerUserId, now));
    for (const lic of licRows) {
      const def = PRICING_TIERS[lic.tier_id];
      if (def && def.rank > bestTier.rank) {
        bestTier = def;
      }
    }
  } catch {
    // Graceful fallback if optional tables are absent in minimal test fixtures.
  }

  if (bestTier.monthlyCents > 0) {
    return {
      subscriptionMonthlyCents: bestTier.monthlyCents,
      tierId: bestTier.tierId,
      tierLabel: bestTier.label,
      isDefaultBenchmark: false,
    };
  }
  return {
    subscriptionMonthlyCents: PRICING_TIERS.starter.monthlyCents,
    tierId: PRICING_TIERS.starter.tierId,
    tierLabel: `${PRICING_TIERS.starter.label} benchmark`,
    isDefaultBenchmark: true,
  };
}

/**
 * Validate optional ISO date query parameter (`YYYY-MM-DD`).
 * @param {unknown} raw
 * @param {string} label
 * @returns {string | null}
 */
function validateOptionalDate(raw, label) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return null;
  }
  const value = String(raw).trim();
  if (!ISO_DATE_RE.test(value)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid ${label} date "${value}". Expected YYYY-MM-DD.`);
  }
  return value;
}

/**
 * Export a workspace report (`executive` | `disputes` | `findings` | `roi`) in
 * `csv`, `md`, `html`, or `json` format.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {{
 *   type: 'executive' | 'disputes' | 'findings' | 'roi',
 *   format: 'csv' | 'md' | 'html' | 'json',
 *   vendorId?: string,
 *   status?: string,
 *   from?: string,
 *   to?: string,
 *   whiteLabelAllowed?: boolean,
 *   asOfDate?: string,
 *   subscriptionMonthlyCents?: number,
 * }} opts
 * @returns {{ content: string, contentType: string, filename: string, sha256: string }}
 */
export function exportReport(db, workspaceId, opts) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'Database handle is required.');
  }
  if (!workspaceId || typeof workspaceId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'workspaceId is required.');
  }

  const reportType = String(opts?.type || '').trim().toLowerCase();
  if (!VALID_REPORT_TYPES.has(reportType)) {
    throw new AppError('VALIDATION_ERROR', 400, `Unsupported report type "${String(opts?.type)}". Expected executive, disputes, findings, or roi.`);
  }

  const fmt = normalizeFormat(opts?.format);
  const vendorId = opts?.vendorId ? String(opts.vendorId).trim() : null;
  const fromDate = validateOptionalDate(opts?.from, 'from');
  const toDate = validateOptionalDate(opts?.to, 'to');
  const rawStatus = opts?.status ? String(opts.status).trim().toUpperCase() : null;
  if (rawStatus) {
    const allowedSet = reportType === 'disputes' ? VALID_PACKET_STATUSES : VALID_FINDING_STATUSES;
    if (!allowedSet.has(rawStatus)) {
      throw new AppError('VALIDATION_ERROR', 400, `Invalid status filter "${rawStatus}" for ${reportType} report.`);
    }
  }

  const wsRow = rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ? LIMIT 1').get(workspaceId));
  if (!wsRow) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }

  const ws = normalizeWorkspace(wsRow);
  const whiteLabelAllowed = Boolean(opts?.whiteLabelAllowed);
  const branding = resolveBranding(ws, whiteLabelAllowed);
  const exportedAt = nowIso();
  const dataClass = ws.isDemo ? DEMO_BANNER_TEXT : 'PRODUCTION';

  // Fetch vendors for workspace
  const vendorRows = rowsToArr(db.prepare(
    'SELECT * FROM vendors WHERE workspace_id = ? ORDER BY name ASC, code ASC',
  ).all(workspaceId));
  const vendorsById = new Map(vendorRows.map((v) => [v.id, normalizeVendor(v)]));

  // Fetch latest audit run metadata
  const latestRun = rowToObj(db.prepare(
    'SELECT id, as_of_date, tolerance_cents, lines_evaluated, findings_count, total_variance_cents, created_at FROM audit_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1',
  ).get(workspaceId));
  const asOfDate = validateOptionalDate(opts?.asOfDate, 'asOfDate') || latestRun?.as_of_date || todayUtc();

  // Fetch invoices for billed spend baseline (strictly scoped to workspace_id)
  const invWhere = ['workspace_id = ?'];
  const invParams = [workspaceId];
  if (vendorId) {
    invWhere.push('vendor_id = ?');
    invParams.push(vendorId);
  }
  if (fromDate) {
    invWhere.push('invoice_date >= ?');
    invParams.push(fromDate);
  }
  if (toDate) {
    invWhere.push('invoice_date <= ?');
    invParams.push(toDate);
  }
  const invoiceRows = rowsToArr(db.prepare(
    `SELECT id, vendor_id, invoice_number, invoice_date, total_billed_cents FROM invoices WHERE ${invWhere.join(' AND ')} ORDER BY invoice_date ASC, invoice_number ASC`,
  ).all(...invParams));

  let totalBilledCents = 0;
  /** @type {Map<string, number>} */
  const billedByVendor = new Map();
  /** @type {Map<string, { month: string, billedCents: number, varianceCents: number, creditedCents: number, findingsCount: number }>} */
  const monthlyMap = new Map();

  for (const inv of invoiceRows) {
    const amt = toIntCents(inv.total_billed_cents);
    totalBilledCents += amt;
    billedByVendor.set(inv.vendor_id, (billedByVendor.get(inv.vendor_id) || 0) + amt);
    const month = String(inv.invoice_date || '').slice(0, 7);
    if (month) {
      const m = monthlyMap.get(month) || { month, billedCents: 0, varianceCents: 0, creditedCents: 0, findingsCount: 0 };
      m.billedCents += amt;
      monthlyMap.set(month, m);
    }
  }

  // Fetch dollar-bearing findings (strictly excluding WIN-ALERT / REC-TRACK metadata)
  const fWhere = ['af.workspace_id = ?', "af.rule_code NOT IN ('WIN-ALERT', 'REC-TRACK')"];
  const fParams = [workspaceId];
  if (vendorId) {
    fWhere.push('af.vendor_id = ?');
    fParams.push(vendorId);
  }
  if (reportType !== 'disputes' && rawStatus) {
    fWhere.push('af.status = ?');
    fParams.push(rawStatus);
  }
  if (fromDate) {
    fWhere.push('af.invoice_date >= ?');
    fParams.push(fromDate);
  }
  if (toDate) {
    fWhere.push('af.invoice_date <= ?');
    fParams.push(toDate);
  }
  const findingRows = rowsToArr(db.prepare(
    `SELECT
       af.*,
       v.code AS vendor_code,
       v.name AS vendor_name,
       v.vendor_type AS vendor_type,
       inv.invoice_number AS invoice_number,
       il.line_number AS line_number
     FROM audit_findings af
     LEFT JOIN vendors v ON v.id = af.vendor_id AND v.workspace_id = af.workspace_id
     LEFT JOIN invoices inv ON inv.id = af.invoice_id AND inv.workspace_id = af.workspace_id
     LEFT JOIN invoice_lines il ON il.id = af.invoice_line_id AND il.workspace_id = af.workspace_id
     WHERE ${fWhere.join(' AND ')}
     ORDER BY af.variance_cents DESC, af.days_remaining ASC, af.invoice_date ASC, af.id ASC`,
  ).all(...fParams));
  const findings = findingRows.map((r) => normalizeFinding(r, vendorsById));

  // Fetch dispute packets
  const pWhere = ['workspace_id = ?'];
  const pParams = [workspaceId];
  if (vendorId) {
    pWhere.push('vendor_id = ?');
    pParams.push(vendorId);
  }
  if (reportType === 'disputes' && rawStatus) {
    pWhere.push('status = ?');
    pParams.push(rawStatus);
  }
  if (fromDate) {
    pWhere.push('substr(created_at, 1, 10) >= ?');
    pParams.push(fromDate);
  }
  if (toDate) {
    pWhere.push('substr(created_at, 1, 10) <= ?');
    pParams.push(toDate);
  }
  const packetRows = rowsToArr(db.prepare(
    `SELECT * FROM dispute_packets WHERE ${pWhere.join(' AND ')} ORDER BY created_at DESC, packet_number DESC`,
  ).all(...pParams));
  const packets = packetRows.map((p) => {
    const v = p.vendor_id ? vendorsById.get(p.vendor_id) : null;
    return {
      id: String(p.id),
      packetNumber: String(p.packet_number),
      title: String(p.title),
      vendorId: p.vendor_id || null,
      vendorCode: v?.code || '',
      vendorName: v?.name || 'All / Multi-Vendor',
      groupBy: String(p.group_by),
      findingsCount: toIntCents(p.findings_count),
      totalClaimedCents: toIntCents(p.total_claimed_cents),
      totalCreditedCents: toIntCents(p.total_credited_cents),
      snapshotSha256: String(p.snapshot_sha256),
      status: String(p.status).toUpperCase(),
      carrierTicketRef: String(p.carrier_ticket_ref || ''),
      submittedAt: String(p.submitted_at || ''),
      notes: String(p.notes || ''),
      createdAt: String(p.created_at),
      updatedAt: String(p.updated_at),
    };
  });

  // Compute deterministic rollups
  const byRule = summarizeByRule(findings);
  const windowBuckets = summarizeByWindowBucket(findings);

  /** @type {Map<string, Record<string, any>>} */
  const vendorStatsMap = new Map();
  for (const v of vendorsById.values()) {
    if (vendorId && v.id !== vendorId) {
      continue;
    }
    const billed = billedByVendor.get(v.id) || 0;
    vendorStatsMap.set(v.id, {
      vendorId: v.id,
      vendorCode: v.code,
      vendorName: v.name,
      vendorType: v.vendorType,
      billedCents: billed,
      varianceCents: 0,
      creditedCents: 0,
      findingsCount: 0,
      openCount: 0,
      criticalCount: 0,
      criticalCents: 0,
      errorRatePct: computePctNumber(0, billed),
    });
  }
  for (const f of findings) {
    const month = String(f.invoiceDate || '').slice(0, 7);
    if (month) {
      const m = monthlyMap.get(month) || { month, billedCents: 0, varianceCents: 0, creditedCents: 0, findingsCount: 0 };
      m.varianceCents += f.varianceCents;
      m.creditedCents += f.creditedCents;
      m.findingsCount += 1;
      monthlyMap.set(month, m);
    }
    const vs = vendorStatsMap.get(f.vendorId);
    if (vs) {
      vs.varianceCents += f.varianceCents;
      vs.creditedCents += f.creditedCents;
      vs.findingsCount += 1;
      if (f.status === 'OPEN') {
        vs.openCount += 1;
        if (f.windowBucket === 'CRITICAL') {
          vs.criticalCount += 1;
          vs.criticalCents += f.varianceCents;
        }
      }
    }
  }
  const byVendor = Array.from(vendorStatsMap.values()).map((vs) => ({
    ...vs,
    errorRatePct: computePctNumber(vs.varianceCents, vs.billedCents),
  })).sort((a, b) => b.varianceCents - a.varianceCents || a.vendorName.localeCompare(b.vendorName));

  const monthlyTrend = Array.from(monthlyMap.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({ ...m, errorRatePct: computePctNumber(m.varianceCents, m.billedCents) }));

  const subCost = resolveSubscriptionCostCents(db, String(wsRow.owner_user_id || ''), opts?.subscriptionMonthlyCents);
  const spendBaselineCents = ws.monthlyFreightSpendCents > 0 ? ws.monthlyFreightSpendCents : totalBilledCents;
  const roi = computeRecoveryRoi(findings, {
    monthlySpendCents: spendBaselineCents,
    subscriptionMonthlyCents: subCost.subscriptionMonthlyCents,
    benchmarkContingencyPct: ws.benchmarkContingencyPct,
  });

  const criticalOpen = findings.filter((f) => f.status === 'OPEN' && f.windowBucket === 'CRITICAL');
  const criticalExpiringCents = criticalOpen.reduce((acc, f) => acc + f.varianceCents, 0);
  const packetsClaimedCents = packets.reduce((acc, p) => acc + p.totalClaimedCents, 0);
  const packetsCreditedCents = packets.reduce((acc, p) => acc + p.totalCreditedCents, 0);

  const filterDescParts = [];
  if (vendorId) {
    filterDescParts.push(`vendor=${vendorsById.get(vendorId)?.code || vendorId}`);
  }
  if (rawStatus) {
    filterDescParts.push(`status=${rawStatus}`);
  }
  if (fromDate) {
    filterDescParts.push(`from=${fromDate}`);
  }
  if (toDate) {
    filterDescParts.push(`to=${toDate}`);
  }
  const filterLabel = filterDescParts.length > 0 ? filterDescParts.join(', ') : 'All records';
  const baseFilename = `${sanitizeFilenameSegment(ws.slug, 'workspace')}-${reportType}-report-${sanitizeFilenameSegment(asOfDate, todayUtc())}`;

  // ---- JSON Output ----
  if (fmt === 'json') {
    const payload = {
      schemaVersion: '1.0',
      reportType,
      exportedAt,
      asOfDate,
      filters: { vendorId, status: rawStatus, from: fromDate, to: toDate },
      isDemo: ws.isDemo,
      demoNotice: ws.isDemo ? `${DEMO_BANNER_TEXT} — Synthetic demo data; not real financial results.` : null,
      disclaimers: {
        automatedEstimate: DISCLAIMERS.automatedEstimate,
        asIsNoSla: DISCLAIMERS.asIsNoSla,
      },
      branding: {
        whiteLabel: branding.whiteLabelActive,
        companyName: branding.companyName,
        accentHex: branding.accentHex,
        footerNote: branding.footerNote,
        hideFreightParity: branding.hideFreightParity,
      },
      workspace: {
        id: ws.id,
        slug: ws.slug,
        name: ws.name,
        currency: ws.currency,
        isDemo: ws.isDemo,
      },
      kpis: {
        totalBilledCents,
        totalIdentifiedCents: roi.totalIdentifiedCents,
        openCents: roi.openCents,
        disputedCents: roi.disputedCents,
        creditedCents: roi.creditedCents,
        rejectedCents: roi.rejectedCents,
        waivedCents: roi.waivedCents,
        forfeitedCents: roi.forfeitedCents,
        criticalCount: criticalOpen.length,
        criticalExpiringCents,
        findingsCount: findings.length,
        packetsCount: packets.length,
        packetsClaimedCents,
        packetsCreditedCents,
      },
      subscriptionBenchmark: subCost,
      roi,
      byRule,
      byVendor,
      windowBuckets,
      monthlyTrend,
      ...(reportType === 'disputes' ? { packets } : {}),
      ...(reportType === 'findings' ? { findings } : {}),
      ...(reportType === 'executive' ? { packets, topFindings: findings.slice(0, 20) } : {}),
      ...(reportType === 'roi' ? { statusSummary: { openCount: roi.openCount, openCents: roi.openCents, disputedCount: roi.disputedCount, disputedCents: roi.disputedCents, creditedCount: roi.creditedCount, creditedCents: roi.creditedCents, rejectedCount: roi.rejectedCount, rejectedCents: roi.rejectedCents, waivedCount: roi.waivedCount, waivedCents: roi.waivedCents, forfeitedCount: roi.forfeitedCount, forfeitedCents: roi.forfeitedCents } } : {}),
    };
    return makeArtifact(`${JSON.stringify(payload, null, 2)}\n`, 'json', `${baseFilename}.json`);
  }

  // ---- CSV Output ----
  if (fmt === 'csv') {
    if (reportType === 'findings') {
      const headers = [
        'invoice_number', 'line_number', 'invoice_date', 'vendor_code', 'vendor_name',
        'rule_code', 'rule_module', 'severity', 'reference_id', 'sku', 'charge_code', 'title',
        'expected_amount', 'billed_amount', 'variance_amount', 'credited_amount',
        'expected_cents', 'billed_cents', 'variance_cents', 'credited_cents', 'currency',
        'pricing_method', 'claim_deadline_date', 'days_remaining', 'window_bucket',
        'status', 'dispute_ref', 'notes', 'evidence_summary', 'data_classification', 'disclaimer',
      ];
      const rows = findings.map((f) => [
        f.invoiceNumber,
        { value: f.lineNumber === null ? '' : f.lineNumber, numeric: true },
        f.invoiceDate,
        f.vendorCode,
        f.vendorName,
        f.ruleCode,
        { value: f.ruleModule, numeric: true },
        f.severity,
        f.referenceId,
        f.sku,
        f.chargeCode,
        f.title,
        { value: centsToPlainDecimal(f.expectedCents), numeric: true },
        { value: centsToPlainDecimal(f.billedCents), numeric: true },
        { value: centsToPlainDecimal(f.varianceCents), numeric: true },
        { value: centsToPlainDecimal(f.creditedCents), numeric: true },
        { value: f.expectedCents, numeric: true },
        { value: f.billedCents, numeric: true },
        { value: f.varianceCents, numeric: true },
        { value: f.creditedCents, numeric: true },
        ws.currency,
        f.pricingMethod,
        f.claimDeadlineDate,
        { value: f.daysRemaining, numeric: true },
        f.windowBucket,
        f.status,
        f.disputeRef,
        f.notes,
        f.evidenceSummary,
        dataClass,
        EXPORT_DISCLAIMER_TEXT,
      ]);
      if (rows.length === 0) {
        rows.push(['', '', '', '', '', '', '', '', '', '', '', 'No findings', '0.00', '0.00', '0.00', '0.00', 0, 0, 0, 0, ws.currency, '', '', '', '', '', '', '', '', dataClass, EXPORT_DISCLAIMER_TEXT]);
      }
      return makeArtifact(buildCsv(headers, rows), 'csv', `${baseFilename}.csv`);
    }

    if (reportType === 'disputes') {
      const headers = [
        'packet_number', 'title', 'status', 'vendor_code', 'vendor_name', 'group_by',
        'findings_count', 'total_claimed_amount', 'total_credited_amount',
        'total_claimed_cents', 'total_credited_cents', 'currency',
        'snapshot_sha256', 'carrier_ticket_ref', 'submitted_at', 'created_at', 'notes', 'data_classification', 'disclaimer',
      ];
      const rows = packets.map((p) => [
        p.packetNumber, p.title, p.status, p.vendorCode, p.vendorName, p.groupBy,
        { value: p.findingsCount, numeric: true },
        { value: centsToPlainDecimal(p.totalClaimedCents), numeric: true },
        { value: centsToPlainDecimal(p.totalCreditedCents), numeric: true },
        { value: p.totalClaimedCents, numeric: true },
        { value: p.totalCreditedCents, numeric: true },
        ws.currency, p.snapshotSha256, p.carrierTicketRef, p.submittedAt, p.createdAt, p.notes, dataClass, EXPORT_DISCLAIMER_TEXT,
      ]);
      if (rows.length === 0) {
        rows.push(['', 'No dispute packets', '', '', '', '', 0, '0.00', '0.00', 0, 0, ws.currency, '', '', '', '', '', dataClass, EXPORT_DISCLAIMER_TEXT]);
      }
      return makeArtifact(buildCsv(headers, rows), 'csv', `${baseFilename}.csv`);
    }

    if (reportType === 'roi') {
      const headers = ['metric', 'count', 'amount', 'amount_cents', 'currency', 'estimate_flag', 'data_classification', 'disclaimer'];
      const rows = [
        ['Total Identified Variance (Modules 1-7)', { value: roi.totalCount, numeric: true }, { value: centsToPlainDecimal(roi.totalIdentifiedCents), numeric: true }, { value: roi.totalIdentifiedCents, numeric: true }, ws.currency, 'ACTUAL', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Open Recoverable', { value: roi.openCount, numeric: true }, { value: centsToPlainDecimal(roi.openCents), numeric: true }, { value: roi.openCents, numeric: true }, ws.currency, 'ACTUAL', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Disputed Pipeline', { value: roi.disputedCount, numeric: true }, { value: centsToPlainDecimal(roi.disputedCents), numeric: true }, { value: roi.disputedCents, numeric: true }, ws.currency, 'ACTUAL', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Credited / Recovered Cash', { value: roi.creditedCount, numeric: true }, { value: centsToPlainDecimal(roi.creditedCents), numeric: true }, { value: roi.creditedCents, numeric: true }, ws.currency, 'ACTUAL', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Rejected Claims', { value: roi.rejectedCount, numeric: true }, { value: centsToPlainDecimal(roi.rejectedCents), numeric: true }, { value: roi.rejectedCents, numeric: true }, ws.currency, 'ACTUAL', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Waived Claims', { value: roi.waivedCount, numeric: true }, { value: centsToPlainDecimal(roi.waivedCents), numeric: true }, { value: roi.waivedCents, numeric: true }, ws.currency, 'ACTUAL', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Expired / Forfeited', { value: roi.forfeitedCount, numeric: true }, { value: centsToPlainDecimal(roi.forfeitedCents), numeric: true }, { value: roi.forfeitedCents, numeric: true }, ws.currency, 'ACTUAL', dataClass, EXPORT_DISCLAIMER_TEXT],
        [`Contingency Fee on Identified (${roi.benchmarkContingencyPct}%)`, '', { value: centsToPlainDecimal(roi.contingencyFeeOnIdentifiedCents), numeric: true }, { value: roi.contingencyFeeOnIdentifiedCents, numeric: true }, ws.currency, 'ESTIMATE', dataClass, EXPORT_DISCLAIMER_TEXT],
        [`Contingency Fee on Credited (${roi.benchmarkContingencyPct}%)`, '', { value: centsToPlainDecimal(roi.contingencyFeeOnCreditedCents), numeric: true }, { value: roi.contingencyFeeOnCreditedCents, numeric: true }, ws.currency, 'ESTIMATE', dataClass, EXPORT_DISCLAIMER_TEXT],
        [`Annualized Flat-Fee (${subCost.tierLabel})`, '', { value: centsToPlainDecimal(roi.subscriptionAnnualizedCents), numeric: true }, { value: roi.subscriptionAnnualizedCents, numeric: true }, ws.currency, 'ESTIMATE', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Net ROI vs Flat-Fee (Active/Credited Basis)', '', { value: centsToPlainDecimal(roi.netRoiCents), numeric: true }, { value: roi.netRoiCents, numeric: true }, ws.currency, 'ESTIMATE', dataClass, EXPORT_DISCLAIMER_TEXT],
        ['Net Savings vs Contingency Benchmark', '', { value: centsToPlainDecimal(roi.netSavingsVsContingencyCents), numeric: true }, { value: roi.netSavingsVsContingencyCents, numeric: true }, ws.currency, 'ESTIMATE', dataClass, EXPORT_DISCLAIMER_TEXT],
      ];
      return makeArtifact(buildCsv(headers, rows), 'csv', `${baseFilename}.csv`);
    }

    // Executive CSV summary rows (section, key, label, count, amount, amount_cents, billed_cents, error_rate_pct, currency, data_classification, disclaimer)
    const headers = ['section', 'key', 'label', 'count', 'amount', 'amount_cents', 'billed_cents', 'error_rate_pct', 'currency', 'data_classification', 'disclaimer'];
    const rows = [
      ['KPI', 'total_billed', 'Total Invoiced Spend', { value: invoiceRows.length, numeric: true }, { value: centsToPlainDecimal(totalBilledCents), numeric: true }, { value: totalBilledCents, numeric: true }, { value: totalBilledCents, numeric: true }, '', ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT],
      ['KPI', 'total_identified', 'Total Identified Variance', { value: findings.length, numeric: true }, { value: centsToPlainDecimal(roi.totalIdentifiedCents), numeric: true }, { value: roi.totalIdentifiedCents, numeric: true }, { value: totalBilledCents, numeric: true }, { value: formatPctRatio(roi.totalIdentifiedCents, totalBilledCents).replace('%', ''), numeric: true }, ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT],
      ['KPI', 'open', 'Open Recoverable', { value: roi.openCount, numeric: true }, { value: centsToPlainDecimal(roi.openCents), numeric: true }, { value: roi.openCents, numeric: true }, '', '', ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT],
      ['KPI', 'disputed', 'Disputed Pipeline', { value: roi.disputedCount, numeric: true }, { value: centsToPlainDecimal(roi.disputedCents), numeric: true }, { value: roi.disputedCents, numeric: true }, '', '', ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT],
      ['KPI', 'credited', 'Credited Cash', { value: roi.creditedCount, numeric: true }, { value: centsToPlainDecimal(roi.creditedCents), numeric: true }, { value: roi.creditedCents, numeric: true }, '', '', ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT],
      ['KPI', 'critical_expiring', 'Critical Expiring (<=3d)', { value: criticalOpen.length, numeric: true }, { value: centsToPlainDecimal(criticalExpiringCents), numeric: true }, { value: criticalExpiringCents, numeric: true }, '', '', ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT],
      ...byRule.map((r) => ['RULE', r.ruleCode, r.title, { value: r.count, numeric: true }, { value: centsToPlainDecimal(r.varianceCents), numeric: true }, { value: r.varianceCents, numeric: true }, '', '', ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT]),
      ...byVendor.map((v) => ['VENDOR', v.vendorCode, v.vendorName, { value: v.findingsCount, numeric: true }, { value: centsToPlainDecimal(v.varianceCents), numeric: true }, { value: v.varianceCents, numeric: true }, { value: v.billedCents, numeric: true }, { value: v.errorRatePct === null ? '' : v.errorRatePct.toFixed(2), numeric: true }, ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT]),
      ...windowBuckets.map((b) => ['WINDOW', b.bucket, BUCKET_META[b.bucket].label, { value: b.count, numeric: true }, { value: centsToPlainDecimal(b.varianceCents), numeric: true }, { value: b.varianceCents, numeric: true }, '', '', ws.currency, dataClass, EXPORT_DISCLAIMER_TEXT]),
    ];
    return makeArtifact(buildCsv(headers, rows), 'csv', `${baseFilename}.csv`);
  }

  const reportTitles = {
    executive: 'Executive Freight Audit Summary',
    disputes: 'Dispute Packets Ledger',
    findings: 'Itemized Audit Findings Schedule',
    roi: 'Recovery & Flat-Fee ROI Ledger',
  };
  const reportTitle = reportTitles[reportType];

  // ---- Markdown Output ----
  if (fmt === 'md') {
    const lines = [];
    if (ws.isDemo) {
      lines.push(`> **${DEMO_BANNER_TEXT}** — Synthetic 3PL, LTL & Parcel audit dataset. Not real client financial data.`);
      lines.push('');
    }
    lines.push(`> **Disclaimer:** ${EXPORT_DISCLAIMER_TEXT}`);
    lines.push('');
    lines.push(`# ${branding.companyName} — ${reportTitle}`);
    lines.push('');
    lines.push(`- **Workspace:** ${escapeMdCell(ws.name)} (\`${escapeMdCell(ws.slug)}\`, ${ws.currency})`);
    lines.push(`- **As-Of Date:** \`${asOfDate}\` | **Filters:** ${escapeMdCell(filterLabel)}`);
    lines.push(`- **Generated (UTC):** \`${exportedAt}\``);
    lines.push('');

    if (reportType === 'executive' || reportType === 'roi') {
      lines.push('## Summary KPIs');
      lines.push('');
      lines.push('| Metric | Value | Notes |');
      lines.push('| :--- | ---: | :--- |');
      lines.push(`| Total Invoiced Spend | ${formatCents(totalBilledCents, ws.currency)} | ${invoiceRows.length} invoice(s) |`);
      lines.push(`| Total Identified Variance | ${formatCents(roi.totalIdentifiedCents, ws.currency)} | ${findings.length} finding(s) · ${formatPctRatio(roi.totalIdentifiedCents, totalBilledCents)} of billed |`);
      lines.push(`| Open Recoverable | ${formatCents(roi.openCents, ws.currency)} | ${roi.openCount} finding(s) |`);
      lines.push(`| Disputed Pipeline | ${formatCents(roi.disputedCents, ws.currency)} | ${roi.disputedCount} finding(s) |`);
      lines.push(`| Credited / Recovered | ${formatCents(roi.creditedCents, ws.currency)} | ${roi.creditedCount} finding(s) |`);
      lines.push(`| Critical Expiring (<=3d) | ${formatCents(criticalExpiringCents, ws.currency)} | ${criticalOpen.length} OPEN finding(s) |`);
      lines.push(`| Expired / Forfeited | ${formatCents(roi.forfeitedCents, ws.currency)} | ${roi.forfeitedCount} finding(s) |`);
      if (reportType === 'roi') {
        lines.push(`| Contingency Fee Benchmark (${roi.benchmarkContingencyPct}%) [Estimate] | ${formatCents(roi.contingencyFeeOnIdentifiedCents, ws.currency)} | Incumbent 35%–50% range |`);
        lines.push(`| Annualized Flat Fee (${escapeMdCell(subCost.tierLabel)}) [Estimate] | ${formatCents(roi.subscriptionAnnualizedCents, ws.currency)} | Keep 100% of recoveries |`);
        lines.push(`| Net Savings vs Contingency [Estimate] | ${formatCents(roi.netSavingsVsContingencyCents, ws.currency)} | Basis: ${escapeMdCell(roi.benchmarkBasis)} |`);
        lines.push(`| Payback Multiple [Estimate] | ${roi.paybackMultiple === null ? '—' : `${roi.paybackMultiple}×`} | Active/credited ÷ flat fee |`);
      }
      lines.push('');
    }

    if (reportType === 'executive' || reportType === 'findings' || reportType === 'roi') {
      lines.push('## Variance by Audit Rule');
      lines.push('');
      lines.push('| Rule | Category | Findings | Variance | Credited |');
      lines.push('| :--- | :--- | ---: | ---: | ---: |');
      if (byRule.length === 0) {
        lines.push('| — | No findings | 0 | $0.00 | $0.00 |');
      } else {
        for (const r of byRule) {
          lines.push(`| \`${escapeMdCell(r.ruleCode)}\` | ${escapeMdCell(r.title)} | ${r.count} | ${formatCents(r.varianceCents, ws.currency)} | ${formatCents(r.creditedCents, ws.currency)} |`);
        }
      }
      lines.push('');

      lines.push('## Claim-Window Cliff Distribution (WIN-ALERT Metadata)');
      lines.push('');
      lines.push('| Bucket | Findings | Variance |');
      lines.push('| :--- | ---: | ---: |');
      for (const b of windowBuckets) {
        lines.push(`| ${BUCKET_META[b.bucket].symbol} ${escapeMdCell(BUCKET_META[b.bucket].label)} | ${b.count} | ${formatCents(b.varianceCents, ws.currency)} |`);
      }
      lines.push('');
    }

    if (reportType === 'executive' || reportType === 'roi') {
      lines.push('## Vendor Scorecard');
      lines.push('');
      lines.push('| Vendor | Type | Billed | Variance | Error % | Credited | Open | Crit <=3d |');
      lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
      if (byVendor.length === 0) {
        lines.push('| — | — | $0.00 | $0.00 | — | $0.00 | 0 | 0 |');
      } else {
        for (const v of byVendor) {
          lines.push(`| ${escapeMdCell(v.vendorName)} | \`${escapeMdCell(v.vendorType)}\` | ${formatCents(v.billedCents, ws.currency)} | ${formatCents(v.varianceCents, ws.currency)} | ${formatPctRatio(v.varianceCents, v.billedCents)} | ${formatCents(v.creditedCents, ws.currency)} | ${v.openCount} | ${v.criticalCount} |`);
        }
      }
      lines.push('');
    }

    if (reportType === 'disputes' || reportType === 'executive') {
      lines.push('## Dispute Packets');
      lines.push('');
      lines.push('| Packet # | Status | Vendor | Lines | Claimed | Credited | SHA-256 | Ticket Ref |');
      lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |');
      if (packets.length === 0) {
        lines.push('| — | — | No dispute packets | 0 | $0.00 | $0.00 | — | — |');
      } else {
        for (const p of packets) {
          lines.push(`| \`${escapeMdCell(p.packetNumber)}\` | ${escapeMdCell(p.status)} | ${escapeMdCell(p.vendorName)} | ${p.findingsCount} | ${formatCents(p.totalClaimedCents, ws.currency)} | ${formatCents(p.totalCreditedCents, ws.currency)} | \`${escapeMdCell(p.snapshotSha256.slice(0, 12))}...\` | ${escapeMdCell(p.carrierTicketRef || '—')} |`);
        }
      }
      lines.push('');
    }

    if (reportType === 'findings' || reportType === 'executive') {
      const list = reportType === 'executive' ? findings.slice(0, 15) : findings;
      lines.push(reportType === 'executive' ? '## Top Findings (Highest Variance)' : '## Itemized Findings Schedule');
      lines.push('');
      lines.push('| Inv # | Rule | Vendor | Ref / PRO / BOL | Expected | Billed | Variance | Cliff | Status |');
      lines.push('| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |');
      if (list.length === 0) {
        lines.push('| — | — | — | No matching findings | $0.00 | $0.00 | $0.00 | — | — |');
      } else {
        for (const f of list) {
          lines.push(`| ${escapeMdCell(f.invoiceNumber)} | \`${escapeMdCell(f.ruleCode)}\` | ${escapeMdCell(f.vendorName)} | \`${escapeMdCell(f.referenceId)}\` | ${formatCents(f.expectedCents, ws.currency)} | ${formatCents(f.billedCents, ws.currency)} | ${formatCents(f.varianceCents, ws.currency)} | ${escapeMdCell(f.claimDeadlineDate || '—')} (${f.windowBucket}) | ${escapeMdCell(f.status)} |`);
        }
      }
      lines.push('');
    }

    if (reportType === 'roi' && monthlyTrend.length > 0) {
      lines.push('## Monthly Trend');
      lines.push('');
      lines.push('| Month | Billed | Variance | Error % | Credited | Findings |');
      lines.push('| :--- | ---: | ---: | ---: | ---: | ---: |');
      for (const m of monthlyTrend) {
        lines.push(`| \`${escapeMdCell(m.month)}\` | ${formatCents(m.billedCents, ws.currency)} | ${formatCents(m.varianceCents, ws.currency)} | ${formatPctRatio(m.varianceCents, m.billedCents)} | ${formatCents(m.creditedCents, ws.currency)} | ${m.findingsCount} |`);
      }
      lines.push('');
    }

    lines.push('---');
    lines.push(`*${branding.footerNote}*`);
    return makeArtifact(`${lines.join('\n')}\n`, 'md', `${baseFilename}.md`);
  }

  // ---- Standalone Offline HTML Report ----
  const headerHtml = `<header class="doc-header print-card">`
    + `<div>`
    + renderBrandHeaderHtml(branding)
    + `<h1 class="doc-title">${escapeHtml(reportTitle)}</h1>`
    + `<p class="doc-subtitle">${escapeHtml(ws.name)} · Currency: ${escapeHtml(ws.currency)} · Filters: ${escapeHtml(filterLabel)}</p>`
    + `</div>`
    + `<div class="doc-meta-box">`
    + `<div class="doc-meta-row"><strong>As-Of Date:</strong> <span class="mono">${escapeHtml(asOfDate)}</span></div>`
    + `<div class="doc-meta-row"><strong>Generated:</strong> <span class="mono">${escapeHtml(exportedAt.slice(0, 19).replace('T', ' '))} UTC</span></div>`
    + `<div class="doc-meta-row"><strong>Audit Tolerance:</strong> <span class="mono">${escapeHtml(formatCents(ws.defaultToleranceCents, ws.currency))}</span></div>`
    + (latestRun ? `<div class="doc-meta-row"><strong>Last Run:</strong> <span class="mono">${escapeHtml(String(latestRun.lines_evaluated || 0))} lines</span></div>` : '')
    + `</div>`
    + `</header>`;

  let contentSections = '';

  if (reportType === 'executive') {
    const kpiHtml = `<section class="kpi-grid print-card" aria-label="Executive KPI summary">`
      + `<div class="kpi-card"><div class="kpi-label">Total Billed</div><div class="kpi-value">${escapeHtml(formatCents(totalBilledCents, ws.currency))}</div><div class="kpi-note">${invoiceRows.length} invoice(s)</div></div>`
      + `<div class="kpi-card kpi-accent"><div class="kpi-label">Identified Leakage</div><div class="kpi-value">${escapeHtml(formatCents(roi.totalIdentifiedCents, ws.currency))}</div><div class="kpi-note">${findings.length} finding(s) · ${escapeHtml(formatPctRatio(roi.totalIdentifiedCents, totalBilledCents))}</div></div>`
      + `<div class="kpi-card${criticalOpen.length > 0 ? ' kpi-critical' : ''}"><div class="kpi-label">Critical &lt;=3d At Risk</div><div class="kpi-value">${escapeHtml(formatCents(criticalExpiringCents, ws.currency))}</div><div class="kpi-note">${criticalOpen.length} OPEN cliff(s)</div></div>`
      + `<div class="kpi-card kpi-positive"><div class="kpi-label">Credited Cash</div><div class="kpi-value">${escapeHtml(formatCents(roi.creditedCents, ws.currency))}</div><div class="kpi-note">${roi.creditedCount} recovered claim(s)</div></div>`
      + `</section>`;

    const vendorRowsHtml = byVendor.length === 0
      ? `<tr><td colspan="7" class="muted">No vendors in selected scope.</td></tr>`
      : byVendor.map((v) => `<tr>`
        + `<td><strong>${escapeHtml(v.vendorName)}</strong><div class="evidence-sub mono">${escapeHtml(v.vendorCode)} · ${escapeHtml(v.vendorType)}</div></td>`
        + `<td class="num">${escapeHtml(formatCents(v.billedCents, ws.currency))}</td>`
        + `<td class="num">${escapeHtml(formatCents(v.varianceCents, ws.currency))}</td>`
        + `<td class="num">${escapeHtml(formatPctRatio(v.varianceCents, v.billedCents))}</td>`
        + `<td class="num">${escapeHtml(formatCents(v.creditedCents, ws.currency))}</td>`
        + `<td class="num">${v.openCount}</td>`
        + `<td class="num">${v.criticalCount}</td>`
        + `</tr>`).join('');

    const topFindingsHtml = findings.length === 0
      ? `<tr><td colspan="7" class="muted">No variances above tolerance in selected scope.</td></tr>`
      : findings.slice(0, 15).map((f) => `<tr class="${f.windowBucket === 'CRITICAL' && f.status === 'OPEN' ? 'row-critical' : ''}">`
        + `<td class="mono">${escapeHtml(f.invoiceNumber)}</td>`
        + `<td><span class="rule-chip">${escapeHtml(f.ruleCode)}</span></td>`
        + `<td>${escapeHtml(f.vendorName)}</td>`
        + `<td class="mono">${escapeHtml(f.referenceId)}</td>`
        + `<td class="num"><strong>${escapeHtml(formatCents(f.varianceCents, ws.currency))}</strong></td>`
        + `<td>${renderCliffBadge(f.windowBucket, f.daysRemaining)}</td>`
        + `<td>${renderStatusBadge(f.status)}</td>`
        + `</tr>`).join('');

    contentSections = kpiHtml
      + renderWindowBucketChartHtml(windowBuckets, ws.currency, 'exec-cliff')
      + renderRuleBarChartHtml(byRule, ws.currency, branding.accentHex, 'exec-rule')
      + renderRoiChartHtml(roi, ws.currency, 'exec-roi')
      + `<section class="section-card print-card"><h2 class="section-title">Vendor Audit Scorecard</h2>`
      + `<div class="table-wrap"><table class="ledger"><thead><tr><th>Vendor</th><th class="num">Billed</th><th class="num">Variance</th><th class="num">Error %</th><th class="num">Credited</th><th class="num">Open</th><th class="num">Crit &lt;=3d</th></tr></thead><tbody>${vendorRowsHtml}</tbody></table></div></section>`
      + `<section class="section-card print-card"><h2 class="section-title">Top Findings by Variance</h2>`
      + `<div class="table-wrap"><table class="ledger"><thead><tr><th>Invoice #</th><th>Rule</th><th>Vendor</th><th>Ref / PRO / BOL</th><th class="num">Variance</th><th>Claim Cliff</th><th>Status</th></tr></thead><tbody>${topFindingsHtml}</tbody></table></div></section>`;
  } else if (reportType === 'disputes') {
    const draftCount = packets.filter((p) => p.status === 'DRAFT').length;
    const submittedCount = packets.filter((p) => p.status === 'SUBMITTED').length;
    const closedCount = packets.filter((p) => p.status === 'CLOSED').length;

    const kpiHtml = `<section class="kpi-grid print-card" aria-label="Dispute packet ledger KPIs">`
      + `<div class="kpi-card kpi-accent"><div class="kpi-label">Total Packets</div><div class="kpi-value">${packets.length}</div><div class="kpi-note">${draftCount} draft · ${submittedCount} submitted · ${closedCount} closed</div></div>`
      + `<div class="kpi-card"><div class="kpi-label">Total Claimed</div><div class="kpi-value">${escapeHtml(formatCents(packetsClaimedCents, ws.currency))}</div><div class="kpi-note">Frozen snapshots</div></div>`
      + `<div class="kpi-card kpi-positive"><div class="kpi-label">Total Credited</div><div class="kpi-value">${escapeHtml(formatCents(packetsCreditedCents, ws.currency))}</div><div class="kpi-note">Recovery posted</div></div>`
      + `<div class="kpi-card"><div class="kpi-label">Recovery Rate</div><div class="kpi-value">${escapeHtml(formatPctRatio(packetsCreditedCents, packetsClaimedCents))}</div><div class="kpi-note">Credited ÷ claimed</div></div>`
      + `</section>`;

    const pktRows = packets.length === 0
      ? `<tr><td colspan="8" class="muted">No dispute packets created in selected scope.</td></tr>`
      : packets.map((p) => `<tr>`
        + `<td class="mono"><strong>${escapeHtml(p.packetNumber)}</strong><div class="evidence-sub">${escapeHtml(p.createdAt.slice(0, 10))}</div></td>`
        + `<td>${escapeHtml(p.title)}<div class="evidence-sub">Group: ${escapeHtml(p.groupBy)}${p.carrierTicketRef ? ` · Ticket: ${escapeHtml(p.carrierTicketRef)}` : ''}</div></td>`
        + `<td>${escapeHtml(p.vendorName)}</td>`
        + `<td>${renderStatusBadge(p.status)}</td>`
        + `<td class="num">${p.findingsCount}</td>`
        + `<td class="num">${escapeHtml(formatCents(p.totalClaimedCents, ws.currency))}</td>`
        + `<td class="num">${escapeHtml(formatCents(p.totalCreditedCents, ws.currency))}</td>`
        + `<td class="mono" style="font-size:10.5px">${escapeHtml(p.snapshotSha256.slice(0, 16))}...</td>`
        + `</tr>`).join('');

    contentSections = kpiHtml
      + `<section class="section-card print-annex-wide"><h2 class="section-title">Dispute Packet Archive</h2>`
      + `<div class="table-wrap"><table class="ledger"><thead><tr><th>Packet #</th><th>Title / Ticket</th><th>Vendor</th><th>Status</th><th class="num">Lines</th><th class="num">Claimed</th><th class="num">Credited</th><th>SHA-256</th></tr></thead>`
      + `<tbody>${pktRows}`
      + `<tr class="row-total"><td colspan="5">Total (${packets.length} packet${packets.length === 1 ? '' : 's'})</td><td class="num">${escapeHtml(formatCents(packetsClaimedCents, ws.currency))}</td><td class="num">${escapeHtml(formatCents(packetsCreditedCents, ws.currency))}</td><td></td></tr>`
      + `</tbody></table></div></section>`;
  } else if (reportType === 'findings') {
    const kpiHtml = `<section class="kpi-grid print-card" aria-label="Findings summary KPIs">`
      + `<div class="kpi-card kpi-accent"><div class="kpi-label">Findings Count</div><div class="kpi-value">${findings.length}</div><div class="kpi-note">Modules 1–7 only</div></div>`
      + `<div class="kpi-card"><div class="kpi-label">Total Variance</div><div class="kpi-value">${escapeHtml(formatCents(roi.totalIdentifiedCents, ws.currency))}</div><div class="kpi-note">Billed − Expected</div></div>`
      + `<div class="kpi-card${criticalOpen.length > 0 ? ' kpi-critical' : ''}"><div class="kpi-label">Critical &lt;=3d</div><div class="kpi-value">${escapeHtml(formatCents(criticalExpiringCents, ws.currency))}</div><div class="kpi-note">${criticalOpen.length} OPEN finding(s)</div></div>`
      + `<div class="kpi-card kpi-positive"><div class="kpi-label">Credited</div><div class="kpi-value">${escapeHtml(formatCents(roi.creditedCents, ws.currency))}</div><div class="kpi-note">${roi.creditedCount} credited</div></div>`
      + `</section>`;

    const fRows = findings.length === 0
      ? `<tr><td colspan="9" class="muted">No audit findings match the selected filters.</td></tr>`
      : findings.map((f) => `<tr class="${f.windowBucket === 'CRITICAL' && f.status === 'OPEN' ? 'row-critical' : ''}">`
        + `<td><div class="mono">${escapeHtml(f.invoiceNumber)}</div><div class="evidence-sub mono">${escapeHtml(f.invoiceDate || '—')}${f.lineNumber !== null ? ` · #${f.lineNumber}` : ''}</div></td>`
        + `<td><span class="rule-chip">${escapeHtml(f.ruleCode)}</span></td>`
        + `<td>${escapeHtml(f.vendorName)}</td>`
        + `<td class="mono">${escapeHtml(f.referenceId)}${f.sku ? `<div class="evidence-sub">SKU ${escapeHtml(f.sku)}</div>` : ''}</td>`
        + `<td>${escapeHtml(f.evidenceSummary)}</td>`
        + `<td class="num">${escapeHtml(formatCents(f.expectedCents, ws.currency))}</td>`
        + `<td class="num">${escapeHtml(formatCents(f.billedCents, ws.currency))}</td>`
        + `<td class="num"><strong>${escapeHtml(formatCents(f.varianceCents, ws.currency))}</strong></td>`
        + `<td>${renderCliffBadge(f.windowBucket, f.daysRemaining)}<div class="evidence-sub">${renderStatusBadge(f.status)}</div></td>`
        + `</tr>`).join('');

    contentSections = kpiHtml
      + renderRuleBarChartHtml(byRule, ws.currency, branding.accentHex, 'fnd-rule')
      + `<section class="section-card print-annex-wide"><h2 class="section-title">Itemized Findings Schedule</h2>`
      + `<div class="table-wrap"><table class="ledger"><thead><tr><th>Invoice / Date</th><th>Rule</th><th>Vendor</th><th>Ref / SKU</th><th>Evidence Summary</th><th class="num">Expected</th><th class="num">Billed</th><th class="num">Variance</th><th>Cliff / Status</th></tr></thead>`
      + `<tbody>${fRows}`
      + `<tr class="row-total"><td colspan="7">Total Identified Variance (${findings.length} finding${findings.length === 1 ? '' : 's'})</td><td class="num">${escapeHtml(formatCents(roi.totalIdentifiedCents, ws.currency))}</td><td></td></tr>`
      + `</tbody></table></div></section>`;
  } else {
    // ROI report
    const kpiHtml = `<section class="kpi-grid print-card" aria-label="Recovery ROI KPIs">`
      + `<div class="kpi-card kpi-positive"><div class="kpi-label">Credited Cash</div><div class="kpi-value">${escapeHtml(formatCents(roi.creditedCents, ws.currency))}</div><div class="kpi-note">${roi.creditedCount} recovered claim(s)</div></div>`
      + `<div class="kpi-card kpi-accent"><div class="kpi-label">Active Pipeline</div><div class="kpi-value">${escapeHtml(formatCents(roi.activeRecoverableCents, ws.currency))}</div><div class="kpi-note">Open + Disputed</div></div>`
      + `<div class="kpi-card"><div class="kpi-label">Contingency Saved*</div><div class="kpi-value">${escapeHtml(formatCents(roi.contingencyFeeSavedCents, ws.currency))}</div><div class="kpi-note">[Estimate] @ ${escapeHtml(roi.benchmarkContingencyPct)}%</div></div>`
      + `<div class="kpi-card"><div class="kpi-label">Payback Multiple*</div><div class="kpi-value">${roi.paybackMultiple === null ? '—' : `${escapeHtml(roi.paybackMultiple)}×`}</div><div class="kpi-note">vs. ${escapeHtml(formatCents(roi.subscriptionAnnualizedCents, ws.currency))}/yr flat fee*</div></div>`
      + `</section>`;

    const statusRows = [
      ['OPEN', 'Open Recoverable', roi.openCount, roi.openCents],
      ['DISPUTED', 'Disputed Pipeline', roi.disputedCount, roi.disputedCents],
      ['CREDITED', 'Credited Cash', roi.creditedCount, roi.creditedCents],
      ['REJECTED', 'Rejected Claims', roi.rejectedCount, roi.rejectedCents],
      ['WAIVED', 'Waived Claims', roi.waivedCount, roi.waivedCents],
      ['EXPIRED', 'Expired / Forfeited', roi.forfeitedCount, roi.forfeitedCents],
    ].map(([st, lbl, cnt, cents]) => `<tr>`
      + `<td>${renderStatusBadge(String(st))}</td>`
      + `<td>${escapeHtml(lbl)}</td>`
      + `<td class="num">${cnt}</td>`
      + `<td class="num">${escapeHtml(formatCents(Number(cents), ws.currency))}</td>`
      + `<td class="num">${escapeHtml(formatPctRatio(Number(cents), roi.totalIdentifiedCents))}</td>`
      + `</tr>`).join('');

    const trendHtml = monthlyTrend.length === 0 ? '' : `<section class="section-card print-card"><h2 class="section-title">Monthly Recovery Trend</h2>`
      + `<div class="table-wrap"><table class="ledger"><thead><tr><th>Month</th><th class="num">Billed</th><th class="num">Variance</th><th class="num">Error %</th><th class="num">Credited</th><th class="num">Findings</th></tr></thead><tbody>`
      + monthlyTrend.map((m) => `<tr><td class="mono">${escapeHtml(m.month)}</td><td class="num">${escapeHtml(formatCents(m.billedCents, ws.currency))}</td><td class="num">${escapeHtml(formatCents(m.varianceCents, ws.currency))}</td><td class="num">${escapeHtml(formatPctRatio(m.varianceCents, m.billedCents))}</td><td class="num">${escapeHtml(formatCents(m.creditedCents, ws.currency))}</td><td class="num">${m.findingsCount}</td></tr>`).join('')
      + `</tbody></table></div></section>`;

    contentSections = kpiHtml
      + renderRoiChartHtml(roi, ws.currency, 'roi-cmp')
      + `<section class="section-card print-card"><h2 class="section-title">Disposition Lifecycle Ledger (REC-TRACK)</h2>`
      + `<div class="table-wrap"><table class="ledger"><thead><tr><th>Status</th><th>Bucket</th><th class="num">Findings</th><th class="num">Amount</th><th class="num">Share</th></tr></thead><tbody>${statusRows}`
      + `<tr class="row-total"><td colspan="2">Total Identified (Modules 1–7)</td><td class="num">${roi.totalCount}</td><td class="num">${escapeHtml(formatCents(roi.totalIdentifiedCents, ws.currency))}</td><td class="num">100.00%</td></tr>`
      + `</tbody></table></div>`
      + `<p class="methodology-note">*Contingency benchmark (${escapeHtml(roi.benchmarkContingencyPct)}%, reflecting the observed 35%–50% incumbent range) and annualized flat subscription (${escapeHtml(formatCents(roi.subscriptionAnnualizedCents, ws.currency))}/yr, ${escapeHtml(subCost.tierLabel)}) are [Estimate] comparison figures. Net savings vs. contingency: <strong class="mono">${escapeHtml(formatCents(roi.netSavingsVsContingencyCents, ws.currency))}</strong>.</p>`
      + `</section>`
      + trendHtml
      + renderRuleBarChartHtml(byRule, ws.currency, branding.accentHex, 'roi-rule');
  }

  const titlePrefix = ws.isDemo ? `[${DEMO_BANNER_TEXT}] ` : '';
  const html = wrapStandaloneHtml({
    title: `${titlePrefix}${reportTitle} — ${branding.companyName}`,
    workspace: ws,
    branding,
    bodyHtml: headerHtml + contentSections,
    stampText: `${reportType.toUpperCase()} REPORT · As-of ${asOfDate} · ${findings.length} finding(s)`,
  });

  return makeArtifact(html, 'html', `${baseFilename}.html`);
}
