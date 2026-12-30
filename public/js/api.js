/**
 * FreightParity — API Client, Formatters & Safe DOM Helpers
 * Zero external dependencies. Zero untrusted innerHTML. Strict CSP compatible.
 *
 * @module api
 */

/**
 * @typedef {Object} ApiErrorDetails
 * @property {string} [field]
 * @property {string} [reason]
 * @property {Array<Record<string, unknown>>} [issues]
 */

/**
 * @typedef {Object} ApiFetchOptions
 * @property {string} [method='GET']
 * @property {Record<string, unknown> | FormData | string | null} [body]
 * @property {Record<string, string>} [headers]
 * @property {AbortSignal} [signal]
 * @property {'json' | 'text' | 'blob' | 'auto'} [responseType='auto']
 */

/**
 * @typedef {Object} WorkspaceDTO
 * @property {string} id
 * @property {string} slug
 * @property {string} name
 * @property {string} currency
 * @property {boolean} isDemo
 * @property {number} [defaultToleranceCents]
 * @property {number} [criticalWindowDays]
 * @property {number} [urgentWindowDays]
 * @property {number} [soonWindowDays]
 * @property {number} [monthlyFreightSpendCents]
 * @property {number} [benchmarkContingencyPct]
 * @property {Record<string, unknown>} [branding]
 * @property {string} [createdAt]
 * @property {string} [updatedAt]
 */

/**
 * @typedef {Object} AuthUserDTO
 * @property {string} id
 * @property {string} email
 * @property {string} [name]
 * @property {string} [role]
 */

/**
 * @typedef {Object} MetaTierDTO
 * @property {string} id
 * @property {string} name
 * @property {number} [priceMonthlyCents]
 * @property {number} [priceAnnualCents]
 * @property {string} [priceDisplay]
 * @property {string} [cadence]
 * @property {string} [tagline]
 * @property {string} [description]
 * @property {number} [maxWorkspaces]
 * @property {boolean} [featured]
 * @property {Array<string>} [features]
 * @property {string} [ctaLabel]
 */

/**
 * @typedef {Object} RoiPreviewResponse
 * @property {number} [annualSpendCents]
 * @property {number} [estimatedLeakageCents]
 * @property {number} [estimatedOverchargesCents]
 * @property {number} [contingencyFeeCents]
 * @property {number} [contingencyKeepCents]
 * @property {number} [freightParityFeeCents]
 * @property {number} [freightParityKeepCents]
 * @property {number} [netSavingsVsContingencyCents]
 * @property {number} [netRoiCents]
 * @property {number} [roiMultiple]
 * @property {number} [contingencyPct]
 * @property {number} [leakagePct]
 * @property {string} [tierId]
 * @property {string} [currency]
 */

/**
 * Structured API error thrown by {@link apiFetch} and {@link downloadArtifact}.
 */
export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   * @param {string} [code='API_ERROR']
   * @param {unknown} [details=null]
   */
  constructor(message, status, code = 'API_ERROR', details = null) {
    super(message);
    this.name = 'ApiError';
    /** @type {number} */
    this.status = status;
    /** @type {string} */
    this.code = code;
    /** @type {unknown} */
    this.details = details;
  }
}

/**
 * Perform a same-origin API request with JSON serialization and structured error handling.
 *
 * @template {any} T
 * @param {string} path
 * @param {ApiFetchOptions} [options={}]
 * @returns {Promise<T>}
 */
