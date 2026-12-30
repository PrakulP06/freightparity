/**
 * FreightParity — Exceptions Workbench & Rate-Card Baseline View
 *
 * Includes:
 * - Filterable / sortable findings table (Billed, Contracted Expected, Variance, Currency, Window, Status)
 * - Bulk status / Create Dispute Packet toolbar
 * - Slide-over Evidence Drawer calling GET /findings/:id with disposition FSM update + audit trail
 * - Dedicated "Rate-Card Baseline" tab to view/create/delete contracted base rates (GET/POST/DELETE /rate-cards)
 */

import {
  apiFetch,
  el,
  clearEl,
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
 * @typedef {Object} FindingRow
 * @property {string} id
 * @property {string} workspaceId
 * @property {string} [vendorId]
 * @property {string} [vendorName]
 * @property {string} [invoiceId]
 * @property {string} [invoiceNumber]
 * @property {string} ruleCode
 * @property {string} [ruleModule]
 * @property {string} [severity]
 * @property {string} title
 * @property {string} [referenceId]
 * @property {string} [sku]
 * @property {string} [chargeCode]
 * @property {string} currency
 * @property {number} expectedCents
 * @property {number} billedCents
 * @property {number} varianceCents
 * @property {number} [creditedCents]
 * @property {string} [invoiceDate]
 * @property {string} [claimDeadlineDate]
 * @property {number} [daysRemaining]
 * @property {string} [windowBucket]
 * @property {string} status
 * @property {string} [disputeRef]
 * @property {string} [notes]
 * @property {Record<string, any>} [evidence]
 * @property {Array<any>} [auditTrail]
 * @property {Array<any>} [history]
 */

/**
 * @typedef {Object} RateCardRow
 * @property {string} id
 * @property {string} [vendorId]
 * @property {string} [vendorName]
 * @property {string} [serviceLevel]
 * @property {string} [chargeType]
 * @property {string} [zone]
 * @property {number} [minWeight]
 * @property {number} [maxWeight]
 * @property {string} [weightUnit]
 * @property {number} rateCents
 * @property {string} [currency]
 * @property {string} [effectiveFrom]
 * @property {string} [effectiveTo]
 * @property {string} [notes]
 */

const FINDING_STATUSES = ['OPEN', 'DISPUTED', 'CREDITED', 'REJECTED', 'WAIVED'];
const WINDOW_BUCKETS = ['EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN'];
const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'CAD'];
const CHARGE_TYPES = ['FREIGHT', 'ACCESSORIAL', 'FUEL', 'PICK_PACK', 'KIT', 'STORAGE', 'VAS', 'TAX', 'OTHER'];
const RULE_CODES = [
  'DUP-001', 'DUP-002', 'PAR-RATE', 'PAR-MBG', 'PAR-DIM',
  'ACC-RESI', 'ACC-LIFT', 'ACC-AUTH', '3PL-PICK', '3PL-KIT',
  '3PL-STOR', '3PL-VAS', 'LTL-REWT', 'LTL-CLSS',
];

const AUTOMATED_DISCLAIMER =
  'Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.';

/**
 * Parse hash query parameters from window.location.hash.
 * @returns {URLSearchParams}
 */
function getHashParams() {
  const hash = window.location.hash || '';
  const idx = hash.indexOf('?');
  return new URLSearchParams(idx >= 0 ? hash.slice(idx + 1) : '');
}

/**
 * Safely parse numeric value.
 * @param {unknown} v
 * @returns {number}
 */
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Convert decimal currency input string into integer cents.
 * @param {string} raw
 * @returns {number}
 */
