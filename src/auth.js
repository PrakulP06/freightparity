/**
 * FreightParity — Authentication, Password Hashing, Sessions, CSRF & Workspace Isolation
 *
 * Pure ESM, zero external dependencies. Matches docs/ARCHITECTURE.md §7.1
 * and docs/SECURITY.md §§4-5.
 *
 * Built-ins only: node:crypto (plus local ./config.js, ./db.js, ./seed.js).
 */

import crypto from 'node:crypto';
import { AppError, PRICING_TIERS } from './config.js';
import {
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  generateRecoveryCodes,
  consumeRecoveryCode,
} from './totp.js';
import { newId, nowIso, rowToObj, rowsToArr, withTransaction } from './db.js';
import { seedDemoWorkspace } from './seed.js';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const SCRYPT_MIN_N = 16384;
const SCRYPT_MAX_N = 131072;
const SCRYPT_MIN_R = 8;
const SCRYPT_MAX_R = 16;
const SCRYPT_MIN_P = 1;
const SCRYPT_MAX_P = 4;

const MAX_PASSWORD_BYTES = 1024;
const MIN_REGISTER_PASSWORD_CHARS = 8;
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 120;

const SESSION_TOKEN_BYTES = 32;
const RESET_TOKEN_BYTES = 32;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const DEFAULT_SESSION_TTL_HOURS = 168;
const DEFAULT_DEMO_SESSION_TTL_HOURS = 24;
const MAX_SESSION_TTL_HOURS = 8760;
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

const SESSION_COOKIE_NAME = 'fp_session';
const HOST_SESSION_COOKIE_NAME = '__Host-fp_session';
const CSRF_HEADER_NAME = 'x-freightparity-csrf';
const ALT_CSRF_HEADER_NAME = 'x-csrf-token';

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const DIGITS_ONLY_RE = /^\d+$/;
const HEX_ONLY_RE = /^[0-9a-fA-F]+$/;
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const COOKIE_UNSAFE_VAL_RE = /[;\r\n\x00-\x1f\x7f]/;

/**
 * Dummy scrypt hash generated once per process startup so login attempts for
 * non-existent emails perform equivalent KDF work (reduces timing oracle).
 */
const DUMMY_PASSWORD_HASH = (() => {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const derived = crypto.scryptSync(
    crypto.randomBytes(32).toString('base64url'),
    salt,
    SCRYPT_KEY_BYTES,
    { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM },
  );
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
})();

/**
 * Compute lowercase SHA-256 hex digest of a UTF-8 string.
 * @param {string} value
 * @returns {string}
 */
function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Constant-time string equality check using SHA-256 digests so unequal lengths
 * do not short-circuit timingSafeEqual.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Read a request header case-insensitively (supports Node IncomingMessage and plain mocks).
 * @param {import('node:http').IncomingMessage | { headers?: Record<string, string | string[] | undefined> } | null | undefined} req
 * @param {string} headerName
 * @returns {string | undefined}
 */
function getHeader(req, headerName) {
  const headers = req && req.headers;
  if (!headers || typeof headers !== 'object') {
    return undefined;
  }
  const lower = headerName.toLowerCase();
  let raw = headers[lower];
  if (raw === undefined) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) {
        raw = headers[key];
        break;
      }
    }
  }
  if (Array.isArray(raw)) {
    return raw.length > 0 ? String(raw[0]) : undefined;
  }
  return typeof raw === 'string' ? raw : undefined;
}

/**
 * Map a DB user row to the safe public camelCase DTO (never exposes password_hash).
 * @param {Record<string, unknown>} row
 * @returns {{
 *   id: string,
 *   email: string,
 *   name: string,
 *   role: string,
 *   isDemoUser: boolean,
 *   createdAt: string,
 *   updatedAt: string,
 * }}
 */
