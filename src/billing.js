/**
 * FreightParity — Entitlements, Dodo Payments Webhooks & Offline Ed25519 Licenses
 *
 * Powered exclusively by Dodo Payments (UPI / UPI AutoPay in India, global cards & tax/VAT/GST).
 * Pure ESM, zero external runtime dependencies. Uses built-in node:crypto only.
 * Matches docs/ARCHITECTURE.md §7.6 and docs/SECURITY.md §13.
 */

import crypto from 'node:crypto';
import { AppError, PRICING_TIERS, loadConfig } from './config.js';
import { BILLING_PROVIDERS, DISCLAIMERS, SUPPORTED_CURRENCIES } from './contracts.js';
import { newId, nowIso, rowToObj, rowsToArr, withTransaction } from './db.js';

const MS_PER_DAY = 86_400_000;
const GRACE_PERIOD_DAYS = 7;
const GRACE_PERIOD_MS = GRACE_PERIOD_DAYS * MS_PER_DAY;
const MAX_LICENSE_KEY_LENGTH = 8192;
const MAX_LICENSE_PAYLOAD_BYTES = 4096;
const ED25519_SIGNATURE_BYTES = 64;
const HMAC_SHA256_BYTES = 32;
const DEFAULT_DODO_TOLERANCE_SECONDS = 300;
const DODO_API_BASE = 'https://live.dodopayments.com';
const MAX_COMPANY_NAME_LENGTH = 160;
const MAX_TAX_ID_LENGTH = 64;

const VALID_ALL_TIERS = new Set(['free_preview', 'audit_pack', 'starter', 'growth', 'agency']);
const VALID_LICENSE_TIERS = new Set(['audit_pack', 'starter', 'growth', 'agency']);
const VALID_INTERVALS = new Set(['monthly', 'annual', 'one_time']);
const VALID_PROVIDERS = new Set(BILLING_PROVIDERS);
const VALID_CURRENCIES = new Set(SUPPORTED_CURRENCIES);
const VALID_CAPABILITIES = new Set([
  'export',
  'edi210',
  'white_label',
  'cli_cron',
  'agency_rollup',
  'add_workspace',
  'add_vendor',
]);

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const BASE64_STD_OR_URL_RE = /^[A-Za-z0-9+/_-]{43}={0,2}$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const DIGITS_RE = /^\d+$/;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const PLACEHOLDER_SECRETS = new Set([
  'changeme',
  'change-me',
  'change_me',
  'placeholder',
  'your_secret_here',
  'replace_me',
  'todo',
]);

const DODO_HANDLED_EVENTS = new Set([
  'payment.succeeded',
  'payment.failed',
  'payment.refunded',
  'refund.succeeded',
  'subscription.active',
  'subscription.created',
  'subscription.updated',
  'subscription.renewed',
  'subscription.plan_changed',
  'subscription.payment_failed',
  'subscription.on_hold',
  'subscription.past_due',
  'subscription.cancelled',
  'subscription.canceled',
  'subscription.expired',
  'subscription.refunded',
]);

/**
 * Return true if a provider secret or API key is meaningfully configured (non-empty, non-placeholder).
 * @param {unknown} raw
 * @returns {boolean}
 */
function isConfiguredSecret(raw) {
  if (typeof raw !== 'string') {
    return false;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_SECRETS.has(lower)) {
    return false;
  }
  return true;
}

/**
 * Parse JSON safely while rejecting prototype-pollution keys.
 * @param {string} text
 * @returns {unknown}
 */
function safeJsonParse(text) {
  return JSON.parse(text, (key, value) => {
    if (FORBIDDEN_JSON_KEYS.has(key)) {
      return undefined;
    }
    return value;
  });
}

/**
 * Compute lowercase SHA-256 hex digest of a Buffer or UTF-8 string.
 * @param {Buffer | string} input
 * @returns {string}
 */
function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/**
 * Convert an input buffer/string to a Buffer without re-serializing JSON.
 * @param {Buffer | Uint8Array | string} rawBody
 * @returns {Buffer}
 */
function toRawBuffer(rawBody) {
  if (Buffer.isBuffer(rawBody)) {
    return rawBody;
  }
  if (rawBody instanceof Uint8Array) {
    return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  }
  return Buffer.from(String(rawBody ?? ''), 'utf8');
}

/**
 * Parse an ISO-8601 timestamp or YYYY-MM-DD date into epoch milliseconds.
 * Date-only values resolve to the end of that UTC calendar day for expiry checks.
 * @param {unknown} raw
 * @param {{ endOfDayIfDateOnly?: boolean }} [opts]
 * @returns {number | null}
 */
function parseTimestampMs(raw, opts = {}) {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const dateOnlyMatch = ISO_DATE_ONLY_RE.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number.parseInt(dateOnlyMatch[1], 10);
    const month = Number.parseInt(dateOnlyMatch[2], 10);
    const day = Number.parseInt(dateOnlyMatch[3], 10);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year
      || check.getUTCMonth() !== month - 1
      || check.getUTCDate() !== day
    ) {
      return null;
    }
    if (opts.endOfDayIfDateOnly) {
      return Date.UTC(year, month - 1, day, 23, 59, 59, 999);
    }
    return Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Parse a YYYY-MM-DD business date prefix into UTC midnight epoch ms.
 * @param {unknown} raw
 * @returns {{ iso: string, ms: number } | null}
 */
function parseUtcDateOnly(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const match = ISO_DATE_PREFIX_RE.exec(raw.trim());
  if (!match) {
    return null;
  }
  const iso = match[1];
  const ms = parseTimestampMs(iso, { endOfDayIfDateOnly: false });
  if (ms === null) {
    return null;
  }
  return { iso, ms };
}

/**
 * Return true if an expiry/period_end string is strictly expired relative to nowMs.
 * Null/undefined/empty values are treated as non-expiring (perpetual).
 * @param {string | null | undefined} expiresAt
 * @param {number} nowMs
 * @returns {boolean}
 */
function isExpired(expiresAt, nowMs) {
  if (expiresAt === null || expiresAt === undefined || String(expiresAt).trim() === '') {
    return false;
  }
  const expMs = parseTimestampMs(String(expiresAt), { endOfDayIfDateOnly: true });
  if (expMs === null) {
    return true;
  }
  return expMs <= nowMs;
}

/**
 * Convert a Unix epoch seconds value into an ISO-8601 UTC timestamp string.
 * @param {unknown} epochSeconds
 * @returns {string | null}
 */
function unixSecondsToIso(epochSeconds) {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds) || epochSeconds <= 0) {
    return null;
  }
  return new Date(Math.floor(epochSeconds) * 1000).toISOString();
}

/**
 * Validate and normalize an optional HTTP(S) checkout link URL.
 * @param {unknown} raw
 * @returns {string | null}
 */