export async function apiFetch(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  /** @type {Record<string, string>} */
  const headers = {
    Accept: 'application/json',
    ...(options.headers || {}),
  };

  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers['X-FreightParity-CSRF'] && !headers['x-freightparity-csrf']) {
    headers['X-FreightParity-CSRF'] = '1';
  }

  /** @type {BodyInit | undefined} */
  let body;
  if (options.body !== undefined && options.body !== null) {
    if (options.body instanceof FormData || typeof options.body === 'string' || options.body instanceof Blob) {
      body = options.body;
    } else {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      body = JSON.stringify(options.body);
    }
  }

  const res = await fetch(path, {
    method,
    headers,
    body,
    credentials: 'same-origin',
    signal: options.signal,
  });

  if (options.responseType === 'blob') {
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    return /** @type {T} */ (await res.blob());
  }

  if (res.status === 204) {
    return /** @type {T} */ (null);
  }

  const contentType = res.headers.get('content-type') || '';
  const isJson = options.responseType === 'json' ||
    (options.responseType !== 'text' && contentType.includes('application/json'));

  let payload = null;
  if (isJson) {
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
  } else {
    payload = await res.text();
  }

  if (!res.ok) {
    if (payload && typeof payload === 'object') {
      const errMsg = String(payload.error || payload.message || `Request failed (${res.status})`);
      const errCode = String(payload.code || `HTTP_${res.status}`);
      throw new ApiError(errMsg, res.status, errCode, payload.details ?? null);
    }
    const textMsg = typeof payload === 'string' && payload.trim()
      ? payload.trim().slice(0, 240)
      : `Request failed (${res.status})`;
    throw new ApiError(textMsg, res.status, `HTTP_${res.status}`, null);
  }

  return /** @type {T} */ (payload);
}

/**
 * Parse a non-OK Fetch Response into an {@link ApiError}.
 *
 * @param {Response} res
 * @returns {Promise<ApiError>}
 */
async function parseErrorResponse(res) {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try {
      const data = await res.json();
      return new ApiError(
        String(data.error || data.message || `Request failed (${res.status})`),
        res.status,
        String(data.code || `HTTP_${res.status}`),
        data.details ?? null
      );
    } catch {
      // fall through
    }
  }
  return new ApiError(`Request failed (${res.status})`, res.status, `HTTP_${res.status}`, null);
}

/**
 * Download an exported artifact (CSV, MD, HTML, JSON, SQLite) via credentials-aware fetch.
 *
 * @param {string} url
 * @param {string} [fallbackFilename='freightparity-export']
 * @returns {Promise<{ filename: string, sizeBytes: number }>}
 */
