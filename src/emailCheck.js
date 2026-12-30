/**
 * FreightParity — Email Domain Deliverability & Disposable Email Check
 *
 * Uses Node.js v24 built-in `node:dns/promises` (zero external dependencies).
 * Format checks alone do NOT prove ownership — always pair with the secret
 * verification link flow (`/verify-email?token=...`).
 */

import dns from 'node:dns/promises';

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamail.info',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'throwawaymail.com',
  'yopmail.com',
  'sharklasers.com',
  'trashmail.com',
  'getnada.com',
  'maildrop.cc',
  'fakeinbox.com',
  'dispostable.com',
  'mintemail.com',
  'mohmal.com',
]);

const COMMON_TYPO_DOMAINS = new Map([
  ['gmail.con', 'gmail.com'],
  ['gmial.com', 'gmail.com'],
  ['gmai.com', 'gmail.com'],
  ['yaho.com', 'yahoo.com'],
  ['yahoo.con', 'yahoo.com'],
  ['hotmial.com', 'hotmail.com'],
  ['outlok.com', 'outlook.com'],
  ['outlook.con', 'outlook.com'],
]);

/**
 * Validate whether an email domain is non-disposable and (when enabled) has MX records.
 * @param {string} email
 * @param {{ checkMx?: boolean, timeoutMs?: number }} [opts={}]
 * @returns {Promise<{ ok: boolean, reason?: string, suggestion?: string }>}
 */
export async function checkEmailDeliverability(email, opts = {}) {
  const clean = String(email || '').trim().toLowerCase();
  const atIdx = clean.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === clean.length - 1) {
    return { ok: false, reason: 'Please enter a valid email address.' };
  }
  const domain = clean.slice(atIdx + 1);

  if (COMMON_TYPO_DOMAINS.has(domain)) {
    return {
      ok: false,
      reason: `Did you mean @${COMMON_TYPO_DOMAINS.get(domain)}?`,
      suggestion: `${clean.slice(0, atIdx)}@${COMMON_TYPO_DOMAINS.get(domain)}`,
    };
  }

  if (DISPOSABLE_DOMAINS.has(domain)) {
    return { ok: false, reason: 'Please use a permanent email address (temporary mail services are blocked).' };
  }

  if (!opts.checkMx) {
    return { ok: true };
  }

  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : 2500;
  try {
    const mxPromise = dns.resolveMx(domain);
    const timeoutPromise = new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error('DNS_TIMEOUT')), timeoutMs);
      if (typeof t.unref === 'function') t.unref();
    });
    const records = await Promise.race([mxPromise, timeoutPromise]);
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, reason: `The domain "${domain}" does not appear to accept email.` };
    }
    return { ok: true };
  } catch (err) {
    const code = err && typeof err === 'object' ? String(err.code || err.message || '') : '';
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      return { ok: false, reason: `The domain "${domain}" does not appear to exist or accept email.` };
    }
    // Fail open on transient DNS/network errors so offline or restricted hosts never block signups.
    return { ok: true };
  }
}
