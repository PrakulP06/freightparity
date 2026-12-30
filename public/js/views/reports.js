/**
 * FreightParity — Dispute Packets & Exports View
 *
 * Features:
 * - Frozen SHA-256 dispute packet builder
 * - Packet lifecycle (DRAFT -> SUBMITTED -> CLOSED) with ticket ref & markFindingsDisputed
 * - Copyable dispute email draft
 * - 4-format downloads (CSV / MD / HTML Print-to-PDF / JSON)
 * - General reports exporter (executive, disputes, findings, roi)
 * - Graceful 403 upgrade guidance & automated-estimate disclaimer
 */

import {
  apiFetch,
  ApiError,
  downloadArtifact,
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
 * @typedef {Object} DisputePacket
 * @property {string} id
 * @property {string} [title]
 * @property {string} [vendorId]
 * @property {string} [vendorName]
 * @property {string} status
 * @property {string} [sha256]
 * @property {string} [checksum]
 * @property {string} [ticketRef]
 * @property {string} [currency]
 * @property {number} [totalVarianceCents]
 * @property {number} [findingsCount]
 * @property {string[]} [findingIds]
 * @property {string} [notes]
 * @property {string} [emailDraft]
 * @property {string} [createdAt]
 * @property {string} [submittedAt]
 * @property {string} [closedAt]
 */

const PACKET_STATUSES = ['DRAFT', 'SUBMITTED', 'CLOSED'];
const EXPORT_FORMATS = [
  { id: 'csv', label: 'CSV' },
  { id: 'md', label: 'Markdown' },
  { id: 'html', label: 'HTML Print-to-PDF' },
  { id: 'json', label: 'JSON' },
];
const REPORT_TYPES = [
  { id: 'executive', label: 'Executive Summary' },
  { id: 'disputes', label: 'Disputes Ledger' },
  { id: 'findings', label: 'All Findings' },
  { id: 'roi', label: 'ROI & Contingency Comparison' },
];

const AUTOMATED_DISCLAIMER =
  'Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.';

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
 * Copy text to clipboard safely with fallback toast.
 * @param {string} text
 * @param {(msg: string, type?: string) => void} toast
 * @param {string} label
 */
async function copyText(text, toast, label = 'Copied to clipboard.') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, 'success');
  } catch {
    toast('Clipboard access blocked — select the text and copy manually.', 'warning');
  }
}

/**
 * Status badge tone helper.
 * @param {string} status
 * @returns {string}
 */
function packetTone(status) {
  switch (String(status || '').toUpperCase()) {
    case 'DRAFT':
      return 'neutral';
    case 'SUBMITTED':
      return 'warning';
    case 'CLOSED':
      return 'ok';
    default:
      return 'neutral';
  }
}

/**
 * Build a clean dispute email draft if the server did not supply one.
 * @param {DisputePacket} p
 * @param {string} currency
 * @param {string} workspaceName
 * @returns {string}
 */