export async function downloadArtifact(url, fallbackFilename = 'freightparity-export') {
  const res = await fetch(url, {
    method: 'GET',
    credentials: 'same-origin',
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  let filename = fallbackFilename;
  const utfMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
  if (utfMatch && utfMatch[1]) {
    try {
      filename = decodeURIComponent(utfMatch[1]);
    } catch {
      filename = utfMatch[1];
    }
  } else if (plainMatch && plainMatch[1]) {
    filename = plainMatch[1];
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = el('a', { href: objectUrl, download: filename, class: 'sr-only' });
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }

  return { filename, sizeBytes: blob.size };
}

/**
 * Format integer minor units (cents) as a currency string with tabular-safe fallback.
 *
 * @param {number | null | undefined} cents
 * @param {string} [currency='USD']
 * @param {{ showSign?: boolean, decimals?: number }} [options={}]
 * @returns {string}
 */
export function formatMoney(cents, currency = 'USD', options = {}) {
  const num = Number(cents ?? 0);
  if (!Number.isFinite(num)) return '—';
  const amount = num / 100;
  const decimals = options.decimals ?? 2;
  const safeCurrency = /^[A-Z]{3}$/.test(String(currency || '').toUpperCase())
    ? String(currency).toUpperCase()
    : 'USD';

  try {
    const formatted = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: safeCurrency,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(Math.abs(amount));
    if (amount < 0) return `-${formatted}`;
    if (options.showSign && amount > 0) return `+${formatted}`;
    return formatted;
  } catch {
    const sign = amount < 0 ? '-' : (options.showSign && amount > 0 ? '+' : '');
    return `${sign}${safeCurrency} ${Math.abs(amount).toFixed(decimals)}`;
  }
}

/**
 * Format an ISO date string or Date object safely.
 *
 * @param {string | number | Date | null | undefined} value
 * @param {{ includeTime?: boolean }} [options={}]
 * @returns {string}
 */
export function formatDate(value, options = {}) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  try {
    if (options.includeTime) {
      return new Intl.DateTimeFormat(undefined, {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(date);
    }
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, options.includeTime ? 16 : 10).replace('T', ' ');
  }
}

/**
 * Format a byte count into a human-readable string (B, KB, MB, GB).
 *
 * @param {number | null | undefined} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Escape special HTML characters to prevent XSS when generating downloadable HTML strings.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely remove all child nodes from an element without using innerHTML.
 *
 * @param {Element | null | undefined} node
 * @returns {void}
 */
export function clearEl(node) {
  if (!node) return;
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

/**
 * Create a smooth animated running-fox loader element backed by the Nano Banana sprite sheet.
 * Respects `prefers-reduced-motion` and works cleanly across light and dark themes.
 *
 * @param {string} [label='Loading…']
 * @param {{ compact?: boolean }} [opts={}]
 * @returns {HTMLElement}
 */
export function createLoader(label = 'Loading…', opts = {}) {
  const wrap = document.createElement('div');
  wrap.className = `fp-loader${opts.compact ? ' fp-loader--compact' : ''}`;
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-live', 'polite');

  const stage = document.createElement('div');
  stage.className = 'fp-fox-stage';
  stage.setAttribute('aria-hidden', 'true');

  const sprite = document.createElement('div');
  sprite.className = `fp-fox-sprite${opts.compact ? ' fp-fox-sprite--compact' : ''}`;

  const track = document.createElement('div');
  track.className = `fp-fox-track${opts.compact ? ' fp-fox-track--compact' : ''}`;

  stage.append(sprite, track);

  const text = document.createElement('p');
  text.className = 'fp-loader-label';
  text.textContent = label;

  wrap.append(stage, text);
  return wrap;
}

/**
 * @typedef {Node | string | number | boolean | null | undefined | Array<ElChild>} ElChild
 */

/**
 * Safely create a DOM element using createElement/textContent/addEventListener.
 * Never sets innerHTML or inline `on*` string attributes.
 *
 * @param {string} tag
 * @param {Record<string, unknown> | null} [attrs=null]
 * @param {...ElChild} children
 * @returns {HTMLElement}
 */
export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class' || key === 'className') {
        node.className = String(value);
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dk, dv] of Object.entries(/** @type {Record<string, unknown>} */ (value))) {
          if (dv !== undefined && dv !== null) {
            node.dataset[dk] = String(dv);
          }
        }
      } else if (key === 'style' && typeof value === 'object') {
        for (const [sk, sv] of Object.entries(/** @type {Record<string, unknown>} */ (value))) {
          if (sv !== undefined && sv !== null) {
            if (sk.startsWith('--')) {
              node.style.setProperty(sk, String(sv));
            } else {
              // @ts-ignore dynamic style property assignment
              node.style[sk] = String(sv);
            }
          }
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        const eventName = key.slice(2).toLowerCase();
        node.addEventListener(eventName, /** @type {EventListener} */ (value));
      } else if (value === true) {
        if (key in node && (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'open' || key === 'required' || key === 'readOnly' || key === 'multiple')) {
          // @ts-ignore boolean DOM property
          node[key] = true;
        } else {
          node.setAttribute(key, '');
        }
      } else {
        if (key === 'value' && (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'option')) {
          // @ts-ignore form value property
          node.value = String(value);
        } else {
          node.setAttribute(key, String(value));
        }
      }
    }
  }

  appendChildren(node, children);
  return node;
}

/**
 * Recursively append safe text/node children to a parent element.
 *
 * @param {Node} parent
 * @param {Array<ElChild>} items
 */
function appendChildren(parent, items) {
  for (const item of items) {
    if (item === null || item === undefined || item === false || item === true) continue;
    if (Array.isArray(item)) {
      appendChildren(parent, item);
    } else if (item instanceof Node) {
      parent.appendChild(item);
    } else {
      parent.appendChild(document.createTextNode(String(item)));
    }
  }
}
