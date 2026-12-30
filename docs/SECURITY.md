# FreightParity — Security, Privacy & Threat-Model Specification

**Document ID:** `A16-SECURITY-SPEC`  
**Product:** **FreightParity** (CLI binary: `freightparity`, Niche `N1-FREIGHT-3PL-AUDIT`)  
**Date:** December 28, 2026  
**Status:** Authoritative Engineering Baseline  
**Locked Runtime:** Node.js v24.16.0 (pure ESM, `"type": "module"`), **zero external runtime npm dependencies**  
**Built-In Primitives:** `node:sqlite` (`DatabaseSync`), `node:crypto`, `node:http`, `node:fs`, `node:path`, `node:url`, `node:util` (`parseArgs`), `node:test`, `node:assert/strict`  
**Primary Brief:** [A10_WINNING_BRIEF.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)  
**Payment Rail Reference:** [A08_pricing_wtp_matrix.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)

> **Conformance Language:** The keywords **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** carry normative RFC 2119 meaning. Every security control in this specification MUST be implemented using Node.js v24 standard-library modules only—zero third-party runtime packages and zero external CDN assets.

---

## 1. Executive Summary & Operating Modes

FreightParity processes highly sensitive commercial and personal data: confidential carrier rate cards, contracted discount tiers, SKU dimensions and unit economics, 3PL WMS fulfillment logs, LTL Bills of Lading (BOLs), invoice line items, and **customer/consignee shipping addresses** (PII). Its core trust advantage over cloud contingency auditors (35%–50% ongoing fees per [A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)) is **local-first data sovereignty**: all reconciliation executes deterministically on the customer's machine inside an inspectable SQLite file with zero cloud uploads during audits.

FreightParity supports **three deployment profiles**, and security controls adapt strictly to the active profile:

| Profile | Network Bind | Transport | Auth & Session Mode | Data Storage |
| :--- | :--- | :--- | :--- | :--- |
| **1. Local Desktop (Default)** | `127.0.0.1:4310` (loopback only; `HOST` MUST NOT default to `0.0.0.0`) | HTTP loopback | Local workspace admin account or single-user local mode (`AUTH_MODE=local`); strict `Host` header DNS-rebinding guard | Single local `.sqlite` file per workspace (`DB_PATH`, default `./data/app.sqlite`) |
| **2. Self-Hosted Team / Agency Server** | `HOST` env var (e.g., `127.0.0.1` behind TLS reverse proxy or `0.0.0.0` inside private VPC) | **HTTPS mandatory** (TLS terminated at reverse proxy or edge) | Mandatory `scrypt` login, SHA-256 hashed opaque session cookies (`__Host-fp_session`, `Secure`), RBAC, API keys | Per-client `.sqlite` files (Tier 3 Agency) or `workspace_id`-partitioned SQLite |
| **3. Public Demo / Billing Endpoint** | Behind TLS reverse proxy | **HTTPS mandatory** | Read-only synthetic demo dataset (flagged `is_demo = 1`), zero live customer uploads persisted across sessions; webhook routes enabled **only** when provider secrets are set | Isolated demo `.sqlite` DB + license/webhook control DB |

### Privacy-by-Design Guarantees
- **Zero telemetry / zero phone-home:** Core CLI and Web UI audits perform **zero outbound network requests**. No analytics pixels, no Google Fonts CDN, no third-party JS/CSS CDNs.
- **No LLM / external API ingestion:** Confidential CSV, TSV, JSON, and EDI-210 records never leave the workspace host.
- **Data minimization on imports:** Address normalization stores canonical postal/street hashes (`address_hash`) for deterministic commercial/residential matching where full raw street strings are not required for dispute evidence.
- **Right to delete / workspace purge:** Deleting a workspace executes `PRAGMA secure_delete = ON` deletion (or unlinks the isolated client `.sqlite`, `-wal`, and `-shm` files and overwrites zeroed metadata references) so client data is not left dangling in freelist pages.
- **Honest local-disk boundary:** SQLite files on disk are **not** encrypted at rest by `node:sqlite` itself. Operators MUST rely on OS full-disk encryption (BitLocker, FileVault, LUKS) and restrictive filesystem permissions (`0600` / owner-only Windows ACLs). Do not claim built-in AES-256 SQLite page encryption.

---

## 2. Architecture, Trust Boundaries & Data Flows

```mermaid
flowchart LR
    subgraph TB0["Untrusted External / Browser Origin"]
        U["User Browser / Ops Manager"]
        CLI["CLI Caller / Cron Script"]
        PAY["Stripe / Legacy LemonSqueezy Webhooks"]
        FILES["Uploaded CSV / TSV / JSON / EDI-210"]
        EXTWEB["Arbitrary Websites (CSRF / DNS Rebinding)"]
    end

    subgraph TB1["Boundary 1: Node.js v24 HTTP / CLI Edge"]
        HOST["Host Allowlist + Origin / Sec-Fetch-Site"]
        RL["In-Memory Bounded Rate Limiter"]
        AUTH["Session Cookie / API Key / Webhook HMAC"]
        CAP["Byte, Row, Timeout & Path-Traversal Guards"]
        STATIC["Static Assets (public/index.html, app.html)"]
    end

    subgraph TB2["Boundary 2: Deterministic Engine & Workspace Gate"]
        WS["Workspace Scope Enforcer (workspace_id)"]
        PARSE["RFC-4180 CSV / JSON / EDI-210 Parsers"]
        RULES["9 Zero-LLM Audit Rule Modules"]
        ESC["HTML Escaper + CSV Formula Neutralizer"]
        LIC["Ed25519 Offline License Verifier"]
    end

    subgraph TB3["Boundary 3: Persistence & Exports"]
        DB["SQLite (WAL, parameterized, FK ON, secure_delete ON)"]
        OUT["Exports: CSV / MD / HTML Credit-Memo Packets"]
    end

    U --> HOST --> RL --> AUTH --> CAP
    CLI --> AUTH
    PAY --> RL --> AUTH
    FILES --> CAP
    EXTWEB -. "Blocked: Host/Origin/CSP/SameSite" .-> HOST
    CAP --> STATIC
    CAP --> WS --> PARSE --> RULES --> DB
    WS --> LIC
    RULES --> ESC --> OUT
```

### Primary Assets to Protect
1. **Contracted carrier rate cards & discount tiers** (commercial trade secrets).
2. **Customer/consignee PII** in `address_book`, `wms_orders`, and `invoices` (names, street addresses, postal codes).
3. **Authentication credentials** (`users.password_hash`, `sessions.token_hash`, `api_keys.key_hash`).
4. **Billing & entitlement integrity** (`subscriptions`, `webhook_events`, offline Ed25519 private signing key kept strictly off-host/vendor-only).
5. **Audit-trail integrity** (`audit_findings`, frozen SHA-256 `dispute_packets`, recovery ROI ledger `OPEN -> DISPUTED -> CREDITED`).
6. **Downstream recipients' browsers & Excel/Sheets clients** opening exported dispute packets and CSVs.

---

## 3. STRIDE Threat Model

| Category | Threat Scenario | Attack Vector | Required Mitigation (Section Ref) | Residual Risk |
| :--- | :--- | :--- | :--- | :--- |
| **S — Spoofing** | Attacker impersonates workspace user, agency consultant, or billing webhook | Password brute force, credential stuffing, session token guessing, forged Stripe/LemonSqueezy webhook, stolen API key, localhost DNS rebinding | `scryptSync` + per-user random salt (§4); 256-bit CSPRNG session tokens stored SHA-256 hashed (§5); `timingSafeEqual` HMAC webhooks (§13); API key prefix+hash (§6); `Host` allowlist (§11.3); per-IP + per-account rate limiting (§12) | Low (assuming MFA/SSO via reverse proxy for internet-facing deployments; v1 ships password + API keys) |
| **T — Tampering** | Attacker alters audit findings, bypasses tier limits, tampers with offline license keys, or mutates SQLite rows | SQL injection via CSV/query filters, mass assignment of `role`/`plan`/`workspace_id`, forged license key JSON, replayed webhook events, double-import inflation | Parameterized SQLite queries + identifier allowlists (§8); explicit DTO field picking (no `Object.assign` to DB); Ed25519 offline license verification (§13.4); SHA-256 line idempotency hashes; atomic `webhook_events` dedupe (§13.3); frozen SHA-256 snapshots on `dispute_packets` | Low |
| **R — Repudiation** | User or vendor disputes when a finding was waived, marked `CREDITED`, exported, or imported | Missing actor/timestamp audit trail on state transitions, mutable dispute packet records | Append-only `security_audit_log` (actor user/API-key prefix, `workspace_id`, action, target ID, IP, UTC ISO timestamp, outcome; **no raw secrets/PII**); SHA-256 digest stored with every generated dispute packet and import batch | Low (local DB owner still has OS disk access to modify the `.sqlite` file; note clearly in disclaimers) |
| **I — Information Disclosure** | Cross-tenant leakage of confidential rate cards/addresses, secret leakage in logs/errors, path traversal reading `.env`/`.sqlite` | Missing `workspace_id` predicate (IDOR), `../` or symlink static file traversal, verbose stack traces, `Referrer` header leaks, shared cache headers, accidental `0.0.0.0` bind | Strict server-derived `workspace_id` scoping + `404` on foreign IDs (§7); canonical `realpathSync` path-traversal guard (§10); `Cache-Control: no-store` + `Referrer-Policy: no-referrer` (§11); generic JSON error envelopes; default bind `127.0.0.1` (§11.3); `.sqlite` outside `public/` | Low |
| **D — Denial of Service** | Unauthenticated attacker stalls Node.js event loop, fills disk, or OOMs server | Huge CSV/EDI-210 upload, CSV billion-rows/huge-cell paste, deeply nested JSON, concurrent `scryptSync` login flood, unbounded rate-limit `Map` growth, slowloris HTTP connections, malformed regex ReDoS | Hard byte/row/column/segment/depth caps (§9); `node:http` `headersTimeout`/`requestTimeout` (§9.3); bounded LRU rate limiter (§12); linear-time non-backtracking regexes only; serialized/rate-limited `scryptSync` (§4.3); SQLite `busy_timeout = 5000` | Low–Medium (single-process `scryptSync` under distributed flood requires upstream reverse-proxy rate limiting) |
| **E — Elevation of Privilege** | Starter user unlocks Agency multi-workspace features, read-only member modifies rate cards, or malicious CSV triggers code execution in recipient's browser/Excel | Stored XSS in HTML dispute packets/SPA, CSV formula injection (`=CMD\|...`), CSRF state change via `POST`, missing role/entitlement checks, arbitrary file overwrite via CLI `--out` or logo upload | Strict HTML escaping + zero-inline CSP (§11.1, §8.2); CSV formula-injection neutralization (§8.3); Origin/`Sec-Fetch-Site`/CSRF checks (§5.4); server-side tier & RBAC enforcement on **every** route & CLI command; symlink-safe export paths (§10) | Low |