function normalizeConfiguredCheckoutUrl(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Validate an optional trimmed metadata string (companyName / taxId — never required).
 * @param {unknown} raw
 * @param {number} maxLength
 * @param {string} fieldName
 * @returns {string | null}
 */
function normalizeOptionalBillingField(raw, maxLength, fieldName) {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, `${fieldName} must be a string when provided.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > maxLength || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AppError('VALIDATION_ERROR', 400, `${fieldName} must be at most ${maxLength} printable characters.`);
  }
  return trimmed;
}

/**
 * Read a header value case-insensitively from a headers object.
 * @param {Record<string, unknown> | null | undefined} headers
 * @param {string} name
 * @returns {string | undefined}
 */
function getHeaderValue(headers, name) {
  if (!headers || typeof headers !== 'object') {
    return undefined;
  }
  const lower = name.toLowerCase();
  let val = headers[lower];
  if (val === undefined) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) {
        val = headers[key];
        break;
      }
    }
  }
  if (Array.isArray(val)) {
    return val.length > 0 && typeof val[0] === 'string' ? val[0] : undefined;
  }
  return typeof val === 'string' ? val : undefined;
}

/**
 * Inspect SQLite table schema column names without throwing if table is missing.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} tableName
 * @returns {Set<string>}
 */
function getTableColumns(db, tableName) {
  try {
    const rows = rowsToArr(db.prepare(`PRAGMA table_info(${tableName})`).all());
    return new Set(rows.map((r) => String(r.name)));
  } catch {
    return new Set();
  }
}

/**
 * Return SQLite CREATE TABLE DDL text if present.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} tableName
 * @returns {string | null}
 */
function getTableSql(db, tableName) {
  try {
    const row = rowToObj(
      db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName),
    );
    return row && typeof row.sql === 'string' ? row.sql : null;
  } catch {
    return null;
  }
}

/**
 * Check whether a webhook `(provider, eventId)` has already been processed,
 * preferring `processed_webhooks` and falling back to `webhook_events`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} provider
 * @param {string} eventId
 * @returns {boolean}
 */
function hasProcessedWebhook(db, provider, eventId) {
  const pwCols = getTableColumns(db, 'processed_webhooks');
  if (pwCols.has('event_id')) {
    const row = pwCols.has('provider')
      ? rowToObj(db.prepare('SELECT 1 AS hit FROM processed_webhooks WHERE provider = ? AND event_id = ? LIMIT 1').get(provider, eventId))
      : rowToObj(db.prepare('SELECT 1 AS hit FROM processed_webhooks WHERE event_id = ? LIMIT 1').get(eventId));
    if (row) {
      return true;
    }
  }

  const weSql = getTableSql(db, 'webhook_events');
  if (weSql) {
    const allowsProvider = provider !== 'dodo' || /'dodo'/i.test(weSql);
    if (allowsProvider) {
      const dup = rowToObj(
        db.prepare('SELECT id FROM webhook_events WHERE provider = ? AND event_id = ? LIMIT 1').get(provider, eventId),
      );
      if (dup) {
        return true;
      }
    } else {
      const dupAudit = rowToObj(
        db.prepare("SELECT id FROM audit_events WHERE action = 'webhook.dodo_recorded' AND entity_id = ? LIMIT 1").get(eventId),
      );
      if (dupAudit) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Record a processed webhook idempotently in `processed_webhooks`, falling back to `webhook_events`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {'dodo'} provider
 * @param {string} eventId
 * @param {string} eventType
 * @param {'processed' | 'ignored' | 'failed'} status
 * @param {string} payloadSha256
 */
function recordProcessedWebhook(db, provider, eventId, eventType, status, payloadSha256) {
  const ts = nowIso();
  const pwCols = getTableColumns(db, 'processed_webhooks');
  if (pwCols.has('event_id')) {
    /** @type {Array<[string, unknown]>} */
    const entries = [];
    if (pwCols.has('id')) entries.push(['id', newId('wh')]);
    if (pwCols.has('provider')) entries.push(['provider', provider]);
    entries.push(['event_id', eventId]);
    if (pwCols.has('event_type')) entries.push(['event_type', eventType]);
    if (pwCols.has('status')) entries.push(['status', status]);
    if (pwCols.has('payload_sha256')) entries.push(['payload_sha256', payloadSha256]);
    else if (pwCols.has('payload_hash')) entries.push(['payload_hash', payloadSha256]);
    if (pwCols.has('processed_at')) entries.push(['processed_at', ts]);
    if (pwCols.has('received_at')) entries.push(['received_at', ts]);
    if (pwCols.has('created_at')) entries.push(['created_at', ts]);

    const colNames = entries.map(([col]) => col).join(', ');
    const placeholders = entries.map(() => '?').join(', ');
    const values = entries.map(([, val]) => val);
    db.prepare(`INSERT INTO processed_webhooks (${colNames}) VALUES (${placeholders})`).run(...values);
    return;
  }

  const weSql = getTableSql(db, 'webhook_events');
  const allowsProvider = Boolean(weSql) && (provider !== 'dodo' || /'dodo'/i.test(weSql));
  if (allowsProvider) {
    db.prepare(
      `INSERT INTO webhook_events (id, provider, event_id, event_type, status, payload_sha256, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(newId('wh'), provider, eventId, eventType, status, payloadSha256, ts);
    return;
  }

  recordBillingAuditEvent(db, {
    userId: null,
    action: 'webhook.dodo_recorded',
    entityType: 'webhook',
    entityId: eventId,
    meta: { provider, eventType, status, payloadSha256 },
  });
}

/**
 * Revoke active license flags on `licenses` rows when a subscription downgrades past grace.
 * Only touches flag columns that exist in the active schema (`active`, `revoked_at`, `status`).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {string} ts
 */
function revokeUserActiveLicenses(db, userId, ts) {
  const licCols = getTableColumns(db, 'licenses');
  /** @type {string[]} */
  const sets = [];
  /** @type {unknown[]} */
  const params = [];
  if (licCols.has('active')) {
    sets.push('active = 0');
  }
  if (licCols.has('revoked_at')) {
    sets.push('revoked_at = ?');
    params.push(ts);
  }
  if (licCols.has('status')) {
    sets.push("status = 'revoked'");
  }
  if (sets.length === 0) {
    return;
  }
  params.push(userId);
  db.prepare(`UPDATE licenses SET ${sets.join(', ')} WHERE user_id = ?`).run(...params);
}

/**
 * Transition an entitlement into `'past_due'` with a 7-day `grace_until` deadline
 * (preserving an existing future `grace_until` so retries do not extend grace indefinitely).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {Record<string, unknown> | null} existingEnt
 * @param {string} action
 * @param {Record<string, unknown>} meta
 * @returns {string} graceUntil ISO string
 */
function markEntitlementPastDue(db, userId, existingEnt, action, meta) {
  const nowMs = Date.now();
  const ts = new Date(nowMs).toISOString();
  const existingGrace = existingEnt && typeof existingEnt.grace_until === 'string'
    ? existingEnt.grace_until.trim()
    : '';
  const existingGraceMs = existingGrace ? parseTimestampMs(existingGrace, { endOfDayIfDateOnly: true }) : null;
  const graceUntil = existingGraceMs !== null && existingGraceMs > nowMs
    ? existingGrace
    : new Date(nowMs + GRACE_PERIOD_MS).toISOString();

  const entCols = getTableColumns(db, 'entitlements');
  if (entCols.has('grace_until')) {
    db.prepare(
      `UPDATE entitlements
       SET status = 'past_due', grace_until = ?, updated_at = ?
       WHERE user_id = ?`,
    ).run(graceUntil, ts, userId);
  } else {
    db.prepare(
      `UPDATE entitlements
       SET status = 'past_due', updated_at = ?
       WHERE user_id = ?`,
    ).run(ts, userId);
  }

  recordBillingAuditEvent(db, {
    userId,
    action,
    entityType: 'entitlement',
    entityId: userId,
    meta: { ...meta, status: 'past_due', graceUntil },
  });
  return graceUntil;
}

/**
 * Cleanly downgrade a user to `'free_preview'` on cancel/expire/refund and revoke
 * active license flags once past grace (or immediately on explicit cancel/refund/expiry).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {'canceled' | 'expired'} status
 * @param {string} periodEnd
 * @param {string} action
 * @param {Record<string, unknown>} meta
 * @param {{ existingEnt?: Record<string, unknown> | null, immediateRevoke?: boolean }} [opts={}]
 */
function downgradeEntitlementToFree(db, userId, status, periodEnd, action, meta, opts = {}) {
  const nowMs = Date.now();
  const ts = new Date(nowMs).toISOString();
  const entCols = getTableColumns(db, 'entitlements');

  if (entCols.has('grace_until')) {
    db.prepare(
      `UPDATE entitlements
       SET tier_id = 'free_preview', status = ?, period_end = ?, grace_until = NULL, updated_at = ?
       WHERE user_id = ?`,
    ).run(status, periodEnd, ts, userId);
  } else {
    db.prepare(
      `UPDATE entitlements
       SET tier_id = 'free_preview', status = ?, period_end = ?, updated_at = ?
       WHERE user_id = ?`,
    ).run(status, periodEnd, ts, userId);
  }

  const existingGrace = opts.existingEnt && typeof opts.existingEnt.grace_until === 'string'
    ? opts.existingEnt.grace_until.trim()
    : '';
  const graceMs = existingGrace ? parseTimestampMs(existingGrace, { endOfDayIfDateOnly: true }) : null;
  const isPastGrace = opts.immediateRevoke === true || graceMs === null || graceMs <= nowMs;

  if (isPastGrace) {
    revokeUserActiveLicenses(db, userId, ts);
  }

  recordBillingAuditEvent(db, {
    userId,
    action,
    entityType: 'entitlement',
    entityId: userId,
    meta: { ...meta, downgradedTo: 'free_preview', status, licensesRevoked: isPastGrace },
  });
}

/**
 * Append query parameters to a hosted checkout link URL safely.
 * @param {string} baseUrl
 * @param {Record<string, string | null | undefined>} params
 * @returns {string}
 */
function buildCheckoutLinkUrl(baseUrl, params) {
  const parsed = new URL(baseUrl);
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'string' && v.length > 0) {
      parsed.searchParams.set(k, v);
    }
  }
  return parsed.toString();
}

/**
 * Format a licenses database row into a public camelCase LicenseDto (no raw key or fingerprint).
 * Honors optional `active`, `revoked_at`, and `status` flag columns when present.
 * @param {Record<string, unknown>} row
 * @param {number} nowMs
 */
function formatLicenseRow(row, nowMs) {
  const expiresAt = row.expires_at === null || row.expires_at === undefined ? null : String(row.expires_at);
  const flaggedInactive = ('active' in row && row.active !== undefined && row.active !== null && Number(row.active) === 0)
    || ('revoked_at' in row && typeof row.revoked_at === 'string' && row.revoked_at.trim().length > 0)
    || ('status' in row && typeof row.status === 'string' && row.status.trim().toLowerCase() !== 'active');
  return {
    id: String(row.id),
    userId: String(row.user_id),
    keyPreview: String(row.key_preview),
    tierId: String(row.tier_id),
    issuedToEmail: String(row.issued_to_email),
    maxWorkspaces: typeof row.max_workspaces === 'number' ? row.max_workspaces : null,
    issuedAt: String(row.issued_at),
    expiresAt,
    exp: expiresAt,
    activatedAt: String(row.activated_at),
    active: !flaggedInactive && !isExpired(expiresAt, nowMs),
  };
}

/**
 * Build billing provider readiness flags from config without leaking any secret values.
 * Powered exclusively by Dodo Payments (UPI / UPI AutoPay in India, global cards & tax/VAT/GST).
 * @param {ReturnType<typeof loadConfig> & Record<string, any>} cfg
 */
function getProviderReadiness(cfg) {
  const dodoCheckoutUrl = normalizeConfiguredCheckoutUrl(cfg.dodoCheckoutUrl);
  const dodoWebhookEnabled = isConfiguredSecret(cfg.dodoWebhookSecret);
  const dodoApiEnabled = isConfiguredSecret(cfg.dodoApiKey)
    && Boolean(cfg.dodoProductIds && Object.keys(cfg.dodoProductIds).length > 0);
  const dodoCheckoutEnabled = Boolean(dodoCheckoutUrl) || dodoApiEnabled;

  return {
    dodoEnabled: dodoCheckoutEnabled,
    dodoWebhookEnabled,
    dodoCheckoutUrl,
    recommendedProviders: ['dodo'],
    entityRequirement: 'none',
    optionalBillingFields: ['companyName', 'taxId'],
    offlineLicenseEnabled: true,
    disclaimers: {
      automatedEstimate: DISCLAIMERS.automatedEstimate,
      asIsNoSla: DISCLAIMERS.asIsNoSla,
    },
  };
}