function toCents(raw) {
  const cleaned = String(raw || '').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/**
 * Status badge tone helper.
 * @param {string} status
 * @returns {string}
 */
function statusTone(status) {
  switch (String(status || '').toUpperCase()) {
    case 'OPEN':
      return 'accent';
    case 'DISPUTED':
      return 'warning';
    case 'CREDITED':
      return 'ok';
    case 'REJECTED':
      return 'danger';
    case 'WAIVED':
      return 'muted';
    default:
      return 'neutral';
  }
}

/**
 * Window bucket badge tone helper.
 * @param {string} bucket
 * @returns {string}
 */
function windowTone(bucket) {
  switch (String(bucket || '').toUpperCase()) {
    case 'CRITICAL':
      return 'danger';
    case 'URGENT':
      return 'warning';
    case 'SOON':
      return 'accent';
    case 'OPEN':
      return 'ok';
    case 'EXPIRED':
      return 'muted';
    default:
      return 'neutral';
  }
}

/**
 * Render an evidence value safely as plain text / structured DOM.
 * @param {any} value
 * @returns {HTMLElement | string}
 */
function renderEvidenceValue(value) {
  if (value == null || value === '') return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return el('pre', { class: 'code-block mono' }, JSON.stringify(value, null, 2));
}

/**
 * Mount the Exceptions Workbench view.
 * @param {HTMLElement} container
 * @param {ViewContext} ctx
 * @returns {() => void}
 */
export function mount(container, ctx) {
  let destroyed = false;
  let unsub = null;

  const initParams = getHashParams();
  let activeTab = initParams.get('tab') === 'rate-cards' ? 'rate-cards' : 'findings';

  /** @type {{ q: string, ruleCode: string, status: string, windowBucket: string, vendorId: string, sort: string }} */
  const filters = {
    q: initParams.get('q') || '',
    ruleCode: initParams.get('ruleCode') || '',
    status: initParams.get('status') || '',
    windowBucket: initParams.get('windowBucket') || '',
    vendorId: initParams.get('vendorId') || '',
    sort: initParams.get('sort') || 'variance_desc',
  };

  /** @type {FindingRow[]} */
  let findings = [];
  /** @type {Array<{ id: string, name: string, vendorType?: string }>} */
  let vendors = [];
  /** @type {RateCardRow[]} */
  let rateCards = [];
  /** @type {Set<string>} */
  const selectedIds = new Set();

  const root = el('section', { class: 'view view-workbench', 'aria-label': 'Exceptions Workbench' });
  const headerSlot = el('div', {});
  const tabContent = el('div', { class: 'tab-panel', role: 'tabpanel' });

  clearEl(container);
  container.appendChild(root);
  root.appendChild(headerSlot);
  root.appendChild(
    el('div', { class: 'disclaimer-bar', role: 'note' }, el('span', { class: 'disclaimer-text' }, AUTOMATED_DISCLAIMER)),
  );
  root.appendChild(tabContent);

  function renderHeader() {
    clearEl(headerSlot);
    const ws = ctx.getWorkspace();
    headerSlot.appendChild(
      el(
        'header',
        { class: 'view-header' },
        el(
          'div',
          {},
          el('h1', { class: 'view-title' }, 'Exceptions Workbench'),
          el(
            'p',
            { class: 'view-subtitle' },
            `${ws?.name || 'Workspace'} · Inspect variances, manage dispositions, and maintain contracted rate cards`,
          ),
        ),
        el(
          'div',
          { class: 'tabs', role: 'tablist', 'aria-label': 'Workbench sections' },
          el(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: `tab-btn ${activeTab === 'findings' ? 'is-active' : ''}`,
              'aria-selected': String(activeTab === 'findings'),
              onclick: () => {
                activeTab = 'findings';
                renderHeader();
                void loadFindings();
              },
            },
            'Findings',
          ),
          el(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: `tab-btn ${activeTab === 'rate-cards' ? 'is-active' : ''}`,
              'aria-selected': String(activeTab === 'rate-cards'),
              onclick: () => {
                activeTab = 'rate-cards';
                renderHeader();
                void loadRateCards();
              },
            },
            'Rate-Card Baseline',
          ),
        ),
      ),
    );
  }

  /**
   * Build sorted & filtered findings client-side in addition to server query params.
   * @returns {FindingRow[]}
   */
  function getVisibleFindings() {
    let rows = [...findings];
    const q = filters.q.trim().toLowerCase();
    if (q) {
      rows = rows.filter((f) =>
        [f.title, f.ruleCode, f.vendorName, f.invoiceNumber, f.referenceId, f.sku, f.chargeCode]
          .filter(Boolean)
          .some((s) => String(s).toLowerCase().includes(q)),
      );
    }
    if (filters.ruleCode) rows = rows.filter((f) => f.ruleCode === filters.ruleCode);
    if (filters.status) rows = rows.filter((f) => f.status === filters.status);
    if (filters.windowBucket) rows = rows.filter((f) => f.windowBucket === filters.windowBucket);
    if (filters.vendorId) rows = rows.filter((f) => f.vendorId === filters.vendorId);

    switch (filters.sort) {
      case 'variance_asc':
        rows.sort((a, b) => num(a.varianceCents) - num(b.varianceCents));
        break;
      case 'deadline_asc':
        rows.sort((a, b) => num(a.daysRemaining ?? 9999) - num(b.daysRemaining ?? 9999));
        break;
      case 'billed_desc':
        rows.sort((a, b) => num(b.billedCents) - num(a.billedCents));
        break;
      case 'expected_desc':
        rows.sort((a, b) => num(b.expectedCents) - num(a.expectedCents));
        break;
      case 'date_desc':
        rows.sort((a, b) => String(b.invoiceDate || '').localeCompare(String(a.invoiceDate || '')));
        break;
      case 'variance_desc':
      default:
        rows.sort((a, b) => num(b.varianceCents) - num(a.varianceCents));
        break;
    }
    return rows;
  }

  /**
   * Toggle sort column.
   * @param {string} ascKey
   * @param {string} descKey
   */
  function toggleSort(ascKey, descKey) {
    filters.sort = filters.sort === descKey ? ascKey : descKey;
    renderFindingsTab();
  }

  /**
   * Open the slide-over Evidence Drawer for a single finding.
   * @param {string} findingId
   */
  async function openEvidenceDrawer(findingId) {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;

    const drawerBody = el('div', { class: 'drawer-loading', 'aria-live': 'polite' }, 'Loading evidence…');
    ctx.openDrawer({ title: 'Finding Evidence', content: drawerBody });

    try {
      const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/findings/${encodeURIComponent(findingId)}`);
      /** @type {FindingRow} */
      const f = res?.finding || res;
      const cur = f.currency || ctx.getWorkspace()?.currency || 'USD';
      const evidence = f.evidence && typeof f.evidence === 'object' ? f.evidence : {};
      const evidenceEntries = Object.entries(evidence);
      const history = Array.isArray(f.auditTrail)
        ? f.auditTrail
        : Array.isArray(f.history)
          ? f.history
          : Array.isArray(res?.auditEvents)
            ? res.auditEvents
            : [];

      const statusSelect = el(
        'select',
        { id: 'drawer-status', class: 'input' },
        ...FINDING_STATUSES.map((s) => el('option', { value: s, selected: s === f.status ? 'selected' : null }, s)),
      );
      const creditedInput = el('input', {
        id: 'drawer-credited',
        type: 'number',
        step: '0.01',
        min: '0',
        class: 'input mono',
        value: (num(f.creditedCents) / 100).toFixed(2),
      });
      const disputeRefInput = el('input', {
        id: 'drawer-dispute-ref',
        type: 'text',
        class: 'input',
        placeholder: 'e.g. UPS-CLM-88291',
        value: f.disputeRef || '',
      });
      const notesInput = el('textarea', {
        id: 'drawer-notes',
        class: 'input textarea',
        rows: '3',
        placeholder: 'Reviewer notes, BOL confirmation, carrier reply…',
      }, f.notes || '');

      const saveBtn = el(
        'button',
        {
          type: 'button',
          class: 'btn btn--primary',
          onclick: async () => {
            saveBtn.disabled = true;
            try {
              await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/findings/${encodeURIComponent(findingId)}`, {
                method: 'PATCH',
                body: {
                  status: statusSelect.value,
                  creditedCents: toCents(creditedInput.value),
                  disputeRef: disputeRefInput.value.trim() || null,
                  notes: notesInput.value.trim(),
                },
              });
              ctx.toast(`Finding updated to ${statusSelect.value}.`, 'success');
              ctx.closeDrawer();
              await loadFindings();
              if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
            } catch (err) {
              ctx.toast(err instanceof Error ? err.message : 'Failed to update finding.', 'error');
            } finally {
              saveBtn.disabled = false;
            }
          },
        },
        'Save Disposition',
      );

      clearEl(drawerBody);
      drawerBody.appendChild(
        el(
          'div',
          { class: 'evidence-drawer' },
          el(
            'div',
            { class: 'evidence-head' },
            el('span', { class: 'code-pill mono' }, f.ruleCode),
            el('span', { class: `badge badge--${statusTone(f.status)}` }, f.status),
            f.windowBucket
              ? el(
                  'span',
                  { class: `badge badge--${windowTone(f.windowBucket)}` },
                  `${f.windowBucket}${f.daysRemaining != null ? ` (${f.daysRemaining}d)` : ''}`,
                )
              : null,
          ),
          el('h3', { class: 'evidence-title' }, f.title || f.ruleCode),
          el(
            'div',
            { class: 'kpi-strip kpi-strip--compact' },
            el(
              'div',
              { class: 'kpi-card' },
              el('div', { class: 'kpi-label' }, 'Billed'),
              el('div', { class: 'kpi-value tabular mono' }, formatMoney(num(f.billedCents), cur)),
            ),
            el(
              'div',
              { class: 'kpi-card' },
              el('div', { class: 'kpi-label' }, 'Contracted'),
              el('div', { class: 'kpi-value tabular mono' }, formatMoney(num(f.expectedCents), cur)),
            ),
            el(
              'div',
              { class: 'kpi-card kpi-card--accent' },
              el('div', { class: 'kpi-label' }, 'Variance'),
              el('div', { class: 'kpi-value tabular mono' }, formatMoney(num(f.varianceCents), cur)),
            ),
          ),
          el(
            'dl',
            { class: 'kv-list' },
            el('dt', {}, 'Vendor'),
            el('dd', {}, f.vendorName || f.vendorId || '—'),
            el('dt', {}, 'Invoice'),
            el('dd', { class: 'mono' }, `${f.invoiceNumber || f.invoiceId || '—'}${f.invoiceDate ? ` (${formatDate(f.invoiceDate)})` : ''}`),
            el('dt', {}, 'Reference / Tracking'),
            el('dd', { class: 'mono' }, f.referenceId || '—'),
            el('dt', {}, 'SKU / Charge Code'),
            el('dd', { class: 'mono' }, [f.sku, f.chargeCode].filter(Boolean).join(' / ') || '—'),
            el('dt', {}, 'Claim Deadline'),
            el('dd', {}, f.claimDeadlineDate ? formatDate(f.claimDeadlineDate) : '—'),
            el('dt', {}, 'Currency'),
            el('dd', { class: 'mono' }, cur),
          ),
          el('h4', { class: 'section-subtitle' }, 'Audit Evidence'),
          evidenceEntries.length === 0
            ? el('p', { class: 'text-muted' }, 'No structured evidence metadata attached.')
            : el(
                'dl',
                { class: 'kv-list' },
                ...evidenceEntries.flatMap(([k, v]) => [el('dt', { class: 'mono' }, k), el('dd', {}, renderEvidenceValue(v))]),
              ),
          el('h4', { class: 'section-subtitle' }, 'Disposition Update (FSM)'),
          el(
            'div',
            { class: 'form-stack' },
            el('div', { class: 'field' }, el('label', { for: 'drawer-status', class: 'label' }, 'Status'), statusSelect),
            el('div', { class: 'field' }, el('label', { for: 'drawer-credited', class: 'label' }, `Credited Amount (${cur})`), creditedInput),
            el('div', { class: 'field' }, el('label', { for: 'drawer-dispute-ref', class: 'label' }, 'Ticket / Dispute Reference'), disputeRefInput),
            el('div', { class: 'field' }, el('label', { for: 'drawer-notes', class: 'label' }, 'Notes'), notesInput),
            el(
              'div',
              { class: 'btn-row' },
              saveBtn,
              el(
                'button',
                {
                  type: 'button',
                  class: 'btn btn--secondary',
                  onclick: async () => {
                    try {
                      await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/packets`, {
                        method: 'POST',
                        body: {
                          title: `Claim: ${f.vendorName || f.ruleCode} ${f.referenceId || f.id.slice(0, 8)}`,
                          vendorId: f.vendorId || undefined,
                          findingIds: [f.id],
                        },
                      });
                      ctx.toast('Created frozen dispute packet.', 'success');
                      ctx.closeDrawer();
                      ctx.navigate('#/reports');
                    } catch (err) {
                      ctx.toast(err instanceof Error ? err.message : 'Failed to create packet.', 'error');
                    }
                  },
                },
                'Freeze into Packet',
              ),
            ),
          ),
          el('h4', { class: 'section-subtitle' }, 'Audit Trail'),
          history.length === 0
            ? el('p', { class: 'text-muted' }, 'No disposition history events yet.')
            : el(
                'ul',
                { class: 'timeline-list' },
                ...history.map((ev) =>
                  el(
                    'li',
                    { class: 'timeline-item' },
                    el(
                      'div',
                      { class: 'timeline-head' },
                      el('span', { class: 'font-medium' }, ev.action || ev.eventType || ev.status || 'Event'),
                      el('span', { class: 'text-muted mono' }, formatDate(ev.createdAt || ev.timestamp || ev.at)),
                    ),
                    ev.details || ev.note || ev.message
                      ? el(
                          'div',
                          { class: 'cell-subtext' },
                          typeof (ev.details ?? ev.note ?? ev.message) === 'string'
                            ? ev.details ?? ev.note ?? ev.message
                            : JSON.stringify(ev.details),
                        )
                      : null,
                  ),
                ),
              ),
        ),
      );
    } catch (err) {
      clearEl(drawerBody);
      drawerBody.appendChild(
        el('div', { class: 'error-state', role: 'alert' }, err instanceof Error ? err.message : 'Failed to load finding.'),
      );
    }
  }

  /**
   * Apply bulk status change to selected findings.
   * @param {string} status
   */
  async function applyBulkStatus(status) {
    const wsId = ctx.getWorkspaceId();
    if (!wsId || selectedIds.size === 0) return;
    try {
      await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/findings/bulk-status`, {
        method: 'POST',
        body: {
          findingIds: Array.from(selectedIds),
          status,
        },
      });
      ctx.toast(`Updated ${selectedIds.size} finding(s) to ${status}.`, 'success');
      selectedIds.clear();
      await loadFindings();
      if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : 'Bulk status update failed.', 'error');
    }
  }

  /**
   * Create a frozen dispute packet from selected findings.
   */
  async function createPacketFromSelection() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId || selectedIds.size === 0) return;
    const selectedRows = findings.filter((f) => selectedIds.has(f.id));
    const uniqueVendors = new Set(selectedRows.map((f) => f.vendorId).filter(Boolean));
    const vendorId = uniqueVendors.size === 1 ? Array.from(uniqueVendors)[0] : undefined;
    try {
      await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/packets`, {
        method: 'POST',
        body: {
          title: `Dispute Packet (${selectedIds.size} findings)`,
          vendorId,
          findingIds: Array.from(selectedIds),
        },
      });
      ctx.toast(`Frozen dispute packet created with ${selectedIds.size} finding(s).`, 'success');
      selectedIds.clear();
      ctx.navigate('#/reports');
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : 'Failed to create dispute packet.', 'error');
    }
  }

  /**
   * Render the Findings tab UI.
   */
  function renderFindingsTab() {
    clearEl(tabContent);
    const visible = getVisibleFindings();
    const defaultCur = ctx.getWorkspace()?.currency || 'USD';
    const totalVar = visible.reduce((s, r) => s + num(r.varianceCents), 0);

    // Filter toolbar
    const searchInput = el('input', {
      type: 'search',
      class: 'input',
      placeholder: 'Search invoice, tracking, SKU, title…',
      value: filters.q,
      'aria-label': 'Search findings',
      oninput: (e) => {
        filters.q = e.target.value;
        renderFindingsTableOnly();
      },
    });
    const ruleSelect = el(
      'select',
      {
        class: 'input',
        'aria-label': 'Filter by rule code',
        onchange: (e) => {
          filters.ruleCode = e.target.value;
          renderFindingsTab();
        },
      },
      el('option', { value: '' }, 'All Rules'),
      ...RULE_CODES.map((code) => el('option', { value: code, selected: code === filters.ruleCode ? 'selected' : null }, code)),
    );
    const statusSelect = el(
      'select',
      {
        class: 'input',
        'aria-label': 'Filter by status',
        onchange: (e) => {
          filters.status = e.target.value;
          renderFindingsTab();
        },
      },
      el('option', { value: '' }, 'All Statuses'),
      ...FINDING_STATUSES.map((s) => el('option', { value: s, selected: s === filters.status ? 'selected' : null }, s)),
    );
    const windowSelect = el(
      'select',
      {
        class: 'input',
        'aria-label': 'Filter by claim window',
        onchange: (e) => {
          filters.windowBucket = e.target.value;
          renderFindingsTab();
        },
      },
      el('option', { value: '' }, 'All Windows'),
      ...WINDOW_BUCKETS.map((w) => el('option', { value: w, selected: w === filters.windowBucket ? 'selected' : null }, w)),
    );
    const vendorSelect = el(
      'select',
      {
        class: 'input',
        'aria-label': 'Filter by vendor',
        onchange: (e) => {
          filters.vendorId = e.target.value;
          renderFindingsTab();
        },
      },
      el('option', { value: '' }, 'All Vendors'),
      ...vendors.map((v) => el('option', { value: v.id, selected: v.id === filters.vendorId ? 'selected' : null }, v.name)),
    );
    const sortSelect = el(
      'select',
      {
        class: 'input',
        'aria-label': 'Sort findings',
        onchange: (e) => {
          filters.sort = e.target.value;
          renderFindingsTab();
        },
      },
      el('option', { value: 'variance_desc', selected: filters.sort === 'variance_desc' ? 'selected' : null }, 'Variance: High → Low'),
      el('option', { value: 'variance_asc', selected: filters.sort === 'variance_asc' ? 'selected' : null }, 'Variance: Low → High'),
      el('option', { value: 'deadline_asc', selected: filters.sort === 'deadline_asc' ? 'selected' : null }, 'Deadline: Soonest'),
      el('option', { value: 'billed_desc', selected: filters.sort === 'billed_desc' ? 'selected' : null }, 'Billed: High → Low'),
      el('option', { value: 'date_desc', selected: filters.sort === 'date_desc' ? 'selected' : null }, 'Invoice Date: Newest'),
    );

    const filterCard = el(
      'div',
      { class: 'card toolbar-card' },
      el(
        'div',
        { class: 'filter-grid' },
        searchInput,
        ruleSelect,
        statusSelect,
        windowSelect,
        vendorSelect,
        sortSelect,
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn--ghost',
            onclick: () => {
              filters.q = '';
              filters.ruleCode = '';
              filters.status = '';
              filters.windowBucket = '';
              filters.vendorId = '';
              filters.sort = 'variance_desc';
              renderFindingsTab();
            },
          },
          'Reset',
        ),
      ),
    );

    const bulkStatusSelect = el(
      'select',
      { class: 'input input--sm', 'aria-label': 'Bulk disposition status' },
      ...FINDING_STATUSES.map((s) => el('option', { value: s }, s)),
    );

    const bulkBar = el(
      'div',
      { class: 'bulk-bar card' },
      el(
        'div',
        { class: 'bulk-summary' },
        el('strong', { class: 'tabular mono' }, `${visible.length}`),
        ' finding(s) · Total variance ',
        el('strong', { class: 'tabular mono' }, formatMoney(totalVar, defaultCur)),
        selectedIds.size > 0
          ? el('span', { class: 'badge badge--accent' }, `${selectedIds.size} selected`)
          : null,
      ),
      el(
        'div',
        { class: 'bulk-actions' },
        bulkStatusSelect,
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn--secondary btn--sm',
            disabled: selectedIds.size === 0 ? 'disabled' : null,
            onclick: () => void applyBulkStatus(bulkStatusSelect.value),
          },
          'Apply Status',
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn--primary btn--sm',
            disabled: selectedIds.size === 0 ? 'disabled' : null,
            onclick: () => void createPacketFromSelection(),
          },
          'Build Dispute Packet',
        ),
      ),
    );

    const tableContainer = el('div', { class: 'card' });

    function renderFindingsTableOnly() {
      const currentRows = getVisibleFindings();
      clearEl(tableContainer);
      if (currentRows.length === 0) {
        tableContainer.appendChild(
          el(
            'div',
            { class: 'empty-state' },
            el('h3', { class: 'empty-title' }, 'No findings match your filters'),
            el('p', { class: 'empty-desc' }, 'Adjust filters above or run the 9-rule audit from Onboarding / Dashboard.'),
          ),
        );
        return;
      }

      const allSelected = currentRows.length > 0 && currentRows.every((r) => selectedIds.has(r.id));
      const selectAll = el('input', {
        type: 'checkbox',
        'aria-label': 'Select all visible findings',
        checked: allSelected ? 'checked' : null,
        onchange: (e) => {
          if (e.target.checked) {
            for (const r of currentRows) selectedIds.add(r.id);
          } else {
            for (const r of currentRows) selectedIds.delete(r.id);
          }
          renderFindingsTab();
        },
      });

      tableContainer.appendChild(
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
                el('th', { scope: 'col', class: 'col-check' }, selectAll),
                el('th', { scope: 'col' }, 'Rule / Finding'),
                el('th', { scope: 'col' }, 'Vendor / Invoice'),
                el(
                  'th',
                  { scope: 'col', class: 'num col-sortable', onclick: () => toggleSort('billed_desc', 'billed_desc') },
                  'Billed',
                ),
                el(
                  'th',
                  { scope: 'col', class: 'num col-sortable', onclick: () => toggleSort('expected_desc', 'expected_desc') },
                  'Contracted Expected',
                ),
                el(
                  'th',
                  { scope: 'col', class: 'num col-sortable', onclick: () => toggleSort('variance_asc', 'variance_desc') },
                  'Variance',
                ),
                el('th', { scope: 'col' }, 'Currency'),
                el(
                  'th',
                  { scope: 'col', class: 'col-sortable', onclick: () => toggleSort('deadline_asc', 'deadline_asc') },
                  'Window',
                ),
                el('th', { scope: 'col' }, 'Status'),
                el('th', { scope: 'col' }, 'Action'),
              ),
            ),
            el(
              'tbody',
              {},
              ...currentRows.map((f) => {
                const cur = f.currency || defaultCur;
                const checkbox = el('input', {
                  type: 'checkbox',
                  'aria-label': `Select finding ${f.title || f.id}`,
                  checked: selectedIds.has(f.id) ? 'checked' : null,
                  onchange: (e) => {
                    if (e.target.checked) selectedIds.add(f.id);
                    else selectedIds.delete(f.id);
                    renderFindingsTab();
                  },
                });
                return el(
                  'tr',
                  {},
                  el('td', { class: 'col-check' }, checkbox),
                  el(
                    'td',
                    {},
                    el('div', { class: 'cell-title-row' }, el('span', { class: 'code-pill mono' }, f.ruleCode), el('span', { class: 'font-medium' }, f.title)),
                    f.referenceId || f.sku
                      ? el('div', { class: 'cell-subtext mono' }, [f.referenceId, f.sku].filter(Boolean).join(' · '))
                      : null,
                  ),
                  el(
                    'td',
                    {},
                    el('div', {}, f.vendorName || f.vendorId || '—'),
                    el('div', { class: 'cell-subtext mono' }, f.invoiceNumber || f.invoiceId || '—'),
                  ),
                  el('td', { class: 'num tabular mono' }, formatMoney(num(f.billedCents), cur)),
                  el('td', { class: 'num tabular mono' }, formatMoney(num(f.expectedCents), cur)),
                  el('td', { class: 'num tabular mono font-medium text-accent' }, formatMoney(num(f.varianceCents), cur)),
                  el('td', { class: 'mono' }, cur),
                  el(
                    'td',
                    {},
                    el(
                      'span',
                      { class: `badge badge--${windowTone(f.windowBucket)}` },
                      `${f.windowBucket || 'OPEN'}${f.daysRemaining != null ? ` ${f.daysRemaining}d` : ''}`,
                    ),
                  ),
                  el('td', {}, el('span', { class: `badge badge--${statusTone(f.status)}` }, f.status)),
                  el(
                    'td',
                    {},
                    el(
                      'button',
                      {
                        type: 'button',
                        class: 'btn btn--ghost btn--sm',
                        onclick: () => void openEvidenceDrawer(f.id),
                      },
                      'Inspect',
                    ),
                  ),
                );
              }),
            ),
          ),
        ),
      );
    }

    tabContent.appendChild(filterCard);
    tabContent.appendChild(bulkBar);
    tabContent.appendChild(tableContainer);
    renderFindingsTableOnly();
  }

  /**
   * Render the Rate-Card Baseline tab (GET/POST/DELETE /rate-cards).
   */
  function renderRateCardsTab() {
    clearEl(tabContent);
    const wsId = ctx.getWorkspaceId();
    const defaultCur = ctx.getWorkspace()?.currency || 'USD';

    const vendorInput = el(
      'select',
      { id: 'rc-vendor', class: 'input' },
      el('option', { value: '' }, 'Any / Default Vendor'),
      ...vendors.map((v) => el('option', { value: v.id }, v.name)),
    );
    const chargeTypeInput = el(
      'select',
      { id: 'rc-charge', class: 'input' },
      ...CHARGE_TYPES.map((c) => el('option', { value: c }, c)),
    );
    const serviceInput = el('input', { id: 'rc-service', type: 'text', class: 'input', placeholder: 'e.g. Ground, Pick/Pack, Liftgate' });
    const zoneInput = el('input', { id: 'rc-zone', type: 'text', class: 'input', placeholder: 'e.g. 5 or ALL' });
    const minWtInput = el('input', { id: 'rc-min-wt', type: 'number', step: '0.1', min: '0', class: 'input mono', placeholder: '0' });
    const maxWtInput = el('input', { id: 'rc-max-wt', type: 'number', step: '0.1', min: '0', class: 'input mono', placeholder: '10' });
    const rateInput = el('input', { id: 'rc-rate', type: 'number', step: '0.01', min: '0', class: 'input mono', placeholder: '12.50', required: 'required' });
    const curInput = el(
      'select',
      { id: 'rc-cur', class: 'input' },
      ...SUPPORTED_CURRENCIES.map((c) => el('option', { value: c, selected: c === defaultCur ? 'selected' : null }, c)),
    );
    const effFromInput = el('input', { id: 'rc-from', type: 'date', class: 'input' });
    const notesInput = el('input', { id: 'rc-notes', type: 'text', class: 'input', placeholder: 'Contract addendum ref' });

    const form = el(
      'form',
      {
        class: 'card',
        onsubmit: async (e) => {
          e.preventDefault();
          if (!wsId) return;
          const cents = toCents(rateInput.value);
          if (cents < 0 || !rateInput.value) {
            ctx.toast('Enter a valid contracted rate amount.', 'error');
            return;
          }
          try {
            await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/rate-cards`, {
              method: 'POST',
              body: {
                vendorId: vendorInput.value || null,
                chargeType: chargeTypeInput.value,
                serviceLevel: serviceInput.value.trim() || 'STANDARD',
                zone: zoneInput.value.trim() || null,
                minWeight: minWtInput.value ? Number(minWtInput.value) : null,
                maxWeight: maxWtInput.value ? Number(maxWtInput.value) : null,
                rateCents: cents,
                currency: curInput.value,
                effectiveFrom: effFromInput.value || null,
                notes: notesInput.value.trim() || null,
              },
            });
            ctx.toast('Contracted base rate saved.', 'success');
            await loadRateCards();
          } catch (err) {
            ctx.toast(err instanceof Error ? err.message : 'Failed to save rate card.', 'error');
          }
        },
      },
      el(
        'div',
        { class: 'card-header' },
        el('h2', { class: 'card-title' }, 'Add Contracted Rate-Card Baseline'),
        el('span', { class: 'text-muted' }, 'Variance = Billed − Contracted'),
      ),
      el(
        'div',
        { class: 'form-grid' },
        el('div', { class: 'field' }, el('label', { for: 'rc-vendor', class: 'label' }, 'Vendor'), vendorInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-charge', class: 'label' }, 'Charge Type'), chargeTypeInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-service', class: 'label' }, 'Service Level'), serviceInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-zone', class: 'label' }, 'Zone / Lane'), zoneInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-min-wt', class: 'label' }, 'Min Weight'), minWtInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-max-wt', class: 'label' }, 'Max Weight'), maxWtInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-rate', class: 'label' }, 'Contracted Rate'), rateInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-cur', class: 'label' }, 'Currency'), curInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-from', class: 'label' }, 'Effective From'), effFromInput),
        el('div', { class: 'field' }, el('label', { for: 'rc-notes', class: 'label' }, 'Notes / Addendum'), notesInput),
      ),
      el(
        'div',
        { class: 'btn-row' },
        el('button', { type: 'submit', class: 'btn btn--primary' }, 'Add Base Rate'),
        el(
          'button',
          { type: 'button', class: 'btn btn--secondary', onclick: () => ctx.navigate('#/onboarding') },
          'Bulk Import Rate Cards (CSV)',
        ),
      ),
    );

    const listCard = el(
      'section',
      { class: 'card', 'aria-label': 'Active Contracted Rate Cards' },
      el(
        'div',
        { class: 'card-header' },
        el('h2', { class: 'card-title' }, 'Active Contracted Base Rates'),
        el('span', { class: 'text-muted' }, `${rateCards.length} rate(s)`),
      ),
      rateCards.length === 0
        ? el(
            'p',
            { class: 'text-muted' },
            'No contracted rate cards configured yet. Add base rates above or upload a rate_cards CSV in Onboarding so audit rules compute Billed − Contracted accurately.',
          )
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
                  el('th', { scope: 'col' }, 'Charge Type'),
                  el('th', { scope: 'col' }, 'Service Level'),
                  el('th', { scope: 'col' }, 'Zone'),
                  el('th', { scope: 'col' }, 'Weight Band'),
                  el('th', { scope: 'col', class: 'num' }, 'Contracted Rate'),
                  el('th', { scope: 'col' }, 'Effective'),
                  el('th', { scope: 'col' }, 'Actions'),
                ),
              ),
              el(
                'tbody',
                {},
                ...rateCards.map((rc) => {
                  const vendorMatch = vendors.find((v) => v.id === rc.vendorId);
                  const displayVendor = rc.vendorName || vendorMatch?.name || rc.name || 'Default';
                  const firstTier = Array.isArray(rc.tiers) && rc.tiers.length > 0 ? rc.tiers[0] : null;
                  const effectiveCents = rc.rateCents ?? (firstTier ? firstTier.baseRateCents : null) ?? rc.minChargeCents ?? 0;
                  const rateLabel = effectiveCents > 0
                    ? formatMoney(num(effectiveCents), rc.currency || defaultCur)
                    : (rc.discountPct > 0 ? `${rc.discountPct}% off` : (rc.feeSchedule && Object.keys(rc.feeSchedule).length > 0 ? 'Fee schedule' : formatMoney(0, rc.currency || defaultCur)));
                  const bandText = rc.minWeight != null || rc.maxWeight != null
                    ? `${rc.minWeight ?? 0}–${rc.maxWeight ?? '∞'} ${rc.weightUnit || 'lb'}`
                    : (firstTier ? `${firstTier.minWeightLb ?? 0}–${firstTier.maxWeightLb ?? '∞'} lb` : 'Any');
                  const zoneText = rc.zone || firstTier?.zone || 'ALL';
                  return el(
                    'tr',
                    {},
                    el('td', {}, displayVendor),
                    el('td', {}, el('span', { class: 'code-pill mono' }, rc.chargeType || rc.serviceCode || 'FREIGHT')),
                    el('td', {}, rc.serviceLevel || rc.name || 'STANDARD'),
                    el('td', { class: 'mono' }, zoneText),
                    el('td', { class: 'mono' }, bandText),
                    el('td', { class: 'num tabular mono font-medium' }, rateLabel),
                    el('td', {}, rc.effectiveFrom ? formatDate(rc.effectiveFrom) : '—'),
                    el(
                      'td',
                      {},
                      el(
                        'button',
                        {
                          type: 'button',
                          class: 'btn btn--ghost btn--danger btn--sm',
                          onclick: async () => {
                            if (!wsId) return;
                            try {
                              await apiFetch(
                                `/api/workspaces/${encodeURIComponent(wsId)}/rate-cards/${encodeURIComponent(rc.id)}`,
                                { method: 'DELETE' },
                              );
                              ctx.toast('Rate card deleted.', 'success');
                              await loadRateCards();
                            } catch (err) {
                              ctx.toast(err instanceof Error ? err.message : 'Failed to delete rate card.', 'error');
                            }
                          },
                        },
                        'Delete',
                      ),
                    ),
                  );
                }),
              ),
            ),
          ),
    );

    tabContent.appendChild(form);
    tabContent.appendChild(listCard);
  }

  /**
   * Load vendors list (shared across both tabs).
   */
  async function loadVendors() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    try {
      const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/vendors`);
      vendors = Array.isArray(res) ? res : Array.isArray(res?.vendors) ? res.vendors : [];
    } catch {
      vendors = [];
    }
  }

  /**
   * Fetch findings from API and render table.
   */
  async function loadFindings() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    clearEl(tabContent);
    tabContent.appendChild(el('div', { class: 'loading-state', 'aria-live': 'polite' }, 'Loading findings…'));

    try {
      await loadVendors();
      const params = new URLSearchParams();
      if (filters.ruleCode) params.set('ruleCode', filters.ruleCode);
      if (filters.status) params.set('status', filters.status);
      if (filters.windowBucket) params.set('windowBucket', filters.windowBucket);
      if (filters.vendorId) params.set('vendorId', filters.vendorId);
      const qs = params.toString();
      const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/findings${qs ? `?${qs}` : ''}`);
      if (destroyed) return;
      findings = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : Array.isArray(res?.findings) ? res.findings : [];
      renderFindingsTab();

      const deepFinding = initParams.get('findingId');
      if (deepFinding) {
        initParams.delete('findingId');
        void openEvidenceDrawer(deepFinding);
      }
    } catch (err) {
      if (destroyed) return;
      clearEl(tabContent);
      tabContent.appendChild(
        el(
          'div',
          { class: 'card error-state', role: 'alert' },
          el('p', {}, err instanceof Error ? err.message : 'Failed to load findings.'),
          el('button', { type: 'button', class: 'btn btn--primary', onclick: () => void loadFindings() }, 'Retry'),
        ),
      );
    }
  }

  /**
   * Fetch rate cards from API and render panel.
   */
  async function loadRateCards() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    clearEl(tabContent);
    tabContent.appendChild(el('div', { class: 'loading-state', 'aria-live': 'polite' }, 'Loading rate-card baseline…'));

    try {
      await loadVendors();
      const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/rate-cards`);
      if (destroyed) return;
      rateCards = Array.isArray(res) ? res : Array.isArray(res?.rateCards) ? res.rateCards : [];
      renderRateCardsTab();
    } catch (err) {
      if (destroyed) return;
      clearEl(tabContent);
      tabContent.appendChild(
        el(
          'div',
          { class: 'card error-state', role: 'alert' },
          el('p', {}, err instanceof Error ? err.message : 'Failed to load rate cards.'),
          el('button', { type: 'button', class: 'btn btn--primary', onclick: () => void loadRateCards() }, 'Retry'),
        ),
      );
    }
  }

  renderHeader();
  if (activeTab === 'rate-cards') void loadRateCards();
  else void loadFindings();

  let lastWsId = ctx.getWorkspaceId();
  if (ctx.store && typeof ctx.store.subscribe === 'function') {
    unsub = ctx.store.subscribe(() => {
      const next = ctx.getWorkspaceId();
      if (next !== lastWsId) {
        lastWsId = next;
        selectedIds.clear();
        renderHeader();
        if (activeTab === 'rate-cards') void loadRateCards();
        else void loadFindings();
      }
    });
  }

  return () => {
    destroyed = true;
    if (typeof unsub === 'function') unsub();
  };
}