---

## 4. Password Hashing (`node:crypto.scryptSync` + Random Salt)

### 4.1 Algorithm & Parameters
All human user passwords (local admin accounts and self-hosted workspace users) **MUST** be hashed using Node.js built-in `crypto.scryptSync` with a cryptographically random per-user salt. MD5, SHA-1, raw SHA-256, and unsalted hashes are **forbidden**.

| Parameter | Normative Value | Rationale |
| :--- | :--- | :--- |
| Algorithm | `scrypt` (`crypto.scryptSync`) | Memory-hard KDF built into `node:crypto`; zero external deps |
| Cost `N` | `32768` ($2^{15}$) | Strong offline cracking resistance while staying responsive on developer laptops *(OWASP `scrypt` minimum allows $N=2^{15}, r=8, p=3$ or higher; deployments on ≥2 vCPU dedicated hosts SHOULD raise `N` to `65536` via `SCRYPT_N`)* |
| Block size `r` | `8` | Standard scrypt configuration |
| Parallelization `p` | `1` *(default)* or `3` *(high-security server env)* | Configurable via `SCRYPT_P`, bounded `[1, 4]` |
| Derived key length `dkLen` | `64` bytes (512 bits) | Standard length for SHA-512-strength symmetric KDF output |
| Salt | `crypto.randomBytes(16)` (128 bits minimum; 32 bytes acceptable) | Unique per password, never reused across users or resets |
| `maxmem` | `64 * 1024 * 1024` (64 MiB) for `N=32768`; `128 * 1024 * 1024` for `N=65536` | **MANDATORY explicit option:** Node.js default `maxmem` is 32 MiB; OpenSSL enforces `128 * r * (N + p + 1)`, so `N=32768, r=8, p=1` exceeds 32 MiB by a small margin and throws `ERR_CRYPTO_INVALID_SCRYPT_PARAMS` if `maxmem` is omitted |

### 4.2 Stored Encoding Format (Self-Describing PHC-Style String)
Store in `users.password_hash` (`TEXT NOT NULL`):

```text
scrypt$v=1$N=32768,r=8,p=1$<salt_base64url>$<derived_key_base64url>
```

Example structure (illustrative placeholder, not a real credential):
```text
scrypt$v=1$N=32768,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA$<86-char-base64url-dk>
```

### 4.3 Input Validation, Comparison & Event-Loop Protection
1. **Password length bounds:** Minimum `10` Unicode code points (`12` recommended on hosted deployments), maximum `1024` UTF-8 bytes (reject oversized inputs immediately before hashing to prevent CPU/memory DoS). Never silently truncate passwords.
2. **Normalization:** Apply `.normalize('NFKC')` consistently at both hash creation and verification.
3. **Constant-time verification:** Decode stored salt and derived key buffers, compute `actualDk = crypto.scryptSync(normalizedPassword, salt, storedDk.length, { N, r, p, maxmem })`, verify `actualDk.length === storedDk.length`, and compare strictly with `crypto.timingSafeEqual(actualDk, storedDk)`.
4. **Parameter parsing guard:** Reject any stored record whose `N` is not a power of 2 in `[16384, 131072]`, `r` not in `[8, 16]`, or `p` not in `[1, 4]` to prevent malformed DB rows from triggering OOM.
5. **Rehash-on-login:** When a user authenticates against an older parameter tuple (e.g., `N=16384` when configured minimum is `N=32768`), re-hash transparently on login inside the same request and update `users.password_hash`.
6. **Non-existent user timing equalization:** If an email is not found on login, still execute a dummy `scryptSync` against a process-startup random dummy salt/hash so response timing does not trivially enumerate registered emails.
7. **Event-loop DoS defense (`scryptSync`):** Because the locked stack specifies `scryptSync` (synchronous), enforce a strict **process-wide auth concurrency gate** (e.g., reject login/register with `503 Retry-After: 1` if more than `SCRYPT_MAX_INFLIGHT` or burst limit per second is hit, paired with `/api/auth/*` rate limits in §12). *(Note: Never log plaintext passwords, partial passwords, or salts/hashes in application logs.)*

---

## 5. Opaque Session Tokens & Cookie Security

### 5.1 Token Generation & Hashed Database Storage
- **Format:** `32` bytes (`256` bits) from `crypto.randomBytes(32)`, encoded as URL-safe unpadded `base64url` (`43` chars). Tokens are **purely opaque**—no JWTs, no user IDs, no workspace IDs, no plan claims inside the token string.
- **Database storage:** **Never store raw session tokens.** Store only the SHA-256 hex digest (`64` lowercase hex chars):
  ```js
  const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
  ```
- **Recommended `sessions` schema:**
  ```sql
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash           TEXT PRIMARY KEY,              -- SHA-256 hex of raw token
    user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    active_workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    csrf_token_hash      TEXT NOT NULL,                 -- SHA-256 hex of per-session CSRF token
    created_at           INTEGER NOT NULL,              -- Unix epoch ms
    last_seen_at         INTEGER NOT NULL,              -- Unix epoch ms
    idle_expires_at      INTEGER NOT NULL,              -- Sliding window expiry
    absolute_expires_at  INTEGER NOT NULL,              -- Hard max lifetime
    revoked_at           INTEGER,                       -- NULL while active
    user_agent_hash      TEXT,                          -- SHA-256 of truncated UA (diagnostic only)
    ip_prefix            TEXT                           -- /24 IPv4 or /48 IPv6 truncated for anomaly view
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id) WHERE revoked_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_sessions_exp  ON sessions(absolute_expires_at);
  ```

### 5.2 Lifetimes, Rotation & Revocation
- **Idle timeout:** `12` hours (`43,200` s) default (`SESSION_IDLE_SEC`); renew `idle_expires_at` at most once per `5` minutes to avoid write amplification in SQLite WAL.
- **Absolute lifetime:** `7` days (`604,800` s) default (`SESSION_MAX_AGE_SEC`), `24` hours recommended for Agency Tier 3 multi-client servers.
- **Session fixation prevention:** Issue a **brand-new** token and delete/revoke any pre-existing session cookie upon login, signup, password change, role upgrade, or switching `active_workspace_id` across privilege tiers.
- **Revocation:**
  - `POST /api/auth/logout` sets `revoked_at` (or deletes the row) and returns an expired clearing `Set-Cookie`.
  - Password change/reset **MUST** revoke **all** sessions for `user_id` except optionally the newly minted current session.
  - Disabling a user (`users.disabled_at IS NOT NULL`) or removing workspace membership invalidates access immediately on the next query (joins check `users.disabled_at IS NULL` and `workspace_members` presence).
  - Run periodic cleanup deleting rows where `revoked_at IS NOT NULL OR absolute_expires_at < now OR idle_expires_at < now`.
- **Constant-time lookup:** Hash the incoming cookie value with SHA-256 and look up by `token_hash` (indexed exact lookup). Because SHA-256 of a 256-bit random token reveals no prefix oracle, an indexed DB lookup is safe; still validate `token` matches `/^[A-Za-z0-9_-]{43}$/` before hashing.

### 5.3 Cookie Attributes (`HttpOnly`, `SameSite=Lax`, `Secure`)

