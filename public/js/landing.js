/**
 * FreightParity — Landing Page Controller
 * Handles theme toggle, interactive demo start, live ROI calculator,
 * free 1-month preview uploader, pricing hydration, and auth modal.
 * Zero external CDNs, zero untrusted innerHTML, strict CSP compatible.
 *
 * @module landing
 */

import { apiFetch, ApiError, formatMoney, formatBytes, el, clearEl } from './api.js';

/**
 * @typedef {Object} PreviewAnalyzeResult
 * @property {string} [filename]
 * @property {number} [rowCount]
 * @property {number} [rowsAnalyzed]
 * @property {number} [totalBilledCents]
 * @property {number} [totalExpectedCents]
 * @property {number} [totalVarianceCents]
 * @property {number} [recoverableCents]
 * @property {number} [findingsCount]
 * @property {string} [currency]
 * @property {Array<Record<string, unknown>>} [findings]
 * @property {Array<{ ruleCode?: string, rule?: string, count?: number, varianceCents?: number }>} [byRule]
 */

/**
 * @typedef {Object} MetaResponse
 * @property {Array<import('./api.js').MetaTierDTO>} [tiers]
 * @property {Array<import('./api.js').MetaTierDTO>} [plans]
 * @property {Array<string>} [billingProviders]
 * @property {string} [version]
 */

const THEME_KEY = 'fp.theme';
const MAX_PREVIEW_BYTES = 10 * 1024 * 1024;

/** @type {number | null} */
let roiDebounceTimer = null;

/**
 * Apply theme to root element and update toggle button state.
 * @param {'light' | 'dark'} theme
 */
const THEME_ORDER = ['light', 'dark', 'navy', 'slate'];
const THEME_LABELS = { light: 'Light', dark: 'Dark', navy: 'Navy', slate: 'Slate' };

function applyTheme(theme) {
  const safeTheme = THEME_ORDER.includes(theme) ? theme : 'light';
  document.documentElement.setAttribute('data-theme', safeTheme);
  try {
    localStorage.setItem(THEME_KEY, safeTheme);
  } catch {
    // ignore storage errors
  }
  const btn = document.getElementById('theme-toggle');
  if (btn) {
    btn.textContent = `Theme: ${THEME_LABELS[safeTheme]}`;
    btn.setAttribute('aria-pressed', String(safeTheme === 'dark'));
    btn.setAttribute('aria-label', `Theme: ${THEME_LABELS[safeTheme]}. Click to cycle themes.`);
  }
}

/**
 * Read initial theme from localStorage or system preference (default: light).
 * @returns {string}
 */
function getInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved && THEME_ORDER.includes(saved)) return saved;
    if (saved === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // ignore
  }
  return 'light';
}

/**
 * Wire CLI snippet copy button.
 */
function initCliCopy() {
  const btn = document.getElementById('btn-copy-cli');
  const snippet = document.getElementById('cli-snippet');
  if (!btn || !snippet) return;

  btn.addEventListener('click', async () => {
    const text = (snippet.textContent || '')
      .split('\n')
      .filter((line) => !line.startsWith('→'))
      .join('\n')
      .trim();
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
      window.setTimeout(() => { btn.textContent = 'Copy'; }, 1800);
    } catch {
      btn.textContent = 'Select & Copy';
      window.setTimeout(() => { btn.textContent = 'Copy'; }, 1800);
    }
  });
}

/**
 * Launch interactive demo session via POST /api/demo/start and navigate to /app.
 * @param {HTMLButtonElement | null} triggerBtn
 */
async function startDemo(triggerBtn) {
  const statusEl = document.getElementById('demo-status');
  const originalText = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Starting Demo…';
  }
  if (statusEl) statusEl.textContent = 'Starting sample workspace…';

  try {
    const data = await apiFetch('/api/demo/start', { method: 'POST', body: {} });
    const wsId = data?.workspace?.id || data?.workspaceId || '';
    if (wsId) {
      try {
        sessionStorage.setItem('fp.activeWorkspaceId', String(wsId));
      } catch {
        // ignore
      }
    }
    window.location.href = '/app#/dashboard';
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Unable to start demo workspace.';
    if (statusEl) statusEl.textContent = msg;
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = originalText || 'Launch Interactive Demo';
    }
  }
}