function toPublicUser(row) {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role: String(row.role),
    isDemoUser: Number(row.is_demo_user) === 1,
    emailVerified: Boolean(row.email_verified_at),
    emailVerifiedAt: row.email_verified_at ? String(row.email_verified_at) : null,
    totpEnabled: Number(row.totp_enabled || 0) === 1,
    hasGoogleLinked: Boolean(row.google_sub),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Map a DB workspace row to a camelCase WorkspaceSummary DTO.
 * @param {Record<string, unknown>} row
 * @returns {{
 *   id: string,
 *   ownerUserId: string,
 *   slug: string,
 *   name: string,
 *   currency: string,
 *   isDemo: boolean,
 *   defaultToleranceCents: number,
 *   criticalWindowDays: number,
 *   urgentWindowDays: number,
 *   soonWindowDays: number,
 *   monthlyFreightSpendCents: number,
 *   benchmarkContingencyPct: number,
 *   createdAt: string,
 *   updatedAt: string,
 * }}
 */
function toWorkspaceSummary(row) {
  return {
    id: String(row.id),
    ownerUserId: String(row.owner_user_id),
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
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Validate and normalize an email address without backtracking regexes.
 * @param {unknown} rawEmail
 * @returns {string}
 */
function normalizeAndValidateEmail(rawEmail) {
  if (typeof rawEmail !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required.');
  }
  const email = rawEmail.trim().toLowerCase();
  if (
    email.length === 0
    || email.length > MAX_EMAIL_LENGTH
    || CONTROL_CHAR_RE.test(email)
    || /\s/.test(email)
  ) {
    throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required.');
  }
  const atIndex = email.indexOf('@');
  if (atIndex <= 0 || atIndex !== email.lastIndexOf('@') || atIndex > 64) {
    throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required.');
  }
  const domain = email.slice(atIndex + 1);
  if (
    domain.length < 4
    || domain.startsWith('.')
    || domain.endsWith('.')
    || domain.includes('..')
  ) {
    throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required.');
  }
  const labels = domain.split('.');
  if (labels.length < 2) {
    throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required.');
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2) {
    throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required.');
  }
  for (const label of labels) {
    if (label.length === 0 || label.startsWith('-') || label.endsWith('-')) {
      throw new AppError('VALIDATION_ERROR', 400, 'A valid email address is required.');
    }
  }
  return email;
}

/**
 * Validate and normalize a display name.
 * @param {unknown} rawName
 * @returns {string}
 */
function normalizeAndValidateName(rawName) {
  if (typeof rawName !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'Name is required.');
  }
  const name = rawName.trim();
  if (name.length === 0 || name.length > MAX_NAME_LENGTH || CONTROL_CHAR_RE.test(name)) {
    throw new AppError('VALIDATION_ERROR', 400, `Name must be between 1 and ${MAX_NAME_LENGTH} characters.`);
  }
  return name;
}

/**
 * Detect SQLite UNIQUE constraint errors from node:sqlite.
 * @param {unknown} err
 * @returns {boolean}
 */
function isUniqueConstraintError(err) {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const message = 'message' in err ? String(err.message) : '';
  return /UNIQUE constraint failed/i.test(message);
}

/**
 * Read SQLite column names for a table without throwing if absent.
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
 * Compute active entitlement summary directly from `entitlements` and `licenses` tables
 * without importing src/billing.js (avoids circular/load-order coupling).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {number} nowMs
 * @param {string} fallbackUpdatedAt
 */
function buildActiveEntitlementSummary(db, userId, nowMs, fallbackUpdatedAt) {
  const entCols = getTableColumns(db, 'entitlements');
  const graceSelect = entCols.has('grace_until') ? ', grace_until' : '';
  const entRow = rowToObj(
    db.prepare(`
      SELECT tier_id, source, status, billing_interval, period_start, period_end, updated_at${graceSelect}
      FROM entitlements
      WHERE user_id = ?
    `).get(userId),
  );

  const licenseRows = rowsToArr(
    db.prepare('SELECT * FROM licenses WHERE user_id = ?').all(userId),
  );

  let effectiveTier = PRICING_TIERS.free_preview;
  let effectiveSource = entRow ? String(entRow.source) : 'default';
  let effectiveStatus = entRow ? String(entRow.status) : 'active';
  let effectivePeriodEnd = entRow && entRow.period_end ? String(entRow.period_end) : null;
  let effectiveGraceUntil = entRow && typeof entRow.grace_until === 'string' && entRow.grace_until.trim()
    ? entRow.grace_until.trim()
    : null;
  let licenseMaxWorkspaces = null;
  let usingLicense = false;

  if (entRow) {
    const candidateTier = PRICING_TIERS[String(entRow.tier_id)];
    const periodEndMs = entRow.period_end ? Date.parse(String(entRow.period_end)) : null;
    const periodActive = periodEndMs === null || (Number.isFinite(periodEndMs) && periodEndMs > nowMs);
    const graceMs = effectiveGraceUntil ? Date.parse(effectiveGraceUntil) : null;
    const inGrace = entRow.status === 'past_due' && graceMs !== null && Number.isFinite(graceMs) && graceMs > nowMs;
    if (candidateTier && ((entRow.status === 'active' && periodActive) || inGrace)) {
      effectiveTier = candidateTier;
      effectiveStatus = inGrace ? 'past_due' : 'active';
    } else if ((entRow.status === 'active' && !periodActive) || (entRow.status === 'past_due' && !inGrace)) {
      effectiveStatus = 'expired';
    }
  }

  for (const lic of licenseRows) {
    const licTier = PRICING_TIERS[String(lic.tier_id)];
    if (!licTier) {
      continue;
    }
    const flaggedInactive = ('active' in lic && lic.active !== undefined && lic.active !== null && Number(lic.active) === 0)
      || ('revoked_at' in lic && typeof lic.revoked_at === 'string' && lic.revoked_at.trim().length > 0)
      || ('status' in lic && typeof lic.status === 'string' && lic.status.trim().toLowerCase() !== 'active');
    if (flaggedInactive) {
      continue;
    }
    const expMs = lic.expires_at ? Date.parse(String(lic.expires_at)) : null;
    if (expMs !== null && (!Number.isFinite(expMs) || expMs <= nowMs)) {
      continue;
    }
    if (licTier.rank > effectiveTier.rank || (licTier.rank === effectiveTier.rank && effectiveStatus !== 'active')) {
      effectiveTier = licTier;
      effectiveSource = 'license';
      effectiveStatus = 'active';
      effectivePeriodEnd = lic.expires_at ? String(lic.expires_at) : null;
      licenseMaxWorkspaces = lic.max_workspaces !== null && lic.max_workspaces !== undefined
        ? Number(lic.max_workspaces)
        : null;
      usingLicense = true;
    }
  }

  const maxWorkspaces = usingLicense && licenseMaxWorkspaces !== null
    ? licenseMaxWorkspaces
    : effectiveTier.maxWorkspaces;

  return {
    tierId: effectiveTier.tierId,
    label: effectiveTier.label,
    rank: effectiveTier.rank,
    source: effectiveSource,
    status: effectiveStatus,
    billingInterval: entRow && entRow.billing_interval ? String(entRow.billing_interval) : null,
    periodStart: entRow && entRow.period_start ? String(entRow.period_start) : null,
    periodEnd: effectivePeriodEnd,
    graceUntil: effectiveGraceUntil,
    maxWorkspaces,
    maxVendorsPerWorkspace: effectiveTier.maxVendorsPerWorkspace,
    historyDays: effectiveTier.historyDays,
    edi210: effectiveTier.edi210,
    exports: effectiveTier.exports,
    whiteLabel: effectiveTier.whiteLabel,
    cliCron: effectiveTier.cliCron,
    agencyRollup: effectiveTier.agencyRollup,
    updatedAt: entRow && entRow.updated_at ? String(entRow.updated_at) : fallbackUpdatedAt,
  };
}

/**
 * Parse and normalize a `host` header value into lowercased `hostname[:port]`.
 * Returns `null` when malformed.
 * @param {string | undefined} rawHost
 * @param {'http:' | 'https:'} protocol
 * @returns {string | null}
 */
function normalizeHostHeader(rawHost, protocol) {
  if (typeof rawHost !== 'string') {
    return null;
  }
  const trimmed = rawHost.trim();
  if (trimmed.length === 0 || /[\s\\/@\x00-\x1f\x7f]/.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(`${protocol}//${trimmed}`);
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Hash a plaintext password with scryptSync (N=16384, r=8, p=1, maxmem=64 MiB),
 * 16-byte random salt, and 64-byte derived key.
 * Output format: `scrypt$16384$8$1$<saltHex>$<derivedHex>`.
 *
 * @param {string} password
 * @returns {string}
 */
export function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'Password is required.');
  }
  const normalized = password.normalize('NFKC');
  if (Buffer.byteLength(normalized, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new AppError('VALIDATION_ERROR', 400, `Password must not exceed ${MAX_PASSWORD_BYTES} bytes.`);
  }
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const derived = crypto.scryptSync(normalized, salt, SCRYPT_KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/**
 * Verify a plaintext password against a stored `scrypt$N$r$p$<saltHex>$<derivedHex>` hash.
 * Enforces strict N/r/p/memory bounds and constant-time comparison via `timingSafeEqual`.
 *
 * @param {string} password
 * @param {string} storedHash
 * @returns {boolean}
 */
export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length === 0 || typeof storedHash !== 'string') {
    return false;
  }
  const normalized = password.normalize('NFKC');
  if (Buffer.byteLength(normalized, 'utf8') > MAX_PASSWORD_BYTES) {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const [, nStr, rStr, pStr, saltHex, derivedHex] = parts;
  if (!DIGITS_ONLY_RE.test(nStr) || !DIGITS_ONLY_RE.test(rStr) || !DIGITS_ONLY_RE.test(pStr)) {
    return false;
  }

  const N = Number.parseInt(nStr, 10);
  const r = Number.parseInt(rStr, 10);
  const p = Number.parseInt(pStr, 10);

  if (
    !Number.isSafeInteger(N)
    || N < SCRYPT_MIN_N
    || N > SCRYPT_MAX_N
    || (N & (N - 1)) !== 0
  ) {
    return false;
  }
  if (!Number.isSafeInteger(r) || r < SCRYPT_MIN_R || r > SCRYPT_MAX_R) {
    return false;
  }
  if (!Number.isSafeInteger(p) || p < SCRYPT_MIN_P || p > SCRYPT_MAX_P) {
    return false;
  }
  // OpenSSL requires strictly more than 128 * r * (N + p + 1) bytes for scrypt working memory.
  if (128 * r * (N + p + 2) > SCRYPT_MAXMEM) {
    return false;
  }

  if (
    !HEX_ONLY_RE.test(saltHex)
    || saltHex.length % 2 !== 0
    || saltHex.length < 32
    || saltHex.length > 128
  ) {
    return false;
  }
  if (
    !HEX_ONLY_RE.test(derivedHex)
    || derivedHex.length % 2 !== 0
    || derivedHex.length < 64
    || derivedHex.length > 256
  ) {
    return false;
  }

  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(derivedHex, 'hex');
    const actual = crypto.scryptSync(normalized, salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
    if (actual.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Create a new opaque session backed by SHA-256 hashed token storage.
 * Raw token is NEVER written to the database.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {{ isDemo?: boolean, ttlHours?: number }} [opts={}]
 * @returns {{ rawToken: string, csrfToken: string, expiresAt: string }}
 */
export function createSession(db, userId, opts = {}) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'userId is required to create a session.');
  }

  const isDemo = Boolean(opts.isDemo);
  const fallbackTtl = isDemo ? DEFAULT_DEMO_SESSION_TTL_HOURS : DEFAULT_SESSION_TTL_HOURS;
  const ttlHours = (
    typeof opts.ttlHours === 'number'
    && Number.isFinite(opts.ttlHours)
    && opts.ttlHours > 0
  )
    ? Math.min(opts.ttlHours, MAX_SESSION_TTL_HOURS)
    : fallbackTtl;

  const rawToken = crypto.randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const csrfToken = crypto.randomBytes(SESSION_TOKEN_BYTES).toString('base64url');

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlHours * 3600_000).toISOString();

  db.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, csrf_token, is_demo, expires_at, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    newId('ses'),
    userId,
    tokenHash,
    csrfToken,
    isDemo ? 1 : 0,
    expiresAt,
    createdAt,
    createdAt,
  );

  return { rawToken, csrfToken, expiresAt };
}

/**
 * Register a new owner account with a default workspace, free_preview entitlement,
 * and initial opaque session.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ email: string, password: string, name: string }} input
 * @param {{ ttlHours?: number }} [opts={}]
 * @returns {{
 *   user: ReturnType<typeof toPublicUser>,
 *   session: { rawToken: string, csrfToken: string, expiresAt: string },
 *   defaultWorkspace: ReturnType<typeof toWorkspaceSummary>,
 * }}
 */
export function registerUser(db, input, opts = {}) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
  if (!input || typeof input !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'Registration payload is required.');
  }

  const email = normalizeAndValidateEmail(input.email);
  const name = normalizeAndValidateName(input.name);

  if (typeof input.password !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'Password must be at least 8 characters.');
  }
  const normalizedPw = input.password.normalize('NFKC');
  if (Array.from(normalizedPw).length < MIN_REGISTER_PASSWORD_CHARS) {
    throw new AppError('VALIDATION_ERROR', 400, `Password must be at least ${MIN_REGISTER_PASSWORD_CHARS} characters.`);
  }
  if (Buffer.byteLength(normalizedPw, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new AppError('VALIDATION_ERROR', 400, `Password must not exceed ${MAX_PASSWORD_BYTES} bytes.`);
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    throw new AppError('CONFLICT', 409, 'An account with this email already exists.');
  }

  // Run scrypt outside the SQLite write transaction so the write lock is never held during KDF.
  const passwordHash = hashPassword(input.password);
  const userId = newId('usr');
  const workspaceId = newId('ws');
  const entitlementId = newId('ent');
  const ts = nowIso();

  try {
    const result = withTransaction(db, () => {
      db.prepare(`
        INSERT INTO users (id, email, name, password_hash, role, is_demo_user, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'owner', 0, ?, ?)
      `).run(userId, email, name, passwordHash, ts, ts);

      db.prepare(`
        INSERT INTO entitlements (
          id, user_id, tier_id, source, status, billing_interval,
          external_customer_id, external_subscription_id, period_start, period_end, updated_at
        ) VALUES (?, ?, 'free_preview', 'default', 'active', NULL, NULL, NULL, NULL, NULL, ?)
      `).run(entitlementId, userId, ts);

      db.prepare(`
        INSERT INTO workspaces (
          id, owner_user_id, slug, name, currency, is_demo,
          default_tolerance_cents, critical_window_days, urgent_window_days, soon_window_days,
          monthly_freight_spend_cents, benchmark_contingency_pct, branding_json,
          created_at, updated_at
        ) VALUES (?, ?, 'primary-workspace', 'Primary Workspace', 'USD', 0, 5, 3, 7, 14, 0, 40.0, '{}', ?, ?)
      `).run(workspaceId, userId, ts, ts);

      const session = createSession(db, userId, { isDemo: false, ttlHours: opts.ttlHours });

      db.prepare(`
        INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
        VALUES (?, ?, ?, 'auth.registered', 'user', ?, '{}', ?)
      `).run(newId('evt'), workspaceId, userId, userId, ts);

      const userRow = rowToObj(
        db.prepare(`
          SELECT id, email, name, role, is_demo_user, created_at, updated_at
          FROM users
          WHERE id = ?
        `).get(userId),
      );
      const wsRow = rowToObj(
        db.prepare('SELECT * FROM workspaces WHERE id = ? AND owner_user_id = ?').get(workspaceId, userId),
      );

      return {
        user: toPublicUser(userRow),
        session,
        defaultWorkspace: toWorkspaceSummary(wsRow),
      };
    });

    return result;
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new AppError('CONFLICT', 409, 'An account with this email already exists.');
    }
    throw err;
  }
}

