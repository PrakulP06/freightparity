/**
 * FreightParity — Executive Recovery Dashboard View
 *
 * Pure DOM implementation (no hand-coded SVG charts, no untrusted innerHTML).
 * Uses WCAG 2.2 AA HTML/CSS tables and CSS horizontal bar meters (.bar-track / .bar-fill).
 */

import {
  apiFetch,
  ApiError,
  el,
  clearEl,
  createLoader,
  formatMoney,
  formatDate,
} from '../api.js';

/**
 * @typedef {Object} ViewContext
 * @property {{ getState: () => any, setState: (patch: any) => void, subscribe: (fn: (s: any) => void) => () => void }} store
 * @property {(msg: string, type?: string) => void} toast
 * @property {(opts: any) => void} openModal
 * @property {() => void} closeModal
 * @property {(opts: any) => void} openDrawer
 * @property {() => void} closeDrawer
 * @property {() => string | null} getWorkspaceId
 * @property {() => any} getWorkspace
 * @property {() => Promise<any>} refreshDashboard
 * @property {(route: string) => void} navigate
 */

/**
 * @typedef {Object} DashboardKpis
 * @property {number} totalBilledCents
 * @property {number} totalTaxExcludedCents
 * @property {number} totalRecoverableCents
 * @property {number} openCents
 * @property {number} disputedCents
 * @property {number} creditedCents
 * @property {number} forfeitedCents
 * @property {number} criticalExpiringCents
 * @property {number} criticalCount
 * @property {number} findingsCount
 * @property {number} contingencyTaxSavedEstimateCents
 * @property {number} subscriptionAnnualizedCents
 * @property {number} netRoiCents
 */

/**
 * @typedef {Object} RuleBreakdownRow
 * @property {string} ruleCode
 * @property {string} [ruleModule]
 * @property {string} [label]
 * @property {number} count
 * @property {number} varianceCents
 * @property {number} [expectedCents]
 * @property {number} [billedCents]
 */

/**
 * @typedef {Object} WindowBucketRow
 * @property {string} bucket
 * @property {number} count
 * @property {number} varianceCents
 * @property {string} [label]
 */

/**
 * @typedef {Object} VendorScorecardRow
 * @property {string} vendorId
 * @property {string} vendorName
 * @property {string} [vendorType]
 * @property {number} [totalBilledCents]
 * @property {number} [recoverableCents]
 * @property {number} [varianceCents]
 * @property {number} [disputedCents]
 * @property {number} [creditedCents]
 * @property {number} [findingsCount]
 * @property {number} [count]
 * @property {number} [errorRatePct]
 */

/**
 * @typedef {Object} MonthlyTrendRow
 * @property {string} month
 * @property {number} [totalBilledCents]
 * @property {number} [billedCents]
 * @property {number} [recoverableCents]
 * @property {number} [varianceCents]
 * @property {number} [creditedCents]
 * @property {number} [findingsCount]
 * @property {number} [count]
 */

/**
 * @typedef {Object} AlertItem
 * @property {string} [id]
 * @property {string} [findingId]
 * @property {string} [severity]
 * @property {string} [windowBucket]
 * @property {string} [title]
 * @property {string} [message]
 * @property {string} [vendorName]
 * @property {string} [ruleCode]
 * @property {string} [claimDeadlineDate]
 * @property {number} [daysRemaining]
 * @property {number} [varianceCents]
 * @property {string} [currency]
 */

/**
 * @typedef {Object} AgencyRollupRow
 * @property {string} workspaceId
 * @property {string} workspaceName
 * @property {string} [currency]
 * @property {number} [totalBilledCents]
 * @property {number} [totalRecoverableCents]
 * @property {number} [creditedCents]
 * @property {number} [criticalCount]
 * @property {number} [findingsCount]
 */

const WINDOW_ORDER = ['EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN'];

const WINDOW_META = {
  EXPIRED: { label: 'Expired (< 0d)', tone: 'muted' },
  CRITICAL: { label: 'Critical (0–3d)', tone: 'danger' },
  URGENT: { label: 'Urgent (4–7d)', tone: 'warning' },
  SOON: { label: 'Soon (8–14d)', tone: 'accent' },
  OPEN: { label: 'Open (> 14d)', tone: 'ok' },
};

const AUTOMATED_DISCLAIMER =
  'Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.';