/**
 * Update a horizontal HTML/CSS comparison meter bar.
 * @param {string} fillId
 * @param {string} trackId
 * @param {number} pct
 */
function setMeter(fillId, trackId, pct) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  const fill = document.getElementById(fillId);
  const track = document.getElementById(trackId);
  if (fill) fill.style.width = `${clamped.toFixed(1)}%`;
  if (track) track.setAttribute('aria-valuenow', String(Math.round(clamped)));
}

/**
 * Render ROI payload returned by POST /api/preview/roi into HTML/CSS meter bars.
 * @param {import('./api.js').RoiPreviewResponse} data
 * @param {string} fallbackCurrency
 */
function renderRoi(data, fallbackCurrency) {
  const currency = String(data.currency || fallbackCurrency || 'USD');
  const annualSpend = Number(data.annualFreightSpendCents ?? data.annualSpendCents ?? 0);
  const leakage = Number(data.estimatedAnnualLeakageCents ?? data.estimatedLeakageCents ?? data.estimatedOverchargesCents ?? 0);
  const contFee = Number(data.incumbentContingencyFeeCents ?? data.contingencyFeeCents ?? 0);
  const fpFee = Number(data.subscriptionAnnualizedCents ?? data.freightParityFeeCents ?? 0);
  const contKeep = Number(data.contingencyKeepCents ?? Math.max(0, leakage - contFee));
  const fpKeep = Number(data.freightParityKeepCents ?? Math.max(0, leakage - fpFee));
  const netSavings = Number(data.netSavingsVsContingencyCents ?? data.netRoiCents ?? (fpKeep - contKeep));
  const multiple = Number(data.paybackMultiple ?? data.roiMultiple ?? (fpFee > 0 ? leakage / fpFee : 0));

  const setText = (id, text) => {
    const node = document.getElementById(id);
    if (node) node.textContent = text;
  };

  setText('roi-net-savings', formatMoney(netSavings, currency, { decimals: 0 }));
  setText('roi-annual-spend', formatMoney(annualSpend, currency, { decimals: 0 }));
  setText('roi-leakage-val', formatMoney(leakage, currency, { decimals: 0 }));
  setText('roi-contingency-fee', formatMoney(contFee, currency, { decimals: 0 }));
  setText('roi-fp-fee', formatMoney(fpFee, currency, { decimals: 0 }));
  setText('roi-bar-fp-val', formatMoney(fpKeep, currency, { decimals: 0 }));
  setText('roi-bar-cont-val', formatMoney(contKeep, currency, { decimals: 0 }));
  setText('roi-bar-tax-val', formatMoney(contFee, currency, { decimals: 0 }));
  setText('roi-multiple-badge', Number.isFinite(multiple) && multiple > 0 ? `${multiple.toFixed(1)}× ROI` : 'Flat Fee');

  const denom = Math.max(leakage, fpKeep, contKeep, contFee, 1);
  setMeter('roi-bar-fp-fill', 'roi-bar-fp-track', (fpKeep / denom) * 100);
  setMeter('roi-bar-cont-fill', 'roi-bar-cont-track', (contKeep / denom) * 100);
  setMeter('roi-bar-tax-fill', 'roi-bar-tax-track', (contFee / denom) * 100);
}

/**
 * Call POST /api/preview/roi using current form values.
 */