| Attribute | Local Desktop HTTP (`127.0.0.1` / `localhost`) | Hosted / TLS Production (`HTTPS`) | Rationale |
| :--- | :--- | :--- | :--- |
| Cookie Name | `fp_session` | **`__Host-fp_session`** | `__Host-` prefix forces browser enforcement of `Secure`, `Path=/`, and **no `Domain` attribute** (blocks subdomain cookie injection) |
| `HttpOnly` | **Always set** | **Always set** | Blocks `document.cookie` exfiltration even if an XSS bug existed |
| `SameSite` | **`Lax`** | **`Lax`** | Mitigates cross-site `POST`/`PUT`/`DELETE` CSRF while allowing top-level GET navigations to `/app` |
| `Secure` | Omitted **only** when `NODE_ENV !== 'production'` AND request socket/configured origin is loopback `http://127.0.0.1` or `http://localhost` (NEVER on non-loopback HTTP) | **Always set (mandatory)** | Prevents cleartext session transmission over the network |
| `Path` | `/` | `/` | Required for `__Host-` prefix and SPA + `/api/*` sharing |
| `Domain` | **Omitted** | **Omitted** | Host-only cookie; prevents sibling subdomain leakage |
| `Max-Age` | Matches remaining `absolute_expires_at` seconds | Matches remaining `absolute_expires_at` seconds | Browser purges expired cookie automatically |

Example `Set-Cookie` header (hosted HTTPS production):
```http
Set-Cookie: __Host-fp_session=<43-char-base64url>; Path=/; Max-Age=604800; HttpOnly; SameSite=Lax; Secure
```

Example clearing cookie on logout:
```http
Set-Cookie: __Host-fp_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure
```

### 5.4 Defense-in-Depth CSRF Protection (Beyond `SameSite=Lax`)
`SameSite=Lax` alone does **not** protect against same-site subdomain attacks or legacy browser quirks. Every state-changing cookie-authenticated endpoint (`POST`, `PUT`, `PATCH`, `DELETE`, excluding signed webhooks and API-key `Authorization: Bearer` requests) **MUST** pass **both** checks:
1. **`Origin` / `Sec-Fetch-Site` check:**
   - If `Sec-Fetch-Site` is present and not `'same-origin'` (and not `'none'` for non-API navigation), reject with `403`.
   - If `Origin` is present, its exact scheme+host+port MUST match the configured `APP_ORIGIN` (or allowed loopback origin in local desktop mode).
   - Reject missing-`Origin` state-changing requests **unless** accompanied by a valid CSRF token header (non-browser clients SHOULD use API keys via `Authorization: Bearer`).
2. **Per-session CSRF token (`X-CSRF-Token`):**
   - Returned by `GET /api/auth/session` (in JSON body, not cached).
   - Server hashes submitted `X-CSRF-Token` with SHA-256 and compares to `sessions.csrf_token_hash` using `crypto.timingSafeEqual`.
   - Note: Requests authenticated solely via `Authorization: Bearer fp_...` API keys are immune to ambient-cookie CSRF and MUST ignore session cookies if an `Authorization` header is present (preventing mixed-auth confusion).

---

## 6. API Key Prefix + Hash Storage (CLI / Cron / Automation)

Used by `freightparity` CI/cron workflows and headless scripts hitting a self-hosted FreightParity server (not required when CLI reads/writes a local `.sqlite` file directly).

### 6.1 Key Format
```text
fp_<env>_<prefix8>_<secret43>
```
- `<env>`: `live` (real workspace keys) or `test` (demo/sandbox keys).
- `<prefix8>`: `8` random alphanumeric lowercase chars (e.g., `k7m2p9q4`), stored in plaintext **for fast index lookup, UI identification, and log correlation**.
- `<secret43>`: `32` bytes (`256` bits) from `crypto.randomBytes(32)` encoded as `base64url` (`43` chars). **Shown ONCE at creation time and never recoverable afterward.**

### 6.2 Storage Schema & Verification
```sql
CREATE TABLE IF NOT EXISTS api_keys (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by     TEXT NOT NULL REFERENCES users(id),
  name           TEXT NOT NULL,                -- Human label, e.g. "Weekly UPS Cron"
  key_prefix     TEXT NOT NULL UNIQUE,         -- e.g. "fp_live_k7m2p9q4" (lookup index)
  key_hash       TEXT NOT NULL,                -- SHA-256 hex of FULL key string
  scopes_json    TEXT NOT NULL,                -- JSON allowlist, e.g. ["ingest:write","audit:run"]
  expires_at     INTEGER,                      -- Optional Unix epoch ms (NULL = manual revoke; 365d default recommended)
  last_used_at   INTEGER,
  revoked_at     INTEGER,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_keys_ws ON api_keys(workspace_id) WHERE revoked_at IS NULL;
```
- **Why SHA-256 (not `scrypt`) here?** API keys carry 256 bits of CSPRNG entropy (offline brute force is infeasible), unlike human-chosen passwords. Optional defense-in-depth: use `HMAC-SHA256(API_KEY_PEPPER, fullKey)` if `API_KEY_PEPPER` is configured in hosted server mode.
- **Verification flow:**
  1. Parse `Authorization: Bearer <key>` strictly against `/^fp_(live|test)_([a-z0-9]{8})_([A-Za-z0-9_-]{43})$/`.
  2. Query `api_keys` by `key_prefix = ?` AND `revoked_at IS NULL`.
  3. Compute `candidateHash = sha256(fullKey)` (hex `Buffer`, 32 bytes binary digest) and compare against stored digest with `crypto.timingSafeEqual`.
  4. Verify `expires_at IS NULL OR expires_at > Date.now()` and confirm workspace is active/entitled.
  5. Enforce route-level scope membership (`scopes_json`):
     - `ingest:write` — upload CSV/TSV/JSON/EDI-210, save vendor mappings
     - `audit:run` — run audit engine & claim-window check
     - `findings:read` — read findings, metrics, ROI ledger
     - `disputes:export` — export CSV/MD/HTML dispute packets
     - `workspace:admin` — manage vendors, rate cards, members, API keys (never granted by default)
  6. Update `last_used_at` at most once per minute (throttled write).
- **Zero leakage:** Never pass API keys in URL query strings (`?api_key=...` logs to proxies/history—**forbidden**). Never log the `<secret43>` segment anywhere; log `key_prefix` only.

---

## 7. Strict `workspace_id` Scoping & Multi-Tenant Isolation (IDOR Prevention)

Multi-workspace isolation is mission-critical for **Tier 3 Consultant / Fractional CFO Agency** accounts auditing 5–20 client brands on one laptop or server.

### 7.1 Dual-Layer Isolation Model
1. **Isolated `.sqlite` file per client workspace (CLI / Agency Tier 3 preferred default):**
   - Each client workspace lives in its own `<WORKSPACE_DATA_DIR>/<workspace_slug_uuid>.sqlite` file validated via the path-traversal guard (§10).
   - Zero cross-client query surface inside SQLite; client offboarding is a clean single-file handoff/delete.
2. **Logical `workspace_id` partitioning (Web UI shared control/multi-workspace DB):**
   - Every tenant-owned table (`vendors`, `rate_cards`, `rate_card_tiers`, `sku_master`, `address_book`, `wms_orders`, `wms_order_lines`, `storage_snapshots`, `ltl_bols`, `invoices`, `invoice_lines`, `import_batches`, `mapping_presets`, `audit_findings`, `dispute_packets`, `api_keys`, `security_audit_log`) **MUST** include `workspace_id TEXT NOT NULL` referencing `workspaces(id) ON DELETE CASCADE`.
   - Use **composite uniqueness / foreign keys** where possible (e.g., `UNIQUE (workspace_id, id)` on parent tables and `FOREIGN KEY (workspace_id, vendor_id) REFERENCES vendors(workspace_id, id)`) so SQLite itself rejects accidental cross-workspace parent-child links even if application code has a bug!

### 7.2 Mandatory Server-Side Authorization Rules
1. **Never trust client `workspace_id` directly:** Derive the effective `workspaceId` from `session.active_workspace_id` (or `apiKey.workspace_id`). If an endpoint accepts `/api/workspaces/:wid/...`, verify an explicit row exists in `workspace_members (workspace_id, user_id, role)` where `role` satisfies the action (`owner` > `admin` > `editor` > `viewer`).
2. **Every query carries `workspace_id = ?`:** Wrap database access in a repository factory `openWorkspaceRepo(db, verifiedWorkspaceId)` so no handler can run unscoped `SELECT * FROM invoices WHERE id = ?`.
3. **Enumeration defense (`404`, not `403`):** When a resource ID exists in Workspace B and is requested by a user in Workspace A, return **`404 Not Found`** (identical payload and timing to a non-existent ID), never `403 Forbidden`.
4. **Role-based matrix:**
   | Action | `viewer` | `editor` | `admin` | `owner` |
   | :--- | :---: | :---: | :---: | :---: |
   | Read findings, dashboards, ROI ledger | Yes | Yes | Yes | Yes |
   | Export dispute packets (CSV/MD/HTML) | Yes | Yes | Yes | Yes |
   | Upload CSV/TSV/JSON/EDI-210, update disposition | No | Yes | Yes | Yes |
   | Edit rate cards, vendors, SKU master, mapping presets | No | Yes | Yes | Yes |
   | Create/revoke API keys, invite/remove members | No | No | Yes | Yes |
   | Change white-label branding, delete/export workspace, billing | No | No | No | Yes |
