/**
 * FreightParity — Structured JSON / Pretty Logger with Secret Redaction
 *
 * Pure ESM, zero external dependencies. Matches docs/ARCHITECTURE.md §4.3.
 * Default stream is process.stderr so CLI `--json` stdout stays strictly valid JSON.
 */

const SECRET_KEY_RE = /secret|password|token|signature|private_?key|authorization|cookie|license_?key/i;
const PRIVATE_KEY_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi;
const BEARER_RE = /^Bearer\s+.+$/i;

const REDACTED = '[REDACTED]';
const MAX_DEPTH = 10;

const LEVEL_WEIGHTS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
});

/**
 * Redact inline secret patterns inside standalone string values.
 * @param {string} value
 * @returns {string}
 */
function redactStringValue(value) {
  if (PRIVATE_KEY_PEM_RE.test(value)) {
    PRIVATE_KEY_PEM_RE.lastIndex = 0;
    return value.replace(PRIVATE_KEY_PEM_RE, '[REDACTED_PRIVATE_KEY]');
  }
  if (BEARER_RE.test(value.trim())) {
    return 'Bearer [REDACTED]';
  }
  return value;
}

/**
 * Recursive secret-redaction worker supporting circular references, Errors, Buffers, and BigInts.
 * @param {unknown} value
 * @param {WeakSet<object>} seen
 * @param {number} depth
 * @returns {unknown}
 */
function redactInternal(value, seen, depth) {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactStringValue(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'symbol' || typeof value === 'function') {
    return String(value);
  }
  if (depth >= MAX_DEPTH) {
    return '[MaxDepth]';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (value instanceof RegExp) {
    return value.toString();
  }
  if (value instanceof URL) {
    const clean = new URL(value.toString());
    if (clean.password) {
      clean.password = REDACTED;
    }
    if (clean.username) {
      clean.username = REDACTED;
    }
    return clean.toString();
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return `[Binary ${value.byteLength} bytes]`;
  }
  if (typeof value !== 'object') {
    return String(value);
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  try {
    if (value instanceof Error) {
      /** @type {Record<string, unknown>} */
      const errObj = {
        name: value.name,
        message: redactStringValue(value.message),
      };
      if ('code' in value && value.code !== undefined) {
        errObj.code = redactInternal(value.code, seen, depth + 1);
      }
      if ('status' in value && value.status !== undefined) {
        errObj.status = value.status;
      }
      if ('details' in value && value.details !== undefined) {
        errObj.details = redactInternal(value.details, seen, depth + 1);
      }
      if (typeof value.stack === 'string') {
        errObj.stack = redactStringValue(value.stack);
      }
      for (const key of Object.keys(value)) {
        if (key in errObj) {
          continue;
        }
        errObj[key] = SECRET_KEY_RE.test(key)
          ? REDACTED
          : redactInternal(value[key], seen, depth + 1);
      }
      return errObj;
    }

    if (Array.isArray(value)) {
      return value.map((item) => redactInternal(item, seen, depth + 1));
    }

    if (value instanceof Map) {
      /** @type {Record<string, unknown>} */
      const mapped = {};
      for (const [k, v] of value.entries()) {
        const keyStr = String(k);
        mapped[keyStr] = SECRET_KEY_RE.test(keyStr)
          ? REDACTED
          : redactInternal(v, seen, depth + 1);
      }
      return mapped;
    }

    if (value instanceof Set) {
      return Array.from(value, (item) => redactInternal(item, seen, depth + 1));
    }

    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value)) {
      if (SECRET_KEY_RE.test(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactInternal(value[key], seen, depth + 1);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Deeply clones and redacts sensitive fields from any log metadata or payload object.
 * Redacts keys matching /secret|password|token|signature|private_?key|authorization|cookie|license_?key/i.
 *
 * @param {unknown} obj
 * @returns {unknown}
 */
export function redactSecrets(obj) {
  return redactInternal(obj, new WeakSet(), 0);
}

/**
 * Safe JSON serialization fallback that handles BigInt values without throwing.
 * @param {unknown} value
 * @returns {string}
 */
function safeStringify(value) {
  return JSON.stringify(value, (_key, val) => (typeof val === 'bigint' ? val.toString() : val));
}

/**
 * Normalize meta argument into a plain redacted record.
 * @param {unknown} meta
 * @returns {Record<string, unknown>}
 */
function normalizeMeta(meta) {
  if (meta === undefined || meta === null) {
    return {};
  }
  const redacted = redactSecrets(meta);
  if (redacted && typeof redacted === 'object' && !Array.isArray(redacted)) {
    return /** @type {Record<string, unknown>} */ (redacted);
  }
  return { value: redacted };
}

/**
 * Create a structured FreightParity logger instance.
 *
 * @param {{
 *   level?: 'debug' | 'info' | 'warn' | 'error' | 'silent' | string,
 *   format?: 'json' | 'pretty' | string,
 *   stream?: NodeJS.WritableStream,
 *   bindings?: Record<string, unknown>,
 * }} [opts={}]
 */
export function createLogger(opts = {}) {
  const rawLevel = String(opts.level || 'info').trim().toLowerCase();
  const level = rawLevel in LEVEL_WEIGHTS ? rawLevel : 'info';
  const minWeight = LEVEL_WEIGHTS[level];

  const rawFormat = String(opts.format || 'json').trim().toLowerCase();
  const format = rawFormat === 'pretty' ? 'pretty' : 'json';

  const stream = opts.stream || process.stderr;
  const baseBindings = normalizeMeta(opts.bindings);

  /**
   * @param {'debug' | 'info' | 'warn' | 'error'} entryLevel
   * @param {string} msg
   * @param {unknown} [meta]
   */
  function emit(entryLevel, msg, meta) {
    if (LEVEL_WEIGHTS[entryLevel] < minWeight) {
      return;
    }

    const ts = new Date().toISOString();
    const message = msg instanceof Error ? redactStringValue(msg.message) : redactStringValue(String(msg ?? ''));
    const metaFields = msg instanceof Error
      ? { ...normalizeMeta(msg), ...normalizeMeta(meta) }
      : normalizeMeta(meta);
    const mergedFields = { ...baseBindings, ...metaFields };

    let line;
    if (format === 'pretty') {
      const label = entryLevel.toUpperCase().padEnd(5, ' ');
      const suffix = Object.keys(mergedFields).length > 0 ? ` ${safeStringify(mergedFields)}` : '';
      line = `${ts} [${label}] ${message}${suffix}\n`;
    } else {
      const record = {
        ...mergedFields,
        ts,
        level: entryLevel,
        msg: message,
      };
      line = `${safeStringify(record)}\n`;
    }

    stream.write(line);
  }

  return {
    level,
    format,
    debug(msg, meta) {
      emit('debug', msg, meta);
    },
    info(msg, meta) {
      emit('info', msg, meta);
    },
    warn(msg, meta) {
      emit('warn', msg, meta);
    },
    error(msg, meta) {
      emit('error', msg, meta);
    },
    /**
     * Return a child logger with additional bound metadata fields.
     * @param {Record<string, unknown>} childBindings
     */
    child(childBindings) {
      return createLogger({
        level,
        format,
        stream,
        bindings: { ...baseBindings, ...normalizeMeta(childBindings) },
      });
    },
  };
}