async function computeRoi() {
  const spendEl = /** @type {HTMLInputElement | null} */ (document.getElementById('roi-spend'));
  const leakageEl = /** @type {HTMLInputElement | null} */ (document.getElementById('roi-leakage'));
  const contEl = /** @type {HTMLInputElement | null} */ (document.getElementById('roi-contingency'));
  const currEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('roi-currency'));
  const tierEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('roi-tier'));
  const statusEl = document.getElementById('roi-status');

  const monthlySpendDollars = Math.max(0, Number(spendEl?.value || 0));
  const leakagePct = Math.max(0, Math.min(50, Number(leakageEl?.value || 2.5)));
  const contingencyPct = Math.max(0, Math.min(90, Number(contEl?.value || 40)));
  const currency = currEl?.value || 'USD';
  const tierId = tierEl?.value || 'growth';

  if (statusEl) statusEl.textContent = 'Calculating via local engine…';

  try {
    const res = await apiFetch('/api/preview/roi', {
      method: 'POST',
      body: {
        monthlyFreightSpendCents: Math.round(monthlySpendDollars * 100),
        monthlySpendCents: Math.round(monthlySpendDollars * 100),
        leakagePct,
        errorRatePct: leakagePct,
        contingencyPct,
        benchmarkContingencyPct: contingencyPct,
        currency,
        tierId,
      },
    });

    // Support both canonical nested and flat ROI payloads
    const payload = res?.roi || res || {};
    renderRoi(payload, currency);
    if (statusEl) statusEl.textContent = 'Updated live from /api/preview/roi.';
  } catch {
    // Graceful client-side fallback estimate clearly labeled if server route returns error
    const annualSpendCents = Math.round(monthlySpendDollars * 100 * 12);
    const estimatedLeakageCents = Math.round(annualSpendCents * (leakagePct / 100));
    const contingencyFeeCents = Math.round(estimatedLeakageCents * (contingencyPct / 100));
    const tierMonthlyMap = { starter: 2000, solo: 2000, growth: 4900, agency: 9900 };
    const freightParityFeeCents = (tierMonthlyMap[tierId] || 4900) * 12;
    renderRoi({
      annualSpendCents,
      estimatedLeakageCents,
      contingencyFeeCents,
      contingencyKeepCents: estimatedLeakageCents - contingencyFeeCents,
      freightParityFeeCents,
      freightParityKeepCents: Math.max(0, estimatedLeakageCents - freightParityFeeCents),
      netSavingsVsContingencyCents: contingencyFeeCents - freightParityFeeCents,
      roiMultiple: freightParityFeeCents > 0 ? estimatedLeakageCents / freightParityFeeCents : 0,
      currency,
    }, currency);
    if (statusEl) statusEl.textContent = 'Showing local planning estimate (API unavailable).';
  }
}

/**
 * Initialize ROI calculator listeners.
 */
function initRoiCalculator() {
  const form = document.getElementById('roi-form');
  if (!form) return;

  const schedule = () => {
    if (roiDebounceTimer) window.clearTimeout(roiDebounceTimer);
    roiDebounceTimer = window.setTimeout(() => void computeRoi(), 180);
  };

  form.addEventListener('input', schedule);
  form.addEventListener('change', schedule);
  void computeRoi();
}

/**
 * Render Free 1-Month Preview analysis results.
 * @param {PreviewAnalyzeResult} data
 * @param {File} file
 */