5. **Demo workspace isolation:** Demo records (`is_demo = 1`) live in a separate workspace ID (or separate `demo.sqlite`). Anonymous demo visitors MUST NOT be able to switch into or query any non-demo workspace, and demo uploads on a public hosted instance remain strictly in memory or ephemeral temp storage purged after TTL.
6. **White-label asset scoping:** Branded header names and logo files for Agency Tier 3 MUST be stored under `<DATA_DIR>/logos/<workspace_id>/<uuid>.<ext>` and served strictly through an authenticated, `workspace_id`-checked endpoint with `X-Content-Type-Options: nosniff` (never exposed by guessable filename under `public/`).
7. **Entitlement enforcement:** Server-side handlers AND CLI commands MUST verify active plan tier caps (e.g., Ops Starter: max 1 workspace, 3 active vendors; Growth: max 3 entities/warehouses; Agency: unlimited workspaces) from the DB/signed license—never from client-submitted flags or hidden UI buttons.

---

## 8. Injection Prevention (SQLite, HTML/XSS, CSV Formula, EDI/Header)

### 8.1 Parameterized SQLite Queries (`node:sqlite`)
1. **Hardening PRAGMAs executed immediately on every `new DatabaseSync(dbPath)`:**
   ```sql
   PRAGMA journal_mode = WAL;
   PRAGMA synchronous = NORMAL;
   PRAGMA foreign_keys = ON;
   PRAGMA busy_timeout = 5000;
   PRAGMA trusted_schema = OFF;
   PRAGMA secure_delete = ON;
   ```
2. **Mandatory parameterization:** Every SQL query passing runtime data **MUST** use `db.prepare(sql)` with positional `?` or named `@name` placeholders. String concatenation, template interpolation (`${val}`), and `db.exec()` containing any dynamic input are **forbidden**.
3. **Identifier allowlists:** SQLite cannot bind column names, table names, or sort directions. Map dynamic query parameters exclusively through hard-coded `Map` / `Set` allowlists:
   ```js
   const ALLOWED_SORT_COLS = new Map([
     ['variance', 'variance_amount'],
     ['deadline', 'claim_deadline_date'],
     ['billed', 'billed_amount'],
     ['created', 'created_at'],
   ]);
   const sortCol = ALLOWED_SORT_COLS.get(reqSort) ?? 'claim_deadline_date';
   const sortDir = reqDir === 'asc' ? 'ASC' : 'DESC';
   ```
4. **Pagination bounds:** Parse `limit` and `offset` as base-10 safe integers clamped to `1 <= limit <= 500` and `0 <= offset <= 100000`.
5. **LIKE wildcard escaping:** When performing substring search, escape `\`, `%`, and `_` in user terms and use `LIKE ? ESCAPE '\'` so users cannot trigger expensive full-table pathological patterns.
6. **Declarative CSV mapping presets:** Saved column-mapping presets store JSON mappings of `{ canonicalField: columnIndexOrHeaderName, transform: enumAllowlist }` where `transform` is strictly selected from a closed allowlist (`trim`, `parse_currency_usd`, `parse_date_iso`, `parse_date_mdy`, `uppercase`, `strip_non_digits`). **Zero** `eval`, `new Function`, dynamic SQL expressions, or arbitrary user-supplied JS regex strings (ReDoS risk!).
7. **Transactions:** Wrap multi-row imports and webhook fulfillment inside explicit `BEGIN IMMEDIATE ... COMMIT` / `ROLLBACK` blocks (single connection) so partial failures never corrupt ledger balances or idempotency state.

### 8.2 Strict HTML Escaping & DOM Safety (XSS Prevention)
Untrusted strings come from **every** imported source: carrier invoice descriptions, SKU names, vendor names, BOL notes, consignee addresses, mapping preset names, workspace white-label headers, and dispute packet notes. Malicious payloads MUST be neutralized in **all three** rendering surfaces: (a) Landing/SPA DOM, (b) Inline SVG charts, and (c) Exported HTML/Markdown credit-memo packets & print-to-PDF reports.

1. **SPA DOM construction:**
   - **MUST** use `document.createElement()`, `node.textContent = value`, and `el.setAttribute(...)` with allowlisted attributes.
   - `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, and inline event attributes (`onclick=...`) are **banned** in `public/` ES modules.
   - Native inline SVG charts: create elements with `document.createElementNS('http://www.w3.org/2000/svg', tag)`, pass only finite validated numbers (`Number.isFinite(n)`) for coordinates/dimensions, and assign axis/tooltip labels via `textContent`.
2. **Server-side / exported HTML escaping function (canonical utility):**
   ```js
   const HTML_ESCAPE_MAP = {
     '&': '&amp;',
     '<': '&lt;',
     '>': '&gt;',
     '"': '&quot;',
     "'": '&#39;',
     '`': '&#96;',
   };
   export function escapeHtml(input) {
     return String(input ?? '').replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch]);
   }
   ```
   - Exported HTML dispute packets MUST escape **every** interpolated value (titles, white-label company name, vendor name, tracking/PRO, SKU, rule evidence JSON values, notes).
   - Exported HTML packets MUST embed a strict `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">` so even when opened locally via `file://` in a carrier rep's browser, embedded scripts cannot execute and external beacons cannot fire! *(Note: inline `<style>` is limited strictly to static hardcoded print-CSS inside the packet template—zero dynamic CSS injection from user data!)*
3. **URL protocol allowlist:** Before rendering any `href` or `src` (e.g., optional vendor portal link or white-label link), parse with `new URL(val)` and permit ONLY `https:`, `http:`, or `mailto:` (reject `javascript:`, `vbscript:`, `data:text/html`, etc.).
4. **Markdown export escaping:** Neutralize HTML tags (`<` → `&lt;`, `>` → `&gt;`) and dangerous link schemes (`javascript:`, `data:`) in untrusted CSV fields embedded into Markdown dispute packets so downstream Markdown viewers (GitHub, Notion, Zendesk, Outlook plugins) cannot render active HTML or XSS links.
5. **White-label logo upload rules:** Accept **PNG, JPEG, or WebP only** (max `512 KiB`, verified strictly by magic bytes—PNG `89 50 4E 47 0D 0A 1A 0A`, JPEG `FF D8 FF`, WebP `RIFF....WEBP`—not extension or `Content-Type` header alone). **Reject raw SVG uploads** by default to eliminate stored SVG-XSS risk. Re-verify image extension from detected magic type.

### 8.3 CSV Formula-Injection Neutralization (CWE-1236)
Every CSV/TSV export generated by FreightParity (itemized dispute CSVs, findings annexes, recovery ledgers, templates) MUST neutralize spreadsheet formula triggers before opening in Microsoft Excel, Google Sheets, or LibreOffice Calc.

**Dangerous trigger characters:** `=`, `+`, `-`, `@`, `\t` (`0x09`), `\r` (`0x0D`) *(also guard `\n` `0x0A` and Unicode full-width variants like `＝`, `＋`, `－`, `＠` if normalizing non-ASCII control starts)*.

**Exact normative algorithm:**
1. **Strict typed distinction:**
   - **Pure validated numeric columns** (`expected_amount`, `billed_amount`, `variance_amount`, `weight_lb`, `days_remaining`, `qty`): validate `typeof v === 'number' && Number.isFinite(v)` and serialize using `v.toFixed(decimals)` (only characters `0-9`, `.`, and optional leading `-` on pure numeric literal). Never pass raw strings through the numeric path!
   - **All string / text / untrusted columns** (`vendor_name`, `tracking_or_pro`, `sku`, `description`, `address`, `notes`, `rule_code`, `invoice_number`, etc.):
     - Strip ASCII NUL (`\x00`).
     - If the value starts with any trigger character (`=`, `+`, `-`, `@`, `\t`, `\r`, `\n`), **OR** if trimming leading ASCII whitespace (` `, `\t`, `\r`, `\n`) reveals any trigger character, **prefix the raw cell value with a single apostrophe `'`**.
     - Always apply this **before** RFC-4180 quoting (`"` doubled to `""`, wrap in `"..."` when containing `,`, `"`, `\r`, `\n`, or the active delimiter `\t`).
     - Note: Some spreadsheet clients interpret `'-100` literally or strip the `'`; for **text** fields (`notes`, `sku`, `tracking`, even `-00123` phone/account refs), the `'` prefix MUST ALWAYS apply—do NOT skip `-` on text columns.
   - **Reference implementation:**
     ```js
     const FORMULA_TRIGGER_RE = /^[\s\x00]*[=+\-@\t\r\n]/;
     const FORMULA_START_RE = /^[=+\-@\t\r\n]/;

     export function sanitizeCsvTextCell(value) {
       const str = String(value ?? '').replaceAll('\x00', '');
       const safe = (FORMULA_START_RE.test(str) || FORMULA_TRIGGER_RE.test(str))
         ? `'${str}`
         : str;
       return `"${safe.replaceAll('"', '""')}"`;
     }
     ```
2. **Optional strict-mode toggle (`--strict-csv-safe`):** For enterprises banning leading `-` even on negative numbers in CSV exports, format negative variances in an unsigned `variance_amount` + `direction` (`OVERCHARGE`/`CREDIT`) column or quote with `'`.
3. **Header / CRLF injection (CWE-93):** Strip `\r`, `\n`, and control characters (`[\x00-\x1f\x7f]`) from `Content-Disposition` download filenames, suggested dispute email `Subject:` lines in Markdown packets, and log lines. Encode filenames with ASCII fallback + RFC 5987 `filename*=UTF-8''...`.