/**
 * Resolve tierId and billingInterval from a configured price/variant map key.
 * Supports `<tierId>_<interval>` (e.g. `starter_monthly`, `audit_pack_one_time`) or bare `<tierId>`.
 * @param {string} mapKey
 * @returns {{ tierId: string, interval: 'monthly' | 'annual' | 'one_time' | null } | null}
 */
function parsePriceMapKey(mapKey) {
  if (typeof mapKey !== 'string') {
    return null;
  }
  const normalized = mapKey.trim().toLowerCase();
  for (const interval of VALID_INTERVALS) {
    const suffix = `_${interval}`;
    if (normalized.endsWith(suffix)) {
      const tierId = normalized.slice(0, -suffix.length);
      if (VALID_LICENSE_TIERS.has(tierId)) {
        return { tierId, interval };
      }
    }
  }
  if (VALID_LICENSE_TIERS.has(normalized)) {
    return {
      tierId: normalized,
      interval: normalized === 'audit_pack' ? 'one_time' : null,
    };
  }
  return null;
}

/**
 * Reverse-map a provider price or variant ID back to `{ tierId, interval }`.
 * @param {Record<string, string> | undefined} idMap
 * @param {unknown} externalId
 * @returns {{ tierId: string, interval: 'monthly' | 'annual' | 'one_time' | null } | null}
 */
function lookupTierFromPriceMap(idMap, externalId) {
  if (!idMap || typeof idMap !== 'object' || externalId === undefined || externalId === null) {
    return null;
  }
  const target = String(externalId).trim();
  if (!target) {
    return null;
  }
  for (const [key, val] of Object.entries(idMap)) {
    if (String(val).trim() === target) {
      return parsePriceMapKey(key);
    }
  }
  return null;
}

/**
 * Compare two maxWorkspaces caps where null means unlimited (Infinity).
 * @param {number | null} a
 * @param {number | null} b
 * @returns {number} positive if a > b, negative if a < b, 0 if equal
 */
function compareMaxWorkspaces(a, b) {
  const numA = a === null || a === undefined ? Infinity : a;
  const numB = b === null || b === undefined ? Infinity : b;
  if (numA === numB) {
    return 0;
  }
  return numA > numB ? 1 : -1;
}

/**
 * Record an append-only billing/license event in audit_events (never logs raw secrets/keys).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ userId?: string | null, action: string, entityType: string, entityId?: string | null, meta?: Record<string, unknown> }} entry
 */