function renderPreviewResult(data, file) {
  const wrap = document.getElementById('preview-results');
  const metaEl = document.getElementById('preview-file-meta');
  const kpisEl = document.getElementById('preview-kpis');
  const barsEl = document.getElementById('preview-bars');
  const tableWrap = document.getElementById('preview-table-wrap');
  if (!wrap || !kpisEl || !barsEl || !tableWrap) return;

  const currency = String(data.currency || 'USD');
  const rows = Number(data.rowsAnalyzed ?? data.rowCount ?? 0);
  const billed = Number(data.totalBilledCents ?? 0);
  const variance = Number(data.totalVarianceCents ?? data.recoverableCents ?? 0);
  const findings = Array.isArray(data.findings) ? data.findings : [];
  const findingsCount = Number(data.findingsCount ?? findings.length);

  if (metaEl) {
    metaEl.textContent = `${data.filename || file.name} · ${formatBytes(file.size)} · ${rows} row(s) inspected`;
  }

  clearEl(kpisEl);
  const makeKpi = (label, value, extraClass = '') =>
    el('div', { class: `kpi-card ${extraClass}` },
      el('div', { class: 'kpi-label', text: label }),
      el('div', { class: 'kpi-value', text: value }),
    );
  kpisEl.appendChild(makeKpi('Rows Analyzed', String(rows)));
  kpisEl.appendChild(makeKpi('Total Billed', formatMoney(billed, currency)));
  kpisEl.appendChild(makeKpi('Flagged Findings', String(findingsCount), findingsCount > 0 ? 'is-critical' : ''));
  kpisEl.appendChild(makeKpi('Est. Recoverable', formatMoney(variance, currency), variance > 0 ? 'is-positive' : ''));

  clearEl(barsEl);
  const byRule = Array.isArray(data.byRule) ? data.byRule : [];
  if (byRule.length > 0) {
    const maxVar = Math.max(...byRule.map((r) => Math.abs(Number(r.varianceCents || 0))), 1);
    for (const item of byRule.slice(0, 6)) {
      const code = String(item.ruleCode || item.rule || 'OTHER');
      const vCents = Number(item.varianceCents || 0);
      const pct = Math.max(2, Math.min(100, (Math.abs(vCents) / maxVar) * 100));
      barsEl.appendChild(
        el('div', { class: 'meter-row' },
          el('div', { class: 'meter-head' },
            el('span', { class: 'meter-label' },
              el('span', { class: 'rule-pill', text: code }),
              ' ',
              el('span', { class: 'text-xs text-muted', text: `(${Number(item.count || 0)} hit${Number(item.count || 0) === 1 ? '' : 's'})` }),
            ),
            el('span', { class: 'meter-value', text: formatMoney(vCents, currency) }),
          ),
          el('div', { class: 'meter-track' },
            el('div', { class: 'meter-fill meter-fill-overcharge', style: { width: `${pct.toFixed(1)}%` } }),
          ),
        )
      );
    }
  }

  clearEl(tableWrap);
  if (findings.length > 0) {
    const tbody = el('tbody');
    for (const f of findings.slice(0, 20)) {
      const tr = el('tr', null,
        el('td', null, el('span', { class: 'rule-pill', text: String(f.ruleCode || 'CHECK') })),
        el('td', { text: String(f.title || f.description || f.chargeCode || 'Variance flagged') }),
        el('td', { class: 'code-id', text: String(f.referenceId || f.invoiceNumber || '—') }),
        el('td', { class: 'num', text: formatMoney(Number(f.billedCents ?? 0), currency) }),
        el('td', { class: 'num font-semibold text-critical', text: formatMoney(Number(f.varianceCents ?? 0), currency) }),
      );
      tbody.appendChild(tr);
    }
    tableWrap.appendChild(
      el('table', { class: 'data-table compact' },
        el('thead', null,
          el('tr', null,
            el('th', { scope: 'col', text: 'Rule' }),
            el('th', { scope: 'col', text: 'Finding' }),
            el('th', { scope: 'col', text: 'Reference' }),
            el('th', { scope: 'col', class: 'num', text: 'Billed' }),
            el('th', { scope: 'col', class: 'num', text: 'Variance' }),
          )
        ),
        tbody,
      )
    );
  } else {
    tableWrap.appendChild(
      el('p', {
        class: 'text-sm text-muted',
        text: 'No high-confidence overcharges flagged in this preview file. For full contract & SKU reconciliation, open the interactive workspace.',
      })
    );
  }

  wrap.classList.remove('hidden');
}

/**
 * Upload a file to POST /api/preview/analyze.
 * @param {File} file
 */
async function handlePreviewFile(file) {
  const statusEl = document.getElementById('preview-status');
  const errorEl = document.getElementById('preview-error');
  if (errorEl) {
    errorEl.classList.add('hidden');
    errorEl.textContent = '';
  }

  if (file.size > MAX_PREVIEW_BYTES) {
    if (errorEl) {
      errorEl.textContent = `File exceeds the 10 MiB hard cap (${formatBytes(file.size)}). Please upload a smaller 1-month slice.`;
      errorEl.classList.remove('hidden');
    }
    return;
  }

  if (statusEl) statusEl.textContent = `Analyzing ${file.name} (${formatBytes(file.size)})…`;

  try {
    const formData = new FormData();
    formData.append('file', file);
    const data = await apiFetch('/api/preview/analyze', {
      method: 'POST',
      body: formData,
    });
    renderPreviewResult(data?.summary ? { ...data.summary, ...data } : (data || {}), file);
    if (statusEl) statusEl.textContent = 'Preview analysis complete. Data was not saved.';
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Preview analysis failed. Verify file format is CSV/TSV/JSON.';
    if (errorEl) {
      errorEl.textContent = msg;
      errorEl.classList.remove('hidden');
    }
    if (statusEl) statusEl.textContent = '';
  }
}