### 8.4 Import-Side Sanitization (CSV / TSV / JSON / EDI-210)
- Reject binary files containing NUL bytes (`\x00`) in text CSV/TSV/EDI-210 uploads.
- Reject prototype-pollution keys (`__proto__`, `constructor`, `prototype`) recursively during JSON parsing/import using a strict reviver or `Object.create(null)` maps.
- **EDI-210 (X12):** Extract element/component/segment delimiters strictly from the fixed-length 106-byte `ISA` header (`ISA[103]`, `ISA[104]`, `ISA[105]`), verify they are printable ASCII and pairwise distinct, and reject truncated/malformed envelopes before looping. Never pass delimiter characters unescaped into `new RegExp(...)`!

---

## 9. Upload Size, Row, Complexity & Timeout Caps (DoS Defense)

All caps are **engineering design limits** configurable downward (or upward with explicit operator env vars on private local CLI runs only). Defaults are fail-safe:

### 9.1 Web API & Paste Limits (Default)

| Input Surface | Hard Default Cap | Env Override | Error Code on Breach |
| :--- | :--- | :--- | :--- |
| Standard JSON API body (`/api/*`) | `1 MiB` (`1,048,576` bytes) | — | `413 Payload Too Large` |
| Webhook raw body (`/api/webhooks/*`) | `1 MiB` (`1,048,576` bytes) | — | `413 Payload Too Large` |
| CSV / TSV / JSON file upload (multipart/raw) | `25 MiB` (`26,214,400` bytes) | `MAX_UPLOAD_BYTES` (hard ceiling `100 MiB` on server) | `413 Payload Too Large` |
| EDI-210 file upload | `15 MiB` (`15,728,640` bytes) | `MAX_EDI_BYTES` | `413 Payload Too Large` |
| Landing-page free demo/preview paste | `2 MiB` (`2,097,152` bytes), `10,000` rows | — | `413` / `422` |
| Authenticated Web UI paste textarea | `5 MiB` (`5,242,880` bytes), `25,000` rows | — | `413` / `422` |
| White-label logo image upload | `512 KiB` (`524,288` bytes) | — | `413 Payload Too Large` |
| Compressed request bodies (`Content-Encoding: gzip/br/deflate`) | **Rejected** (`415 Unsupported Media Type`) | — | Eliminates decompression-bomb risk without third-party stream guards |

### 9.2 Structural Parsing Limits (Per Import Batch)

| Dimension | Default Limit | Rationale |
| :--- | :--- | :--- |
| Max CSV/TSV rows per upload | `100,000` rows (Web UI); `500,000` rows (CLI `--max-rows`, overrideable locally) | Caps SQLite tx size, RAM, and audit latency |
| Max columns per CSV/TSV row | `128` columns | Blocks wide-matrix memory exhaustion |
| Max single CSV cell length | `16,384` chars (`16 KiB`) | Prevents unbounded quoted-field buffering |
| Max header-skip lines | `20` lines | Covers messy ERP/3PL preamble headers safely |
| Max JSON array records | `100,000` records | Parity with CSV row cap |
| Max JSON nesting depth | `8` levels | Prevents recursive stack overflow / CPU stall |
| Max EDI-210 segments per file | `200,000` segments | Covers large LTL batch invoices safely |
| Max EDI-210 loops / `ST` transactions per file | `5,000` invoices per batch | Caps parser state & memory |
| Max rate-card tiers per carrier card | `50,000` tiers | Bounds matrix memory |
| Max concurrent uploads per workspace | `1` active import (HTTP `409 Conflict` or `429` if busy) | Protects single-writer SQLite WAL from lock contention |
| Export packet cap per synchronous HTTP request | `25,000` findings (prompt user to filter or run CLI batch for larger) | Prevents OOM building HTML/Markdown strings |

### 9.3 Node.js `node:http` Slowloris & Socket Timeouts
Explicitly configure on the `http.Server` instance (never rely on unbounded defaults):
- `server.headersTimeout = 10_000` (10 s)
- `server.requestTimeout = 30_000` (30 s; `120_000` max on upload routes via per-request timer)
- `server.keepAliveTimeout = 5_000` (5 s)
- `server.maxHeadersCount = 64`
- Enforce body byte counting **as stream chunks arrive** (`req.on('data', ...)`), immediately calling `req.destroy()` and returning `413` the instant `bytesReceived > limit`—never wait for `end` or trust `Content-Length` alone (defends chunked-encoding smuggling/bypass!).

---

## 10. Static File Path-Traversal & Filesystem Guards

Applies to **all** filesystem paths: static web serving (`public/`), SQLite workspace DB lookup, CLI `--out` / import paths, and white-label logo storage.