/**
 * Authenticate an existing non-demo user with scrypt verification.
 * Executes a dummy scrypt verification when the user is absent to reduce timing oracles.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ email: string, password: string }} input
 * @param {{ ttlHours?: number }} [opts={}]
 * @returns {{
 *   user: ReturnType<typeof toPublicUser>,
 *   session: { rawToken: string, csrfToken: string, expiresAt: string },
 * }}
 */
export function loginUser(db, input, opts = {}) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
  if (!input || typeof input !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'Email and password are required.');
  }
  const rawEmail = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (rawEmail.length === 0 || password.length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'Email and password are required.');
  }

  const userRow = rowToObj(
    db.prepare(`
      SELECT id, email, name, password_hash, role, is_demo_user, email_verified_at, google_sub, totp_secret, totp_enabled, recovery_codes_json, created_at, updated_at
      FROM users
      WHERE email = ?
    `).get(rawEmail),
  );

  if (!userRow) {
    verifyPassword(password, DUMMY_PASSWORD_HASH);
    throw new AppError('INVALID_CREDENTIALS', 401, 'Invalid email or password.');
  }

  const ok = verifyPassword(password, String(userRow.password_hash));
  if (!ok || Number(userRow.is_demo_user) === 1) {
    throw new AppError('INVALID_CREDENTIALS', 401, 'Invalid email or password.');
  }

  // Enforce TOTP 2FA (or single-use recovery code) when enabled on the account
  if (Number(userRow.totp_enabled || 0) === 1 && userRow.totp_secret) {
    const code = typeof input.totpCode === 'string' ? input.totpCode.trim() : '';
    if (!code) {
      throw new AppError('TOTP_REQUIRED', 401, 'Enter the 6-digit code from your authenticator app (or a backup code).', {
        totpRequired: true,
      });
    }
    const totpOk = verifyTotpCode(String(userRow.totp_secret), code);
    if (!totpOk) {
      let hashes = [];
      try {
        hashes = JSON.parse(String(userRow.recovery_codes_json || '[]'));
      } catch {
        hashes = [];
      }
      const rec = consumeRecoveryCode(hashes, code);
      if (!rec.matched) {
        throw new AppError('INVALID_TOTP', 401, 'Invalid verification code or backup code.', { totpRequired: true });
      }
      db.prepare('UPDATE users SET recovery_codes_json = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(rec.remainingHashes),
        nowIso(),
        String(userRow.id),
      );
    }
  }

  const session = createSession(db, String(userRow.id), {
    isDemo: false,
    ttlHours: opts.ttlHours,
  });

  db.prepare(`
    INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
    VALUES (?, NULL, ?, 'auth.login', 'user', ?, '{}', ?)
  `).run(newId('evt'), String(userRow.id), String(userRow.id), nowIso());

  return {
    user: toPublicUser(userRow),
    session,
  };
}