function recordBillingAuditEvent(db, entry) {
  db.prepare(
    `INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId('evt'),
    entry.userId ?? null,
    entry.action,
    entry.entityType,
    entry.entityId ?? null,
    JSON.stringify(entry.meta ?? {}),
    nowIso(),
  );
}

/**
 * Upsert a user's entitlement record atomically.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   userId: string,
 *   tierId: string,
 *   source: 'default' | 'dodo' | 'license',
 *   status: 'active' | 'past_due' | 'canceled' | 'expired',
 *   billingInterval: 'monthly' | 'annual' | 'one_time' | null,
 *   externalCustomerId?: string | null,
 *   externalSubscriptionId?: string | null,
 *   periodStart?: string | null,
 *   periodEnd?: string | null,
 *   graceUntil?: string | null,
 * }} input
 */
function upsertEntitlementRow(db, input) {
  const ts = nowIso();
  const entCols = getTableColumns(db, 'entitlements');
  if (entCols.has('grace_until')) {
    db.prepare(
      `INSERT INTO entitlements (
         id, user_id, tier_id, source, status, billing_interval,
         external_customer_id, external_subscription_id, period_start, period_end, grace_until, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         tier_id = excluded.tier_id,
         source = excluded.source,
         status = excluded.status,
         billing_interval = COALESCE(excluded.billing_interval, entitlements.billing_interval),
         external_customer_id = COALESCE(excluded.external_customer_id, entitlements.external_customer_id),
         external_subscription_id = COALESCE(excluded.external_subscription_id, entitlements.external_subscription_id),
         period_start = COALESCE(excluded.period_start, entitlements.period_start),
         period_end = excluded.period_end,
         grace_until = excluded.grace_until,
         updated_at = excluded.updated_at`,
    ).run(
      newId('ent'),
      input.userId,
      input.tierId,
      input.source,
      input.status,
      input.billingInterval ?? null,
      input.externalCustomerId ?? null,
      input.externalSubscriptionId ?? null,
      input.periodStart ?? null,
      input.periodEnd ?? null,
      input.graceUntil ?? null,
      ts,
    );
    return;
  }

  db.prepare(
    `INSERT INTO entitlements (
       id, user_id, tier_id, source, status, billing_interval,
       external_customer_id, external_subscription_id, period_start, period_end, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       tier_id = excluded.tier_id,
       source = excluded.source,
       status = excluded.status,
       billing_interval = COALESCE(excluded.billing_interval, entitlements.billing_interval),
       external_customer_id = COALESCE(excluded.external_customer_id, entitlements.external_customer_id),
       external_subscription_id = COALESCE(excluded.external_subscription_id, entitlements.external_subscription_id),
       period_start = COALESCE(excluded.period_start, entitlements.period_start),
       period_end = excluded.period_end,
       updated_at = excluded.updated_at`,
  ).run(
    newId('ent'),
    input.userId,
    input.tierId,
    input.source,
    input.status,
    input.billingInterval ?? null,
    input.externalCustomerId ?? null,
    input.externalSubscriptionId ?? null,
    input.periodStart ?? null,
    input.periodEnd ?? null,
    ts,
  );
}

/**
 * Compute effective entitlements for a user by picking the highest active non-expired tier
 * across the `entitlements` table and active `licenses` rows, along with live usage and
 * billing provider readiness flags.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {ReturnType<typeof loadConfig> | null} [config]
 */
export function getEntitlements(db, userId, config = null) {
  if (!userId || typeof userId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'userId is required to compute entitlements.');
  }

  const cfg = config || loadConfig();
  const nowMs = Date.now();

  const entRow = rowToObj(
    db.prepare('SELECT * FROM entitlements WHERE user_id = ?').get(userId),
  );
  const licenseRows = rowsToArr(
    db.prepare('SELECT * FROM licenses WHERE user_id = ? ORDER BY activated_at DESC').all(userId),
  );

  let effectiveTierId = 'free_preview';
  let effectiveRank = PRICING_TIERS.free_preview.rank;
  let effectiveSource = 'default';
  let effectiveStatus = 'active';
  let effectiveBillingInterval = null;
  let effectivePeriodStart = null;
  let effectivePeriodEnd = null;
  let effectiveGraceUntil = null;
  let inGracePeriod = false;
  let effectiveMaxWorkspaces = PRICING_TIERS.free_preview.maxWorkspaces;

  if (entRow && VALID_ALL_TIERS.has(String(entRow.tier_id))) {
    const entTierId = String(entRow.tier_id);
    const entTierDef = PRICING_TIERS[entTierId];
    const entPeriodEnd = entRow.period_end === null || entRow.period_end === undefined
      ? null
      : String(entRow.period_end);
    const entGraceUntil = entRow.grace_until === null || entRow.grace_until === undefined
      ? null
      : String(entRow.grace_until).trim() || null;
    const graceMs = entGraceUntil ? parseTimestampMs(entGraceUntil, { endOfDayIfDateOnly: true }) : null;
    const entInGrace = entRow.status === 'past_due' && graceMs !== null && graceMs > nowMs;
    const entIsActive = entRow.status === 'active' && !isExpired(entPeriodEnd, nowMs);

    if ((entIsActive || entInGrace) && entTierDef.rank >= effectiveRank) {
      effectiveTierId = entTierId;
      effectiveRank = entTierDef.rank;
      effectiveSource = String(entRow.source || 'default');
      effectiveStatus = entInGrace ? 'past_due' : 'active';
      effectiveBillingInterval = entRow.billing_interval ?? null;
      effectivePeriodStart = entRow.period_start ?? null;
      effectivePeriodEnd = entPeriodEnd;
      effectiveGraceUntil = entGraceUntil;
      inGracePeriod = entInGrace;
      effectiveMaxWorkspaces = entTierDef.maxWorkspaces;
    } else if (!entIsActive && !entInGrace && entRow.status) {
      effectiveStatus = entRow.status === 'active' && isExpired(entPeriodEnd, nowMs)
        ? 'expired'
        : (entRow.status === 'past_due' ? 'expired' : String(entRow.status));
      effectivePeriodStart = entRow.period_start ?? null;
      effectivePeriodEnd = entPeriodEnd;
      effectiveGraceUntil = entGraceUntil;
    }
  }

  /** @type {ReturnType<typeof formatLicenseRow>[]} */
  const allLicenses = [];
  /** @type {ReturnType<typeof formatLicenseRow>[]} */
  const activeLicenses = [];

  for (const row of licenseRows) {
    const dto = formatLicenseRow(row, nowMs);
    allLicenses.push(dto);

    if (!dto.active || !VALID_LICENSE_TIERS.has(dto.tierId)) {
      continue;
    }
    activeLicenses.push(dto);

    const licTierDef = PRICING_TIERS[dto.tierId];
    const licMaxWs = dto.maxWorkspaces !== null && Number.isInteger(dto.maxWorkspaces) && dto.maxWorkspaces >= 1
      ? dto.maxWorkspaces
      : licTierDef.maxWorkspaces;

    if (licTierDef.rank > effectiveRank) {
      effectiveTierId = dto.tierId;
      effectiveRank = licTierDef.rank;
      effectiveSource = 'license';
      effectiveStatus = 'active';
      effectiveBillingInterval = dto.tierId === 'audit_pack' ? 'one_time' : null;
      effectivePeriodStart = dto.issuedAt;
      effectivePeriodEnd = dto.expiresAt;
      effectiveMaxWorkspaces = licMaxWs;
    } else if (licTierDef.rank === effectiveRank && effectiveRank > 0) {
      if (compareMaxWorkspaces(licMaxWs, effectiveMaxWorkspaces) > 0) {
        effectiveMaxWorkspaces = licMaxWs;
        effectiveSource = 'license';
        effectiveStatus = 'active';
        effectivePeriodStart = dto.issuedAt;
        effectivePeriodEnd = dto.expiresAt;
      } else if (effectiveSource === 'license' && compareMaxWorkspaces(licMaxWs, effectiveMaxWorkspaces) === 0) {
        const curPerpetual = effectivePeriodEnd === null;
        const candPerpetual = dto.expiresAt === null;
        if (!curPerpetual && candPerpetual) {
          effectivePeriodEnd = null;
        } else if (!curPerpetual && !candPerpetual) {
          const curMs = parseTimestampMs(effectivePeriodEnd, { endOfDayIfDateOnly: true }) ?? 0;
          const candMs = parseTimestampMs(dto.expiresAt, { endOfDayIfDateOnly: true }) ?? 0;
          if (candMs > curMs) {
            effectivePeriodEnd = dto.expiresAt;
          }
        }
      }
    }
  }

  const tierDef = PRICING_TIERS[effectiveTierId];

  const workspaceRows = rowsToArr(
    db.prepare('SELECT id, is_demo FROM workspaces WHERE owner_user_id = ?').all(userId),
  );
  const nonDemoWorkspacesCount = workspaceRows.filter((ws) => Number(ws.is_demo) !== 1).length;

  /** @type {Record<string, number>} */
  const vendorsByWorkspace = {};
  if (workspaceRows.length > 0) {
    const vendorCountRows = rowsToArr(
      db.prepare(
        `SELECT v.workspace_id, COUNT(*) AS cnt
         FROM vendors v
         INNER JOIN workspaces w ON w.id = v.workspace_id
         WHERE w.owner_user_id = ? AND v.active = 1
         GROUP BY v.workspace_id`,
      ).all(userId),
    );
    const countMap = new Map();
    for (const row of vendorCountRows) {
      countMap.set(String(row.workspace_id), Number(row.cnt));
    }
    for (const ws of workspaceRows) {
      vendorsByWorkspace[String(ws.id)] = countMap.get(String(ws.id)) ?? 0;
    }
  }

  return {
    tierId: tierDef.tierId,
    label: tierDef.label,
    rank: tierDef.rank,
    source: effectiveSource,
    status: effectiveStatus,
    billingInterval: effectiveBillingInterval,
    periodStart: effectivePeriodStart,
    periodEnd: effectivePeriodEnd,
    graceUntil: effectiveGraceUntil,
    inGracePeriod,
    externalCustomerId: entRow && entRow.external_customer_id ? String(entRow.external_customer_id) : null,
    externalSubscriptionId: entRow && entRow.external_subscription_id ? String(entRow.external_subscription_id) : null,
    maxWorkspaces: effectiveMaxWorkspaces,
    maxVendorsPerWorkspace: tierDef.maxVendorsPerWorkspace,
    historyDays: tierDef.historyDays,
    edi210: tierDef.edi210,
    exports: tierDef.exports,
    whiteLabel: tierDef.whiteLabel,
    cliCron: tierDef.cliCron,
    agencyRollup: tierDef.agencyRollup,
    limits: {
      maxWorkspaces: effectiveMaxWorkspaces,
      maxVendorsPerWorkspace: tierDef.maxVendorsPerWorkspace,
      historyDays: tierDef.historyDays,
      edi210: tierDef.edi210,
      exports: tierDef.exports,
      whiteLabel: tierDef.whiteLabel,
      cliCron: tierDef.cliCron,
      agencyRollup: tierDef.agencyRollup,
    },
    usage: {
      workspacesCount: nonDemoWorkspacesCount,
      totalWorkspacesCount: workspaceRows.length,
      vendorsByWorkspace,
    },
    activeLicenses,
    licenses: allLicenses,
    providers: getProviderReadiness(cfg),
  };
}

/**
 * Enforce plan entitlements for a capability or resource cap.
 * Bypasses `'export'` strictly when `context.isDemo === true` (or when the verified
 * owned workspace has `is_demo === 1` and `context.isDemo` was omitted).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {'export' | 'edi210' | 'white_label' | 'cli_cron' | 'agency_rollup' | 'add_workspace' | 'add_vendor'} capability
 * @param {{ workspaceId?: string, isDemo?: boolean }} [context={}]
 */
export function assertEntitlement(db, userId, capability, context = {}) {
  if (!VALID_CAPABILITIES.has(capability)) {
    throw new AppError('VALIDATION_ERROR', 400, `Unknown entitlement capability: ${capability}`);
  }

  const ctx = context && typeof context === 'object' ? context : {};

  if (capability === 'export') {
    if (ctx.isDemo === true) {
      return;
    }
    if (ctx.isDemo === undefined && typeof ctx.workspaceId === 'string' && ctx.workspaceId.trim() !== '') {
      const ws = rowToObj(
        db.prepare('SELECT is_demo FROM workspaces WHERE id = ? AND owner_user_id = ?').get(ctx.workspaceId, userId),
      );
      if (ws && Number(ws.is_demo) === 1) {
        return;
      }
    }
  }

  const ent = getEntitlements(db, userId);

  switch (capability) {
    case 'export':
      if (!ent.limits.exports) {
        throw new AppError(
          'ENTITLEMENT_REQUIRED',
          403,
          'Exporting itemized dispute packets and reports requires the One-Time Audit Pack or an active paid plan.',
          { capability, currentTier: ent.tierId, requiredTier: 'audit_pack' },
        );
      }
      return;

    case 'edi210':
      if (!ent.limits.edi210) {
        throw new AppError(
          'ENTITLEMENT_REQUIRED',
          403,
          'X12 EDI-210 parsing requires Growth Multi-Site or Agency plan.',
          { capability, currentTier: ent.tierId, requiredTier: 'growth' },
        );
      }
      return;

    case 'cli_cron':
      if (!ent.limits.cliCron) {
        throw new AppError(
          'ENTITLEMENT_REQUIRED',
          403,
          'CLI cron monitoring requires Growth Multi-Site or Agency plan.',
          { capability, currentTier: ent.tierId, requiredTier: 'growth' },
        );
      }
      return;

    case 'white_label':
      if (!ent.limits.whiteLabel) {
        throw new AppError(
          'ENTITLEMENT_REQUIRED',
          403,
          'White-label branding and reports require the Agency plan.',
          { capability, currentTier: ent.tierId, requiredTier: 'agency' },
        );
      }
      return;

    case 'agency_rollup':
      if (!ent.limits.agencyRollup) {
        throw new AppError(
          'ENTITLEMENT_REQUIRED',
          403,
          'Cross-client agency rollup dashboard requires the Agency plan.',
          { capability, currentTier: ent.tierId, requiredTier: 'agency' },
        );
      }
      return;

    case 'add_workspace': {
      if (ctx.isDemo === true) {
        return;
      }
      const limit = ent.limits.maxWorkspaces;
      if (limit !== null && ent.usage.workspacesCount >= limit) {
        const requiredTier = ent.tierId === 'growth' || limit >= 3 ? 'agency' : 'growth';
        throw new AppError(
          'ENTITLEMENT_REQUIRED',
          403,
          `Workspace limit reached (${ent.usage.workspacesCount}/${limit}) on the ${ent.tierId} plan.`,
          {
            capability,
            currentTier: ent.tierId,
            requiredTier,
            limit,
            current: ent.usage.workspacesCount,
          },
        );
      }
      return;
    }

    case 'add_vendor': {
      const limit = ent.limits.maxVendorsPerWorkspace;
      if (limit === null) {
        return;
      }
      let activeCount = 0;
      if (typeof ctx.workspaceId === 'string' && ctx.workspaceId.trim() !== '') {
        const row = rowToObj(
          db.prepare(
            `SELECT COUNT(*) AS cnt
             FROM vendors v
             INNER JOIN workspaces w ON w.id = v.workspace_id
             WHERE v.workspace_id = ? AND w.owner_user_id = ? AND v.active = 1`,
          ).get(ctx.workspaceId, userId),
        );
        activeCount = row ? Number(row.cnt) : 0;
      } else {
        for (const cnt of Object.values(ent.usage.vendorsByWorkspace)) {
          if (cnt > activeCount) {
            activeCount = cnt;
          }
        }
      }
      if (activeCount >= limit) {
        throw new AppError(
          'ENTITLEMENT_REQUIRED',
          403,
          `Active vendor limit reached (${activeCount}/${limit}) on the ${ent.tierId} plan.`,
          {
            capability,
            currentTier: ent.tierId,
            requiredTier: 'growth',
            limit,
            current: activeCount,
          },
        );
      }
      return;
    }
  }
}

/**
 * Enforce invoice history lookback window on non-demo workspaces
 * (`free_preview`: 31 days, `audit_pack`: 90 days, `starter`/`growth`/`agency`: unlimited).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {string[]} invoiceDates
 * @param {{ isDemo?: boolean, workspaceId?: string }} [opts={}]
 */
export function assertHistoryWindow(db, userId, invoiceDates, opts = {}) {
  if (opts && opts.isDemo === true) {
    return;
  }

  const ent = getEntitlements(db, userId);
  const maxDays = ent.limits.historyDays;
  if (maxDays === null || maxDays === undefined) {
    return;
  }

  /** @type {string[]} */
  const candidateDates = Array.isArray(invoiceDates) ? [...invoiceDates] : [];

  if (opts && typeof opts.workspaceId === 'string' && opts.workspaceId.trim() !== '') {
    const existingRows = rowsToArr(
      db.prepare(
        `SELECT DISTINCT i.invoice_date
         FROM invoices i
         INNER JOIN workspaces w ON w.id = i.workspace_id
         WHERE i.workspace_id = ? AND w.owner_user_id = ?`,
      ).all(opts.workspaceId, userId),
    );
    for (const row of existingRows) {
      if (typeof row.invoice_date === 'string') {
        candidateDates.push(row.invoice_date);
      }
    }
  }

  let minEntry = null;
  let maxEntry = null;

  for (const raw of candidateDates) {
    const parsed = parseUtcDateOnly(raw);
    if (!parsed) {
      continue;
    }
    if (!minEntry || parsed.ms < minEntry.ms) {
      minEntry = parsed;
    }
    if (!maxEntry || parsed.ms > maxEntry.ms) {
      maxEntry = parsed;
    }
  }

  if (!minEntry || !maxEntry) {
    return;
  }

  const spanDays = Math.round((maxEntry.ms - minEntry.ms) / MS_PER_DAY);
  if (spanDays > maxDays) {
    const requiredTier = maxDays < 365 && spanDays <= 365 ? 'audit_pack' : 'starter';
    throw new AppError(
      'HISTORY_WINDOW_EXCEEDED',
      403,
      `Invoice date range (${spanDays} days: ${minEntry.iso} to ${maxEntry.iso}) exceeds the ${ent.tierId} limit of ${maxDays} days.`,
      {
        currentTier: ent.tierId,
        requiredTier,
        historyDaysLimit: maxDays,
        actualSpanDays: spanDays,
        earliestDate: minEntry.iso,
        latestDate: maxEntry.iso,
      },
    );
  }
}

/**
 * Generate an offline Ed25519-signed license key (`FP1.<payload_b64url>.<sig_b64url>`).
 * Vendor/CLI-only: never expose privateKeyPem over HTTP APIs.
 *
 * Mandatory expiry: `exp` (or `expiresAt` normalized to `exp`) MUST be a valid future ISO timestamp.
 * Perpetual `null` license keys are strictly rejected.
 *
 * @param {{
 *   tierId: string,
 *   email: string,
 *   maxWorkspaces?: number | null,
 *   issuedAt?: string,
 *   exp?: string,
 *   expiresAt?: string,
 *   lid?: string,
 * }} payloadInput
 * @param {string} privateKeyPem
 */
export function generateLicenseKey(payloadInput, privateKeyPem) {
  if (!payloadInput || typeof payloadInput !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'License payload object is required.');
  }
  if (typeof privateKeyPem !== 'string' || privateKeyPem.trim().length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'Ed25519 private key PEM is required.');
  }

  const tierId = typeof payloadInput.tierId === 'string' ? payloadInput.tierId.trim() : '';
  if (!VALID_LICENSE_TIERS.has(tierId)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid license tierId: ${tierId || '(empty)'}.`);
  }

  const email = typeof payloadInput.email === 'string' ? payloadInput.email.trim().toLowerCase() : '';
  if (!email || !email.includes('@')) {
    throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required for license generation.');
  }

  let maxWorkspaces;
  if (payloadInput.maxWorkspaces === undefined) {
    maxWorkspaces = PRICING_TIERS[tierId].maxWorkspaces;
  } else if (payloadInput.maxWorkspaces === null) {
    maxWorkspaces = null;
  } else if (
    typeof payloadInput.maxWorkspaces === 'number'
    && Number.isSafeInteger(payloadInput.maxWorkspaces)
    && payloadInput.maxWorkspaces >= 1
  ) {
    maxWorkspaces = payloadInput.maxWorkspaces;
  } else {
    throw new AppError('VALIDATION_ERROR', 400, 'maxWorkspaces must be null or a positive integer.');
  }

  const nowMs = Date.now();
  const issuedAtRaw = payloadInput.issuedAt !== undefined && payloadInput.issuedAt !== null && String(payloadInput.issuedAt).trim() !== ''
    ? String(payloadInput.issuedAt).trim()
    : new Date(nowMs).toISOString();
  const issuedAtMs = parseTimestampMs(issuedAtRaw);
  if (issuedAtMs === null) {
    throw new AppError('VALIDATION_ERROR', 400, 'issuedAt must be a valid ISO-8601 timestamp or YYYY-MM-DD date.');
  }
  const issuedAt = new Date(issuedAtMs).toISOString();

  const rawExpInput = payloadInput.exp !== undefined ? payloadInput.exp : payloadInput.expiresAt;
  if (rawExpInput === undefined || rawExpInput === null || (typeof rawExpInput === 'string' && rawExpInput.trim() === '')) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      'License key requires a valid future ISO-8601 exp timestamp (perpetual null keys are not allowed).',
      { reason: 'MISSING_EXP' },
    );
  }
  if (typeof rawExpInput !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'exp must be an ISO-8601 timestamp string.', { reason: 'MALFORMED' });
  }
  const expMs = parseTimestampMs(rawExpInput.trim(), { endOfDayIfDateOnly: true });
  if (expMs === null) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      'exp must be a valid ISO-8601 timestamp or YYYY-MM-DD date.',
      { reason: 'MALFORMED' },
    );
  }
  if (expMs <= nowMs || expMs <= issuedAtMs) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      'License exp timestamp must be strictly in the future and after issuedAt.',
      { reason: 'EXPIRED' },
    );
  }
  const exp = new Date(expMs).toISOString();

  const lid = typeof payloadInput.lid === 'string' && payloadInput.lid.trim().length > 0
    ? payloadInput.lid.trim()
    : newId('lic');

  let keyObject;
  try {
    keyObject = crypto.createPrivateKey({ key: privateKeyPem.replace(/\\n/g, '\n'), format: 'pem' });
  } catch {
    throw new AppError('VALIDATION_ERROR', 400, 'Invalid Ed25519 private key PEM.');
  }
  if (keyObject.asymmetricKeyType !== 'ed25519') {
    throw new AppError('VALIDATION_ERROR', 400, 'License signing key must be an Ed25519 private key.');
  }

  const payload = {
    v: 1,
    tierId,
    email,
    maxWorkspaces,
    issuedAt,
    exp,
    lid,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = Buffer.from(`FP1.${payloadB64}`, 'utf8');
  const sigBuf = crypto.sign(null, signingInput, keyObject);
  const sigB64 = sigBuf.toString('base64url');

  return {
    licenseKey: `FP1.${payloadB64}.${sigB64}`,
    payload,
  };
}

