/**
 * FreightParity — Zero-Dependency RFC 6238 TOTP (2FA) & Recovery Codes
 * Compatible with Google Authenticator, Microsoft Authenticator, Authy, 1Password.
 * Built strictly on Node.js v24 built-in `node:crypto`.
 */

import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Encode raw bytes to unpadded RFC 4648 Base32.
 * @param {Buffer} buf
 * @returns {string}
 */
export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < buf.length; i += 1) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

/**
 * Decode RFC 4648 Base32 string (ignoring spaces/hyphens/padding) to Buffer.
 * @param {string} input
 * @returns {Buffer}
 */
export function base32Decode(input) {
  const clean = String(input || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * Generate a 160-bit Base32 TOTP secret.
 * @returns {string}
 */
export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

/**
 * Build standard `otpauth://` URI for authenticator apps.
 * @param {{ secret: string, email: string, issuer?: string }} opts
 * @returns {string}
 */
export function buildOtpAuthUri({ secret, email, issuer = 'FreightParity' }) {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

/**
 * Compute a 6-digit TOTP code for a given epoch ms timestamp.
 * @param {string} secretBase32
 * @param {number} [nowMs=Date.now()]
 * @param {number} [stepSeconds=30]
 * @returns {string}
 */
export function computeTotpCode(secretBase32, nowMs = Date.now(), stepSeconds = 30) {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(nowMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

/**
 * Verify a 6-digit TOTP code allowing ±1 clock window (30s skew).
 * @param {string} secretBase32
 * @param {string} code
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean}
 */
export function verifyTotpCode(secretBase32, code, nowMs = Date.now()) {
  const candidate = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(candidate)) return false;
  const candBuf = Buffer.from(candidate, 'utf8');
  for (const offsetSteps of [-1, 0, 1]) {
    const expected = computeTotpCode(secretBase32, nowMs + offsetSteps * 30_000);
    const expBuf = Buffer.from(expected, 'utf8');
    if (candBuf.length === expBuf.length && crypto.timingSafeEqual(candBuf, expBuf)) {
      return true;
    }
  }
  return false;
}

/**
 * Generate 8 single-use recovery codes (plaintext returned once + SHA-256 hashes for DB).
 * @param {number} [count=8]
 * @returns {{ plaintext: string[], hashes: string[] }}
 */
export function generateRecoveryCodes(count = 8) {
  const plaintext = [];
  const hashes = [];
  for (let i = 0; i < count; i += 1) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    plaintext.push(formatted);
    hashes.push(hashRecoveryCode(formatted));
  }
  return { plaintext, hashes };
}

/**
 * Normalize and SHA-256 hash a recovery code for storage/comparison.
 * @param {string} raw
 * @returns {string}
 */
export function hashRecoveryCode(raw) {
  const normalized = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Verify and consume a recovery code from a JSON-array hash list.
 * @param {string[]} storedHashes
 * @param {string} inputCode
 * @returns {{ matched: boolean, remainingHashes: string[] }}
 */
export function consumeRecoveryCode(storedHashes, inputCode) {
  if (!Array.isArray(storedHashes) || !inputCode) {
    return { matched: false, remainingHashes: Array.isArray(storedHashes) ? storedHashes : [] };
  }
  const candHash = Buffer.from(hashRecoveryCode(inputCode), 'hex');
  const remaining = [];
  let matched = false;
  for (const h of storedHashes) {
    if (!matched && typeof h === 'string' && h.length === 64) {
      const target = Buffer.from(h, 'hex');
      if (target.length === candHash.length && crypto.timingSafeEqual(target, candHash)) {
        matched = true;
        continue;
      }
    }
    remaining.push(h);
  }
  return { matched, remainingHashes: remaining };
}