/**
 * Safely return finite number.
 * @param {unknown} v
 * @returns {number}
 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Create a CSS horizontal bar meter (no SVG).
 * @param {number} pct 0..100
 * @param {string} [tone]
 * @param {string} [ariaLabel]
 * @returns {HTMLElement}
 */
function barMeter(pct, tone = 'accent', ariaLabel = 'Progress') {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  return el(
    'div',
    {
      class: 'bar-track',
      role: 'progressbar',
      'aria-valuenow': String(Math.round(clamped)),
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-label': ariaLabel,
    },
    el('div', {
      class: `bar-fill bar-fill--${tone}`,
      style: `width: ${clamped.toFixed(1)}%`,
    }),
  );
}

/**
 * Build a single KPI tile.
 * @param {string} label
 * @param {string} value
 * @param {string} [subtext]
 * @param {string} [tone]
 * @returns {HTMLElement}
 */
function kpiCard(label, value, subtext = '', tone = 'default') {
  return el(
    'article',
    { class: `kpi-card kpi-card--${tone}` },
    el('div', { class: 'kpi-label' }, label),
    el('div', { class: 'kpi-value tabular mono' }, value),
    subtext ? el('div', { class: 'kpi-subtext' }, subtext) : null,
  );
}

/**
 * Normalize byRule array from different response shapes.
 * @param {any} dash
 * @returns {RuleBreakdownRow[]}
 */
function getRuleRows(dash) {
  const raw = dash?.byRule || dash?.varianceByRule || dash?.ruleBreakdown || [];
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([ruleCode, info]) => ({
      ruleCode,
      count: num(info?.count ?? info?.findingsCount),
      varianceCents: num(info?.varianceCents ?? info?.recoverableCents),
      billedCents: num(info?.billedCents),
      expectedCents: num(info?.expectedCents),
      ruleModule: info?.ruleModule || '',
    }));
  }
  return [];
}

/**
 * Normalize window buckets from different response shapes.
 * @param {any} dash
 * @returns {WindowBucketRow[]}
 */
function getWindowRows(dash) {
  const raw = dash?.byWindow || dash?.windowBuckets || dash?.claimWindows || [];
  /** @type {Map<string, WindowBucketRow>} */
  const map = new Map();
  for (const key of WINDOW_ORDER) {
    map.set(key, { bucket: key, count: 0, varianceCents: 0, label: WINDOW_META[key]?.label || key });
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const bucket = String(item?.bucket || item?.windowBucket || item?.key || '').toUpperCase();
      if (!bucket) continue;
      map.set(bucket, {
        bucket,
        count: num(item?.count ?? item?.findingsCount),
        varianceCents: num(item?.varianceCents ?? item?.recoverableCents ?? item?.amountCents),
        label: item?.label || WINDOW_META[bucket]?.label || bucket,
      });
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, info] of Object.entries(raw)) {
      const bucket = k.toUpperCase();
      map.set(bucket, {
        bucket,
        count: num(info?.count ?? info?.findingsCount),
        varianceCents: num(info?.varianceCents ?? info?.recoverableCents ?? info?.amountCents),
        label: info?.label || WINDOW_META[bucket]?.label || bucket,
      });
    }
  }
  return Array.from(map.values());
}

/**
 * Mount the Dashboard view.
 * @param {HTMLElement} container
 * @param {ViewContext} ctx
 * @returns {() => void}
 */
