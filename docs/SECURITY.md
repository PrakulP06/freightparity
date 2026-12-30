# FreightParity — Cloud SaaS Security Summary

**Last Updated:** December 30, 2026 | **Runtime:** Node.js `v24.16.0` (0 external npm dependencies)

## 1. Authentication & Account Security
- **Passwords:** `crypto.scryptSync` (`maxmem: 64 MiB`) with unique per-user random salt and `crypto.timingSafeEqual` verification.
- **Sessions:** 256-bit CSPRNG opaque tokens stored strictly as SHA-256 hashes inside SQLite (`sessions` table). Cookies use `HttpOnly`, `SameSite=Lax`, and `Secure` in production behind HTTPS (`TRUST_PROXY=true`).
- **Continue with Google:** OAuth 2.0 flow with DB-backed state verification (`oauth_states` table) and exact redirect URI matching (`<PUBLIC_BASE_URL>/api/auth/google/callback`).
- **Email Verification & 2FA:** Built-in signup typo/disposable/MX domain validation (`src/emailCheck.js`), email confirmation & password-reset tokens via **Resend**, and zero-dependency **RFC 6238 TOTP 2FA** (`src/totp.js`) with 8 SHA-256 hashed one-time recovery codes.

## 2. Multi-Tenant Isolation & Data Protection
- **Tenant Scoping:** Every workspace-scoped query routes through `db.forOrg(orgId)` (`src/db.js`), preventing cross-organization reads or writes of invoices, rate cards, or addresses.
- **SQL Injection Defense:** 100% parameterized queries (`?` placeholders) + strict identifier/sort allowlists. `PRAGMA foreign_keys = ON`, `WAL` mode, `busy_timeout = 5000`, `secure_delete = ON`.
- **Audit Trail & Data Deletion:** Append-only `audit_events` logs workspace changes; users can export a full backup (`VACUUM INTO`), clear uploaded records, or delete their workspace anytime in Settings.
- **At-Rest Note:** `node:sqlite` does not provide built-in page-level SQLCipher encryption. Protect the host volume with provider disk encryption and restrictive file permissions.

## 3. Web, Upload & Export Hardening
- **Security Headers:** Strict CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`. Zero external CDNs.
- **CSRF & DNS-Rebinding:** Custom header (`X-FreightParity-CSRF: 1`) + `Origin` / `Sec-Fetch-Site` checks on cookie-authenticated mutations; `Host` header validation.
- **Rate Limiting & Upload Caps:** Bounded in-memory token-bucket rate limiter on `/api/auth/*` and `/api/preview/*` (`429` + `Retry-After`). **10 MiB hard upload cap** (`413`) with streaming line-by-line parsing (`node:readline`).
- **XSS & CSV Formula Safety:** Zero `innerHTML` / `eval` / `child_process` across `src/` and `public/js/`. All exported CSV text cells neutralize spreadsheet formula triggers (`=`, `+`, `-`, `@`, tab/CR/LF). Static serving uses canonical path containment against traversal/dotfiles.

## 4. Payments & Webhook Security (Dodo Payments Only)
- **Fail-Closed Webhooks:** `POST /api/webhooks/dodo` returns **`503`** whenever `DODO_WEBHOOK_SECRET` is unset or a placeholder.
- **Verification & Replay Protection:** Raw-buffer Standard Webhooks HMAC-SHA256 verification (`crypto.timingSafeEqual` + timestamp check) plus persistent deduplication in `processed_webhooks`.
- **Lifecycle:** `payment.failed` moves accounts to `past_due` with a **7-day grace period**; cancellations, expirations, and refunds downgrade cleanly back to `free_preview`.
- **Secrets Hygiene:** `.env` and `data/` are excluded by `.gitignore`. Never commit API keys, webhook secrets, or database files.

## 5. Honest Scope Disclaimers
- Automated audit estimates require human verification against signed BOLs, contracts, and scale tickets before filing claims.
- Provided "as-is" without warranty or uptime SLA. Not legal, tax, or CPA advice.
