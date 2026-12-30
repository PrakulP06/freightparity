/**
 * FreightParity — Shared Test Helpers (Node.js v24 built-ins only, zero external deps)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';
import { openDatabase, closeDatabase } from '../src/db.js';
import { createAppServer } from '../src/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const SAMPLES_DIR = path.join(ROOT_DIR, 'samples');
export const ADVERSARIAL_DIR = path.join(SAMPLES_DIR, 'adversarial');
export const CLI_PATH = path.join(ROOT_DIR, 'bin', 'cli.js');

/**
 * Create an isolated temporary directory under os.tmpdir().
 * @param {string} [prefix='fp-test-']
 * @returns {string}
 */
export function createTempDir(prefix = 'fp-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Best-effort recursive removal of a temporary test directory.
 * @param {string | null | undefined} dirPath
 */
export function removeTempDir(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    // Ignore Windows handle-release lag during teardown.
  }
}

/**
 * Create an isolated SQLite database initialized with all sequential migrations
 * and attached `db.forOrg(orgId)` helper.
 *
 * @param {{ memory?: boolean, prefix?: string }} [opts={}]
 */
export function createTestDb(opts = {}) {
  const memory = Boolean(opts.memory);
  const dir = memory ? null : createTempDir(opts.prefix || 'fp-db-');
  const dbPath = memory ? ':memory:' : path.join(dir, 'test.sqlite');
  const db = openDatabase(dbPath);
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    closeDatabase(db);
    if (dir) removeTempDir(dir);
  };

  return { db, dbPath, dir, cleanup };
}

/**
 * Generate an ephemeral Ed25519 keypair in PEM format for offline FP1.* license tests.
 * @returns {{ publicKeyPem: string, privateKeyPem: string }}
 */
export function generateEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    publicKeyPem: String(publicKey),
    privateKeyPem: String(privateKey),
  };
}

/**
 * Sign a raw Dodo Payments webhook body using Standard Webhooks headers.
 * Supports `whsec_` base64-encoded secrets as well as plain UTF-8 secrets.
 *
 * @param {Buffer | string} rawBody
 * @param {string} secret
 * @param {{ webhookId?: string, timestamp?: number }} [opts={}]
 * @returns {{ 'webhook-id': string, 'webhook-timestamp': string, 'webhook-signature': string }}
 */