/**
 * Initialize drag-and-drop + keyboard file picker for Free 1-Month Preview.
 */
function initPreviewUploader() {
  const dz = document.getElementById('preview-dropzone');
  const input = /** @type {HTMLInputElement | null} */ (document.getElementById('preview-file-input'));
  const clearBtn = document.getElementById('btn-preview-clear');
  const sampleBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-preview-sample'));

  if (!dz || !input) return;

  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (file) void handlePreviewFile(file);
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    dz.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.add('is-dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    dz.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove('is-dragover');
    });
  });

  dz.addEventListener('drop', (e) => {
    const dt = /** @type {DragEvent} */ (e).dataTransfer;
    const file = dt && dt.files && dt.files[0];
    if (file) void handlePreviewFile(file);
  });

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      document.getElementById('preview-results')?.classList.add('hidden');
      document.getElementById('preview-error')?.classList.add('hidden');
      input.value = '';
      const statusEl = document.getElementById('preview-status');
      if (statusEl) statusEl.textContent = '';
    });
  }

  if (sampleBtn) {
    sampleBtn.addEventListener('click', () => void startDemo(sampleBtn));
  }
}

/**
 * Hydrate pricing cards from GET /api/meta if available.
 */
async function hydratePricing() {
  const grid = document.getElementById('pricing-grid');
  const noteEl = document.getElementById('pricing-provider-note');
  if (!grid) return;

  const SELECTED_PLAN_KEY = 'fp.selectedPlan';
  const PLAN_LABELS = {
    'starter:monthly': 'Basic ($20/mo)',
    'starter:annual': 'Basic ($200/yr)',
    'growth:monthly': 'Pro ($49/mo)',
    'growth:annual': 'Pro ($490/yr)',
    'agency:monthly': 'Agency ($99/mo)',
    'agency:annual': 'Agency ($990/yr)',
    'audit_pack:one_time': 'One-Time Audit Pack ($349 once)',
  };

  /** @param {string | null} planKey */
  const handlePlanChoice = (planKey) => {
    try {
      if (planKey) localStorage.setItem(SELECTED_PLAN_KEY, planKey);
      else localStorage.removeItem(SELECTED_PLAN_KEY);
    } catch {
      // ignore storage errors
    }
    if (planKey && document.getElementById('btn-open-auth')?.textContent === 'Open App') {
      window.location.href = `/app#/settings?tab=billing&plan=${encodeURIComponent(planKey)}`;
      return;
    }
    openAuthModal('register');
    if (planKey && PLAN_LABELS[planKey]) {
      showAuthFeedback(`Selected plan: ${PLAN_LABELS[planKey]}. After signing in, you'll be taken directly to secure Dodo Payments checkout (UPI / cards).`, 'info');
    }
  };

  // Bind fallback button handlers first
  grid.querySelectorAll('[data-pricing-action="demo"]').forEach((btn) => {
    btn.addEventListener('click', () => void startDemo(/** @type {HTMLButtonElement} */ (btn)));
  });
  grid.querySelectorAll('[data-pricing-action="auth"]').forEach((btn, idx) => {
    const fallbackIds = ['starter', 'growth', 'agency'];
    const tid = fallbackIds[idx] || 'starter';
    btn.addEventListener('click', () => handlePlanChoice(`${tid}:${billingCycle}`));
  });
  document.getElementById('btn-audit-pack-cta')?.addEventListener('click', () => handlePlanChoice('audit_pack:one_time'));

  /** @type {'monthly' | 'annual'} */
  let billingCycle = 'monthly';
  /** @type {Array<Record<string, any>>} */
  let renderedTiers = [];

  const renderCards = () => {
    if (renderedTiers.length === 0) return;
    clearEl(grid);
    renderedTiers.forEach((tier, idx) => {
      const isFeatured = Boolean(tier.featured ?? idx === 1);
      const isAnnual = billingCycle === 'annual' && typeof tier.annualCents === 'number' && tier.annualCents > 0;
      const priceText = tier.priceDisplay
        ? String(tier.priceDisplay)
        : (isAnnual
          ? formatMoney(tier.annualCents, 'USD', { decimals: 0 })
          : (typeof tier.priceMonthlyCents === 'number'
            ? formatMoney(tier.priceMonthlyCents, 'USD', { decimals: 0 })
            : 'Custom'));
      const cadence = tier.cadence
        ? ` / ${tier.cadence}`
        : (isAnnual ? ' / yr' : (typeof tier.priceMonthlyCents === 'number' ? ' / mo' : ''));
      const annualHint = isAnnual && typeof tier.priceMonthlyCents === 'number'
        ? `Equals ${formatMoney(Math.round(tier.annualCents / 12), 'USD', { decimals: 2 })}/mo — save ${formatMoney((tier.priceMonthlyCents * 12) - tier.annualCents, 'USD', { decimals: 0 })}/yr`
        : null;
      const features = Array.isArray(tier.features) && tier.features.length > 0
        ? tier.features
        : [
            tier.maxWorkspaces ? `Up to ${tier.maxWorkspaces} private workspace${tier.maxWorkspaces === 1 ? '' : 's'}` : 'Private workspace',
            'All 14 automated audit checks',
            'Dodo Payments checkout (UPI & cards)',
          ];

      const tierIdKey = String(tier.tierId || ['starter', 'growth', 'agency'][idx] || 'starter');
      const selectedPlanKey = `${tierIdKey}:${isAnnual ? 'annual' : 'monthly'}`;
      const ctaBtn = el('button', {
        type: 'button',
        class: `btn ${isFeatured ? 'btn-primary' : 'btn-secondary'} btn-block`,
        text: tier.ctaLabel || (isFeatured ? 'Start Pro' : 'Get Started'),
        onClick: () => handlePlanChoice(selectedPlanKey),
      });

      const headerRow = el('div', null,
        el('div', { class: 'flex items-center justify-between gap-2' },
          el('h3', { class: 'card-title', text: String(tier.name || `Tier ${idx + 1}`) }),
          isFeatured ? el('span', { class: 'badge badge-brand', text: 'Most Popular' }) : null,
        ),
        el('p', { class: 'text-xs text-muted mt-1', text: String(tier.tagline || tier.description || 'Flat-fee cloud freight & 3PL audit') }),
      );

      const featList = el('ul', { class: 'pricing-features' },
        features.map((feat) =>
          el('li', null,
            el('span', { class: 'check-mark', 'aria-hidden': 'true', text: '✓' }),
            el('span', { text: String(feat) }),
          )
        )
      );

      grid.appendChild(
        el('div', { class: `pricing-card${isFeatured ? ' is-featured' : ''}` },
          headerRow,
          el('div', { class: 'pricing-price' },
            priceText,
            cadence ? el('span', { class: 'text-sm text-muted', text: cadence }) : null,
          ),
          annualHint ? el('p', { class: 'text-xs text-muted', text: annualHint }) : null,
          featList,
          ctaBtn,
        )
      );
    });
  };

  document.querySelectorAll('[data-billing-cycle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-billing-cycle') === 'annual' ? 'annual' : 'monthly';
      billingCycle = next;
      document.querySelectorAll('[data-billing-cycle]').forEach((b) => {
        const active = b.getAttribute('data-billing-cycle') === next;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      renderCards();
    });
  });

  try {
    /** @type {MetaResponse} */
    const meta = await apiFetch('/api/meta');
    const providerLabelMap = {
      dodo: 'Dodo Payments',
    };
    const rawTiersObj = meta?.pricingTiers && typeof meta.pricingTiers === 'object' ? meta.pricingTiers : null;
    if (rawTiersObj?.audit_pack?.oneTimeCents) {
      const packEl = document.getElementById('audit-pack-price');
      if (packEl) packEl.textContent = formatMoney(rawTiersObj.audit_pack.oneTimeCents, 'USD', { decimals: 0 });
    }
    const rawTiers = Array.isArray(meta?.tiers)
      ? meta.tiers
      : (Array.isArray(meta?.plans)
        ? meta.plans
        : (rawTiersObj
          ? ['starter', 'growth', 'agency'].map((k) => rawTiersObj[k]).filter(Boolean).map((t) => ({
              tierId: t.tierId,
              name: t.label,
              priceMonthlyCents: t.monthlyCents,
              annualCents: t.annualCents,
              featured: t.tierId === 'growth',
              maxWorkspaces: t.maxWorkspaces,
              features: [
                t.maxWorkspaces ? `Up to ${t.maxWorkspaces} private workspace${t.maxWorkspaces === 1 ? '' : 's'}` : 'Unlimited client workspaces',
                t.maxVendorsPerWorkspace ? `Up to ${t.maxVendorsPerWorkspace} active carriers / 3PLs` : 'Unlimited carriers, LTL & 3PLs',
                t.edi210 ? 'EDI-210 import + automated alerts' : 'All 14 automated audit checks',
                t.whiteLabel ? 'Custom branding & multi-client overview' : 'Unlimited history & dispute exports',
              ],
            }))
          : []));
    if (rawTiers.length > 0) {
      renderedTiers = rawTiers;
      renderCards();
    }

    if (noteEl) {
      const providers = Array.isArray(meta?.billingProviders) ? meta.billingProviders : ['dodo'];
      const prettyProviders = providers.map((p) => providerLabelMap[String(p).toLowerCase()] || String(p));
      noteEl.textContent = `Secure checkout via ${prettyProviders.join(', ')} (UPI & UPI AutoPay in India, cards worldwide; sales tax, VAT & GST handled automatically).`;
    }
  } catch {
    if (noteEl) {
      noteEl.textContent = 'Showing standard pricing.';
    }
  }
}