### 10.1 Static File Server Rules (`public/` only)
1. **Explicit route allowlist first:** Map exact routes `/` → `index.html`, `/app` → `app.html`. Reject any HTTP method other than `GET` / `HEAD` on static routes with `405 Method Not Allowed`.
2. **Decode & reject dangerous tokens:**
   - Parse `new URL(req.url, 'http://localhost').pathname` (ignores query string).
   - Call `decodeURIComponent(pathname)` inside `try/catch`; reject malformed encodings with `400 Bad Request`.
   - Reject immediately (`400`) if decoded path contains `\x00` (null byte), `\` (backslash), `..` path segment, Windows drive prefix (`/^[a-zA-Z]:/`), NTFS alternate data stream (`:` anywhere after segment start), or control characters (`[\x00-\x1f\x7f]`).
   - Reject hidden dotfiles and dot-directories (any segment starting with `.`, e.g., `.env`, `.git`, `.sqlite` backups).
3. **Canonical containment + symlink defense:**
   ```js
   const STATIC_ROOT = fs.realpathSync(path.resolve(projectRoot, 'public'));

   function resolveStaticAsset(decodedPathname) {
     const rel = decodedPathname === '/' ? 'index.html'
       : decodedPathname === '/app' ? 'app.html'
       : decodedPathname.replace(/^\/+/, '');
     const candidate = path.resolve(STATIC_ROOT, rel);
     if (!candidate.startsWith(STATIC_ROOT + path.sep)) return null;
     let real;
     try {
       real = fs.realpathSync(candidate);
     } catch {
       return null;
     }
     if (!real.startsWith(STATIC_ROOT + path.sep)) return null;
     const stat = fs.statSync(real);
     if (!stat.isFile()) return null;
     return real;
   }
   ```
   - `fs.realpathSync()` **must** run after `path.resolve()` so symlinks placed inside `public/` pointing to `/etc/passwd`, `data/app.sqlite`, or `.env` cannot escape `STATIC_ROOT`.
   - On Windows, compare normalized case-folded lowercase paths (`toLowerCase()`) for containment checks so mixed-case drive letters (`c:\` vs `C:\`) do not cause false negatives or bypasses.
4. **Extension allowlist (MIME map):** Only serve files whose lowercased extension is in `{ .html, .css, .js, .mjs, .svg, .png, .jpg, .jpeg, .webp, .ico, .woff2, .json }` (e.g., `manifest.json` only—never arbitrary `.sqlite`, `.db`, `.wal`, `.shm`, `.env`, `.log`, `.md`, `.pem`, `.key`). Serve unknown extensions as `404`.
5. **Storage separation:** `data/` (`.sqlite`, `-wal`, `-shm`, logos, secrets, logs) **MUST** live **outside** `public/` at all times.

### 10.2 Workspace DB, Logo & Export Path Guards
- **Workspace slug / filename:** Restrict generated/accepted workspace slugs to `/^[a-z0-9][a-z0-9-]{1,47}$/` (no slashes, dots, spaces, or Windows reserved device names: `CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`). Resolve inside `WORKSPACE_DATA_DIR` with the identical `realpathSync` containment check.
- **CLI exports (`--out`):** Refuse overwriting system files or symlinks pointing outside the requested output directory; create output files with mode `0o600` (owner read/write only on POSIX).
- **`DB_PATH`:** Validate that `DB_PATH` is not inside `public/`; reject web-API requests trying to change `DB_PATH` at runtime (startup-only env config).

---

## 11. HTTP Security Headers & Loopback Binding Hardening

### 11.1 Mandatory Security Headers Matrix

| Header | Landing Page (`/`) | Authenticated SPA (`/app`) | REST API (`/api/*`) | Static Assets (`/assets/*`) | Exported HTML Packet |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` | Same (strict zero-inline, zero-CDN) | `default-src 'none'; frame-ancestors 'none'` | Same (or inherit on HTML only) | Meta CSP: `default-src 'none'; style-src 'unsafe-inline'; img-src data:` *(static hardcoded print CSS only)* |
| `X-Content-Type-Options` | `nosniff` | `nosniff` | `nosniff` | `nosniff` | `nosniff` (when served) |
| `X-Frame-Options` | `DENY` | `DENY` | `DENY` | `DENY` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | **`no-referrer`** | **`no-referrer`** | `no-referrer` | `no-referrer` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()` | Same | Same | Same | — |
| `Cross-Origin-Opener-Policy` | `same-origin` | `same-origin` | `same-origin` | `same-origin` | — |
| `Cross-Origin-Resource-Policy` | `same-origin` | `same-origin` | `same-origin` | `same-origin` | — |
| `Cache-Control` | `public, max-age=300` | **`no-store`** | **`no-store`** | `public, max-age=3600` | **`no-store`** (`attachment`) |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` *(HTTPS only)* | Same *(HTTPS only)* | Same *(HTTPS only)* | Same *(HTTPS only)* | Same *(HTTPS only)* |

> **Zero `'unsafe-inline'` Enforcement:** Place all CSS in external local `.css` files (`public/styles.css`), all JS in external ES modules (`public/js/*.js`), and avoid `style="..."` dynamic attributes (use CSS classes or `SVGElement` geometry attributes). This ensures `script-src 'self'` and `style-src 'self'` work strictly with **zero external CDNs and zero Google Fonts**. Note: on hosted HTTP-only testing, do **not** send `Strict-Transport-Security` over plain HTTP loopback (`127.0.0.1`/`localhost`) because it can break other local dev servers on the same host.

### 11.2 Error Responses & CORS
- **CORS:** Do **not** emit `Access-Control-Allow-Origin: *` on `/api/*`. FreightParity serves its landing page, SPA, and API from the **same origin**; cross-origin browser requests SHOULD be rejected.
- **Error hygiene:** Return clean structured JSON `{ "error": { "code": "VALIDATION_ERROR", "message": "Generic human message", "requestId": "..." } }`. Log stack traces server-side with `requestId` only—never return SQL strings, filesystem paths, stack traces, or env var names to clients.
- **Suppress `X-Powered-By`:** Node's raw `node:http` does not emit it by default; do not add framework fingerprint headers.

### 11.3 Localhost DNS-Rebinding Guard (`Host` Header Allowlist)
When running in Local Desktop mode on `http://127.0.0.1:4310`, a malicious webpage in the user's browser can use DNS rebinding (`evil.example` resolving to `127.0.0.1`) to query `/api/*` as if same-origin.
- **Mandatory control:** Validate `req.headers.host` (lowercased) on **every** incoming request against an exact allowlist:
  - Local mode: `127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}` (plus explicit `ALLOWED_HOSTS` comma list if configured).
  - Hosted mode: exact hostname(s) derived from `APP_ORIGIN` (e.g., `app.freightparity.com`).
  - Reject any non-matching `Host` header immediately with `421 Misdirected Request`.

---

## 12. In-Memory Rate Limiting (Zero-Dependency, Bounded Memory)

### 12.1 Algorithm & Memory-Safety Bounds
Implement a fixed/sliding-window counter (`Map<string, { count: number, resetAt: number }>`) in pure JS with **zero external packages**:
- **Hard entry ceiling:** `MAX_BUCKETS = 50_000` (prevents OOM under distributed IP-flood attacks). When `buckets.size >= MAX_BUCKETS`, evict expired entries first; if still full, evict oldest insertion entries (FIFO via JS `Map` insertion order).
- **Periodic cleanup:** `setInterval(sweepExpired, 60_000).unref()` so the timer never keeps the Node.js CLI/process alive during shutdown.
- **Keying strategy:** Key by `${routeClass}:${clientKey}` where `clientKey` is client IP (for unauthenticated routes) or `user:${userId}` / `apikey:${keyPrefix}` (for authenticated routes—prevents NAT-shared offices from locking each other out while still bounding individual abuse).
- **Trusted proxy rule (`X-Forwarded-For`):** **IGNORE** `X-Forwarded-For` and `X-Real-IP` by default (use `req.socket.remoteAddress`). Honor `X-Forwarded-For` **ONLY** when `TRUST_PROXY=true` AND `req.socket.remoteAddress` matches `TRUSTED_PROXY_IPS` (reading strictly from the right using `TRUSTED_PROXY_HOPS` count, never trusting the client-spoofable leftmost IP!).
- **Response:** Return HTTP `429 Too Many Requests` with `Retry-After: <seconds>` and `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` headers.

### 12.2 Default Rate-Limit Policy Table

| Route Class | Window | Limit | Key Scope | Additional Protection |
| :--- | :---: | :---: | :--- | :--- |
| `POST /api/auth/login` | `15 min` | `10` req | `IP + email_hash` (AND `30` req / IP) | Exponential backoff note / `scryptSync` concurrency cap (§4.3) |
| `POST /api/auth/register` | `1 hr` | `5` req | `IP` | Disable public signup in local mode after initial owner bootstrap if `ALLOW_REGISTRATION=false` |
| `POST /api/auth/password-reset` | `1 hr` | `5` req | `IP + email_hash` | Identical response whether email exists or not |
| `POST /api/licenses/activate` | `15 min` | `10` req | `IP` | Offline signature verify is fast CPU-only |
| `POST /api/demo/preview` | `10 min` | `20` req | `IP` | `2 MiB` / `10,000`-row cap |
| `POST /api/workspaces/*/imports` | `10 min` | `15` req | `userId` or `keyPrefix` | Max `1` concurrent import per workspace |
| `POST /api/workspaces/*/audits/run` | `10 min` | `20` req | `userId` or `keyPrefix` | Serialized per workspace |
| `POST /api/workspaces/*/exports` | `10 min` | `30` req | `userId` or `keyPrefix` | `25,000`-finding sync cap |
| `POST /api/webhooks/*` | `1 min` | `120` req | `IP` | Raw-body HMAC verify before DB writes |
| General `/api/*` | `1 min` | `120` req | `userId` / `keyPrefix` / `IP` | — |

> **Honest scaling caveat:** In-memory rate limiting protects a single Node.js process cleanly with zero infrastructure. If FreightParity is later scaled horizontally behind multiple Node.js instances, place edge rate limiting (e.g., Cloudflare / Nginx `limit_req`) in front of the cluster.

---

## 13. Billing Webhooks (HMAC + Replay Protection) & Offline License Keys

### 13.1 Fail-Closed Activation Policy
Per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md), **Stripe** is the primary payment rail (`2.9% + $0.30` base + `~0.7%` Billing per A08). **LemonSqueezy** was acquired by Stripe and wound down independent new store sign-ups (per A08), so its webhook handler is supported strictly for legacy/existing-store compatibility and disabled unless explicitly configured.

- If `STRIPE_WEBHOOK_SECRET` is unset (or empty / whitespace / placeholder `changeme`), `POST /api/webhooks/stripe` **MUST** fail closed returning `503 Service Unavailable` (with zero state changes and a clean non-sensitive startup log: `"Stripe webhook handler disabled (secret not configured)"`).
- Same fail-closed behavior for `LEMONSQUEEZY_WEBHOOK_SECRET` on `POST /api/webhooks/lemonsqueezy`.
- **Never** bypass signature checks when `NODE_ENV=development` unless an explicit unit-test harness invokes the pure handler function directly.
- Capture the **exact raw bytes** (`Buffer`) of the HTTP body **before** any JSON parsing (`req.on('data')`, capped at `1 MiB`). Re-serializing parsed JSON (`JSON.stringify`) breaks HMAC verification!

### 13.2 Provider Signature Verification Rules

#### A. Stripe (`POST /api/webhooks/stripe`, header: `Stripe-Signature`)
1. Parse comma-separated `key=value` pairs from `Stripe-Signature` header (`t=<unix_seconds>`, one or more `v1=<64-hex-chars>`). Ignore unknown version schemes (e.g., `v0`). Require valid integer `t` and at least one `v1` matching `/^[0-9a-f]{64}$/i`.
2. **Replay-window check:** Reject with `400` if `Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300` (`±5 minutes`, configurable `WEBHOOK_TOLERANCE_SEC` clamped `[60, 600]`).
3. **Signed payload:** Construct `Buffer.concat([Buffer.from(`${t}.`, 'utf8'), rawBodyBytes])`.
4. Compute expected digest: `crypto.createHmac('sha256', STRIPE_WEBHOOK_SECRET).update(signedPayload).digest()` (`32`-byte raw `Buffer`).
5. **Constant-time verification:** Iterate all `v1` candidates (supports zero-downtime secret rotation) and compare raw 32-byte buffers:
   ```js
   const candidateBuf = Buffer.from(v1Hex, 'hex');
   const valid = candidateBuf.length === expectedBuf.length
     && crypto.timingSafeEqual(candidateBuf, expectedBuf);
   ```
   Reject with `400 Invalid signature` if no `v1` matches.
6. Only **after** verification succeeds, parse `rawBodyBytes.toString('utf8')` with `JSON.parse`, check `event.id`, and process inside §13.3 idempotency transaction.

#### B. LemonSqueezy — Legacy Compatibility (`POST /api/webhooks/lemonsqueezy`, header: `X-Signature`)
1. Require `X-Signature` matching `/^[0-9a-f]{64}$/i`.
2. Compute expected digest: `crypto.createHmac('sha256', LEMONSQUEEZY_WEBHOOK_SECRET).update(rawBodyBytes).digest()`.
3. Compare raw 32-byte buffers using `crypto.timingSafeEqual` (checking length equality first). Reject mismatches with `400`.
4. **Replay-protection caveat (important difference vs. Stripe):** LemonSqueezy's `X-Signature` does **not** include a signed Unix timestamp header by default. Replay protection therefore relies strictly on:
   - Recording a unique deduplication key (`meta.webhook_id` if present, else `sha256(rawBodyBytes)`) in `webhook_events` (§13.3) with `PRIMARY KEY (provider, event_id)`, so replayed payloads return `200 OK` as no-ops without re-granting licenses or resetting expiries.
   - Checking `data.attributes.updated_at` monotonically (ignore stale events older than the stored `last_event_at` for the same subscription ID).
   - *(Note: If Paddle MoR is added later for EU expansion per A08, follow Stripe's `Paddle-Signature` `ts=<unix>;h1=<hex>` timestamped HMAC-SHA256 pattern with `±300s` replay window.)*

### 13.3 Idempotency & Replay Ledger (`webhook_events`)
```sql
CREATE TABLE IF NOT EXISTS webhook_events (
  provider        TEXT NOT NULL,          -- 'stripe' | 'lemonsqueezy'
  event_id        TEXT NOT NULL,          -- Stripe event.id | LS meta.webhook_id or payload SHA-256
  event_type      TEXT NOT NULL,
  payload_sha256  TEXT NOT NULL,
  received_at     INTEGER NOT NULL,
  processed_at    INTEGER,
  status          TEXT NOT NULL,          -- 'PROCESSED' | 'IGNORED' | 'FAILED'
  PRIMARY KEY (provider, event_id)
);
```
- Execute `INSERT INTO webhook_events ...` + entitlement/subscription update inside a **single `BEGIN IMMEDIATE` transaction**. On `SQLITE_CONSTRAINT_PRIMARYKEY`, roll back cleanly and return `200 OK { "duplicate": true }`.
- Handle only allowlisted event types (e.g., Stripe `checkout.session.completed`, `customer.subscription.created|updated|deleted`, `invoice.payment_succeeded|failed`; ignore unknown events cleanly with `status='IGNORED'`).
- Never send unencrypted HTTP webhook endpoints in production; validate `livemode` matches `STRIPE_EXPECT_LIVEMODE` so test-mode Stripe events cannot provision live Tier 3 licenses!

### 13.4 Offline Signed License Keys (Asymmetric Ed25519 Design)
> **Critical Cryptographic Constraint:** Because FreightParity runs locally on the customer's machine with readable ESM source code, **never** verify offline license keys using a shared symmetric HMAC secret embedded in the app—a user inspecting the source could forge unlimited Agency keys. Use **asymmetric Ed25519** (`node:crypto` built-in) for offline verification:
- **Vendor (offline, never shipped in repo/package):** Holds `Ed25519` private key (`LICENSE_SIGNING_PRIVATE_KEY_PEM`) used by a private generator script/billing server to sign license payloads.
- **Distributed FreightParity CLI/Web UI:** Embeds **only** the `Ed25519` public key (`LICENSE_VERIFY_PUBLIC_KEY_PEM`, overrideable solely for automated `node:test` suites via env var **in test mode only**—Wait: document that allowing end-users to swap the public key via env var in production lets anyone self-sign keys, so production builds MUST pin the compiled-in public key unless explicitly flagged `--dev-insecure-test-key` outside production!).
- **License format:** `FP1.<payload_base64url>.<sig_base64url>` where `payload` is canonical JSON:
  ```json
  {
    "v": 1,
    "lic_id": "lic_01J...",
    "plan": "starter | growth | agency | audit_pack",
    "max_workspaces": 1,
    "max_vendors": 3,
    "features": ["all_rules", "edi210", "whitelabel", "cli_cron"],
    "issued_at": 1798416000,
    "expires_at": 1829952000,
    "customer_hash": "<sha256(normalized_email)>"
  }
  ```
- **Verification:** Check prefix `FP1.`, decode UTF-8 JSON safely (size cap `4 KiB`), check `sig` buffer length is exactly `64` bytes, verify `crypto.verify(null, Buffer.from(`FP1.${payloadB64}`, 'utf8'), pinnedPublicKey, sigBuf)`, enforce `issued_at <= now + 300` (small clock-skew grace) and `now < expires_at`. Also note offline clock-rollback honestly: local offline software cannot prevent a determined local root user from rolling back their OS clock—re-check monotonic `max_seen_at` stored in SQLite as a lightweight deterrent only, and avoid intrusive DRM.

---

## 14. Mandatory Non-Legal / Non-CPA Disclaimers

FreightParity operates in **commercial freight & 3PL billing reconciliation** (no unauthorized-practice-of-law / RDG exposure like EU AI Act legal tooling per A10, yet buyers still handle accounting disputes and carrier contracts). To eliminate ambiguity and liability over disputed claims, tax treatment, or accounting opinions, **embed the applicable disclaimer verbatim** in the specified surfaces:

### 14.1 Standard Product Disclaimer (Landing Page Footer, `/app` Settings, CLI `--help`)
> **Important Notice — Software Tool Only (Not Legal, CPA, or Tax Advice):**  
> FreightParity provides deterministic mathematical reconciliation of user-supplied CSV, TSV, JSON, and EDI-210 exports against user-entered rate cards, Bills of Lading, SKU masters, and WMS records. FreightParity is **not** a law firm, Certified Public Accountant (CPA) firm, licensed freight broker, customs broker, or independent financial auditor, and its outputs do **not** constitute legal advice, formal accounting/tax opinions, or CPA audit attestations. Contract interpretation (including Money-Back Guarantee waivers, tariff rules, NMFC classifications, and claim-filing deadlines) and dispute submissions remain the sole responsibility of the user and their legal, financial, or logistics advisors. FreightParity does not guarantee carrier or 3PL credit approval or recovery amounts.

### 14.2 Dispute Packet / Credit-Memo Export Disclaimer (HTML, Markdown & PDF-Print Reports)
> *Prepared using FreightParity deterministic reconciliation software from workspace-supplied records as of `{{generated_at_utc}}`. Figures represent mathematical variances calculated against the active rate card, mapping preset, tolerance (`{{tolerance_usd}}`), and configured claim-window settings in this workspace. Verify supporting BOLs, signed delivery receipts, contract amendments, and MBG waiver terms prior to filing. This document is an operational billing-dispute worksheet, not a legal demand letter or certified audit opinion.*

### 14.3 CSV Annex Header Note / README Metadata
> `# Generated by FreightParity (local deterministic reconciliation). Verify figures against controlling carrier/3PL contracts before claiming. Not legal, tax, or CPA advice.`

### 14.4 Additional Truthful Scope Disclaimers (Required on Landing Page & Docs)
- **Structured data only:** FreightParity does **not** perform native OCR on scanned/image-only PDF invoices; users must export CSV/TSV/JSON/EDI-210 files from carrier/3PL portals.
- **No portal auto-filing:** FreightParity generates dispute packets and CSV annexes; it does **not** scrape carrier portals or submit claims automatically.
- **Synthetic demo data:** Built-in sample datasets are clearly labeled `DEMO / SAMPLE DATA (SYNTHETIC)` in UI banners, CLI outputs, and exports so synthetic figures are never mistaken for real billing discrepancies.
- **Informal brand-search notice:** Product naming (`FreightParity`) reflects informal web searches conducted December 28, 2026 (per A10 §4.1) and is **not** formal USPTO/EUIPO Class 9/42 trademark clearance.

---

## 15. Environment Variables & Secrets Checklist

### 15.1 Complete Configuration & Secret Inventory

| Variable | Secret? | Required In | Default / Fail-Closed Behavior | Format / Minimum Entropy |
| :--- | :---: | :--- | :--- | :--- |
| `NODE_ENV` | No | All | `production` on servers; `development` local dev | `development` \| `test` \| `production` |
| `HOST` | No | All | `127.0.0.1` (loopback only!) | IPv4/IPv6 literal |
| `PORT` | No | All | `4310` | Integer `1024–65535` |
| `APP_ORIGIN` | No | Hosted | `http://127.0.0.1:4310` (local) | Exact origin URL, HTTPS required if non-loopback |
| `ALLOWED_HOSTS` | No | Optional | Derived from `APP_ORIGIN` + loopback in local mode | Comma-separated host:port |
| `DB_PATH` | No | All | `./data/app.sqlite` | Path **outside** `public/` |
| `WORKSPACE_DATA_DIR` | No | Agency / Multi-DB | `./data/workspaces` | Directory **outside** `public/` |
| `AUTH_MODE` | No | All | `local` (single-user desktop) or `multi` (server RBAC) | `local` \| `multi` |
| `ALLOW_REGISTRATION` | No | Hosted | `false` after initial admin bootstrap unless open SaaS | `true` \| `false` |
| `TRUST_PROXY` | No | Hosted behind proxy | `false` | `true` \| `false` |
| `TRUSTED_PROXY_IPS` | No | If `TRUST_PROXY=true` | Empty (ignores forwarded headers) | Comma-separated exact IPs |
| `TRUSTED_PROXY_HOPS` | No | If `TRUST_PROXY=true` | `1` | Integer `>= 1` |
| `SCRYPT_N` / `SCRYPT_P` | No | Optional | `32768` / `1` | Power-of-2 `[16384..131072]` / `[1..4]` |
| `SESSION_IDLE_SEC` | No | Optional | `43200` (12 h) | Integer `[300..86400]` |
| `SESSION_MAX_AGE_SEC` | No | Optional | `604800` (7 d) | Integer `[3600..2592000]` |
| `API_KEY_PEPPER` | **YES** | Optional (hosted) | Unset (plain SHA-256 on 256-bit keys) | `>= 32` random bytes hex/base64url |
| `STRIPE_WEBHOOK_SECRET` | **YES** | Billing server | Unset → webhook route returns `503` (disabled cleanly) | `whsec_...` from Stripe Dashboard |
| `STRIPE_EXPECT_LIVEMODE` | No | Billing server | `true` in `production` | `true` \| `false` |
| `LEMONSQUEEZY_WEBHOOK_SECRET` | **YES** | Legacy LS only | Unset → webhook route returns `503` (disabled cleanly) | `>= 32` chars CSPRNG secret |
| `WEBHOOK_TOLERANCE_SEC` | No | Billing server | `300` (5 min) | Integer `[60..600]` |
| `LICENSE_SIGNING_PRIVATE_KEY_PEM` | **YES (CRITICAL)** | **Vendor offline signer ONLY** (NEVER on client/app server!) | Never loaded by runtime app | Ed25519 PKCS#8 PEM, stored in HSM/OS keychain/offline vault |
| `LICENSE_VERIFY_PUBLIC_KEY_PEM` | No (public) | App build / license verifier | Pinned in source/config; override only when `NODE_ENV=test` | Ed25519 SPKI PEM |
| `MAX_UPLOAD_BYTES` | No | Optional | `26214400` (`25 MiB`) | Integer, server ceiling `104857600` |
| `MAX_EDI_BYTES` | No | Optional | `15728640` (`15 MiB`) | Integer |

### 15.2 Pre-Commit, Runtime & Release Secrets Checklist
- [ ] **Zero hardcoded secrets:** No `whsec_`, `sk_live_`, `sk_test_`, `rk_live_`, `-----BEGIN PRIVATE KEY-----`, default passwords, or fallback signing keys anywhere in source, tests, or `.env.example`.
- [ ] **`.gitignore` exclusions:** Exclude `.env`, `.env.*` (except `.env.example`), `data/`, `*.sqlite`, `*.sqlite-wal`, `*.sqlite-shm`, `*.db`, `*.pem`, `*.key`, `exports/`, `backups/`, and `tmp/`.
- [ ] **Filesystem permissions:** Set `chmod 600` on `.env`, `.sqlite`, and backup files on Linux/macOS; restrict Windows ACLs via `icacls` to the owning user account only.
- [ ] **Separate keys per environment:** Test Stripe keys and test Ed25519 keypairs MUST be completely distinct from production keys; enforce `STRIPE_EXPECT_LIVEMODE=true` in production.
- [ ] **Offline vendor signing key:** Generate the Ed25519 license signing keypair offline; store the private key outside the repo and outside the public web server (e.g., OS keychain / encrypted offline backup). Ship only the public key.
- [ ] **Webhook rotation procedure:** When rotating `STRIPE_WEBHOOK_SECRET`, support dual active secrets temporarily (`STRIPE_WEBHOOK_SECRET_PREV` optional fallback) before removing the old secret and verifying `webhook_events` keeps processing cleanly.
- [ ] **API key & session rotation:** Rotate `API_KEY_PEPPER` (if used) only with a dual-verify migration window; compromise of `SESSION_IDLE_SEC`/DB triggers `DELETE FROM sessions;` to force global re-auth.
- [ ] **Log redaction:** Confirm logs never emit `Authorization`, `Cookie`, `Set-Cookie`, `Stripe-Signature`, `X-Signature`, `X-CSRF-Token`, plaintext passwords, full API keys (prefix only), raw CSV rows containing PII/rates, or raw webhook payloads.
- [ ] **Encrypted backups:** Automated backups of `app.sqlite` / client `.sqlite` files (using SQLite `VACUUM INTO` snapshot, not copying live mid-write files) MUST be encrypted before leaving the host (e.g., `age`/`gpg`/OS backup encryption).
- [ ] **Dependency audit:** Confirm `package.json` contains **zero** `"dependencies"` entries (devDependencies empty or tooling-only if ever added; runtime `npm ls --omit=dev` shows empty tree). Pin exact Node.js v24.16.0 engine range (`"engines": { "node": ">=24.16.0 <25" }`).
- [ ] **Release checksums:** Publish `SHA-256` checksums (`SHA256SUMS.txt`) alongside every packaged CLI/desktop release so privacy-conscious CFOs/ops leads can verify binary/source integrity offline before feeding confidential rate cards.
- [ ] **Pre-release security verification gate:** Pass automated `node:test` suites covering every control in §16 below prior to tagging `v1.0.0`.

---

## 16. Mandatory `node:test` Security Verification Matrix

Implementers MUST ship automated tests (using built-in `node:test` + `node:assert/strict`, zero mocks bypassing crypto/SQLite) verifying each item:

1. **Auth & Hashing:** `scryptSync` produces unique salts per identical password; verification succeeds with exact match and fails with 1-char diff; oversized password (`>1024` bytes) rejected before KDF; `N=32768, r=8, p=1` runs without `ERR_CRYPTO_INVALID_SCRYPT_PARAMS`.
2. **Sessions & Cookies:** Raw token is NOT present anywhere in `sessions` table; SHA-256 digest matches; expired/revoked tokens return `401`; logout clears cookie and revokes DB row; HTTPS profile emits `__Host-fp_session`, `HttpOnly`, `SameSite=Lax`, `Secure`; cross-origin `POST` without matching `Origin`/`X-CSRF-Token` returns `403`.
3. **API Keys:** Only `key_prefix` + hash stored; revoked/expired/wrong-scope keys rejected; query-string `?api_key=...` rejected; `timingSafeEqual` path exercised.
4. **IDOR / Workspace Isolation:** User A cannot read, mutate, audit, or export User B's vendor, rate card, invoice, finding, logo, or dispute packet via ID substitution (returns `404`, not `403` and not data).
5. **SQL Injection:** Classic payloads (`' OR 1=1 --`, `1; DROP TABLE invoices;--`, malformed `sort=` column names) inside CSV cells, query params, and mapping preset names leave tables intact and return filtered/400 results.
6. **XSS Escaping:** `<script>alert(1)</script>`, `<img src=x onerror=alert(1)>`, and `javascript:alert(1)` injected via vendor name, SKU description, BOL note, and white-label header are neutralized in SPA JSON/UI rendering, Markdown exports, and HTML dispute packets (plus packet meta-CSP present).
7. **CSV Formula Injection:** Cells `=1+1`, `+CMD|' /C calc'!A0`, `-2+3`, `@SUM(A1:A2)`, `\t=1+1`, `\r=1+1`, and `   =1+1` are prefixed with `'` inside RFC-4180 quotes on text columns; internal quotes doubled `""`.
8. **Upload & Complexity Caps:** `Content-Length` lied/omitted chunked stream exceeding byte cap destroys connection and returns `413`; CSV exceeding row/col/cell cap rejected cleanly; JSON nesting `>8` rejected; `gzip` request rejected (`415`); `__proto__` JSON key stripped/rejected.
9. **Path Traversal & Static Guard:** `/../data/app.sqlite`, `/%2e%2e/data/app.sqlite`, `/..%5cdata%5capp.sqlite`, `/.env`, null bytes, Windows drive strings, and symlink inside `public/` pointing outside `public/` all return `400` or `404`.
10. **Headers & DNS Rebinding:** Exact CSP/nosniff/DENY/Referrer-Policy/`no-store` headers asserted on `/`, `/app`, `/api/*`; `Host: evil.example` returns `421` in local desktop mode.
11. **Rate Limiter:** Exceeding route cap returns `429` + `Retry-After`; spoofed `X-Forwarded-For` ignored when `TRUST_PROXY=false`; `Map` stays bounded at `MAX_BUCKETS`.
12. **Webhooks & Offline License Keys:** Unset secret returns `503` (fail closed); valid Stripe `t,v1` HMAC accepted once and duplicate `event.id` returns `200 { duplicate: true }` with zero double-provisioning; stale timestamp (`>300s`), altered raw body (even 1 byte of whitespace!), and wrong secret all return `400`; valid LemonSqueezy `X-Signature` accepted once and replay-deduped; valid Ed25519 `FP1.` license passes while tampered `max_workspaces` / `plan` / expired token fails verification.
13. **Zero-Runtime-Dependency & Disclaimer Check:** Assert `package.json` has zero runtime `dependencies`; assert disclaimer text appears in landing page, `/app`, CLI `--help`, and exported HTML/MD dispute packet fixtures.

---

## 17. Known Security Limitations & Honest Boundaries

| Limitation | Honest Disclosure | Mitigation Path |
| :--- | :--- | :--- |
| **SQLite file unencrypted at rest** | `node:sqlite` does not include SQLCipher/page-level encryption out of the box. | Require OS full-disk encryption (BitLocker / FileVault / LUKS) + `0600` / user-only ACLs + encrypted off-host backups. |
| **Offline clock rollback / local binary modification** | On a user-controlled laptop, a determined user with root access can modify JS code or system clock. | Ed25519 prevents unauthorized *forged keys* from redistributing valid entitlements; lightweight `max_seen_at` deters accidental clock skew without hostile DRM. |
| **Single-process `scryptSync` & in-memory rate limit** | Under distributed internet-scale attacks against a hosted deployment, synchronous KDF & RAM rate limits do not share state across replicas. | Place Nginx/Cloudflare edge rate limiting + TLS in front of hosted SaaS; move to `crypto.scrypt` async callback in a future minor if runtime rules relax. |
| **No built-in MFA / SSO in v1** | Zero-dep v1 uses `scrypt` passwords + opaque sessions + scoped API keys. | Hosted Team/Agency operators requiring SAML/OIDC/MFA SHOULD enforce it at the identity-aware reverse proxy (e.g., Cloudflare Access, Authentik, Tailscale). |
| **LemonSqueezy timestamp absence** | Legacy LS webhooks lack a signed timestamp in `X-Signature`. | Mitigated by persistent `webhook_events` primary-key deduplication + monotonic `updated_at` check; prefer Stripe for all new stores (per A08). |
