/**
 * FreightParity — Notification Dispatcher & Local JSONL Outbox Fallback
 *
 * Pure ESM, zero external dependencies.
 * Supports optional HTTP webhook delivery via built-in fetch().
 * When no webhook is configured (or webhook delivery fails), messages are persisted
 * honestly to a local JSONL outbox file. Raw SMTP sockets are NOT wired in this
 * zero-dependency runtime — SMTP configuration is reported honestly as queued to outbox.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_OUTBOX_PATH = './data/outbox.jsonl';
const DEFAULT_FROM = 'noreply@freightparity.local';
const WEBHOOK_TIMEOUT_MS = 5000;

/**
 * Append a notification record to the local JSONL outbox file.
 * @param {string} outboxPath
 * @param {Record<string, unknown>} record
 */
function appendOutboxRecord(outboxPath, record) {
  const resolved = path.resolve(outboxPath || DEFAULT_OUTBOX_PATH);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.appendFileSync(resolved, `${JSON.stringify(record)}\n`, 'utf8');
  return resolved;
}

/**
 * Validate whether a string is an http: or https: URL suitable for fetch().
 * @param {string} raw
 * @returns {boolean}
 */
function isHttpUrl(raw) {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Emit a concise log line unless running silently or inside tests.
 * @param {Record<string, unknown> | undefined} config
 * @param {'info' | 'warn'} level
 * @param {string} message
 * @param {Record<string, unknown>} fields
 */
function logNotify(config, level, message, fields) {
  if (!config || config.isTest || config.logLevel === 'silent') {
    return;
  }
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    component: 'notify',
    msg: message,
    ...fields,
  });
  if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

/**
 * Send a notification via configured HTTP webhook, or fall back honestly to the
 * local JSONL outbox file.
 *
 * @param {Record<string, unknown>} config
 * @param {{ to?: string, subject?: string, text?: string, type?: string, meta?: Record<string, unknown> }} payload
 * @returns {Promise<{
 *   id: string,
 *   delivered: boolean,
 *   channel: 'webhook' | 'outbox',
 *   outboxPath: string | null,
 *   createdAt: string,
 *   status?: number,
 *   smtpConfigured?: boolean,
 *   webhookError?: string,
 *   note?: string,
 * }>}
 */
export async function sendNotification(config, { to, subject, text, type, meta } = {}) {
  const cfg = config && typeof config === 'object' ? config : {};
  const id = `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAt = new Date().toISOString();
  const from = String(cfg.notifyFrom || DEFAULT_FROM).trim() || DEFAULT_FROM;
  const webhookUrl = String(cfg.notifyWebhookUrl || '').trim();
  const resendApiKey = String(cfg.resendApiKey || '').trim();
  const smtpUrl = String(cfg.smtpUrl || '').trim();
  const smtpConfigured = smtpUrl.length > 0;
  const configuredOutbox = String(cfg.notifyOutboxPath || DEFAULT_OUTBOX_PATH).trim() || DEFAULT_OUTBOX_PATH;

  const envelope = {
    id,
    type: String(type || 'general').trim() || 'general',
    from,
    to: String(to || '').trim(),
    subject: String(subject || '').trim(),
    text: String(text || '').trim(),
    meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {},
    createdAt,
  };

  /** @type {string | undefined} */
  let webhookError;

  // Primary free-tier email delivery: Resend HTTP API (zero npm packages)
  if (resendApiKey && envelope.to && typeof fetch === 'function') {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${resendApiKey}`,
          'content-type': 'application/json',
          'user-agent': 'FreightParity-Notify/1.0',
        },
        body: JSON.stringify({
          from,
          to: [envelope.to],
          subject: envelope.subject || 'FreightParity Notification',
          text: envelope.text || '',
        }),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      if (res.ok) {
        logNotify(cfg, 'info', 'Email delivered via Resend.', { id, type: envelope.type, status: res.status });
        return {
          id,
          delivered: true,
          channel: 'resend',
          status: res.status,
          outboxPath: null,
          createdAt,
        };
      }
      webhookError = `Resend returned HTTP ${res.status}.`;
    } catch (err) {
      webhookError = err instanceof Error ? err.message : String(err);
    }
  }

  if (webhookUrl) {
    if (!isHttpUrl(webhookUrl)) {
      webhookError = 'Invalid notifyWebhookUrl scheme (only http:// and https:// are supported).';
    } else if (typeof fetch === 'function') {
      try {
        const res = await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'FreightParity-Notify/1.0',
          },
          body: JSON.stringify(envelope),
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });
        if (res.ok) {
          logNotify(cfg, 'info', 'Notification delivered via webhook.', {
            id,
            type: envelope.type,
            status: res.status,
          });
          return {
            id,
            delivered: true,
            channel: 'webhook',
            status: res.status,
            outboxPath: null,
            createdAt,
          };
        }
        webhookError = `Webhook returned HTTP ${res.status}.`;
      } catch (err) {
        webhookError = err instanceof Error ? err.message : String(err);
      }
    } else {
      webhookError = 'Global fetch() is unavailable in this Node.js runtime.';
    }
  }

  const noteParts = [];
  if (smtpConfigured) {
    noteParts.push('SMTP transport is not wired in zero-dependency mode; message queued to local outbox without live SMTP delivery.');
  }
  if (webhookError) {
    noteParts.push(`Webhook fallback triggered: ${webhookError}`);
  }
  if (!smtpConfigured && !webhookUrl) {
    noteParts.push('No webhook configured; queued to local JSONL outbox.');
  }
  const note = noteParts.join(' ');

  const outboxRecord = {
    ...envelope,
    delivered: false,
    channel: 'outbox',
    smtpConfigured,
    ...(webhookError ? { webhookError } : {}),
    note,
  };

  const outboxPath = appendOutboxRecord(configuredOutbox, outboxRecord);

  logNotify(cfg, webhookError ? 'warn' : 'info', 'Notification written to local outbox.', {
    id,
    type: envelope.type,
    outboxPath,
    smtpConfigured,
  });

  return {
    id,
    delivered: false,
    channel: 'outbox',
    outboxPath,
    createdAt,
    ...(smtpConfigured ? { smtpConfigured: true } : {}),
    ...(webhookError ? { webhookError } : {}),
    note,
  };
}

/**
 * Read the most recent notification records from a local JSONL outbox file (newest first).
 * @param {string} [outboxPath='./data/outbox.jsonl']
 * @param {number} [limit=50]
 * @returns {Array<Record<string, unknown>>}
 */
export function readOutbox(outboxPath = DEFAULT_OUTBOX_PATH, limit = 50) {
  const resolved = path.resolve(String(outboxPath || DEFAULT_OUTBOX_PATH).trim() || DEFAULT_OUTBOX_PATH);
  if (!fs.existsSync(resolved)) {
    return [];
  }

  const numericLimit = Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 50;
  const safeLimit = Math.max(1, Math.min(1000, numericLimit));

  const content = fs.readFileSync(resolved, 'utf8');
  if (!content.trim()) {
    return [];
  }

  /** @type {Array<Record<string, unknown>>} */
  const entries = [];
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        entries.push(parsed);
      }
    } catch {
      // Skip malformed JSONL line so readable entries remain accessible.
    }
  }

  return entries.slice(-safeLimit).reverse();
}