/**
 * Create an isolated synthetic demo user (`is_demo_user = 1`), seed a fresh demo
 * workspace via `seedDemoWorkspace()`, and return an ephemeral demo session.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} [asOfDate]
 * @param {{ ttlHours?: number }} [opts={}]
 * @returns {{
 *   user: ReturnType<typeof toPublicUser>,
 *   session: { rawToken: string, csrfToken: string, expiresAt: string },
 *   workspace: ReturnType<typeof toWorkspaceSummary>,
 *   seedSummary: {
 *     vendors: number,
 *     invoices: number,
 *     invoiceLines: number,
 *     findingsCount: number,
 *     totalVarianceCents: number,
 *     criticalCount: number,
 *   },
 * }}
 */
export function createDemoSession(db, asOfDate, opts = {}) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }

  const userId = newId('usr');
  const entitlementId = newId('ent');
  const email = `demo-${userId}@demo.freightparity.invalid`;
  const ts = nowIso();
  const unusablePasswordHash = hashPassword(crypto.randomBytes(32).toString('base64url'));

  withTransaction(db, () => {
    db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, is_demo_user, created_at, updated_at)
      VALUES (?, ?, 'Demo Visitor', ?, 'demo', 1, ?, ?)
    `).run(userId, email, unusablePasswordHash, ts, ts);

    db.prepare(`
      INSERT INTO entitlements (
        id, user_id, tier_id, source, status, billing_interval,
        external_customer_id, external_subscription_id, period_start, period_end, updated_at
      ) VALUES (?, ?, 'free_preview', 'default', 'active', NULL, NULL, NULL, NULL, NULL, ?)
    `).run(entitlementId, userId, ts);
  });

  /** @type {ReturnType<typeof seedDemoWorkspace>} */
  let seeded;
  try {
    seeded = seedDemoWorkspace(db, userId, asOfDate ? { asOfDate } : {});
  } catch (err) {
    try {
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    } catch {
      // Preserve original seed error.
    }
    throw err;
  }

  const session = createSession(db, userId, {
    isDemo: true,
    ttlHours: opts.ttlHours ?? DEFAULT_DEMO_SESSION_TTL_HOURS,
  });

  const userRow = rowToObj(
    db.prepare(`
      SELECT id, email, name, role, is_demo_user, created_at, updated_at
      FROM users
      WHERE id = ?
    `).get(userId),
  );
  const wsRow = rowToObj(
    db.prepare('SELECT * FROM workspaces WHERE id = ? AND owner_user_id = ?').get(seeded.workspaceId, userId),
  );

  return {
    user: toPublicUser(userRow),
    session,
    workspace: toWorkspaceSummary(wsRow),
    seedSummary: seeded.summary,
  };
}

/**
 * Look up an active session by its raw opaque token (hashed with SHA-256 before query).
 * Joins user metadata and computes the user's active entitlement summary.
 * Expired sessions are deleted and return `null`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} rawToken
 * @returns {{
 *   session: {
 *     id: string,
 *     user_id: string,
 *     token_hash: string,
 *     csrf_token: string,
 *     is_demo: number,
 *     expires_at: string,
 *     created_at: string,
 *     last_seen_at: string,
 *   },
 *   user: ReturnType<typeof toPublicUser>,
 *   entitlement: ReturnType<typeof buildActiveEntitlementSummary>,
 * } | null}
 */
export function getSessionFromToken(db, rawToken) {
  if (!db || typeof rawToken !== 'string' || !SESSION_TOKEN_RE.test(rawToken)) {
    return null;
  }

  const tokenHash = sha256Hex(rawToken);
  const row = rowToObj(
    db.prepare(`
      SELECT
        s.id AS s_id,
        s.user_id AS s_user_id,
        s.token_hash AS s_token_hash,
        s.csrf_token AS s_csrf_token,
        s.is_demo AS s_is_demo,
        s.expires_at AS s_expires_at,
        s.created_at AS s_created_at,
        s.last_seen_at AS s_last_seen_at,
        u.id AS u_id,
        u.email AS u_email,
        u.name AS u_name,
        u.role AS u_role,
        u.is_demo_user AS u_is_demo_user,
        u.email_verified_at AS u_email_verified_at,
        u.google_sub AS u_google_sub,
        u.totp_enabled AS u_totp_enabled,
        u.created_at AS u_created_at,
        u.updated_at AS u_updated_at
      FROM sessions s
      INNER JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(tokenHash),
  );

  if (!row) {
    return null;
  }

  const nowMs = Date.now();
  const expiresMs = Date.parse(String(row.s_expires_at));
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(String(row.s_id));
    return null;
  }

  let lastSeenAt = String(row.s_last_seen_at);
  const lastSeenMs = Date.parse(lastSeenAt);
  if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= LAST_SEEN_THROTTLE_MS) {
    lastSeenAt = new Date(nowMs).toISOString();
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(lastSeenAt, String(row.s_id));
  }

  const user = toPublicUser({
    id: row.u_id,
    email: row.u_email,
    name: row.u_name,
    role: row.u_role,
    is_demo_user: row.u_is_demo_user,
    email_verified_at: row.u_email_verified_at,
    google_sub: row.u_google_sub,
    totp_enabled: row.u_totp_enabled,
    created_at: row.u_created_at,
    updated_at: row.u_updated_at,
  });

  const entitlement = buildActiveEntitlementSummary(db, user.id, nowMs, user.createdAt);

  return {
    session: {
      id: String(row.s_id),
      user_id: String(row.s_user_id),
      token_hash: String(row.s_token_hash),
      csrf_token: String(row.s_csrf_token),
      is_demo: Number(row.s_is_demo),
      expires_at: String(row.s_expires_at),
      created_at: String(row.s_created_at),
      last_seen_at: lastSeenAt,
    },
    user,
    entitlement,
  };
}