function buildEmailDraft(p, currency, workspaceName) {
  if (p.emailDraft) return p.emailDraft;
  const hash = p.snapshotSha256 || p.sha256 || p.checksum || 'N/A';
  const count = num(p.findingsCount ?? p.findingIds?.length);
  return [
    `Subject: Freight Invoice Billing Dispute — ${p.title || p.id}${p.ticketRef ? ` [${p.ticketRef}]` : ''}`,
    '',
    `Hello ${p.vendorName || 'Billing Disputes Team'},`,
    '',
    `On behalf of ${workspaceName}, we are submitting a formal billing dispute packet for ${count} verified exception line item(s) totaling ${formatMoney(num(p.totalClaimedCents ?? p.totalVarianceCents), currency)}.`,
    '',
    `Packet ID: ${p.id}`,
    `Proof ID: ${hash}`,
    p.ticketRef ? `Reference Ticket: ${p.ticketRef}` : null,
    p.notes ? `Notes: ${p.notes}` : null,
    '',
    'Supporting documentation (CSV / HTML Print-to-PDF / JSON) is attached for reconciliation against our contracted rate card, signed BOLs, and delivery timestamps.',
    '',
    'Please confirm receipt and issue credit memo reference upon review.',
    '',
    'Note: Automated audit estimates verified against source documentation prior to submission.',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/**
 * Mount the Reports & Dispute Packets view.
 * @param {HTMLElement} container
 * @param {ViewContext} ctx
 * @returns {() => void}
 */
export function mount(container, ctx) {
  let destroyed = false;
  let unsub = null;

  /** @type {DisputePacket[]} */
  let packets = [];
  /** @type {Array<{ id: string, title: string, vendorId?: string, vendorName?: string, varianceCents: number, currency?: string, ruleCode: string, status: string }>} */
  let openFindings = [];
  /** @type {Array<{ id: string, name: string }>} */
  let vendors = [];
  /** @type {string | null} */
  let activePacketId = null;
  /** @type {string | null} */
  let upgradeNotice = null;
  /** @type {Set<string>} */
  const builderSelected = new Set();

  const root = el('section', { class: 'view view-reports', 'aria-label': 'Dispute Packets and Exports' });
  const headerSlot = el('div', {});
  const upgradeSlot = el('div', {});
  const builderSlot = el('div', {});
  const packetsSlot = el('div', {});
  const detailSlot = el('div', {});
  const exportSlot = el('div', {});

  clearEl(container);
  container.appendChild(root);
  root.appendChild(headerSlot);
  root.appendChild(
    el('div', { class: 'disclaimer-bar', role: 'note' }, el('span', { class: 'disclaimer-text' }, AUTOMATED_DISCLAIMER)),
  );
  root.appendChild(upgradeSlot);
  root.appendChild(builderSlot);
  root.appendChild(packetsSlot);
  root.appendChild(detailSlot);
  root.appendChild(exportSlot);

  function renderUpgradeNotice() {
    clearEl(upgradeSlot);
    if (!upgradeNotice) return;
    upgradeSlot.appendChild(
      el(
        'div',
        { class: 'card callout callout--warning', role: 'alert' },
        el(
          'div',
          { class: 'callout-body' },
          el('strong', {}, 'Plan upgrade required: '),
          upgradeNotice,
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn--primary btn--sm',
            onclick: () => ctx.navigate('#/settings?tab=billing'),
          },
          'Manage Plan',
        ),
      ),
    );
  }

  /**
   * Wrapper around downloadArtifact that surfaces 403 upgrade guidance cleanly.
   * @param {string} path
   * @param {string} fallback
   */
  async function safeDownload(path, fallback) {
    try {
      upgradeNotice = null;
      renderUpgradeNotice();
      await downloadArtifact(path, fallback);
      ctx.toast(`Downloaded ${fallback}.`, 'success');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ENTITLEMENT_REQUIRED') {
        upgradeNotice =
          err.message ||
          'This export format or report type requires a paid plan. Upgrade via Dodo Payments in Settings.';
        renderUpgradeNotice();
        ctx.toast('Export requires a paid plan.', 'warning');
      } else {
        ctx.toast(err instanceof Error ? err.message : 'Export failed.', 'error');
      }
    }
  }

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
          el('h1', { class: 'view-title' }, 'Dispute Packets & Reports'),
          el(
            'p',
            { class: 'view-subtitle' },
            `${ws?.name || 'Workspace'} · Lock tamper-proof dispute packets, track claim status, and export 4 formats`,
          ),
        ),
      ),
    );
  }

  function renderBuilder() {
    clearEl(builderSlot);
    const defaultCur = ctx.getWorkspace()?.currency || 'USD';
    const titleInput = el('input', {
      id: 'pkt-title',
      type: 'text',
      class: 'input',
      placeholder: 'e.g. UPS Q4 Overcharges — Batch 1',
    });
    const vendorSelect = el(
      'select',
      { id: 'pkt-vendor', class: 'input' },
      el('option', { value: '' }, 'All selected vendors'),
      ...vendors.map((v) => el('option', { value: v.id }, v.name)),
    );
    const notesInput = el('input', {
      id: 'pkt-notes',
      type: 'text',
      class: 'input',
      placeholder: 'Optional cover note included in dispute email',
    });

    const createBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn--primary',
        onclick: async () => {
          const wsId = ctx.getWorkspaceId();
          if (!wsId) return;
          const ids =
            builderSelected.size > 0
              ? Array.from(builderSelected)
              : openFindings
                  .filter((f) => !vendorSelect.value || f.vendorId === vendorSelect.value)
                  .map((f) => f.id);
          if (ids.length === 0) {
            ctx.toast('Select at least one open finding to freeze.', 'warning');
            return;
          }
          createBtn.disabled = true;
          try {
            const created = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/packets`, {
              method: 'POST',
              body: {
                title: titleInput.value.trim() || `Dispute Packet (${ids.length} findings)`,
                vendorId: vendorSelect.value || undefined,
                findingIds: ids,
                notes: notesInput.value.trim() || undefined,
              },
            });
            builderSelected.clear();
            titleInput.value = '';
            notesInput.value = '';
            ctx.toast('Dispute packet locked with proof ID.', 'success');
            activePacketId = created?.id || created?.packet?.id || null;
            await loadAll();
          } catch (err) {
            if (err instanceof ApiError && err.code === 'ENTITLEMENT_REQUIRED') {
              upgradeNotice = err.message || 'Dispute packet builder requires an active plan.';
              renderUpgradeNotice();
            } else {
              ctx.toast(err instanceof Error ? err.message : 'Failed to create packet.', 'error');
            }
          } finally {
            createBtn.disabled = false;
          }
        },
      },
      'Lock Dispute Packet',
    );

    builderSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Dispute Packet Builder' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Build a Dispute Packet'),
          el('span', { class: 'text-muted' }, `${openFindings.length} open finding(s) available`),
        ),
        el(
          'div',
          { class: 'form-grid' },
          el('div', { class: 'field' }, el('label', { for: 'pkt-title', class: 'label' }, 'Packet Title'), titleInput),
          el('div', { class: 'field' }, el('label', { for: 'pkt-vendor', class: 'label' }, 'Vendor Filter'), vendorSelect),
          el('div', { class: 'field' }, el('label', { for: 'pkt-notes', class: 'label' }, 'Cover Note'), notesInput),
          el('div', { class: 'field field--submit' }, createBtn),
        ),
        openFindings.length === 0
          ? el('p', { class: 'text-muted' }, 'No OPEN findings ready to package. Run an audit or review dispositions in Workbench.')
          : el(
              'details',
              { class: 'sample-preview' },
              el(
                'summary',
                {},
                builderSelected.size > 0
                  ? `${builderSelected.size} finding(s) specifically selected (click to adjust)`
                  : `Pick specific findings (defaults to all ${openFindings.length} open finding(s))`,
              ),
              el(
                'div',
                { class: 'table-wrap' },
                el(
                  'table',
                  { class: 'data-table data-table--compact' },
                  el(
                    'thead',
                    {},
                    el(
                      'tr',
                      {},
                      el('th', { scope: 'col', class: 'col-check' }, 'Pick'),
                      el('th', { scope: 'col' }, 'Rule'),
                      el('th', { scope: 'col' }, 'Finding'),
                      el('th', { scope: 'col' }, 'Vendor'),
                      el('th', { scope: 'col', class: 'num' }, 'Variance'),
                    ),
                  ),
                  el(
                    'tbody',
                    {},
                    ...openFindings.slice(0, 60).map((f) =>
                      el(
                        'tr',
                        {},
                        el(
                          'td',
                          { class: 'col-check' },
                          el('input', {
                            type: 'checkbox',
                            checked: builderSelected.has(f.id) ? 'checked' : null,
                            onchange: (e) => {
                              if (e.target.checked) builderSelected.add(f.id);
                              else builderSelected.delete(f.id);
                            },
                          }),
                        ),
                        el('td', {}, el('span', { class: 'code-pill mono' }, f.ruleCode)),
                        el('td', {}, f.title),
                        el('td', {}, f.vendorName || f.vendorId || '—'),
                        el('td', { class: 'num tabular mono' }, formatMoney(num(f.varianceCents), f.currency || defaultCur)),
                      ),
                    ),
                  ),
                ),
              ),
            ),
      ),
    );
  }

  function renderPacketsTable() {
    clearEl(packetsSlot);
    const defaultCur = ctx.getWorkspace()?.currency || 'USD';
    packetsSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Dispute Packets' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Dispute Packets'),
          el('span', { class: 'text-muted' }, `${packets.length} packet(s)`),
        ),
        packets.length === 0
          ? el('p', { class: 'text-muted' }, 'No dispute packets created yet.')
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
                    el('th', { scope: 'col' }, 'Title / ID'),
                    el('th', { scope: 'col' }, 'Vendor'),
                    el('th', { scope: 'col' }, 'Proof ID'),
                    el('th', { scope: 'col', class: 'num' }, 'Findings'),
                    el('th', { scope: 'col', class: 'num' }, 'Variance'),
                    el('th', { scope: 'col' }, 'Status'),
                    el('th', { scope: 'col' }, 'Ticket Ref'),
                    el('th', { scope: 'col' }, 'Actions'),
                  ),
                ),
                el(
                  'tbody',
                  {},
                  ...packets.map((p) => {
                    const hash = p.snapshotSha256 || p.sha256 || p.checksum || '';
                    return el(
                      'tr',
                      { class: activePacketId === p.id ? 'is-selected' : '' },
                      el(
                        'td',
                        {},
                        el('div', { class: 'font-medium' }, p.title || p.id),
                        el('div', { class: 'cell-subtext mono' }, `${p.id} · ${formatDate(p.createdAt)}`),
                      ),
                      el('td', {}, p.vendorName || p.vendorId || 'Multi-vendor'),
                      el(
                        'td',
                        { class: 'mono', title: hash },
                        hash ? `${hash.slice(0, 12)}…` : '—',
                      ),
                      el('td', { class: 'num tabular mono' }, String(num(p.findingsCount ?? p.findingIds?.length))),
                      el('td', { class: 'num tabular mono font-medium' }, formatMoney(num(p.totalClaimedCents ?? p.totalVarianceCents), p.currency || defaultCur)),
                      el('td', {}, el('span', { class: `badge badge--${packetTone(p.status)}` }, p.status || 'DRAFT')),
                      el('td', { class: 'mono' }, p.ticketRef || '—'),
                      el(
                        'td',
                        {},
                        el(
                          'button',
                          {
                            type: 'button',
                            class: 'btn btn--secondary btn--sm',
                            onclick: () => {
                              activePacketId = p.id;
                              renderPacketsTable();
                              renderPacketDetail();
                            },
                          },
                          'Manage',
                        ),
                      ),
                    );
                  }),
                ),
              ),
            ),
      ),
    );
  }

  function renderPacketDetail() {
    clearEl(detailSlot);
    const p = packets.find((x) => x.id === activePacketId);
    if (!p) return;

    const wsId = ctx.getWorkspaceId();
    const ws = ctx.getWorkspace();
    const cur = p.currency || ws?.currency || 'USD';
    const hash = p.snapshotSha256 || p.sha256 || p.checksum || '';
    const draft = buildEmailDraft(p, cur, ws?.name || 'Our Team');

    const statusSelect = el(
      'select',
      { id: 'pkt-status', class: 'input' },
      ...PACKET_STATUSES.map((s) => el('option', { value: s, selected: s === p.status ? 'selected' : null }, s)),
    );
    const ticketInput = el('input', {
      id: 'pkt-ticket',
      type: 'text',
      class: 'input mono',
      placeholder: 'e.g. CASE-2026-4410',
      value: p.ticketRef || '',
    });
    const markDisputedInput = el('input', {
      id: 'pkt-mark-disputed',
      type: 'checkbox',
      checked: 'checked',
    });
    const emailArea = el(
      'textarea',
      { id: 'pkt-email-draft', class: 'input textarea mono', rows: '9', readonly: 'readonly' },
      draft,
    );

    detailSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Selected Dispute Packet Lifecycle and Downloads' },
        el(
          'div',
          { class: 'card-header' },
          el(
            'div',
            {},
            el('h2', { class: 'card-title' }, p.title || p.id),
            el('div', { class: 'cell-subtext mono' }, `Proof ID: ${hash || 'Unavailable'}`),
          ),
          el(
            'div',
            { class: 'btn-row' },
            hash
              ? el(
                  'button',
                  { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => void copyText(hash, ctx.toast, 'Proof ID copied.') },
                  'Copy Proof ID',
                )
              : null,
            el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { activePacketId = null; renderPacketDetail(); } }, 'Close'),
          ),
        ),
        el(
          'div',
          { class: 'grid-2' },
          el(
            'div',
            { class: 'form-stack' },
            el('h3', { class: 'section-subtitle' }, 'Status Lifecycle (DRAFT → SUBMITTED → CLOSED)'),
            el('div', { class: 'field' }, el('label', { for: 'pkt-status', class: 'label' }, 'Packet Status'), statusSelect),
            el('div', { class: 'field' }, el('label', { for: 'pkt-ticket', class: 'label' }, 'Carrier / 3PL Ticket Ref'), ticketInput),
            el(
              'div',
              { class: 'field field--checkbox' },
              el('label', { for: 'pkt-mark-disputed', class: 'checkbox-label' }, markDisputedInput, ' markFindingsDisputed (transition findings to DISPUTED on submit)'),
            ),
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn--primary',
                onclick: async () => {
                  if (!wsId) return;
                  try {
                    await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/packets/${encodeURIComponent(p.id)}`, {
                      method: 'PATCH',
                      body: {
                        status: statusSelect.value,
                        ticketRef: ticketInput.value.trim() || null,
                        markFindingsDisputed: Boolean(markDisputedInput.checked),
                      },
                    });
                    ctx.toast(`Packet updated to ${statusSelect.value}.`, 'success');
                    await loadAll();
                    if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
                  } catch (err) {
                    ctx.toast(err instanceof Error ? err.message : 'Failed to update packet.', 'error');
                  }
                },
              },
              'Update Packet Status',
            ),
            el('h3', { class: 'section-subtitle' }, 'Download Packet (4 Formats)'),
            el(
              'div',
              { class: 'btn-row' },
              ...EXPORT_FORMATS.map((fmt) =>
                el(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn--secondary btn--sm',
                    onclick: () =>
                      wsId &&
                      void safeDownload(
                        `/api/workspaces/${encodeURIComponent(wsId)}/packets/${encodeURIComponent(p.id)}/export?format=${fmt.id}`,
                        `dispute-packet-${p.id}.${fmt.id}`,
                      ),
                  },
                  fmt.label,
                ),
              ),
            ),
          ),
          el(
            'div',
            { class: 'form-stack' },
            el(
              'div',
              { class: 'card-header' },
              el('h3', { class: 'section-subtitle' }, 'Copyable Dispute Email Draft'),
              el(
                'button',
                {
                  type: 'button',
                  class: 'btn btn--secondary btn--sm',
                  onclick: () => void copyText(draft, ctx.toast, 'Dispute email draft copied.'),
                },
                'Copy Email Draft',
              ),
            ),
            emailArea,
          ),
        ),
      ),
    );
  }

  function renderExporter() {
    clearEl(exportSlot);
    const typeSelect = el(
      'select',
      { id: 'rpt-type', class: 'input' },
      ...REPORT_TYPES.map((r) => el('option', { value: r.id }, r.label)),
    );
    const fmtSelect = el(
      'select',
      { id: 'rpt-format', class: 'input' },
      ...EXPORT_FORMATS.map((f) => el('option', { value: f.id }, f.label)),
    );

    exportSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'General Reports Exporter' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'General Reports Exporter'),
          el('span', { class: 'text-muted' }, 'Executive, Disputes, Findings, ROI'),
        ),
        el(
          'div',
          { class: 'form-grid' },
          el('div', { class: 'field' }, el('label', { for: 'rpt-type', class: 'label' }, 'Report Type'), typeSelect),
          el('div', { class: 'field' }, el('label', { for: 'rpt-format', class: 'label' }, 'Format'), fmtSelect),
          el(
            'div',
            { class: 'field field--submit' },
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn--primary',
                onclick: () => {
                  const wsId = ctx.getWorkspaceId();
                  if (!wsId) return;
                  const type = typeSelect.value;
                  const fmt = fmtSelect.value;
                  void safeDownload(
                    `/api/workspaces/${encodeURIComponent(wsId)}/reports/export?type=${encodeURIComponent(type)}&format=${encodeURIComponent(fmt)}`,
                    `freightparity-${type}.${fmt}`,
                  );
                },
              },
              'Export Report',
            ),
          ),
        ),
      ),
    );
  }

  async function loadAll() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    renderHeader();
    renderUpgradeNotice();

    try {
      const [pktRes, fndRes, vndRes] = await Promise.all([
        apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/packets`).catch((err) => {
          if (err instanceof ApiError && err.status === 403) {
            upgradeNotice = err.message || 'Upgrade your plan to access dispute packets.';
          }
          return { packets: [] };
        }),
        apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/findings?status=OPEN`).catch(() => ({ items: [] })),
        apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/vendors`).catch(() => ({ vendors: [] })),
      ]);
      if (destroyed) return;
      packets = Array.isArray(pktRes) ? pktRes : Array.isArray(pktRes?.packets) ? pktRes.packets : [];
      openFindings = Array.isArray(fndRes) ? fndRes : Array.isArray(fndRes?.items) ? fndRes.items : Array.isArray(fndRes?.findings) ? fndRes.findings : [];
      vendors = Array.isArray(vndRes) ? vndRes : Array.isArray(vndRes?.vendors) ? vndRes.vendors : [];
      if (!activePacketId && packets.length > 0) activePacketId = packets[0].id;

      renderUpgradeNotice();
      renderBuilder();
      renderPacketsTable();
      renderPacketDetail();
      renderExporter();
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : 'Failed to load reports view.', 'error');
    }
  }

  void loadAll();

  let lastWsId = ctx.getWorkspaceId();
  if (ctx.store && typeof ctx.store.subscribe === 'function') {
    unsub = ctx.store.subscribe(() => {
      const next = ctx.getWorkspaceId();
      if (next !== lastWsId) {
        lastWsId = next;
        activePacketId = null;
        builderSelected.clear();
        void loadAll();
      }
    });
  }

  return () => {
    destroyed = true;
    if (typeof unsub === 'function') unsub();
  };
}