/**
 * Verify an offline Ed25519-signed license key (`FP1.<payload_b64url>.<sig_b64url>`).
 * Catches all malformed inputs and tampered signatures gracefully without throwing.
 * Strictly requires a valid future `exp` timestamp (rejects missing/null/empty with `'MISSING_EXP'`
 * and past/equal timestamps with `'EXPIRED'`).
 *
 * @param {string} licenseKey
 * @param {string} publicKeyPem
 * @param {{ nowIso?: string }} [opts={}]
 * @returns {{
 *   valid: boolean,
 *   payload?: { v: number, tierId: string, email: string, maxWorkspaces: number | null, issuedAt: string, exp: string, lid: string },
 *   reason?: 'MALFORMED' | 'BAD_SIGNATURE' | 'MISSING_EXP' | 'EXPIRED' | 'INVALID_TIER',
 * }}
 */
export function verifyLicenseKey(licenseKey, publicKeyPem, opts = {}) {
  if (typeof licenseKey !== 'string') {
    return { valid: false, reason: 'MALFORMED' };
  }
  const trimmed = licenseKey.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LICENSE_KEY_LENGTH) {
    return { valid: false, reason: 'MALFORMED' };
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== 'FP1') {
    return { valid: false, reason: 'MALFORMED' };
  }

  const [, payloadB64, sigB64] = parts;
  if (!BASE64URL_RE.test(payloadB64) || !BASE64URL_RE.test(sigB64)) {
    return { valid: false, reason: 'MALFORMED' };
  }

  let payloadBuf;
  let sigBuf;
  try {
    payloadBuf = Buffer.from(payloadB64, 'base64url');
    sigBuf = Buffer.from(sigB64, 'base64url');
  } catch {
    return { valid: false, reason: 'MALFORMED' };
  }

  if (
    payloadBuf.length === 0
    || payloadBuf.length > MAX_LICENSE_PAYLOAD_BYTES
    || sigBuf.length !== ED25519_SIGNATURE_BYTES
    || payloadBuf.toString('base64url') !== payloadB64
    || sigBuf.toString('base64url') !== sigB64
  ) {
    return { valid: false, reason: 'MALFORMED' };
  }

  let parsed;
  try {
    parsed = safeJsonParse(payloadBuf.toString('utf8'));
  } catch {
    return { valid: false, reason: 'MALFORMED' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'MALFORMED' };
  }

  if (typeof publicKeyPem !== 'string' || publicKeyPem.trim().length === 0) {
    return { valid: false, reason: 'BAD_SIGNATURE' };
  }

  let publicKeyObj;
  try {
    publicKeyObj = crypto.createPublicKey({ key: publicKeyPem.replace(/\\n/g, '\n'), format: 'pem' });
  } catch {
    return { valid: false, reason: 'BAD_SIGNATURE' };
  }
  if (publicKeyObj.asymmetricKeyType !== 'ed25519') {
    return { valid: false, reason: 'BAD_SIGNATURE' };
  }

  let signatureOk = false;
  try {
    const signingInput = Buffer.from(`FP1.${payloadB64}`, 'utf8');
    signatureOk = crypto.verify(null, signingInput, publicKeyObj, sigBuf);
  } catch {
    return { valid: false, reason: 'BAD_SIGNATURE' };
  }
  if (!signatureOk) {
    return { valid: false, reason: 'BAD_SIGNATURE' };
  }

  if (
    parsed.v !== 1
    || typeof parsed.email !== 'string'
    || parsed.email.trim().length === 0
    || typeof parsed.lid !== 'string'
    || parsed.lid.trim().length === 0
    || typeof parsed.issuedAt !== 'string'
    || parseTimestampMs(parsed.issuedAt) === null
  ) {
    return { valid: false, reason: 'MALFORMED' };
  }

  if (typeof parsed.tierId !== 'string' || !VALID_LICENSE_TIERS.has(parsed.tierId)) {
    return { valid: false, reason: 'INVALID_TIER' };
  }

  if (
    parsed.maxWorkspaces !== null
    && parsed.maxWorkspaces !== undefined
    && !(typeof parsed.maxWorkspaces === 'number' && Number.isSafeInteger(parsed.maxWorkspaces) && parsed.maxWorkspaces >= 1)
  ) {
    return { valid: false, reason: 'MALFORMED' };
  }

  if (parsed.exp === undefined || parsed.exp === null || (typeof parsed.exp === 'string' && parsed.exp.trim() === '')) {
    return { valid: false, reason: 'MISSING_EXP' };
  }
  if (typeof parsed.exp !== 'string') {
    return { valid: false, reason: 'MALFORMED' };
  }

  const expStr = parsed.exp.trim();
  const expMs = parseTimestampMs(expStr, { endOfDayIfDateOnly: true });
  if (expMs === null) {
    return { valid: false, reason: 'MALFORMED' };
  }

  const nowMs = opts && typeof opts.nowIso === 'string' && parseTimestampMs(opts.nowIso) !== null
    ? /** @type {number} */ (parseTimestampMs(opts.nowIso))
    : Date.now();

  if (expMs <= nowMs) {
    return { valid: false, reason: 'EXPIRED' };
  }

  return {
    valid: true,
    payload: {
      v: 1,
      tierId: parsed.tierId,
      email: parsed.email.trim().toLowerCase(),
      maxWorkspaces: parsed.maxWorkspaces ?? null,
      issuedAt: parsed.issuedAt.trim(),
      exp: expStr,
      lid: parsed.lid.trim(),
    },
  };
}