/**
 * Revoke (delete) a single session identified by its raw opaque token.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} rawToken
 * @returns {boolean}
 */
export function revokeSession(db, rawToken) {
  if (!db || typeof rawToken !== 'string' || rawToken.length === 0) {
    return false;
  }
  const tokenHash = sha256Hex(rawToken);
  const info = db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  return Number(info.changes) > 0;
}

/**
 * Delete all expired sessions and return the number of removed rows.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {number}
 */
export function pruneExpiredSessions(db) {
  if (!db) {
    return 0;
  }
  const info = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
  return Number(info.changes);
}

/**
 * Parse an HTTP `Cookie` header safely into a key-value map.
 * Guards against prototype-pollution keys and malformed percent-encodings.
 *
 * @param {string} [cookieHeader]
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  /** @type {Record<string, string>} */
  const cookies = {};
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return cookies;
  }

  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    if (!name || !COOKIE_NAME_RE.test(name) || DANGEROUS_OBJECT_KEYS.has(name)) {
      continue;
    }
    let rawValue = part.slice(eqIndex + 1).trim();
    if (rawValue.length >= 2 && rawValue.startsWith('"') && rawValue.endsWith('"')) {
      rawValue = rawValue.slice(1, -1);
    }
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

/**
 * Extract an authentication token from `Authorization: Bearer <token>` or session cookie.
 * When an `Authorization` header is present, cookies are intentionally ignored to prevent
 * mixed-auth confusion attacks.
 *
 * @param {import('node:http').IncomingMessage | { headers?: Record<string, string | string[] | undefined> }} req
 * @returns {{ token: string | null, source: 'bearer' | 'cookie' | null }}
 */
export function extractAuthToken(req) {
  const authHeader = getHeader(req, 'authorization');
  if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (match && match[1]) {
      return { token: match[1], source: 'bearer' };
    }
    return { token: null, source: null };
  }

  const cookieHeader = getHeader(req, 'cookie');
  const cookies = parseCookies(cookieHeader);
  const cookieToken = cookies[HOST_SESSION_COOKIE_NAME] || cookies[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return { token: cookieToken, source: 'cookie' };
  }

  return { token: null, source: null };
}

/**
 * Require an authenticated active session on an HTTP request.
 * Throws `AppError('UNAUTHORIZED', 401)` when missing, malformed, or expired.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {import('node:http').IncomingMessage | { headers?: Record<string, string | string[] | undefined> }} req
 */
export function requireAuth(db, req) {
  const { token, source } = extractAuthToken(req);
  if (!token || !source) {
    throw new AppError('UNAUTHORIZED', 401, 'Authentication required.');
  }
  const ctx = getSessionFromToken(db, token);
  if (!ctx) {
    throw new AppError('UNAUTHORIZED', 401, 'Invalid or expired session.');
  }
  return {
    ...ctx,
    authSource: source,
    rawToken: token,
  };
}

/**
 * Assert strict workspace ownership (`workspaces.owner_user_id = userId`).
 * Returns `404 WORKSPACE_NOT_FOUND` on both missing and foreign workspaces to
 * prevent cross-tenant ID enumeration.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {string} workspaceId
 * @returns {Record<string, unknown>}
 */
export function assertWorkspaceAccess(db, userId, workspaceId) {
  if (
    !db
    || typeof userId !== 'string'
    || userId.trim().length === 0
    || typeof workspaceId !== 'string'
    || workspaceId.trim().length === 0
  ) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found or access denied.');
  }

  const workspace = rowToObj(
    db.prepare('SELECT * FROM workspaces WHERE id = ? AND owner_user_id = ?').get(workspaceId, userId),
  );
  if (!workspace) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found or access denied.');
  }
  return workspace;
}

/**
 * Verify CSRF defense-in-depth checks on cookie-authenticated mutating requests.
 * Bearer-authenticated requests are exempt (not subject to ambient cookies).
 *
 * Cookie-authenticated requests must satisfy:
 *   1. `Sec-Fetch-Site` (when present) must be `'same-origin'`.
 *   2. `Origin` (when present) must match the request `Host` header (or `config.publicBaseUrl`
 *      only when `Host` header is absent).
 *   3. `X-FreightParity-CSRF` header equals `'1'`, OR `X-FreightParity-CSRF` / `X-CSRF-Token`
 *      matches `expectedCsrfToken` in constant time.
 *
 * @param {import('node:http').IncomingMessage | { method?: string, headers?: Record<string, string | string[] | undefined> }} req
 * @param {'bearer' | 'cookie' | null | undefined} authSource
 * @param {{ publicBaseUrl?: string } | null | undefined} config
 * @param {string} [expectedCsrfToken]
 */
export function verifyCsrf(req, authSource, config, expectedCsrfToken) {
  if (authSource === 'bearer') {
    return;
  }

  const method = req && typeof req.method === 'string' ? req.method.toUpperCase() : '';
  if (method && SAFE_HTTP_METHODS.has(method)) {
    return;
  }

  const secFetchSite = getHeader(req, 'sec-fetch-site');
  if (typeof secFetchSite === 'string' && secFetchSite.trim().length > 0) {
    if (secFetchSite.trim().toLowerCase() !== 'same-origin') {
      throw new AppError('CSRF_FAILED', 403, 'Cross-site request rejected.');
    }
  }

  const originHeader = getHeader(req, 'origin');
  if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
    const rawOrigin = originHeader.trim();
    if (rawOrigin === 'null') {
      throw new AppError('CSRF_FAILED', 403, 'Null Origin header rejected.');
    }
    /** @type {URL} */
    let parsedOrigin;
    try {
      parsedOrigin = new URL(rawOrigin);
    } catch {
      throw new AppError('CSRF_FAILED', 403, 'Malformed Origin header.');
    }
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
      throw new AppError('CSRF_FAILED', 403, 'Unsupported Origin protocol.');
    }

    const reqHost = getHeader(req, 'host');
    if (typeof reqHost === 'string' && reqHost.trim().length > 0) {
      const normalizedReqHost = normalizeHostHeader(reqHost, parsedOrigin.protocol);
      if (!normalizedReqHost || parsedOrigin.host.toLowerCase() !== normalizedReqHost) {
        throw new AppError('CSRF_FAILED', 403, 'Origin does not match Host header.');
      }
    } else if (config && typeof config.publicBaseUrl === 'string' && config.publicBaseUrl.trim().length > 0) {
      let expectedOrigin;
      try {
        expectedOrigin = new URL(config.publicBaseUrl).origin.toLowerCase();
      } catch {
        throw new AppError('CSRF_FAILED', 403, 'Origin validation failed.');
      }
      if (parsedOrigin.origin.toLowerCase() !== expectedOrigin) {
        throw new AppError('CSRF_FAILED', 403, 'Origin does not match configured publicBaseUrl.');
      }
    } else {
      throw new AppError('CSRF_FAILED', 403, 'Unable to verify request Origin without Host header.');
    }
  }

  const csrfHeader = getHeader(req, CSRF_HEADER_NAME);
  if (csrfHeader === '1') {
    return;
  }

  if (typeof expectedCsrfToken === 'string' && expectedCsrfToken.length > 0) {
    if (typeof csrfHeader === 'string' && timingSafeStringEqual(csrfHeader, expectedCsrfToken)) {
      return;
    }
    const altCsrfHeader = getHeader(req, ALT_CSRF_HEADER_NAME);
    if (typeof altCsrfHeader === 'string' && timingSafeStringEqual(altCsrfHeader, expectedCsrfToken)) {
      return;
    }
  }

  throw new AppError('CSRF_FAILED', 403, 'Missing or invalid X-FreightParity-CSRF header.');
}