export function signDodoWebhook(rawBody, secret, opts = {}) {
  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const webhookId = opts.webhookId || `msg_${crypto.randomUUID().replace(/-/g, '')}`;
  const timestamp = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  const key = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice(6), 'base64')
    : secret;
  const signedPayload = Buffer.concat([Buffer.from(`${webhookId}.${timestamp}.`, 'utf8'), buf]);
  const sigB64 = crypto.createHmac('sha256', key).update(signedPayload).digest('base64');
  return {
    'webhook-id': webhookId,
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${sigB64}`,
  };
}

/**
 * Perform a raw HTTP request via `node:http` (allows custom `Host` headers and
 * exact raw Buffer bodies that `fetch()` restricts).
 *
 * @param {string} baseUrl
 * @param {{
 *   method?: string,
 *   path: string,
 *   headers?: Record<string, string>,
 *   body?: Buffer | string | object | null,
 * }} opts
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, rawBody: string, json: any }>}
 */
export function rawHttpRequest(baseUrl, opts) {
  const url = new URL(opts.path, baseUrl);
  const method = (opts.method || 'GET').toUpperCase();
  /** @type {Record<string, string>} */
  const headers = { ...(opts.headers || {}) };

  /** @type {Buffer | null} */
  let bodyBuf = null;
  if (opts.body !== undefined && opts.body !== null) {
    if (Buffer.isBuffer(opts.body)) {
      bodyBuf = opts.body;
    } else if (typeof opts.body === 'string') {
      bodyBuf = Buffer.from(opts.body, 'utf8');
    } else {
      bodyBuf = Buffer.from(JSON.stringify(opts.body), 'utf8');
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['content-type'] = 'application/json';
      }
    }
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(bodyBuf.length);
    }
  }

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path: `${url.pathname}${url.search}`,
        method,
        headers,
      },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const ct = String(res.headers['content-type'] || '');
          let json = null;
          if (ct.includes('application/json') && rawBody.trim().length > 0) {
            try {
              json = JSON.parse(rawBody);
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, rawBody, json });
        });
      },
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

/**
 * Create a lightweight cookie- and CSRF-aware HTTP test client bound to a server URL.
 * @param {string} baseUrl
 */
export function createHttpClient(baseUrl) {
  /** @type {Map<string, string>} */
  const cookies = new Map();
  let csrfToken = '';

  const absorbCookies = (setCookieHeader) => {
    if (!setCookieHeader) return;
    const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    for (const entry of list) {
      const pair = String(entry).split(';')[0];
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      if (!val || /Max-Age=0/i.test(entry)) {
        cookies.delete(name);
      } else {
        cookies.set(name, val);
      }
    }
  };

  const request = async (method, reqPath, opts = {}) => {
    /** @type {Record<string, string>} */
    const headers = { ...(opts.headers || {}) };

    if (opts.includeCookie !== false && cookies.size > 0) {
      headers.cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    const upper = method.toUpperCase();
    const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(upper);
    if (isMutating && opts.includeCsrf !== false && csrfToken && !Object.keys(headers).some((k) => k.toLowerCase() === 'x-csrf-token')) {
      headers['x-csrf-token'] = csrfToken;
    }
    if (isMutating && opts.includeOrigin !== false && !Object.keys(headers).some((k) => k.toLowerCase() === 'origin')) {
      headers.origin = baseUrl;
    }

    const res = await rawHttpRequest(baseUrl, {
      method: upper,
      path: reqPath,
      headers,
      body: opts.body,
    });

    absorbCookies(res.headers['set-cookie']);
    if (res.json && typeof res.json.csrfToken === 'string' && res.json.csrfToken.length > 0) {
      csrfToken = res.json.csrfToken;
    }
    return res;
  };

  return {
    request,
    getCsrfToken: () => csrfToken,
    setCsrfToken: (token) => { csrfToken = token; },
    getCookieHeader: () => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '),
    clearSession: () => {
      cookies.clear();
      csrfToken = '';
    },
  };
}

/**
 * Start an isolated FreightParity HTTP server on an ephemeral loopback port (`port: 0`).
 *
 * @param {{
 *   rateLimitEnabled?: boolean,
 *   env?: Record<string, string>,
 *   prefix?: string,
 * }} [opts={}]
 */
export async function createTestServer(opts = {}) {
  const dir = createTempDir(opts.prefix || 'fp-srv-');
  const dataDir = path.join(dir, 'data');
  const dbPath = path.join(dataDir, 'app.sqlite');
  const outboxPath = path.join(dataDir, 'outbox.jsonl');

  const config = loadConfig({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: dataDir,
    DB_PATH: dbPath,
    NOTIFY_OUTBOX_PATH: outboxPath,
    LOG_LEVEL: 'silent',
    RATE_LIMIT_ENABLED: opts.rateLimitEnabled ? 'true' : 'false',
    ...(opts.env || {}),
  });

  const app = createAppServer({ config });
  const info = await app.start({ port: 0, host: '127.0.0.1' });
  let cleaned = false;

  const stop = async () => {
    await app.stop();
  };

  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await app.stop();
    removeTempDir(dir);
  };

  return {
    app,
    db: app.db,
    config,
    url: info.url,
    baseUrl: info.url,
    port: info.port,
    dir,
    dataDir,
    dbPath,
    outboxPath,
    client: createHttpClient(info.url),
    rawRequest: (reqOpts) => rawHttpRequest(info.url, reqOpts),
    stop,
    cleanup,
  };
}

/**
 * Read a file inside `samples/` as UTF-8 text or raw Buffer.
 * @param {string} relPath
 * @param {'utf8' | 'buffer'} [mode='utf8']
 */
export function readSample(relPath, mode = 'utf8') {
  const fullPath = path.join(SAMPLES_DIR, relPath);
  return mode === 'buffer' ? fs.readFileSync(fullPath) : fs.readFileSync(fullPath, 'utf8');
}