/**
 * Verify and activate an offline `FP1.*` license key for a user account.
 * Stores only the SHA-256 fingerprint and masked preview (`FP1...xxxx`), never the raw key.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {string} licenseKey
 * @param {ReturnType<typeof loadConfig> | null} [config]
 */
export function activateLicenseKey(db, userId, licenseKey, config = null) {
  if (!userId || typeof userId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'userId is required to activate a license.');
  }
  const cfg = config || loadConfig();
  const trimmedKey = typeof licenseKey === 'string' ? licenseKey.trim() : '';

  const verification = verifyLicenseKey(trimmedKey, cfg.licensePublicKeyPem);
  if (!verification.valid || !verification.payload) {
    throw new AppError(
      'INVALID_LICENSE_KEY',
      400,
      `License key rejected (${verification.reason || 'MALFORMED'}).`,
      { reason: verification.reason || 'MALFORMED' },
    );
  }

  const payload = verification.payload;
  const fingerprint = sha256Hex(trimmedKey);
  const keyPreview = `FP1...${trimmedKey.slice(-4)}`;
  const nowMs = Date.now();

  const licenseRow = withTransaction(db, () => {
    const existing = rowToObj(
      db.prepare('SELECT * FROM licenses WHERE license_fingerprint = ?').get(fingerprint),
    );
    if (existing) {
      if (String(existing.user_id) !== userId) {
        throw new AppError('CONFLICT', 409, 'This license key is already activated on another account.');
      }
      return existing;
    }

    const id = newId('lic');
    const activatedAt = nowIso();
    db.prepare(
      `INSERT INTO licenses (
         id, user_id, license_fingerprint, key_preview, tier_id, issued_to_email,
         max_workspaces, issued_at, expires_at, payload_json, activated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      fingerprint,
      keyPreview,
      payload.tierId,
      payload.email,
      payload.maxWorkspaces ?? null,
      payload.issuedAt,
      payload.exp,
      JSON.stringify(payload),
      activatedAt,
    );

    recordBillingAuditEvent(db, {
      userId,
      action: 'license.activated',
      entityType: 'license',
      entityId: id,
      meta: {
        tierId: payload.tierId,
        keyPreview,
        lid: payload.lid,
        exp: payload.exp,
      },
    });

    return rowToObj(db.prepare('SELECT * FROM licenses WHERE id = ?').get(id));
  });

  return {
    license: formatLicenseRow(/** @type {Record<string, unknown>} */ (licenseRow), nowMs),
    entitlement: getEntitlements(db, userId, cfg),
  };
}

/**
 * Remove an activated license belonging to the specified user (returns 404 on foreign or missing ID).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {string} licenseId
 */
export function revokeLicense(db, userId, licenseId) {
  if (!userId || typeof userId !== 'string' || !licenseId || typeof licenseId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'userId and licenseId are required.');
  }

  withTransaction(db, () => {
    const existing = rowToObj(
      db.prepare('SELECT id, tier_id, key_preview FROM licenses WHERE id = ? AND user_id = ?').get(licenseId, userId),
    );
    if (!existing) {
      throw new AppError('NOT_FOUND', 404, 'License not found.');
    }

    db.prepare('DELETE FROM licenses WHERE id = ? AND user_id = ?').run(licenseId, userId);

    recordBillingAuditEvent(db, {
      userId,
      action: 'license.revoked',
      entityType: 'license',
      entityId: licenseId,
      meta: {
        tierId: String(existing.tier_id),
        keyPreview: String(existing.key_preview),
      },
    });
  });
}

/**
 * Decode a single candidate HMAC-SHA256 signature token (hex or base64/base64url) to a 32-byte Buffer.
 * @param {string} rawToken
 * @returns {Buffer | null}
 */
function decodeHmacCandidate(rawToken) {
  let token = rawToken.trim();
  if (!token) {
    return null;
  }
  if (token.startsWith('v1,') || token.startsWith('v1=')) {
    token = token.slice(3).trim();
  } else if (token.toLowerCase().startsWith('sha256=')) {
    token = token.slice(7).trim();
  }
  if (HEX64_RE.test(token)) {
    const buf = Buffer.from(token, 'hex');
    return buf.length === HMAC_SHA256_BYTES ? buf : null;
  }
  if (BASE64_STD_OR_URL_RE.test(token)) {
    try {
      const normalized = token.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      const buf = Buffer.from(padded, 'base64');
      return buf.length === HMAC_SHA256_BYTES ? buf : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Verify a Dodo Payments webhook signature using HMAC-SHA256 (hex or base64) and `timingSafeEqual`.
 * Supports both Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<b64>`,
 * including `whsec_` base64 secrets) and generic HMAC header forms (`x-dodo-signature`, `dodo-signature`,
 * `x-webhook-signature`, `x-signature`).
 *
 * @param {Buffer | Uint8Array | string} rawBody
 * @param {Record<string, unknown> | string | undefined} headers
 * @param {string} secret
 * @param {{ toleranceSeconds?: number, nowEpochSeconds?: number }} [opts={}]
 * @returns {{ valid: boolean, reason?: string }}
 */
export function verifyDodoSignature(rawBody, headers, secret, opts = {}) {
  if (!isConfiguredSecret(secret)) {
    return { valid: false, reason: 'PROVIDER_DISABLED' };
  }

  let signatureHeader;
  let webhookId;
  let webhookTimestamp;
  if (typeof headers === 'string') {
    signatureHeader = headers;
  } else if (headers && typeof headers === 'object') {
    signatureHeader = getHeaderValue(headers, 'webhook-signature')
      ?? getHeaderValue(headers, 'x-dodo-signature')
      ?? getHeaderValue(headers, 'dodo-signature')
      ?? getHeaderValue(headers, 'x-webhook-signature')
      ?? getHeaderValue(headers, 'x-signature');
    webhookId = getHeaderValue(headers, 'webhook-id');
    webhookTimestamp = getHeaderValue(headers, 'webhook-timestamp');
  }

  if (typeof signatureHeader !== 'string' || signatureHeader.trim().length === 0) {
    return { valid: false, reason: 'MISSING_SIGNATURE' };
  }

  if (typeof webhookTimestamp === 'string' && webhookTimestamp.trim().length > 0) {
    const tsStr = webhookTimestamp.trim();
    if (!DIGITS_RE.test(tsStr)) {
      return { valid: false, reason: 'MALFORMED_SIGNATURE' };
    }
    const tsNum = Number.parseInt(tsStr, 10);
    if (!Number.isSafeInteger(tsNum)) {
      return { valid: false, reason: 'MALFORMED_SIGNATURE' };
    }
    const toleranceSeconds = typeof opts.toleranceSeconds === 'number'
      && Number.isFinite(opts.toleranceSeconds)
      && opts.toleranceSeconds >= 0
      ? opts.toleranceSeconds
      : DEFAULT_DODO_TOLERANCE_SECONDS;
    const nowEpochSeconds = typeof opts.nowEpochSeconds === 'number' && Number.isFinite(opts.nowEpochSeconds)
      ? Math.floor(opts.nowEpochSeconds)
      : Math.floor(Date.now() / 1000);
    if (Math.abs(nowEpochSeconds - tsNum) > toleranceSeconds) {
      return { valid: false, reason: 'TIMESTAMP_OUT_OF_RANGE' };
    }
  }

  const candidateBufs = [];
  for (const part of signatureHeader.trim().split(/[\s,]+(?=v\d+[,=]|sha256=)|\s+/i)) {
    const decoded = decodeHmacCandidate(part);
    if (decoded) {
      candidateBufs.push(decoded);
    }
  }
  if (candidateBufs.length === 0) {
    return { valid: false, reason: 'MALFORMED_SIGNATURE' };
  }

  const rawBodyBuf = toRawBuffer(rawBody);
  /** @type {Buffer[]} */
  const signedPayloads = [rawBodyBuf];
  if (typeof webhookId === 'string' && webhookId.trim() && typeof webhookTimestamp === 'string' && webhookTimestamp.trim()) {
    signedPayloads.unshift(Buffer.concat([
      Buffer.from(`${webhookId.trim()}.${webhookTimestamp.trim()}.`, 'utf8'),
      rawBodyBuf,
    ]));
  }

  /** @type {Array<string | Buffer>} */
  const keys = [secret];
  if (secret.startsWith('whsec_')) {
    const suffix = secret.slice(6).trim();
    if (suffix.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(suffix)) {
      try {
        const keyBuf = Buffer.from(suffix, 'base64');
        if (keyBuf.length > 0) {
          keys.unshift(keyBuf);
        }
      } catch {
        // Retain raw UTF-8 secret fallback only.
      }
    }
  }

  let matched = false;
  for (const key of keys) {
    for (const payloadBuf of signedPayloads) {
      const expectedDigest = crypto.createHmac('sha256', key).update(payloadBuf).digest();
      for (const candidateBuf of candidateBufs) {
        if (candidateBuf.length === expectedDigest.length && crypto.timingSafeEqual(candidateBuf, expectedDigest)) {
          matched = true;
        }
      }
    }
  }

  if (!matched) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }

  return { valid: true };
}

/**
 * Resolve an existing user ID from webhook metadata, stored external customer/subscription IDs, or email.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   metadataUserId?: unknown,
 *   subscriptionId?: string | null,
 *   customerId?: string | null,
 *   email?: unknown,
 * }} hints
 * @returns {string | null}
 */
function resolveWebhookUserId(db, hints) {
  if (typeof hints.metadataUserId === 'string' && hints.metadataUserId.trim().length > 0) {
    const user = rowToObj(
      db.prepare('SELECT id FROM users WHERE id = ?').get(hints.metadataUserId.trim()),
    );
    if (user) {
      return String(user.id);
    }
  }

  if (hints.subscriptionId) {
    const ent = rowToObj(
      db.prepare('SELECT user_id FROM entitlements WHERE external_subscription_id = ?').get(hints.subscriptionId),
    );
    if (ent) {
      return String(ent.user_id);
    }
  }

  if (hints.customerId) {
    const ent = rowToObj(
      db.prepare('SELECT user_id FROM entitlements WHERE external_customer_id = ?').get(hints.customerId),
    );
    if (ent) {
      return String(ent.user_id);
    }
  }

  if (typeof hints.email === 'string' && hints.email.trim().length > 0) {
    const user = rowToObj(
      db.prepare('SELECT id FROM users WHERE email = ?').get(hints.email.trim().toLowerCase()),
    );
    if (user) {
      return String(user.id);
    }
  }

  return null;
}

/**
 * Map a Dodo Payments subscription status string to the canonical entitlements status enum.
 * @param {unknown} rawStatus
 * @returns {'active' | 'past_due' | 'canceled' | 'expired'}
 */
function mapDodoStatus(rawStatus) {
  const status = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  switch (status) {
    case 'active':
    case 'trialing':
    case 'succeeded':
      return 'active';
    case 'past_due':
    case 'on_hold':
    case 'failed':
    case 'pending':
      return 'past_due';
    case 'cancelled':
    case 'canceled':
    case 'paused':
    case 'refunded':
      return 'canceled';
    case 'expired':
      return 'expired';
    default:
      return 'active';
  }
}

/**
 * Process a verified Dodo Payments webhook payload idempotently inside a SQLite transaction.
 * Fails closed with 503 BILLING_PROVIDER_DISABLED when `dodoWebhookSecret` is empty.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Buffer | Uint8Array | string} rawBody
 * @param {Record<string, unknown> | string | undefined} headers
 * @param {ReturnType<typeof loadConfig> & Record<string, any> | null} [config]
 * @returns {{ status: 'processed' | 'duplicate' | 'ignored', eventId: string, eventType: string }}
 */
export function handleDodoWebhook(db, rawBody, headers, config = null) {
  const cfg = /** @type {ReturnType<typeof loadConfig> & Record<string, any>} */ (config || loadConfig());
  if (!isConfiguredSecret(cfg.dodoWebhookSecret)) {
    throw new AppError(
      'BILLING_PROVIDER_DISABLED',
      503,
      'Dodo Payments webhook handler is disabled because DODO_WEBHOOK_SECRET is not configured.',
      {
        provider: 'dodo',
        fallback: 'Configure DODO_WEBHOOK_SECRET or activate an offline FP1.* license key in Settings.',
      },
    );
  }

  const rawBodyBuf = toRawBuffer(rawBody);
  const sigCheck = verifyDodoSignature(rawBodyBuf, headers, cfg.dodoWebhookSecret);
  if (!sigCheck.valid) {
    throw new AppError(
      'INVALID_WEBHOOK_SIGNATURE',
      401,
      'Missing, invalid, or replayed Dodo Payments webhook signature.',
      { reason: sigCheck.reason },
    );
  }

  /** @type {Record<string, any>} */
  let payload;
  try {
    const parsed = safeJsonParse(rawBodyBuf.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Not an object');
    }
    payload = /** @type {Record<string, any>} */ (parsed);
  } catch {
    throw new AppError('VALIDATION_ERROR', 400, 'Malformed Dodo Payments webhook JSON payload.');
  }

  const payloadSha256 = sha256Hex(rawBodyBuf);
  const rawEventType = payload.type ?? payload.event_type ?? payload.event ?? '';
  const eventType = typeof rawEventType === 'string' ? rawEventType.trim().toLowerCase() : '';
  if (!eventType) {
    throw new AppError('VALIDATION_ERROR', 400, 'Dodo Payments webhook payload is missing event type.');
  }

  const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
  const metadata = data.metadata && typeof data.metadata === 'object'
    ? data.metadata
    : (payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {});
  const headerWebhookId = typeof headers === 'object' && headers !== null ? getHeaderValue(headers, 'webhook-id') : undefined;
  const rawEventId = headerWebhookId ?? payload.id ?? payload.event_id ?? data.webhook_id ?? null;
  const eventId = rawEventId !== null && String(rawEventId).trim().length > 0
    ? String(rawEventId).trim()
    : payloadSha256;

  return withTransaction(db, () => {
    if (hasProcessedWebhook(db, 'dodo', eventId)) {
      return { status: 'duplicate', eventId, eventType };
    }

    /** @type {'processed' | 'ignored'} */
    let webhookStatus = 'ignored';

    if (DODO_HANDLED_EVENTS.has(eventType)) {
      const externalSubscriptionId = typeof (data.subscription_id ?? (eventType.startsWith('subscription.') ? data.id : null)) === 'string'
        ? String(data.subscription_id ?? data.id).trim() || null
        : null;
      const customerObj = data.customer && typeof data.customer === 'object' ? data.customer : {};
      const externalCustomerId = typeof (customerObj.customer_id ?? data.customer_id ?? customerObj.id) === 'string'
        ? String(customerObj.customer_id ?? data.customer_id ?? customerObj.id).trim() || null
        : null;

      const userId = resolveWebhookUserId(db, {
        metadataUserId: metadata.userId ?? metadata.user_id,
        subscriptionId: externalSubscriptionId,
        customerId: externalCustomerId,
        email: customerObj.email ?? data.customer_email ?? data.email,
      });

      if (userId) {
        const existingEnt = rowToObj(
          db.prepare('SELECT * FROM entitlements WHERE user_id = ?').get(userId),
        );

        const productId = data.product_id ?? data.product_cart?.[0]?.product_id ?? null;
        const mappedFromProduct = lookupTierFromPriceMap(cfg.dodoProductIds, productId);
        const rawMetaTier = typeof (metadata.tierId ?? metadata.tier_id) === 'string'
          ? String(metadata.tierId ?? metadata.tier_id).trim().toLowerCase()
          : '';
        const resolvedTierId = VALID_LICENSE_TIERS.has(rawMetaTier)
          ? rawMetaTier
          : (mappedFromProduct?.tierId ?? (existingEnt && VALID_ALL_TIERS.has(String(existingEnt.tier_id)) ? String(existingEnt.tier_id) : null));

        const rawMetaInterval = typeof (metadata.interval ?? metadata.billingInterval ?? metadata.billing_interval) === 'string'
          ? String(metadata.interval ?? metadata.billingInterval ?? metadata.billing_interval).trim().toLowerCase()
          : '';
        /** @type {'monthly' | 'annual' | 'one_time' | null} */
        let billingInterval = null;
        if (VALID_INTERVALS.has(rawMetaInterval)) {
          billingInterval = /** @type {'monthly' | 'annual' | 'one_time'} */ (rawMetaInterval);
        } else if (mappedFromProduct?.interval) {
          billingInterval = mappedFromProduct.interval;
        } else if (resolvedTierId === 'audit_pack' || eventType === 'payment.succeeded') {
          billingInterval = 'one_time';
        }

        const rawPeriodStart = data.previous_billing_date ?? data.created_at ?? payload.timestamp;
        const periodStart = typeof rawPeriodStart === 'string' && parseTimestampMs(rawPeriodStart) !== null
          ? rawPeriodStart.trim()
          : nowIso();
        const rawPeriodEnd = data.next_billing_date ?? data.expires_at ?? data.ends_at;
        const periodEnd = typeof rawPeriodEnd === 'string' && parseTimestampMs(rawPeriodEnd, { endOfDayIfDateOnly: true }) !== null
          ? rawPeriodEnd.trim()
          : null;

        if (
          eventType === 'payment.failed'
          || eventType === 'subscription.payment_failed'
          || eventType === 'subscription.on_hold'
          || eventType === 'subscription.past_due'
        ) {
          if (existingEnt) {
            markEntitlementPastDue(db, userId, existingEnt, `billing.dodo_${eventType.replace('.', '_')}`, { eventId });
            webhookStatus = 'processed';
          }
        } else if (
          eventType === 'payment.refunded'
          || eventType === 'refund.succeeded'
          || eventType === 'subscription.refunded'
          || eventType === 'subscription.cancelled'
          || eventType === 'subscription.canceled'
          || eventType === 'subscription.expired'
        ) {
          if (existingEnt) {
            const isRefund = eventType.includes('refund');
            const isExpiredEvt = eventType === 'subscription.expired';
            downgradeEntitlementToFree(
              db,
              userId,
              isExpiredEvt ? 'expired' : 'canceled',
              periodEnd ?? nowIso(),
              `billing.dodo_${eventType.replace('.', '_')}`,
              { eventId },
              { existingEnt, immediateRevoke: isRefund || isExpiredEvt },
            );
            webhookStatus = 'processed';
          }
        } else if (
          eventType === 'payment.succeeded'
          || eventType === 'subscription.active'
          || eventType === 'subscription.created'
          || eventType === 'subscription.updated'
          || eventType === 'subscription.renewed'
          || eventType === 'subscription.plan_changed'
        ) {
          if (resolvedTierId && VALID_ALL_TIERS.has(resolvedTierId)) {
            const subStatus = eventType === 'payment.succeeded' ? 'active' : mapDodoStatus(data.status);
            if (subStatus === 'past_due') {
              upsertEntitlementRow(db, {
                userId,
                tierId: resolvedTierId,
                source: 'dodo',
                status: 'past_due',
                billingInterval,
                externalCustomerId,
                externalSubscriptionId,
                periodStart,
                periodEnd,
                graceUntil: null,
              });
              markEntitlementPastDue(db, userId, existingEnt, `billing.dodo_${eventType.replace('.', '_')}`, { eventId, tierId: resolvedTierId });
            } else if (subStatus === 'canceled' || subStatus === 'expired') {
              downgradeEntitlementToFree(
                db,
                userId,
                subStatus,
                periodEnd ?? nowIso(),
                `billing.dodo_${eventType.replace('.', '_')}`,
                { eventId, priorTierId: resolvedTierId },
                { existingEnt },
              );
            } else {
              upsertEntitlementRow(db, {
                userId,
                tierId: resolvedTierId,
                source: 'dodo',
                status: 'active',
                billingInterval: billingInterval ?? (resolvedTierId === 'audit_pack' ? 'one_time' : 'monthly'),
                externalCustomerId,
                externalSubscriptionId,
                periodStart,
                periodEnd,
                graceUntil: null,
              });
              recordBillingAuditEvent(db, {
                userId,
                action: `billing.dodo_${eventType.replace('.', '_')}`,
                entityType: 'entitlement',
                entityId: userId,
                meta: { eventId, tierId: resolvedTierId, status: 'active' },
              });
            }
            webhookStatus = 'processed';
          }
        }
      }
    }

    recordProcessedWebhook(db, 'dodo', eventId, eventType, webhookStatus, payloadSha256);

    return { status: webhookStatus, eventId, eventType };
  });
}

/**
 * Create a Dodo Payments checkout URL / session.
 * Individual-friendly MoR focus: companyName and taxId are strictly optional; never requires Pvt Ltd/LLP.
 * Throws 503 BILLING_PROVIDER_DISABLED when the selected provider is not configured.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {{
 *   tierId: string,
 *   interval: 'monthly' | 'annual' | 'one_time',
 *   provider?: 'dodo',
 *   currency?: string,
 *   companyName?: string | null,
 *   taxId?: string | null,
 * }} input
 * @param {ReturnType<typeof loadConfig> & Record<string, any> | null} [config]
 * @returns {Promise<{
 *   url: string,
 *   sessionId: string,
 *   provider: string,
 *   amountCents: number,
 *   currency: string,
 *   companyName: string | null,
 *   taxId: string | null,
 *   mode?: string,
 * }>}
 */
export async function createCheckoutSession(db, userId, input, config = null) {
  if (!userId || typeof userId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'userId is required.');
  }
  if (!input || typeof input !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'Checkout request body is required.');
  }

  const tierId = typeof input.tierId === 'string' ? input.tierId.trim() : '';
  if (!VALID_LICENSE_TIERS.has(tierId)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid checkout tierId: ${tierId || '(empty)'}.`);
  }

  const interval = typeof input.interval === 'string' ? input.interval.trim() : '';
  if (!VALID_INTERVALS.has(interval)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid billing interval: ${interval || '(empty)'}.`);
  }

  if (tierId === 'audit_pack' && interval !== 'one_time') {
    throw new AppError('VALIDATION_ERROR', 400, 'One-Time Audit Pack only supports one_time billing.');
  }
  if (tierId !== 'audit_pack' && interval === 'one_time') {
    throw new AppError('VALIDATION_ERROR', 400, `Tier ${tierId} requires monthly or annual billing.`);
  }

  const currency = typeof input.currency === 'string' && input.currency.trim()
    ? input.currency.trim().toUpperCase()
    : 'USD';
  if (!VALID_CURRENCIES.has(currency)) {
    throw new AppError('VALIDATION_ERROR', 400, `Unsupported currency: ${currency}. Supported: ${SUPPORTED_CURRENCIES.join(', ')}.`);
  }

  const companyName = normalizeOptionalBillingField(input.companyName, MAX_COMPANY_NAME_LENGTH, 'companyName');
  const taxId = normalizeOptionalBillingField(input.taxId, MAX_TAX_ID_LENGTH, 'taxId');

  const tierDef = PRICING_TIERS[tierId];
  const amountCents = interval === 'one_time'
    ? tierDef.oneTimeCents
    : (interval === 'annual' ? tierDef.annualCents : tierDef.monthlyCents);

  const cfg = /** @type {ReturnType<typeof loadConfig> & Record<string, any>} */ (config || loadConfig());
  const readiness = getProviderReadiness(cfg);

  let provider;
  if (input.provider !== undefined && input.provider !== null && String(input.provider).trim() !== '') {
    const requested = String(input.provider).trim().toLowerCase();
    if (!VALID_PROVIDERS.has(requested)) {
      throw new AppError('VALIDATION_ERROR', 400, `Unsupported billing provider: ${requested}.`);
    }
    provider = requested;
  } else {
    provider = 'dodo';
  }

  const priceKey = `${tierId}_${interval}`;

  if (provider === 'dodo') {
    const user = rowToObj(db.prepare('SELECT id, email, name FROM users WHERE id = ?').get(userId));
    const dodoCheckoutUrl = readiness.dodoCheckoutUrl;
    const productId = cfg.dodoProductIds && typeof cfg.dodoProductIds[priceKey] === 'string'
      ? cfg.dodoProductIds[priceKey].trim()
      : '';

    if (!dodoCheckoutUrl && (!isConfiguredSecret(cfg.dodoApiKey) || !productId)) {
      throw new AppError(
        'BILLING_PROVIDER_DISABLED',
        503,
        'Dodo Payments checkout is not configured on this instance.',
        {
          provider: 'dodo',
          priceKey,
          fallback: 'Configure DODO_CHECKOUT_URL or DODO_API_KEY + DODO_PRODUCT_IDS_JSON, or activate an offline FP1.* license key in Settings.',
        },
      );
    }
    if (!user) {
      throw new AppError('NOT_FOUND', 404, 'User not found.');
    }

    const baseUrl = String(cfg.publicBaseUrl || 'http://127.0.0.1:4310').replace(/\/+$/, '');
    if (dodoCheckoutUrl) {
      const url = buildCheckoutLinkUrl(dodoCheckoutUrl, {
        email: String(user.email),
        fullName: String(user.name),
        metadata_userId: String(user.id),
        metadata_tierId: tierId,
        metadata_interval: interval,
        metadata_currency: currency,
        metadata_companyName: companyName,
        metadata_taxId: taxId,
        redirect_url: `${baseUrl}/app#/settings?checkout=success`,
      });
      return {
        provider: 'dodo',
        mode: 'checkout_link',
        sessionId: newId('chk'),
        url,
        amountCents,
        currency,
        companyName,
        taxId,
      };
    }

    const apiBase = String(cfg.dodoApiBase || DODO_API_BASE).replace(/\/+$/, '');
    const dodoPayload = {
      product_cart: [{ product_id: productId, quantity: 1 }],
      customer: {
        email: String(user.email),
        name: String(user.name),
      },
      return_url: `${baseUrl}/app#/settings?checkout=success`,
      metadata: {
        userId: String(user.id),
        tierId,
        interval,
        currency,
        ...(companyName ? { companyName } : {}),
        ...(taxId ? { taxId } : {}),
      },
    };

    let response;
    try {
      response = await fetch(`${apiBase}/checkouts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.dodoApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(dodoPayload),
      });
    } catch {
      throw new AppError('INTERNAL_ERROR', 502, 'Unable to reach Dodo Payments checkout API.');
    }

    let bodyJson;
    try {
      bodyJson = safeJsonParse(await response.text());
    } catch {
      throw new AppError('INTERNAL_ERROR', 502, 'Received invalid response from Dodo Payments checkout API.');
    }

    const sessionId = bodyJson?.session_id ?? bodyJson?.id;
    const url = bodyJson?.checkout_url ?? bodyJson?.url;
    if (!response.ok || !sessionId || !url) {
      throw new AppError(
        'INTERNAL_ERROR',
        502,
        'Dodo Payments checkout session creation failed.',
        { upstreamStatus: response.status },
      );
    }

    return {
      provider: 'dodo',
      mode: 'api_session',
      sessionId: String(sessionId),
      url: String(url),
      amountCents,
      currency,
      companyName,
      taxId,
    };
  }
}