/**
 * Build a hardened `Set-Cookie` header value for an opaque session token.
 * Emits `HttpOnly; SameSite=Lax; Path=/` and adds `Secure` when `secure === true`.
 *
 * @param {string} rawToken
 * @param {number} maxAgeSeconds
 * @param {boolean} secure
 * @returns {string}
 */
export function buildSessionCookie(rawToken, maxAgeSeconds, secure) {
  if (typeof rawToken !== 'string' || rawToken.length === 0 || COOKIE_UNSAFE_VAL_RE.test(rawToken)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Invalid session token format.');
  }
  const maxAge = Number.isFinite(maxAgeSeconds) ? Math.max(0, Math.floor(maxAgeSeconds)) : 0;
  const parts = [
    `${SESSION_COOKIE_NAME}=${rawToken}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Build a `Set-Cookie` header that clears the session cookie immediately.
 * @param {boolean} secure
 * @returns {string}
 */
export function buildClearSessionCookie(secure) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Request a password reset token for an account without leaking whether the email exists.
 * Generates a 32-byte random token, stores only its SHA-256 hash in `password_reset_tokens`
 * with a 1-hour TTL, and dispatches the reset link via `src/notify.js`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} email
 * @param {Record<string, any> | null} [config=null]
 * @returns {Promise<{ ok: true, message: string }>}
 */
export async function requestPasswordReset(db, email, config = null) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }

  const neutralResponse = {
    ok: true,
    message: 'If an account exists for that email, password reset instructions have been sent.',
  };

  let normalizedEmail = '';
  try {
    normalizedEmail = normalizeAndValidateEmail(email);
  } catch {
    // Perform equivalent hashing work and return the exact same neutral response.
    sha256Hex(crypto.randomBytes(RESET_TOKEN_BYTES).toString('base64url'));
    return neutralResponse;
  }

  const userRow = rowToObj(
    db.prepare(`
      SELECT id, email, name, is_demo_user
      FROM users
      WHERE email = ?
    `).get(normalizedEmail),
  );

  if (!userRow || Number(userRow.is_demo_user) === 1) {
    sha256Hex(crypto.randomBytes(RESET_TOKEN_BYTES).toString('base64url'));
    return neutralResponse;
  }

  const prtCols = getTableColumns(db, 'password_reset_tokens');
  if (!prtCols.has('token_hash') || !prtCols.has('user_id') || !prtCols.has('expires_at')) {
    throw new AppError('INTERNAL_ERROR', 500, 'password_reset_tokens table is not initialized.');
  }

  const rawToken = crypto.randomBytes(RESET_TOKEN_BYTES).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + RESET_TOKEN_TTL_MS).toISOString();

  withTransaction(db, () => {
    db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(String(userRow.id));

    /** @type {Array<[string, unknown]>} */
    const entries = [];
    if (prtCols.has('id')) entries.push(['id', newId('prt')]);
    entries.push(['user_id', String(userRow.id)]);
    entries.push(['token_hash', tokenHash]);
    entries.push(['expires_at', expiresAt]);
    if (prtCols.has('created_at')) entries.push(['created_at', createdAt]);
    if (prtCols.has('used_at')) entries.push(['used_at', null]);
    if (prtCols.has('consumed_at')) entries.push(['consumed_at', null]);

    const colNames = entries.map(([col]) => col).join(', ');
    const placeholders = entries.map(() => '?').join(', ');
    const values = entries.map(([, val]) => val);
    db.prepare(`INSERT INTO password_reset_tokens (${colNames}) VALUES (${placeholders})`).run(...values);

    db.prepare(`
      INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
      VALUES (?, NULL, ?, 'auth.password_reset_requested', 'user', ?, ?, ?)
    `).run(newId('evt'), String(userRow.id), String(userRow.id), JSON.stringify({ expiresAt }), createdAt);
  });

  const baseUrl = String((config && config.publicBaseUrl) || 'http://127.0.0.1:4310').replace(/\/+$/, '');
  const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
  const mailPayload = {
    to: String(userRow.email),
    subject: 'Reset your FreightParity password',
    text: `Use this link within 1 hour to reset your FreightParity password:\n${resetUrl}\n\nIf you did not request this reset, you can safely ignore this email.`,
    type: 'password_reset',
    meta: {
      userId: String(userRow.id),
      expiresAt,
    },
  };

  try {
    const { sendNotification } = await import('./notify.js');
    if (typeof sendNotification === 'function') {
      await sendNotification(config && typeof config === 'object' ? config : {}, mailPayload);
    }
  } catch {
    // Do not leak delivery errors or account existence to the caller.
  }

  return neutralResponse;
}

/**
 * Confirm a password reset using a raw reset token, update the user's password hash,
 * consume/invalidate the token, and revoke ALL prior sessions for that user.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} rawToken
 * @param {string} newPassword
 * @returns {{ ok: true, userId: string, revokedSessions: number }}
 */
export function confirmPasswordReset(db, rawToken, newPassword) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (token.length < 16 || token.length > 256) {
    throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired password reset token.');
  }

  if (typeof newPassword !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, `Password must be at least ${MIN_REGISTER_PASSWORD_CHARS} characters.`);
  }
  const normalizedPw = newPassword.normalize('NFKC');
  if (Array.from(normalizedPw).length < MIN_REGISTER_PASSWORD_CHARS) {
    throw new AppError('VALIDATION_ERROR', 400, `Password must be at least ${MIN_REGISTER_PASSWORD_CHARS} characters.`);
  }
  if (Buffer.byteLength(normalizedPw, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new AppError('VALIDATION_ERROR', 400, `Password must not exceed ${MAX_PASSWORD_BYTES} bytes.`);
  }

  const prtCols = getTableColumns(db, 'password_reset_tokens');
  if (!prtCols.has('token_hash') || !prtCols.has('user_id') || !prtCols.has('expires_at')) {
    throw new AppError('INTERNAL_ERROR', 500, 'password_reset_tokens table is not initialized.');
  }

  const tokenHash = sha256Hex(token);
  const preCheck = rowToObj(
    db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(tokenHash),
  );
  const nowMs = Date.now();
  const preExpMs = preCheck && typeof preCheck.expires_at === 'string' ? Date.parse(preCheck.expires_at) : NaN;
  const preAlreadyUsed = preCheck && (
    (prtCols.has('used_at') && preCheck.used_at !== null && preCheck.used_at !== undefined && String(preCheck.used_at).trim() !== '')
    || (prtCols.has('consumed_at') && preCheck.consumed_at !== null && preCheck.consumed_at !== undefined && String(preCheck.consumed_at).trim() !== '')
  );
  if (!preCheck || preAlreadyUsed || !Number.isFinite(preExpMs) || preExpMs <= nowMs) {
    throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired password reset token.');
  }

  // Run scrypt KDF outside the SQLite write transaction so the write lock is never held during hashing.
  const passwordHash = hashPassword(newPassword);

  return withTransaction(db, () => {
    const row = rowToObj(
      db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(tokenHash),
    );
    const txNowMs = Date.now();
    const ts = new Date(txNowMs).toISOString();
    const expMs = row && typeof row.expires_at === 'string' ? Date.parse(row.expires_at) : NaN;
    const alreadyUsed = row && (
      (prtCols.has('used_at') && row.used_at !== null && row.used_at !== undefined && String(row.used_at).trim() !== '')
      || (prtCols.has('consumed_at') && row.consumed_at !== null && row.consumed_at !== undefined && String(row.consumed_at).trim() !== '')
    );
    if (!row || alreadyUsed || !Number.isFinite(expMs) || expMs <= txNowMs) {
      throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired password reset token.');
    }

    const userId = String(row.user_id);

    if (prtCols.has('used_at')) {
      const mark = db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(ts, tokenHash);
      if (Number(mark.changes) !== 1) {
        throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired password reset token.');
      }
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND token_hash != ?').run(userId, tokenHash);
    } else if (prtCols.has('consumed_at')) {
      const mark = db.prepare('UPDATE password_reset_tokens SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL').run(ts, tokenHash);
      if (Number(mark.changes) !== 1) {
        throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired password reset token.');
      }
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND token_hash != ?').run(userId, tokenHash);
    } else {
      const delTok = db.prepare('DELETE FROM password_reset_tokens WHERE token_hash = ?').run(tokenHash);
      if (Number(delTok.changes) !== 1) {
        throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired password reset token.');
      }
      db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(userId);
    }

    const upd = db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, ts, userId);
    if (Number(upd.changes) !== 1) {
      throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired password reset token.');
    }

    const revoked = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    const revokedSessions = Number(revoked.changes);

    db.prepare(`
      INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
      VALUES (?, NULL, ?, 'auth.password_reset_completed', 'user', ?, ?, ?)
    `).run(newId('evt'), userId, userId, JSON.stringify({ revokedSessions }), ts);

    return { ok: true, userId, revokedSessions };
  });
}

/**
 * Change password for an authenticated non-demo user. Verifies current password
 * via scrypt + timingSafeEqual, updates password hash, and revokes all other sessions.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {string} currentPassword
 * @param {string} newPassword
 * @param {string | null} [keepSessionId=null]
 * @returns {{ ok: true, revokedSessions: number }}
 */
export function changePassword(db, userId, currentPassword, newPassword, keepSessionId = null) {
  if (!db) throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  const row = rowToObj(
    db.prepare('SELECT id, password_hash, is_demo_user FROM users WHERE id = ?').get(String(userId || '')),
  );
  if (!row) {
    throw new AppError('UNAUTHORIZED', 401, 'Account not found.');
  }
  if (Number(row.is_demo_user) === 1) {
    throw new AppError('DEMO_ONLY_ACTION', 403, 'Demo accounts cannot change passwords. Create a real account instead.');
  }
  if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, String(row.password_hash))) {
    throw new AppError('INVALID_CREDENTIALS', 401, 'Current password is incorrect.');
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    throw new AppError('VALIDATION_ERROR', 400, 'New password must be at least 8 characters.');
  }
  const newHash = hashPassword(newPassword);
  const ts = nowIso();

  return withTransaction(db, () => {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(newHash, ts, String(row.id));
    let revokedSessions = 0;
    if (keepSessionId) {
      const del = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(String(row.id), String(keepSessionId));
      revokedSessions = Number(del.changes);
    } else {
      const del = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(String(row.id));
      revokedSessions = Number(del.changes);
    }
    db.prepare(`
      INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
      VALUES (?, NULL, ?, 'auth.password_changed', 'user', ?, ?, ?)
    `).run(newId('evt'), String(row.id), String(row.id), JSON.stringify({ revokedSessions }), ts);
    return { ok: true, revokedSessions };
  });
}

/**
 * Remove expired demo users (and cascade-delete their orphaned demo workspaces,
 * invoices, findings, and packets) so disk does not grow unboundedly.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} [maxAgeHours=24]
 * @returns {number} Number of demo users removed
 */
export function pruneExpiredDemoUsers(db, maxAgeHours = 24) {
  if (!db) return 0;
  const ttlHours = Number.isFinite(Number(maxAgeHours)) && Number(maxAgeHours) > 0 ? Number(maxAgeHours) : 24;
  const now = nowIso();
  const cutoff = new Date(Date.now() - ttlHours * 60 * 60 * 1000).toISOString();
  const result = db.prepare(`
    DELETE FROM users
    WHERE is_demo_user = 1
      AND created_at < ?
      AND NOT EXISTS (
        SELECT 1 FROM sessions s
        WHERE s.user_id = users.id AND s.expires_at > ?
      )
  `).run(cutoff, now);
  return Number(result.changes || 0);
}

// ---------------------------------------------------------------------------
// Email Verification, TOTP 2FA & Google OAuth 2.0 (PKCE)
// ---------------------------------------------------------------------------

/**
 * Send a one-time email verification link (24h expiry, SHA-256 hashed in DB).
 */
export async function requestEmailVerification(db, userId, email, config = null) {
  const row = rowToObj(
    db.prepare('SELECT id, email, is_demo_user, email_verified_at FROM users WHERE id = ?').get(String(userId || '')),
  );
  if (!row || Number(row.is_demo_user) === 1) {
    return { ok: true, alreadyVerified: false };
  }
  if (row.email_verified_at) {
    return { ok: true, alreadyVerified: true };
  }
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  withTransaction(db, () => {
    db.prepare('DELETE FROM email_verification_tokens WHERE user_id = ?').run(String(row.id));
    db.prepare(`
      INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at, used_at, created_at)
      VALUES (?, ?, ?, ?, NULL, ?)
    `).run(newId('evtkn'), String(row.id), tokenHash, expiresAt, createdAt);
  });

  const baseUrl = String((config && config.publicBaseUrl) || 'http://127.0.0.1:4310').replace(/\/+$/, '');
  const verifyUrl = `${baseUrl}/verify-email?token=${encodeURIComponent(rawToken)}`;
  try {
    const { sendNotification } = await import('./notify.js');
    await sendNotification(config && typeof config === 'object' ? config : {}, {
      to: String(email || row.email),
      subject: 'Confirm your FreightParity email address',
      text: `Welcome to FreightParity!\n\nConfirm your email by opening this link (valid for 24 hours):\n${verifyUrl}\n\nIf you did not create this account, you can ignore this email.`,
      type: 'email_verification',
      meta: { userId: String(row.id), expiresAt },
    });
  } catch {
    // Outbox/webhook failure does not break signup
  }
  return { ok: true, alreadyVerified: false };
}

/**
 * Consume a one-time email verification token and mark `users.email_verified_at`.
 */
export function confirmEmailVerification(db, rawToken) {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (token.length < 16 || token.length > 256) {
    throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired verification link.');
  }
  const tokenHash = sha256Hex(token);
  const ts = nowIso();
  const nowMs = Date.now();

  return withTransaction(db, () => {
    const row = rowToObj(
      db.prepare('SELECT id, user_id, expires_at, used_at FROM email_verification_tokens WHERE token_hash = ?').get(tokenHash),
    );
    if (!row || row.used_at || Date.parse(String(row.expires_at)) <= nowMs) {
      throw new AppError('VALIDATION_ERROR', 400, 'Invalid or expired verification link.');
    }
    db.prepare('UPDATE email_verification_tokens SET used_at = ? WHERE id = ?').run(ts, String(row.id));
    db.prepare('UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, String(row.user_id));
    return { ok: true, userId: String(row.user_id), emailVerifiedAt: ts };
  });
}

/**
 * Begin 2FA setup: stores pending TOTP secret + hashed recovery codes (disabled until confirmed).
 */
export function setupTotp2fa(db, userId) {
  const row = rowToObj(db.prepare('SELECT id, email, is_demo_user FROM users WHERE id = ?').get(String(userId || '')));
  if (!row) throw new AppError('UNAUTHORIZED', 401, 'Account not found.');
  if (Number(row.is_demo_user) === 1) {
    throw new AppError('DEMO_ONLY_ACTION', 403, 'Two-factor login is not available in the sample workspace.');
  }
  const secret = generateTotpSecret();
  const recovery = generateRecoveryCodes(8);
  const otpauthUri = buildOtpAuthUri({ secret, email: String(row.email), issuer: 'FreightParity' });

  db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 0, recovery_codes_json = ?, updated_at = ? WHERE id = ?').run(
    secret,
    JSON.stringify(recovery.hashes),
    nowIso(),
    String(row.id),
  );
  return { secret, otpauthUri, recoveryCodes: recovery.plaintext };
}

/**
 * Confirm and turn ON 2FA by verifying a live 6-digit authenticator code.
 */
export function enableTotp2fa(db, userId, code) {
  const row = rowToObj(db.prepare('SELECT id, totp_secret, is_demo_user FROM users WHERE id = ?').get(String(userId || '')));
  if (!row || Number(row.is_demo_user) === 1 || !row.totp_secret) {
    throw new AppError('VALIDATION_ERROR', 400, 'Start 2FA setup first.');
  }
  if (!verifyTotpCode(String(row.totp_secret), code)) {
    throw new AppError('VALIDATION_ERROR', 400, 'That 6-digit code did not match. Check your phone clock and try again.');
  }
  db.prepare('UPDATE users SET totp_enabled = 1, updated_at = ? WHERE id = ?').run(nowIso(), String(row.id));
  return { ok: true, totpEnabled: true };
}

/**
 * Turn OFF 2FA after confirming password or live 6-digit code.
 */
export function disableTotp2fa(db, userId, { password, totpCode } = {}) {
  const row = rowToObj(db.prepare('SELECT id, password_hash, totp_secret FROM users WHERE id = ?').get(String(userId || '')));
  if (!row) throw new AppError('UNAUTHORIZED', 401, 'Account not found.');
  const pwOk = typeof password === 'string' && password.length > 0 && verifyPassword(password, String(row.password_hash));
  const codeOk = Boolean(row.totp_secret && totpCode && verifyTotpCode(String(row.totp_secret), totpCode));
  if (!pwOk && !codeOk) {
    throw new AppError('INVALID_CREDENTIALS', 401, 'Confirm your password or current 6-digit code to turn off 2FA.');
  }
  db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes_json = '[]', updated_at = ? WHERE id = ?").run(
    nowIso(),
    String(row.id),
  );
  return { ok: true, totpEnabled: false };
}

/**
 * Create a short-lived PKCE state row for Google OAuth 2.0.
 */
export function createGoogleOAuthState(db) {
  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
  const stateHash = sha256Hex(state);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO oauth_states (state_hash, code_verifier, provider, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
    stateHash,
    codeVerifier,
    'google',
    expiresAt,
    now,
  );
  return { state, codeChallenge };
}

/**
 * Validate and consume a Google OAuth PKCE state token (one-time use).
 */
export function consumeGoogleOAuthState(db, rawState) {
  const state = typeof rawState === 'string' ? rawState.trim() : '';
  if (state.length < 16) {
    throw new AppError('VALIDATION_ERROR', 400, 'Invalid Google sign-in state.');
  }
  const stateHash = sha256Hex(state);
  const row = rowToObj(db.prepare('SELECT state_hash, code_verifier, expires_at FROM oauth_states WHERE state_hash = ?').get(stateHash));
  db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(stateHash);
  if (!row || Date.parse(String(row.expires_at)) <= Date.now()) {
    throw new AppError('VALIDATION_ERROR', 400, 'Google sign-in session expired. Please try again.');
  }
  return { codeVerifier: String(row.code_verifier) };
}

/**
 * Log in or register a verified Google user (marks `email_verified_at` automatically).
 */
export function loginOrRegisterGoogleUser(db, profile, opts = {}) {
  const email = String(profile?.email || '').trim().toLowerCase();
  const sub = String(profile?.sub || '').trim();
  const name = String(profile?.name || email.split('@')[0] || 'User').trim().slice(0, 120);
  if (!email || !sub || profile?.email_verified === false) {
    throw new AppError('VALIDATION_ERROR', 400, 'Google account did not return a verified email address.');
  }
  const ts = nowIso();
  const existing = rowToObj(
    db.prepare('SELECT * FROM users WHERE google_sub = ? OR email = ?').get(sub, email),
  );
  if (existing && Number(existing.is_demo_user) !== 1) {
    db.prepare('UPDATE users SET google_sub = ?, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?').run(
      sub,
      ts,
      ts,
      String(existing.id),
    );
    const session = createSession(db, String(existing.id), { isDemo: false, ttlHours: opts.ttlHours });
    const refreshed = rowToObj(db.prepare('SELECT * FROM users WHERE id = ?').get(String(existing.id)));
    return { user: toPublicUser(refreshed), session, isNew: false };
  }
  const randomPw = crypto.randomBytes(24).toString('base64url');
  const reg = registerUser(db, { email, password: randomPw, name }, { ttlHours: opts.ttlHours });
  db.prepare('UPDATE users SET google_sub = ?, email_verified_at = ?, updated_at = ? WHERE id = ?').run(
    sub,
    ts,
    ts,
    reg.user.id,
  );
  const refreshed = rowToObj(db.prepare('SELECT * FROM users WHERE id = ?').get(reg.user.id));
  return { user: toPublicUser(refreshed), session: reg.session, defaultWorkspace: reg.defaultWorkspace, isNew: true };
}