/**
 * Switch tab in auth modal.
 * @param {'login' | 'register' | 'forgot'} mode
 */
function setAuthTab(mode) {
  const feedback = document.getElementById('auth-feedback');
  if (feedback) {
    feedback.classList.add('hidden');
    feedback.textContent = '';
  }

  /** @type {Array<'login' | 'register' | 'forgot'>} */
  const modes = ['login', 'register', 'forgot'];
  for (const m of modes) {
    const tab = document.getElementById(`tab-${m}`);
    const form = document.getElementById(`form-${m}`);
    const active = m === mode;
    if (tab) tab.setAttribute('aria-selected', String(active));
    if (form) form.classList.toggle('hidden', !active);
  }
}

/**
 * Open the authentication modal.
 * @param {'login' | 'register' | 'forgot'} [mode='login']
 */
function openAuthModal(mode = 'login') {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  setAuthTab(mode);
  modal.classList.remove('hidden');
  const firstInput = modal.querySelector('form:not(.hidden) input');
  if (firstInput instanceof HTMLElement) firstInput.focus();
}

/**
 * Close the authentication modal.
 */
function closeAuthModal() {
  document.getElementById('auth-modal')?.classList.add('hidden');
}

/**
 * Show feedback message in the auth modal.
 * @param {string} msg
 * @param {'error' | 'positive' | 'info'} type
 */