export function mount(container, ctx) {
  let destroyed = false;
  let unsub = null;

  const root = el('section', { class: 'view view-dashboard', 'aria-label': 'Recovery Dashboard' });
  clearEl(container);
  container.appendChild(root);

  /**
   * Render disclaimer banner.
   * @param {boolean} isDemo
   * @returns {HTMLElement}
   */
  function renderDisclaimer(isDemo) {
    return el(
      'div',
      { class: 'disclaimer-bar', role: 'note' },
      isDemo ? el('span', { class: 'badge badge--warning' }, 'SAMPLE — DEMO DATA') : null,
      el('span', { class: 'disclaimer-text' }, AUTOMATED_DISCLAIMER),
    );
  }

  /**
   * Render empty state when no audit findings/invoices exist yet.
   * @param {string} workspaceName
   * @param {boolean} isDemo
   */
  function renderEmpty(workspaceName, isDemo) {
    clearEl(root);
    root.appendChild(
      el(
        'header',
        { class: 'view-header' },
        el(
          'div',
          {},
          el('h1', { class: 'view-title' }, 'Dashboard'),
          el('p', { class: 'view-subtitle' }, `Workspace: ${workspaceName}`),
        ),
        el(
          'div',
          { class: 'view-actions' },
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--secondary',
              onclick: () => ctx.navigate('#/onboarding'),
            },
            'Import Data',
          ),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--primary',
              onclick: () => void runAuditFromDashboard(),
            },
            'Run 9-Rule Audit',
          ),
        ),
      ),
    );
    root.appendChild(renderDisclaimer(isDemo));
    root.appendChild(
      el(
        'div',
        { class: 'empty-state card' },
        el('h2', { class: 'empty-title' }, 'No freight audit data yet'),
        el(
          'p',
          { class: 'empty-desc' },
          'Add a vendor, upload your reference masters (rate cards, SKUs, addresses, WMS orders) and invoices, then run the 9-rule audit engine to quantify recoverable overcharges.',
        ),
        el(
          'div',
          { class: 'empty-actions' },
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--primary',
              onclick: () => ctx.navigate('#/onboarding'),
            },
            'Start 3-Step Onboarding',
          ),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--secondary',
              onclick: () => ctx.navigate('#/workbench'),
            },
            'Configure Rate-Card Baseline',
          ),
        ),
      ),
    );
  }

  /**
   * Run audit directly from Dashboard header/empty state.
   */
  async function runAuditFromDashboard() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    try {
      const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/audit/run`, {
        method: 'POST',
        body: {},
      });
      const count = num(res?.findingsCount ?? res?.createdCount ?? res?.totalFindings);
      ctx.toast(`Audit completed: ${count} finding(s) evaluated.`, 'success');
      if (typeof ctx.refreshDashboard === 'function') {
        await ctx.refreshDashboard();
      }
      await load();
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : 'Failed to run audit.', 'error');
    }
  }

  /**
   * Render loaded dashboard data.
   * @param {any} dash
   * @param {AlertItem[]} alerts
   * @param {AgencyRollupRow[] | null} agencyRollup
   * @param {any} ws
   */
  function renderDashboard(dash, alerts, agencyRollup, ws) {
    const currency = ws?.currency || dash?.currency || 'USD';
    const isDemo = Boolean(ws?.isDemo);
    /** @type {DashboardKpis} */
    const kpis = dash?.kpis || dash || {};

    const totalBilled = num(kpis.totalBilledCents);
    const totalTaxExcluded = num(kpis.totalTaxExcludedCents);
    const totalRecoverable = num(kpis.totalRecoverableCents);
    const criticalCents = num(kpis.criticalExpiringCents);
    const criticalCount = num(kpis.criticalCount);
    const disputedCents = num(kpis.disputedCents);
    const creditedCents = num(kpis.creditedCents);
    const contingencySaved = num(kpis.contingencyTaxSavedEstimateCents);
    const netRoi = num(kpis.netRoiCents);
    const findingsCount = num(kpis.findingsCount);
    const forfeitedCents = num(kpis.forfeitedCents);
    const openCents = num(kpis.openCents);

    const ruleRows = getRuleRows(dash);
    const windowRows = getWindowRows(dash);
    /** @type {VendorScorecardRow[]} */
    const vendors = Array.isArray(dash?.vendorScorecard || dash?.byVendor)
      ? (dash.vendorScorecard || dash.byVendor)
      : [];
    /** @type {MonthlyTrendRow[]} */
    const trend = Array.isArray(dash?.monthlyTrend || dash?.trend || dash?.byMonth)
      ? (dash.monthlyTrend || dash.trend || dash.byMonth)
      : [];

    if (totalBilled === 0 && findingsCount === 0 && totalRecoverable === 0 && ruleRows.length === 0) {
      renderEmpty(ws?.name || 'Workspace', isDemo);
      return;
    }

    clearEl(root);

    // Header
    root.appendChild(
      el(
        'header',
        { class: 'view-header' },
        el(
          'div',
          {},
          el('h1', { class: 'view-title' }, 'Executive Recovery Dashboard'),
          el(
            'p',
            { class: 'view-subtitle' },
            `${ws?.name || 'Workspace'} · ${findingsCount} finding(s) · Currency ${currency}`,
          ),
        ),
        el(
          'div',
          { class: 'view-actions' },
          el(
            'button',
            { type: 'button', class: 'btn btn--secondary', onclick: () => ctx.navigate('#/onboarding') },
            'Import Data',
          ),
          el(
            'button',
            { type: 'button', class: 'btn btn--secondary', onclick: () => void runAuditFromDashboard() },
            'Re-Run Audit',
          ),
          el(
            'button',
            { type: 'button', class: 'btn btn--primary', onclick: () => ctx.navigate('#/workbench') },
            'Open Workbench',
          ),
        ),
      ),
    );

    root.appendChild(renderDisclaimer(isDemo));

    // KPI Strip
    const kpiGrid = el(
      'section',
      { class: 'kpi-strip', 'aria-label': 'Key Financial Metrics' },
      kpiCard('Total Billed', formatMoney(totalBilled, currency), 'Gross audited invoice spend'),
      kpiCard('Tax Excluded', formatMoney(totalTaxExcluded, currency), 'Pass-through tax excluded'),
      kpiCard(
        'Total Recoverable',
        formatMoney(totalRecoverable, currency),
        `Open: ${formatMoney(openCents, currency)}`,
        'accent',
      ),
      kpiCard(
        'Critical ≤3d',
        formatMoney(criticalCents, currency),
        `${criticalCount} expiring claim(s)`,
        criticalCount > 0 ? 'danger' : 'default',
      ),
      kpiCard('Disputed', formatMoney(disputedCents, currency), 'Submitted to carriers / 3PLs', 'warning'),
      kpiCard('Credited', formatMoney(creditedCents, currency), 'Recovered to date', 'ok'),
      kpiCard(
        'Contingency Saved (Est.)',
        formatMoney(contingencySaved, currency),
        `vs ${num(ws?.benchmarkContingencyPct ?? 25)}% contingency fee`,
        'default',
      ),
      kpiCard(
        'Net ROI',
        formatMoney(netRoi, currency),
        forfeitedCents > 0 ? `Forfeited: ${formatMoney(forfeitedCents, currency)}` : 'After annualized subscription',
        netRoi >= 0 ? 'ok' : 'warning',
      ),
    );
    root.appendChild(kpiGrid);

    // Two-column grid: Variance by Rule + Claim-Window Cliff Countdown
    const maxRuleVar = Math.max(1, ...ruleRows.map((r) => num(r.varianceCents)));
    const totalRuleVar = Math.max(1, ruleRows.reduce((s, r) => s + num(r.varianceCents), 0));

    const ruleCard = el(
      'section',
      { class: 'card', 'aria-label': 'Variance by Rule' },
      el(
        'div',
        { class: 'card-header' },
        el('h2', { class: 'card-title' }, 'Variance by Rule'),
        el('span', { class: 'text-muted' }, `${ruleRows.length} rule(s)`),
      ),
      ruleRows.length === 0
        ? el('p', { class: 'text-muted' }, 'No rule variances detected.')
        : el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table' },
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  el('th', { scope: 'col' }, 'Rule'),
                  el('th', { scope: 'col', class: 'num' }, 'Findings'),
                  el('th', { scope: 'col', class: 'num' }, 'Variance'),
                  el('th', { scope: 'col', class: 'num' }, 'Share'),
                  el('th', { scope: 'col', class: 'col-meter' }, 'Distribution'),
                ),
              ),
              el(
                'tbody',
                {},
                ...ruleRows.map((row) => {
                  const v = num(row.varianceCents);
                  const pctOfMax = (v / maxRuleVar) * 100;
                  const sharePct = (v / totalRuleVar) * 100;
                  return el(
                    'tr',
                    {
                      class: 'row-clickable',
                      tabindex: '0',
                      onclick: () => ctx.navigate(`#/workbench?ruleCode=${encodeURIComponent(row.ruleCode)}`),
                      onkeydown: (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          ctx.navigate(`#/workbench?ruleCode=${encodeURIComponent(row.ruleCode)}`);
                        }
                      },
                    },
                    el(
                      'td',
                      {},
                      el('span', { class: 'code-pill mono' }, row.ruleCode),
                      row.label ? el('div', { class: 'cell-subtext' }, row.label) : null,
                    ),
                    el('td', { class: 'num tabular mono' }, String(num(row.count))),
                    el('td', { class: 'num tabular mono' }, formatMoney(v, currency)),
                    el('td', { class: 'num tabular mono' }, `${sharePct.toFixed(1)}%`),
                    el('td', { class: 'col-meter' }, barMeter(pctOfMax, 'accent', `${row.ruleCode} ${sharePct.toFixed(1)}%`)),
                  );
                }),
              ),
            ),
          ),
    );

    const maxWinVar = Math.max(1, ...windowRows.map((w) => num(w.varianceCents)));
    const cliffCard = el(
      'section',
      { class: 'card', 'aria-label': 'Claim-Window Cliff Countdown' },
      el(
        'div',
        { class: 'card-header' },
        el('h2', { class: 'card-title' }, 'Claim-Window Cliff Countdown'),
        el('span', { class: 'text-muted' }, 'Click bucket to filter Workbench'),
      ),
      el(
        'div',
        { class: 'cliff-list' },
        ...windowRows.map((row) => {
          const meta = WINDOW_META[row.bucket] || { label: row.bucket, tone: 'accent' };
          const pct = (num(row.varianceCents) / maxWinVar) * 100;
          return el(
            'button',
            {
              type: 'button',
              class: `cliff-row cliff-row--${meta.tone}`,
              onclick: () => ctx.navigate(`#/workbench?windowBucket=${encodeURIComponent(row.bucket)}`),
            },
            el(
              'div',
              { class: 'cliff-row-top' },
              el('span', { class: `badge badge--${meta.tone}` }, row.label || meta.label),
              el(
                'span',
                { class: 'tabular mono' },
                `${formatMoney(num(row.varianceCents), currency)} (${num(row.count)})`,
              ),
            ),
            barMeter(pct, meta.tone, `${row.bucket} ${formatMoney(num(row.varianceCents), currency)}`),
          );
        }),
      ),
    );

    root.appendChild(el('div', { class: 'grid-2' }, ruleCard, cliffCard));

    // Vendor Scorecard
    const vendorCard = el(
      'section',
      { class: 'card', 'aria-label': 'Vendor Scorecard' },
      el(
        'div',
        { class: 'card-header' },
        el('h2', { class: 'card-title' }, 'Vendor Scorecard'),
        el('span', { class: 'text-muted' }, `${vendors.length} vendor(s)`),
      ),
      vendors.length === 0
        ? el('p', { class: 'text-muted' }, 'No vendor scorecard data available yet.')
        : el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table' },
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  el('th', { scope: 'col' }, 'Vendor'),
                  el('th', { scope: 'col' }, 'Type'),
                  el('th', { scope: 'col', class: 'num' }, 'Findings'),
                  el('th', { scope: 'col', class: 'num' }, 'Total Billed'),
                  el('th', { scope: 'col', class: 'num' }, 'Recoverable'),
                  el('th', { scope: 'col', class: 'num' }, 'Disputed'),
                  el('th', { scope: 'col', class: 'num' }, 'Credited'),
                  el('th', { scope: 'col', class: 'num' }, 'Error %'),
                ),
              ),
              el(
                'tbody',
                {},
                ...vendors.map((v) => {
                  const billed = num(v.billedCents ?? v.totalBilledCents);
                  const recov = num(v.recoverableCents ?? v.varianceCents);
                  const errPct =
                    v.errorRatePct != null
                      ? num(v.errorRatePct)
                      : billed > 0
                        ? (recov / billed) * 100
                        : 0;
                  return el(
                    'tr',
                    {},
                    el('td', { class: 'font-medium' }, v.vendorName || v.vendorId || 'Unknown'),
                    el('td', {}, el('span', { class: 'badge badge--neutral' }, (v.vendorType || 'carrier').toUpperCase())),
                    el('td', { class: 'num tabular mono' }, String(num(v.findingsCount ?? v.count))),
                    el('td', { class: 'num tabular mono' }, formatMoney(billed, currency)),
                    el('td', { class: 'num tabular mono' }, formatMoney(recov, currency)),
                    el('td', { class: 'num tabular mono' }, formatMoney(num(v.disputedCents), currency)),
                    el('td', { class: 'num tabular mono' }, formatMoney(num(v.creditedCents), currency)),
                    el('td', { class: 'num tabular mono' }, `${errPct.toFixed(1)}%`),
                  );
                }),
              ),
            ),
          ),
    );
    root.appendChild(vendorCard);

    // Two-column grid: Monthly Trend + Urgent Alerts
    const maxTrend = Math.max(1, ...trend.map((m) => num(m.recoverableCents ?? m.varianceCents)));
    const trendCard = el(
      'section',
      { class: 'card', 'aria-label': 'Monthly Recovery Trend' },
      el(
        'div',
        { class: 'card-header' },
        el('h2', { class: 'card-title' }, 'Monthly Trend'),
        el('span', { class: 'text-muted' }, `${trend.length} period(s)`),
      ),
      trend.length === 0
        ? el('p', { class: 'text-muted' }, 'No monthly trend data yet.')
        : el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table' },
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  el('th', { scope: 'col' }, 'Month'),
                  el('th', { scope: 'col', class: 'num' }, 'Billed'),
                  el('th', { scope: 'col', class: 'num' }, 'Recoverable'),
                  el('th', { scope: 'col', class: 'num' }, 'Credited'),
                  el('th', { scope: 'col', class: 'col-meter' }, 'Relative Variance'),
                ),
              ),
              el(
                'tbody',
                {},
                ...trend.map((m) => {
                  const recov = num(m.recoverableCents ?? m.varianceCents);
                  return el(
                    'tr',
                    {},
                    el('td', { class: 'mono' }, m.month || '—'),
                    el('td', { class: 'num tabular mono' }, formatMoney(num(m.totalBilledCents ?? m.billedCents), currency)),
                    el('td', { class: 'num tabular mono' }, formatMoney(recov, currency)),
                    el('td', { class: 'num tabular mono' }, formatMoney(num(m.creditedCents), currency)),
                    el('td', { class: 'col-meter' }, barMeter((recov / maxTrend) * 100, 'accent', `${m.month} variance`)),
                  );
                }),
              ),
            ),
          ),
    );

    const alertsCard = el(
      'section',
      { class: 'card', 'aria-label': 'Urgent Alerts' },
      el(
        'div',
        { class: 'card-header' },
        el('h2', { class: 'card-title' }, 'Urgent Alerts'),
        el('span', { class: 'text-muted' }, `${alerts.length} alert(s)`),
      ),
      alerts.length === 0
        ? el('p', { class: 'text-muted' }, 'No urgent expiring alerts right now.')
        : el(
            'ul',
            { class: 'alert-list' },
            ...alerts.slice(0, 12).map((a) => {
              const bucket = String(a.windowBucket || a.severity || 'CRITICAL').toUpperCase();
              const tone = bucket === 'CRITICAL' || bucket === 'HIGH' ? 'danger' : bucket === 'URGENT' ? 'warning' : 'accent';
              return el(
                'li',
                { class: 'alert-item' },
                el(
                  'div',
                  { class: 'alert-item-main' },
                  el(
                    'div',
                    { class: 'alert-item-head' },
                    el('span', { class: `badge badge--${tone}` }, bucket),
                    a.ruleCode ? el('span', { class: 'code-pill mono' }, a.ruleCode) : null,
                    el('span', { class: 'font-medium' }, a.title || a.message || 'Expiring claim'),
                  ),
                  el(
                    'div',
                    { class: 'cell-subtext' },
                    [
                      a.vendorName,
                      a.claimDeadlineDate ? `Deadline: ${formatDate(a.claimDeadlineDate)}` : null,
                      a.daysRemaining != null ? `${a.daysRemaining}d left` : null,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  ),
                ),
                el(
                  'div',
                  { class: 'alert-item-right' },
                  a.varianceCents != null
                    ? el('span', { class: 'tabular mono font-medium' }, formatMoney(num(a.varianceCents), a.currency || currency))
                    : null,
                  el(
                    'button',
                    {
                      type: 'button',
                      class: 'btn btn--ghost btn--sm',
                      onclick: () =>
                        ctx.navigate(
                          a.findingId
                            ? `#/workbench?findingId=${encodeURIComponent(a.findingId)}`
                            : `#/workbench?windowBucket=${encodeURIComponent(bucket)}`,
                        ),
                    },
                    'Review',
                  ),
                ),
              );
            }),
          ),
    );

    root.appendChild(el('div', { class: 'grid-2' }, trendCard, alertsCard));

    // Optional Agency Rollup table when entitled
    if (Array.isArray(agencyRollup) && agencyRollup.length > 0) {
      root.appendChild(
        el(
          'section',
          { class: 'card', 'aria-label': 'Agency Multi-Workspace Rollup' },
          el(
            'div',
            { class: 'card-header' },
            el('h2', { class: 'card-title' }, 'Agency Rollup'),
            el('span', { class: 'badge badge--accent' }, `${agencyRollup.length} workspace(s)`),
          ),
          el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              { class: 'data-table' },
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  el('th', { scope: 'col' }, 'Workspace'),
                  el('th', { scope: 'col', class: 'num' }, 'Findings'),
                  el('th', { scope: 'col', class: 'num' }, 'Critical ≤3d'),
                  el('th', { scope: 'col', class: 'num' }, 'Total Billed'),
                  el('th', { scope: 'col', class: 'num' }, 'Recoverable'),
                  el('th', { scope: 'col', class: 'num' }, 'Credited'),
                ),
              ),
              el(
                'tbody',
                {},
                ...agencyRollup.map((r) => {
                  const cur = r.currency || currency;
                  return el(
                    'tr',
                    {},
                    el('td', { class: 'font-medium' }, r.workspaceName || r.workspaceId),
                    el('td', { class: 'num tabular mono' }, String(num(r.findingsCount))),
                    el('td', { class: 'num tabular mono' }, String(num(r.criticalCount))),
                    el('td', { class: 'num tabular mono' }, formatMoney(num(r.totalBilledCents), cur)),
                    el('td', { class: 'num tabular mono' }, formatMoney(num(r.totalRecoverableCents), cur)),
                    el('td', { class: 'num tabular mono' }, formatMoney(num(r.creditedCents), cur)),
                  );
                }),
              ),
            ),
          ),
        ),
      );
    }
  }

  /**
   * Fetch dashboard, alerts, and optional agency rollup.
   */
  async function load() {
    const wsId = ctx.getWorkspaceId();
    const ws = ctx.getWorkspace();
    if (!wsId) {
      clearEl(root);
      root.appendChild(
        el(
          'div',
          { class: 'empty-state card' },
          el('h2', { class: 'empty-title' }, 'Select or create a workspace'),
          el('p', { class: 'empty-desc' }, 'Choose a workspace from the header to inspect freight audit metrics.'),
        ),
      );
      return;
    }

    clearEl(root);
    root.appendChild(el('div', { class: 'card' }, createLoader('Checking your numbers…')));

    try {
      const appState = ctx.store?.getState?.() || {};
      const shouldFetchRollup = Boolean(!ws?.isDemo && ((appState.workspaces?.length || 0) > 1 || appState.user?.tierId === 'agency'));
      const [dash, alertsRes, rollupRes] = await Promise.all([
        apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/dashboard`),
        apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/alerts`).catch(() => ({ items: [] })),
        shouldFetchRollup
          ? apiFetch('/api/agency/rollup').catch((err) => {
              if (err instanceof ApiError && (err.status === 403 || err.status === 402 || err.status === 404)) {
                return null;
              }
              return null;
            })
          : Promise.resolve(null),
      ]);

      if (destroyed) return;
      const alerts = Array.isArray(alertsRes)
        ? alertsRes
        : Array.isArray(alertsRes?.items)
          ? alertsRes.items
          : Array.isArray(alertsRes?.alerts)
            ? alertsRes.alerts
            : Array.isArray(dash?.alerts)
              ? dash.alerts
              : [];
      const agencyRollup = Array.isArray(rollupRes)
        ? rollupRes
        : Array.isArray(rollupRes?.workspaces)
          ? rollupRes.workspaces
          : Array.isArray(rollupRes?.rows)
            ? rollupRes.rows
            : null;

      renderDashboard(dash, alerts, agencyRollup, ws);
    } catch (err) {
      if (destroyed) return;
      clearEl(root);
      root.appendChild(
        el(
          'div',
          { class: 'card error-state', role: 'alert' },
          el('h2', { class: 'empty-title' }, 'Could not load dashboard'),
          el('p', { class: 'empty-desc' }, err instanceof Error ? err.message : 'Unexpected error.'),
          el('button', { type: 'button', class: 'btn btn--primary', onclick: () => void load() }, 'Retry'),
        ),
      );
    }
  }

  let lastWsId = ctx.getWorkspaceId();
  if (ctx.store && typeof ctx.store.subscribe === 'function') {
    unsub = ctx.store.subscribe(() => {
      const nextWsId = ctx.getWorkspaceId();
      if (nextWsId !== lastWsId) {
        lastWsId = nextWsId;
        void load();
      }
    });
  }

  void load();

  return () => {
    destroyed = true;
    if (typeof unsub === 'function') unsub();
  };
}