function showAuthFeedback(msg, type) {
  const elBox = document.getElementById('auth-feedback');
  if (!elBox) return;
  elBox.className = `callout ${type === 'error' ? 'callout-critical' : type === 'positive' ? 'callout-positive' : 'callout-info'}`;
  elBox.textContent = msg;
}

/**
 * Initialize Sign-In / Register / Forgot-Password modal interactions.
 */
function initAuthModal() {
  const modal = document.getElementById('auth-modal');
  const openBtn = document.getElementById('btn-open-auth');
  const closeBtn = document.getElementById('btn-close-auth');
  if (!modal) return;

  openBtn?.addEventListener('click', () => {
    try {
      localStorage.removeItem('fp.selectedPlan');
    } catch {
      // ignore
    }
    openAuthModal('login');
  });
  closeBtn?.addEventListener('click', closeAuthModal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeAuthModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      closeAuthModal();
    }
  });

  modal.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = /** @type {'login' | 'register' | 'forgot'} */ (btn.getAttribute('data-auth-tab') || 'login');
      setAuthTab(mode);
    });
  });

  document.getElementById('form-login')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.currentTarget);
    const fd = new FormData(form);
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    const totpCode = String(fd.get('totpCode') || '').trim();
    if (!email || !password) {
      showAuthFeedback('Please enter both email and password.', 'error');
      return;
    }
    try {
      await apiFetch('/api/auth/login', {
        method: 'POST',
        body: totpCode ? { email, password, totpCode } : { email, password },
      });
      let pendingPlan = '';
      try { pendingPlan = localStorage.getItem('fp.selectedPlan') || ''; } catch { /* ignore */ }
      window.location.href = pendingPlan
        ? `/app#/settings?tab=billing&plan=${encodeURIComponent(pendingPlan)}`
        : '/app#/dashboard';
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'TOTP_REQUIRED' || err.code === 'INVALID_TOTP')) {
        document.getElementById('login-totp-wrap')?.classList.remove('hidden');
        /** @type {HTMLInputElement | null} */ (document.getElementById('login-totp'))?.focus();
      }
      showAuthFeedback(err instanceof ApiError ? err.message : 'Sign-in failed.', 'error');
    }
  });

  document.getElementById('form-register')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.currentTarget);
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    if (!email || password.length < 8) {
      showAuthFeedback('Enter a valid email and a password of at least 8 characters.', 'error');
      return;
    }
    try {
      await apiFetch('/api/auth/register', { method: 'POST', body: { name, email, password } });
      let pendingPlan = '';
      try { pendingPlan = localStorage.getItem('fp.selectedPlan') || ''; } catch { /* ignore */ }
      window.location.href = pendingPlan
        ? `/app#/settings?tab=billing&plan=${encodeURIComponent(pendingPlan)}`
        : '/app#/dashboard';
    } catch (err) {
      showAuthFeedback(err instanceof ApiError ? err.message : 'Registration failed.', 'error');
    }
  });

  document.getElementById('form-forgot')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.currentTarget);
    const fd = new FormData(form);
    const email = String(fd.get('email') || '').trim();
    if (!email) {
      showAuthFeedback('Enter the email address for your account.', 'error');
      return;
    }
    try {
      const res = await apiFetch('/api/auth/forgot-password', { method: 'POST', body: { email } });
      showAuthFeedback(String(res?.message || 'If that email exists locally, password reset instructions have been prepared.'), 'positive');
    } catch (err) {
      showAuthFeedback(err instanceof ApiError ? err.message : 'Unable to process reset request.', 'error');
    }
  });
}

/**
 * Check if already signed in and update navbar Sign In CTA cleanly.
 */
async function checkSession() {
  try {
    const me = await apiFetch('/api/auth/me');
    if (me && (me.user || me.email || me.id)) {
      const btn = document.getElementById('btn-open-auth');
      if (btn) {
        btn.textContent = 'Open App';
        btn.addEventListener('click', (e) => {
          e.stopImmediatePropagation();
          window.location.href = '/app#/dashboard';
        }, { capture: true });
      }
    }
  } catch {
    // not signed in — expected on landing page
  }
}

/**
 * Boot landing page controller.
 */
function init() {
  applyTheme(getInitialTheme());

  const splash = document.getElementById('fp-splash');
  if (splash) {
    const done = () => splash.remove();
    splash.addEventListener('animationend', (e) => {
      if (e.target === splash && e.animationName === 'fp-splash-hold-dissolve') done();
    });
    setTimeout(done, 1950);
  }

  document.getElementById('theme-toggle')?.addEventListener('click', () => {
    const cur = THEME_ORDER.indexOf(document.documentElement.getAttribute('data-theme') || 'light');
    applyTheme(THEME_ORDER[(cur + 1) % THEME_ORDER.length]);
  });

  const navDemo = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-nav-demo'));
  const heroDemo = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-hero-demo'));
  navDemo?.addEventListener('click', () => void startDemo(navDemo));
  heroDemo?.addEventListener('click', () => void startDemo(heroDemo));

  initCliCopy();
  initRoiCalculator();
  initPreviewUploader();
  initAuthModal();
  void hydratePricing();
  void checkSession();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
