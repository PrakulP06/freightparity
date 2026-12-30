/**
 * FreightParity — Workspace Settings, Vendors, Presets, Billing & Plan, Branding, Audit Log & Data View
 *
 * Covers:
 * - Workspace policy (optional company/tax ID — never required for solo individuals!)
 * - Vendors CRUD (mbgWaived, claimWindowDays, dimDivisor, storageBasis)
 * - Custom presets CRUD
 * - Billing & Dodo Payments Checkout Link (UPI & cards — graceful 503 offline guidance)
 * - White-label branding
 * - Append-only audit_events log viewer
 * - SQLite Backup download (export-sqlite)
 * - Purge Workspace Data (confirm modal -> POST /api/workspaces/:id/purge)
 * - Delete Workspace modal
 */

import {
  apiFetch,
  ApiError,
  downloadArtifact,
  el,
  clearEl,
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
 * @typedef {Object} VendorRecord
 * @property {string} id
 * @property {string} name
 * @property {string} vendorType
 * @property {boolean} [mbgWaived]
 * @property {number} [claimWindowDays]
 * @property {number} [dimDivisor]
 * @property {string} [storageBasis]
 * @property {string} [accountNumber]
 * @property {string} [billingEmail]
 */

/**
 * @typedef {Object} PresetRecord
 * @property {string} id
 * @property {string} name
 * @property {string} [datasetType]
 * @property {string} [vendorId]
 * @property {Record<string, string>} [mapping]
 * @property {string} [createdAt]
 */

/**
 * @typedef {Object} LicenseRecord
 * @property {string} [lid]
 * @property {string} [id]
 * @property {string} [tierId]
 * @property {string} [email]
 * @property {number} [maxWorkspaces]
 * @property {string | number} [issuedAt]
 * @property {string | number} exp
 */

/**
 * @typedef {Object} AuditEventRecord
 * @property {string} [id]
 * @property {string} action
 * @property {string} [entityType]
 * @property {string} [entityId]
 * @property {string} [actor]
 * @property {string} [createdAt]
 * @property {any} [details]
 */

const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'CAD'];
const VENDOR_TYPES = ['parcel', 'ltl', '3pl'];
const STORAGE_BASES = ['pallet_month', 'cubic_ft_month', 'bin_month', 'unit_month', 'pallet_day'];
const TABS = [
  { id: 'policy', label: 'Workspace Policy' },
  { id: 'vendors', label: 'Vendors' },
  { id: 'presets', label: 'Presets' },
  { id: 'billing', label: 'Billing & Plan' },
  { id: 'branding', label: 'Branding' },
  { id: 'audit-data', label: 'Audit Log & Data' },
];

/**
 * Parse hash query parameters.
 * @returns {URLSearchParams}
 */
function getHashParams() {
  const hash = window.location.hash || '';
  const idx = hash.indexOf('?');
  return new URLSearchParams(idx >= 0 ? hash.slice(idx + 1) : '');
}

/**
 * Safely convert timestamp or ISO string into readable date.
 * @param {string | number | undefined} value
 * @returns {string}
 */
function formatExp(value) {
  if (value == null || value === '') return 'MISSING';
  if (typeof value === 'number') {
    const ms = value > 1e12 ? value : value * 1000;
    return formatDate(new Date(ms).toISOString());
  }
  return formatDate(String(value));
}

/**
 * Mount the Settings view.
 * @param {HTMLElement} container
 * @param {ViewContext} ctx
 * @returns {() => void}
 */
export function mount(container, ctx) {
  let destroyed = false;
  let unsub = null;

  const initTab = getHashParams().get('tab') || 'policy';
  let activeTab = TABS.some((t) => t.id === initTab) ? initTab : 'policy';

  /** @type {any} */
  let workspaceDetail = null;
  /** @type {VendorRecord[]} */
  let vendors = [];
  /** @type {PresetRecord[]} */
  let presets = [];
  /** @type {any} */
  let billingStatus = null;
  /** @type {AuditEventRecord[]} */
  let auditEvents = [];
  /** @type {string | null} */
  let billingOfflineNote = null;

  const root = el('section', { class: 'view view-settings', 'aria-label': 'Workspace Settings' });
  const headerSlot = el('div', {});
  const tabBarSlot = el('div', {});
  const panelSlot = el('div', { class: 'tab-panel', role: 'tabpanel' });

  clearEl(container);
  container.appendChild(root);
  root.appendChild(headerSlot);
  root.appendChild(tabBarSlot);
  root.appendChild(panelSlot);

  function renderHeader() {
    clearEl(headerSlot);
    const ws = workspaceDetail || ctx.getWorkspace();
    headerSlot.appendChild(
      el(
        'header',
        { class: 'view-header' },
        el(
          'div',
          {},
          el('h1', { class: 'view-title' }, 'Settings'),
          el('p', { class: 'view-subtitle' }, `${ws?.name || 'Workspace'} · Policy, Vendors, Presets, Billing, Branding & Data`),
        ),
      ),
    );
  }

  function renderTabBar() {
    clearEl(tabBarSlot);
    tabBarSlot.appendChild(
      el(
        'div',
        { class: 'tabs tabs--scroll', role: 'tablist', 'aria-label': 'Settings sections' },
        ...TABS.map((t) =>
          el(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: `tab-btn ${activeTab === t.id ? 'is-active' : ''}`,
              'aria-selected': String(activeTab === t.id),
              onclick: () => {
                activeTab = t.id;
                renderTabBar();
                void renderActiveTab();
              },
            },
            t.label,
          ),
        ),
      ),
    );
  }

  async function renderPolicyTab() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const ws = workspaceDetail || ctx.getWorkspace() || {};

    const nameInput = el('input', { id: 'ws-name', type: 'text', class: 'input', value: ws.name || '', required: 'required' });
    const curSelect = el(
      'select',
      { id: 'ws-currency', class: 'input' },
      ...SUPPORTED_CURRENCIES.map((c) => el('option', { value: c, selected: c === (ws.currency || 'USD') ? 'selected' : null }, c)),
    );
    const tolInput = el('input', { id: 'ws-tol', type: 'number', min: '0', class: 'input mono', value: String(ws.defaultToleranceCents ?? 25) });
    const critInput = el('input', { id: 'ws-crit', type: 'number', min: '1', class: 'input mono', value: String(ws.criticalWindowDays ?? 3) });
    const urgInput = el('input', { id: 'ws-urg', type: 'number', min: '1', class: 'input mono', value: String(ws.urgentWindowDays ?? 7) });
    const soonInput = el('input', { id: 'ws-soon', type: 'number', min: '1', class: 'input mono', value: String(ws.soonWindowDays ?? 14) });
    const spendInput = el('input', {
      id: 'ws-spend',
      type: 'number',
      step: '0.01',
      min: '0',
      class: 'input mono',
      value: String((Number(ws.monthlyFreightSpendCents || 0) / 100).toFixed(2)),
    });
    const benchInput = el('input', {
      id: 'ws-bench',
      type: 'number',
      step: '0.1',
      min: '0',
      max: '100',
      class: 'input mono',
      value: String(ws.benchmarkContingencyPct ?? 25),
    });
    const companyInput = el('input', {
      id: 'ws-company',
      type: 'text',
      class: 'input',
      placeholder: 'Optional — leave blank for solo individuals',
      value: ws.companyName || ws.legalName || '',
    });
    const taxIdInput = el('input', {
      id: 'ws-taxid',
      type: 'text',
      class: 'input mono',
      placeholder: 'Optional EIN / VAT / GSTIN (not required for individuals)',
      value: ws.taxId || '',
    });

    clearEl(panelSlot);
    panelSlot.appendChild(
      el(
        'form',
        {
          class: 'card',
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              const updated = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}`, {
                method: 'PATCH',
                body: {
                  name: nameInput.value.trim(),
                  currency: curSelect.value,
                  defaultToleranceCents: Math.max(0, Math.round(Number(tolInput.value) || 0)),
                  criticalWindowDays: Math.max(1, Math.round(Number(critInput.value) || 3)),
                  urgentWindowDays: Math.max(1, Math.round(Number(urgInput.value) || 7)),
                  soonWindowDays: Math.max(1, Math.round(Number(soonInput.value) || 14)),
                  monthlyFreightSpendCents: Math.max(0, Math.round((Number(spendInput.value) || 0) * 100)),
                  benchmarkContingencyPct: Math.max(0, Number(benchInput.value) || 25),
                  companyName: companyInput.value.trim() || null,
                  taxId: taxIdInput.value.trim() || null,
                },
              });
              workspaceDetail = updated?.workspace || updated;
              ctx.toast('Workspace policy saved.', 'success');
              renderHeader();
              if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
            } catch (err) {
              ctx.toast(err instanceof Error ? err.message : 'Failed to save workspace policy.', 'error');
            }
          },
        },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Workspace Audit Policy'),
          el('span', { class: 'badge badge--neutral' }, ws.isDemo ? 'Demo Workspace' : 'Live Workspace'),
        ),
        el(
          'div',
          { class: 'form-grid' },
          el('div', { class: 'field' }, el('label', { for: 'ws-name', class: 'label' }, 'Workspace Name'), nameInput),
          el('div', { class: 'field' }, el('label', { for: 'ws-currency', class: 'label' }, 'Default Currency'), curSelect),
          el('div', { class: 'field' }, el('label', { for: 'ws-tol', class: 'label' }, 'Default Tolerance (cents)'), tolInput),
          el('div', { class: 'field' }, el('label', { for: 'ws-crit', class: 'label' }, 'Critical Window (days)'), critInput),
          el('div', { class: 'field' }, el('label', { for: 'ws-urg', class: 'label' }, 'Urgent Window (days)'), urgInput),
          el('div', { class: 'field' }, el('label', { for: 'ws-soon', class: 'label' }, 'Soon Window (days)'), soonInput),
          el('div', { class: 'field' }, el('label', { for: 'ws-spend', class: 'label' }, 'Monthly Freight Spend'), spendInput),
          el('div', { class: 'field' }, el('label', { for: 'ws-bench', class: 'label' }, 'Contingency Fee Benchmark (%)'), benchInput),
        ),
        el('h3', { class: 'section-subtitle' }, 'Optional Entity Details (Not Required for Solo Individuals)'),
        el(
          'div',
          { class: 'form-grid' },
          el('div', { class: 'field' }, el('label', { for: 'ws-company', class: 'label' }, 'Company / Legal Name (optional)'), companyInput),
          el('div', { class: 'field' }, el('label', { for: 'ws-taxid', class: 'label' }, 'Tax ID / EIN / GSTIN (optional)'), taxIdInput),
        ),
        el('div', { class: 'btn-row' }, el('button', { type: 'submit', class: 'btn btn--primary' }, 'Save Policy')),
      ),
    );

    if (!ws.isDemo) {
      const curPw = el('input', { id: 'pw-current', type: 'password', class: 'input', autocomplete: 'current-password', required: 'required' });
      const newPw = el('input', { id: 'pw-new', type: 'password', class: 'input', autocomplete: 'new-password', minlength: '8', required: 'required' });
      const confPw = el('input', { id: 'pw-confirm', type: 'password', class: 'input', autocomplete: 'new-password', minlength: '8', required: 'required' });
      panelSlot.appendChild(
        el(
          'form',
          {
            class: 'card',
            'aria-label': 'Change Password',
            onsubmit: async (e) => {
              e.preventDefault();
              if (newPw.value.length < 8) {
                ctx.toast('New password must be at least 8 characters.', 'warning');
                return;
              }
              if (newPw.value !== confPw.value) {
                ctx.toast('New passwords do not match.', 'warning');
                return;
              }
              try {
                await apiFetch('/api/auth/change-password', {
                  method: 'POST',
                  body: { currentPassword: curPw.value, newPassword: newPw.value },
                });
                curPw.value = '';
                newPw.value = '';
                confPw.value = '';
                ctx.toast('Password updated. Other sessions were signed out.', 'success');
              } catch (err) {
                ctx.toast(err instanceof Error ? err.message : 'Unable to change password.', 'error');
              }
            },
          },
          el('h2', { class: 'card-title' }, 'Change Password'),
          el(
            'div',
            { class: 'form-grid' },
            el('div', { class: 'field' }, el('label', { for: 'pw-current', class: 'label' }, 'Current Password'), curPw),
            el('div', { class: 'field' }, el('label', { for: 'pw-new', class: 'label' }, 'New Password'), newPw),
            el('div', { class: 'field' }, el('label', { for: 'pw-confirm', class: 'label' }, 'Confirm New Password'), confPw),
          ),
          el('div', { class: 'btn-row' }, el('button', { type: 'submit', class: 'btn btn--secondary' }, 'Update Password')),
        ),
      );

      // Email verification + Two-Factor Login (2FA) card
      const currentUser = ctx.store?.getState?.().user || {};
      const totpSlot = el('div', { class: 'flex-col gap-3' });
      const renderTotpSlot = (enabled, pending = null) => {
        clearEl(totpSlot);
        if (enabled) {
          const disInput = el('input', { type: 'password', class: 'input', placeholder: 'Password (or 6-digit code) to turn off' });
          totpSlot.appendChild(
            el('div', { class: 'flex-col gap-2' },
              el('p', { class: 'text-sm text-secondary' }, 'Two-factor login is ON. Your account asks for a 6-digit phone code every time you sign in.'),
              el('div', { class: 'btn-row' },
                disInput,
                el('button', {
                  type: 'button',
                  class: 'btn btn--secondary',
                  onclick: async () => {
                    const val = disInput.value.trim();
                    try {
                      await apiFetch('/api/auth/2fa/disable', {
                        method: 'POST',
                        body: /^\d{6}$/.test(val) ? { code: val } : { password: val },
                      });
                      ctx.store?.setState?.({ user: { ...currentUser, totpEnabled: false } });
                      ctx.toast('Two-factor login turned off.', 'success');
                      renderTotpSlot(false);
                    } catch (err) {
                      ctx.toast(err instanceof Error ? err.message : 'Could not turn off 2FA.', 'error');
                    }
                  },
                }, 'Turn Off 2FA'),
              ),
            ),
          );
          return;
        }
        if (pending) {
          const codeInput = el('input', { type: 'text', class: 'input mono', placeholder: 'Enter 6-digit code from app', autocomplete: 'one-time-code' });
          totpSlot.appendChild(
            el('div', { class: 'flex-col gap-3' },
              el('p', { class: 'text-sm text-secondary' }, 'Add this setup key to Google Authenticator, Microsoft Authenticator, or Authy:'),
              el('code', { class: 'mono' }, pending.secret),
              el('p', { class: 'text-xs text-muted' }, 'Save these one-time backup codes somewhere safe (shown only once):'),
              el('div', { class: 'code-grid' }, ...pending.recoveryCodes.map((c) => el('span', {}, c))),
              el('div', { class: 'btn-row' },
                codeInput,
                el('button', {
                  type: 'button',
                  class: 'btn btn--primary',
                  onclick: async () => {
                    try {
                      await apiFetch('/api/auth/2fa/enable', { method: 'POST', body: { code: codeInput.value.trim() } });
                      ctx.store?.setState?.({ user: { ...currentUser, totpEnabled: true } });
                      ctx.toast('Two-factor login is now ON!', 'success');
                      renderTotpSlot(true);
                    } catch (err) {
                      ctx.toast(err instanceof Error ? err.message : 'Invalid 6-digit code.', 'error');
                    }
                  },
                }, 'Confirm & Turn On'),
              ),
            ),
          );
          return;
        }
        totpSlot.appendChild(
          el('div', { class: 'btn-row' },
            el('button', {
              type: 'button',
              class: 'btn btn--primary',
              onclick: async () => {
                try {
                  const res = await apiFetch('/api/auth/2fa/setup', { method: 'POST', body: {} });
                  renderTotpSlot(false, res);
                } catch (err) {
                  ctx.toast(err instanceof Error ? err.message : 'Could not start 2FA setup.', 'error');
                }
              },
            }, 'Set Up Authenticator App (2FA)'),
          ),
        );
      };
      renderTotpSlot(Boolean(currentUser.totpEnabled));

      panelSlot.appendChild(
        el(
          'section',
          { class: 'card flex-col gap-3', 'aria-label': 'Email Verification and Two-Factor Login' },
          el(
            'div',
            { class: 'card-header' },
            el('h2', { class: 'card-title' }, 'Account Security'),
            el('span', { class: `badge ${currentUser.emailVerified ? 'badge--success' : 'badge--warning'}` }, currentUser.emailVerified ? 'Email Verified' : 'Email Unverified'),
          ),
          currentUser.emailVerified
            ? el('p', { class: 'text-sm text-muted' }, `Confirmed email: ${currentUser.email || ''}`)
            : el('div', { class: 'btn-row' },
                el('span', { class: 'text-sm text-muted' }, 'Confirm your email address so we can send password resets and claim alerts.'),
                el('button', {
                  type: 'button',
                  class: 'btn btn--secondary',
                  onclick: async () => {
                    try {
                      await apiFetch('/api/auth/resend-verification', { method: 'POST', body: {} });
                      ctx.toast('Confirmation link sent (check your inbox or server outbox).', 'success');
                    } catch (err) {
                      ctx.toast(err instanceof Error ? err.message : 'Could not send link.', 'error');
                    }
                  },
                }, 'Resend Confirmation Email'),
              ),
          el('hr', { class: 'divider' }),
          el('h3', { class: 'section-subtitle' }, 'Two-Factor Login (2FA)'),
          totpSlot,
        ),
      );
    }
  }

  function openVendorModal(existing = null) {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const isEdit = Boolean(existing?.id);

    const nameInput = el('input', { id: 'v-name', type: 'text', class: 'input', value: existing?.name || '', required: 'required' });
    const typeSelect = el(
      'select',
      { id: 'v-type', class: 'input' },
      ...VENDOR_TYPES.map((t) => el('option', { value: t, selected: t === (existing?.vendorType || 'parcel') ? 'selected' : null }, t.toUpperCase())),
    );
    const claimWinInput = el('input', { id: 'v-win', type: 'number', min: '1', class: 'input mono', value: String(existing?.claimWindowDays ?? 15) });
    const dimInput = el('input', { id: 'v-dim', type: 'number', min: '1', class: 'input mono', value: String(existing?.dimDivisor ?? 139) });
    const storageSelect = el(
      'select',
      { id: 'v-storage', class: 'input' },
      ...STORAGE_BASES.map((b) => el('option', { value: b, selected: b === (existing?.storageBasis || 'pallet_month') ? 'selected' : null }, b)),
    );
    const acctInput = el('input', { id: 'v-acct', type: 'text', class: 'input mono', value: existing?.accountNumber || '' });
    const emailInput = el('input', { id: 'v-email', type: 'email', class: 'input', value: existing?.billingEmail || '' });
    const mbgInput = el('input', { id: 'v-mbg', type: 'checkbox', checked: existing?.mbgWaived ? 'checked' : null });

    ctx.openModal({
      title: isEdit ? `Edit Vendor — ${existing.name}` : 'Add Vendor',
      content: el(
        'form',
        {
          class: 'form-stack',
          onsubmit: async (e) => {
            e.preventDefault();
            const body = {
              name: nameInput.value.trim(),
              vendorType: typeSelect.value,
              claimWindowDays: Math.max(1, Math.round(Number(claimWinInput.value) || 15)),
              dimDivisor: Math.max(1, Math.round(Number(dimInput.value) || 139)),
              storageBasis: storageSelect.value,
              accountNumber: acctInput.value.trim() || null,
              billingEmail: emailInput.value.trim() || null,
              mbgWaived: Boolean(mbgInput.checked),
            };
            try {
              if (isEdit) {
                await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/vendors/${encodeURIComponent(existing.id)}`, {
                  method: 'PATCH',
                  body,
                });
              } else {
                await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/vendors`, { method: 'POST', body });
              }
              ctx.closeModal();
              ctx.toast(isEdit ? 'Vendor updated.' : 'Vendor created.', 'success');
              await renderVendorsTab();
            } catch (err) {
              ctx.toast(err instanceof Error ? err.message : 'Failed to save vendor.', 'error');
            }
          },
        },
        el('div', { class: 'field' }, el('label', { for: 'v-name', class: 'label' }, 'Vendor Name'), nameInput),
        el(
          'div',
          { class: 'form-grid' },
          el('div', { class: 'field' }, el('label', { for: 'v-type', class: 'label' }, 'Type'), typeSelect),
          el('div', { class: 'field' }, el('label', { for: 'v-win', class: 'label' }, 'Claim Window (days)'), claimWinInput),
          el('div', { class: 'field' }, el('label', { for: 'v-dim', class: 'label' }, 'DIM Divisor'), dimInput),
          el('div', { class: 'field' }, el('label', { for: 'v-storage', class: 'label' }, 'Storage Basis'), storageSelect),
          el('div', { class: 'field' }, el('label', { for: 'v-acct', class: 'label' }, 'Account #'), acctInput),
          el('div', { class: 'field' }, el('label', { for: 'v-email', class: 'label' }, 'Billing Email'), emailInput),
        ),
        el('label', { for: 'v-mbg', class: 'checkbox-label' }, mbgInput, ' MBG (Money-Back Guarantee) waived'),
        el(
          'div',
          { class: 'btn-row' },
          el('button', { type: 'button', class: 'btn btn--secondary', onclick: () => ctx.closeModal() }, 'Cancel'),
          el('button', { type: 'submit', class: 'btn btn--primary' }, isEdit ? 'Save Vendor' : 'Create Vendor'),
        ),
      ),
    });
  }

  async function renderVendorsTab() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/vendors`).catch(() => ({ vendors: [] }));
    vendors = Array.isArray(res) ? res : Array.isArray(res?.vendors) ? res.vendors : [];
    if (destroyed) return;

    clearEl(panelSlot);
    panelSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Vendors CRUD' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Carriers & 3PL Vendors'),
          el('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: () => openVendorModal(null) }, 'Add Vendor'),
        ),
        vendors.length === 0
          ? el('p', { class: 'text-muted' }, 'No vendors configured yet.')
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
                    el('th', { scope: 'col' }, 'Name'),
                    el('th', { scope: 'col' }, 'Type'),
                    el('th', { scope: 'col', class: 'num' }, 'Claim Window'),
                    el('th', { scope: 'col', class: 'num' }, 'DIM Divisor'),
                    el('th', { scope: 'col' }, 'Storage Basis'),
                    el('th', { scope: 'col' }, 'MBG'),
                    el('th', { scope: 'col' }, 'Actions'),
                  ),
                ),
                el(
                  'tbody',
                  {},
                  ...vendors.map((v) =>
                    el(
                      'tr',
                      {},
                      el('td', { class: 'font-medium' }, v.name),
                      el('td', {}, el('span', { class: 'badge badge--neutral' }, (v.vendorType || 'parcel').toUpperCase())),
                      el('td', { class: 'num tabular mono' }, `${v.claimWindowDays ?? 15}d`),
                      el('td', { class: 'num tabular mono' }, String(v.dimDivisor ?? 139)),
                      el('td', { class: 'mono' }, v.storageBasis || '—'),
                      el('td', {}, v.mbgWaived ? el('span', { class: 'badge badge--warning' }, 'Waived') : el('span', { class: 'badge badge--ok' }, 'Active')),
                      el(
                        'td',
                        {},
                        el(
                          'div',
                          { class: 'btn-row' },
                          el('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => openVendorModal(v) }, 'Edit'),
                          el(
                            'button',
                            {
                              type: 'button',
                              class: 'btn btn--ghost btn--danger btn--sm',
                              onclick: async () => {
                                try {
                                  await apiFetch(
                                    `/api/workspaces/${encodeURIComponent(wsId)}/vendors/${encodeURIComponent(v.id)}`,
                                    { method: 'DELETE' },
                                  );
                                  ctx.toast(`Deleted vendor "${v.name}".`, 'success');
                                  await renderVendorsTab();
                                } catch (err) {
                                  ctx.toast(err instanceof Error ? err.message : 'Delete failed.', 'error');
                                }
                              },
                            },
                            'Delete',
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
      ),
    );
  }

  async function renderPresetsTab() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/presets`).catch(() => ({ presets: [] }));
    presets = Array.isArray(res) ? res : Array.isArray(res?.presets) ? res.presets : [];
    if (destroyed) return;

    clearEl(panelSlot);
    panelSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Custom Column-Mapping Presets' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Custom Column-Mapping Presets'),
          el(
            'button',
            { type: 'button', class: 'btn btn--secondary btn--sm', onclick: () => ctx.navigate('#/onboarding') },
            'Create in Onboarding Mapper',
          ),
        ),
        presets.length === 0
          ? el('p', { class: 'text-muted' }, 'No custom presets saved yet. Save one while mapping columns in Onboarding.')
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
                    el('th', { scope: 'col' }, 'Name'),
                    el('th', { scope: 'col' }, 'Dataset'),
                    el('th', { scope: 'col', class: 'num' }, 'Mapped Fields'),
                    el('th', { scope: 'col' }, 'Created'),
                    el('th', { scope: 'col' }, 'Actions'),
                  ),
                ),
                el(
                  'tbody',
                  {},
                  ...presets.map((p) => {
                    const mapCount = p.mapping && typeof p.mapping === 'object' ? Object.keys(p.mapping).length : 0;
                    return el(
                      'tr',
                      {},
                      el('td', { class: 'font-medium' }, p.name),
                      el('td', {}, el('span', { class: 'code-pill mono' }, p.datasetType || 'invoices')),
                      el('td', { class: 'num tabular mono' }, String(mapCount)),
                      el('td', {}, formatDate(p.createdAt)),
                      el(
                        'td',
                        {},
                        el(
                          'div',
                          { class: 'btn-row' },
                          el(
                            'button',
                            {
                              type: 'button',
                              class: 'btn btn--ghost btn--sm',
                              onclick: () => {
                                const renameInput = el('input', { type: 'text', class: 'input', value: p.name });
                                ctx.openModal({
                                  title: `Rename Preset`,
                                  content: el(
                                    'div',
                                    { class: 'form-stack' },
                                    el('div', { class: 'field' }, el('label', { class: 'label' }, 'Preset Name'), renameInput),
                                    el(
                                      'div',
                                      { class: 'btn-row' },
                                      el('button', { type: 'button', class: 'btn btn--secondary', onclick: () => ctx.closeModal() }, 'Cancel'),
                                      el(
                                        'button',
                                        {
                                          type: 'button',
                                          class: 'btn btn--primary',
                                          onclick: async () => {
                                            try {
                                              await apiFetch(
                                                `/api/workspaces/${encodeURIComponent(wsId)}/presets/${encodeURIComponent(p.id)}`,
                                                { method: 'PATCH', body: { name: renameInput.value.trim() } },
                                              );
                                              ctx.closeModal();
                                              ctx.toast('Preset renamed.', 'success');
                                              await renderPresetsTab();
                                            } catch (err) {
                                              ctx.toast(err instanceof Error ? err.message : 'Rename failed.', 'error');
                                            }
                                          },
                                        },
                                        'Save',
                                      ),
                                    ),
                                  ),
                                });
                              },
                            },
                            'Rename',
                          ),
                          el(
                            'button',
                            {
                              type: 'button',
                              class: 'btn btn--ghost btn--danger btn--sm',
                              onclick: async () => {
                                try {
                                  await apiFetch(
                                    `/api/workspaces/${encodeURIComponent(wsId)}/presets/${encodeURIComponent(p.id)}`,
                                    { method: 'DELETE' },
                                  );
                                  ctx.toast('Preset deleted.', 'success');
                                  await renderPresetsTab();
                                } catch (err) {
                                  ctx.toast(err instanceof Error ? err.message : 'Delete failed.', 'error');
                                }
                              },
                            },
                            'Delete',
                          ),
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

  async function renderBillingTab() {
    const ws = workspaceDetail || ctx.getWorkspace() || {};
    if (ws.isDemo) {
      clearEl(panelSlot);
      panelSlot.appendChild(
        el(
          'section',
          { class: 'card flex-col gap-3', 'aria-label': 'Sample Workspace Upgrade Notice' },
          el(
            'div',
            { class: 'card-header' },
            el('h2', { class: 'card-title' }, 'Plans & Billing'),
            el('span', { class: 'badge badge--neutral' }, 'Sample Workspace'),
          ),
          el(
            'p',
            { class: 'text-muted' },
            'You are exploring sample data. Create a free account when you are ready to upload your own files, save workspaces, and pick a plan.',
          ),
          el(
            'div',
            { class: 'btn-row' },
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn--primary',
                onclick: async (e) => {
                  const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
                  if (btn) {
                    btn.disabled = true;
                    btn.textContent = 'Signing out of demo…';
                  }
                  try {
                    await apiFetch('/api/auth/logout', { method: 'POST', body: {} });
                  } catch {
                    // Proceed to pricing even if the demo session already expired
                  }
                  try {
                    localStorage.removeItem('fp.activeWorkspaceId');
                  } catch {
                    // ignore storage errors
                  }
                  window.location.href = '/#pricing';
                },
              },
              'View Plans & Sign Up',
            ),
          ),
        ),
      );
      return;
    }

    billingStatus = await apiFetch('/api/billing/status').catch(() => null);
    if (destroyed) return;

    const currentTier = billingStatus?.tierId || billingStatus?.tier || 'free';
    const isFreeTier = currentTier === 'free' || currentTier === 'free_preview';
    const PLAN_DISPLAY = {
      'audit_pack:one_time': 'One-Time Audit Pack ($349 once)',
      'starter:monthly': 'Basic ($20/mo)',
      'starter:annual': 'Basic ($200/yr)',
      'growth:monthly': 'Pro ($49/mo)',
      'growth:annual': 'Pro ($490/yr)',
      'agency:monthly': 'Agency ($99/mo)',
      'agency:annual': 'Agency ($990/yr)',
    };
    let pendingPlan = String(ctx.route?.query?.plan || '').trim();
    if (!pendingPlan) {
      try { pendingPlan = String(localStorage.getItem('fp.selectedPlan') || '').trim(); } catch { pendingPlan = ''; }
    }
    if (!PLAN_DISPLAY[pendingPlan]) pendingPlan = '';
    if (!isFreeTier && pendingPlan) {
      try { localStorage.removeItem('fp.selectedPlan'); } catch { /* ignore */ }
      pendingPlan = '';
    }

    const providerSelect = el(
      'select',
      { id: 'bill-provider', class: 'input' },
      el('option', { value: 'dodo' }, 'Dodo Payments (UPI, UPI AutoPay, Cards & Auto Tax)'),
    );
    const tierOptions = [
      ['audit_pack:one_time', 'One-Time Audit Pack ($349 once — 12-month catch-up)'],
      ['starter:monthly', 'Basic ($20/mo)'],
      ['starter:annual', 'Basic ($200/yr — save $40)'],
      ['growth:monthly', 'Pro ($49/mo)'],
      ['growth:annual', 'Pro ($490/yr — save $98)'],
      ['agency:monthly', 'Agency ($99/mo)'],
      ['agency:annual', 'Agency ($990/yr — save $198)'],
    ];
    const preselectedPlan = pendingPlan || 'starter:monthly';
    const tierSelect = el(
      'select',
      { id: 'bill-tier', class: 'input' },
      ...tierOptions.map(([val, label]) =>
        el('option', { value: val, selected: val === preselectedPlan ? 'selected' : null }, label),
      ),
    );
    const startDodoCheckout = async () => {
      billingOfflineNote = null;
      try {
        const [selectedTierId, selectedInterval] = String(tierSelect.value || 'starter:monthly').split(':');
        const res = await apiFetch('/api/billing/checkout', {
          method: 'POST',
          body: {
            provider: 'dodo',
            tierId: selectedTierId,
            interval: selectedInterval || (selectedTierId === 'audit_pack' ? 'one_time' : 'monthly'),
          },
        });
        const url = res?.checkoutUrl || res?.url;
        if (url) {
          window.open(url, '_blank', 'noopener,noreferrer');
          ctx.toast('Checkout link opened in a new tab.', 'success');
        } else {
          ctx.toast('Checkout session created.', 'success');
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 503) {
          billingOfflineNote =
            err.message ||
            'Online checkout is not turned on yet. Select your plan below once Dodo Payments keys are configured.';
          void renderBillingTab();
        } else {
          ctx.toast(err instanceof Error ? err.message : 'Checkout request failed.', 'error');
        }
      }
    };

    clearEl(panelSlot);
    if (isFreeTier && pendingPlan) {
      panelSlot.appendChild(
        el(
          'section',
          { class: 'card callout--warning flex-col gap-3', role: 'region', 'aria-label': 'Complete Payment to Unlock Plan' },
          el(
            'div',
            { class: 'card-header' },
            el('h2', { class: 'card-title' }, `Complete checkout for ${PLAN_DISPLAY[pendingPlan]}`),
            el('span', { class: 'badge badge--critical' }, 'Payment Required'),
          ),
          el(
            'p',
            { class: 'text-secondary' },
            'Your account is currently on the Free Preview (limited to 2 carriers, 31-day history, and no exports). Paid features stay locked until your Dodo Payments checkout completes.',
          ),
          el(
            'div',
            { class: 'btn-row' },
            el('button', { type: 'button', class: 'btn btn--primary', onclick: startDodoCheckout }, `Pay for ${PLAN_DISPLAY[pendingPlan]}`),
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn--ghost',
                onclick: () => {
                  try { localStorage.removeItem('fp.selectedPlan'); } catch { /* ignore */ }
                  ctx.navigate('dashboard', {}, { replace: true });
                },
              },
              'Continue with Free Preview instead',
            ),
          ),
        ),
      );
    }
    panelSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Plans and Secure Checkout' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Plans & Secure Checkout'),
          el('span', { class: 'badge badge--accent' }, `Active Plan: ${isFreeTier ? 'FREE PREVIEW' : String(currentTier).toUpperCase()}`),
        ),
        el(
          'p',
          { class: 'text-muted' },
          'Payments are handled securely by Dodo Payments (supports UPI & UPI AutoPay in India, cards worldwide, and calculates sales tax, VAT & GST automatically). No company registration is required to purchase or activate.',
        ),
        billingOfflineNote
          ? el(
              'div',
              { class: 'callout callout--warning', role: 'status' },
              el('strong', {}, 'Online checkout isn\'t enabled yet: '),
              billingOfflineNote,
            )
          : null,
        el(
          'div',
          { class: 'form-grid' },
          el('div', { class: 'field' }, el('label', { for: 'bill-provider', class: 'label' }, 'Billing Provider'), providerSelect),
          el('div', { class: 'field' }, el('label', { for: 'bill-tier', class: 'label' }, 'Plan Tier'), tierSelect),
          el(
            'div',
            { class: 'field field--submit' },
            el('button', { type: 'button', class: 'btn btn--primary', onclick: startDodoCheckout }, 'Continue to Payment'),
          ),
        ),
      ),
    );
  }

  function renderBrandingTab() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const ws = workspaceDetail || ctx.getWorkspace() || {};
    const branding = ws.branding && typeof ws.branding === 'object' ? ws.branding : {};

    const brandName = el('input', { id: 'br-name', type: 'text', class: 'input', value: branding.name || ws.name || '' });
    const accentColor = el('input', { id: 'br-color', type: 'color', class: 'input input--color', value: branding.accentColor || '#2563eb' });
    const supportEmail = el('input', { id: 'br-email', type: 'email', class: 'input', value: branding.supportEmail || '' });
    const logoUrl = el('input', {
      id: 'br-logo',
      type: 'text',
      class: 'input',
      placeholder: 'Upload a local image below (or paste /path or data:image/...)',
      value: branding.logoUrl || '',
    });
    const logoFile = el('input', {
      id: 'br-logo-file',
      type: 'file',
      class: 'input',
      accept: 'image/png,image/jpeg,image/webp,image/svg+xml',
      onchange: () => {
        const f = logoFile.files?.[0];
        if (!f) return;
        if (f.size > 200 * 1024) {
          ctx.toast('Logo image must be under 200 KB.', 'warning');
          logoFile.value = '';
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
            logoUrl.value = reader.result;
            ctx.toast('Local logo loaded. Click Save Branding to apply.', 'success');
          }
        };
        reader.readAsDataURL(f);
      },
    });
    const footerNote = el('input', { id: 'br-footer', type: 'text', class: 'input', placeholder: 'Custom dispute report footer', value: branding.footerNote || '' });

    clearEl(panelSlot);
    panelSlot.appendChild(
      el(
        'form',
        {
          class: 'card',
          onsubmit: async (e) => {
            e.preventDefault();
            const rawLogo = logoUrl.value.trim();
            if (rawLogo && !rawLogo.startsWith('data:image/') && !rawLogo.startsWith('/')) {
              ctx.toast('For privacy and security, logos must be uploaded locally (or use a same-origin /path). External https:// links are blocked.', 'warning');
              return;
            }
            try {
              const updated = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}`, {
                method: 'PATCH',
                body: {
                  branding: {
                    name: brandName.value.trim() || ws.name,
                    accentColor: accentColor.value,
                    supportEmail: supportEmail.value.trim() || null,
                    logoUrl: rawLogo || null,
                    footerNote: footerNote.value.trim() || null,
                  },
                },
              });
              workspaceDetail = updated?.workspace || updated;
              ctx.toast('Report branding saved.', 'success');
            } catch (err) {
              ctx.toast(err instanceof Error ? err.message : 'Failed to save branding.', 'error');
            }
          },
        },
        el('h2', { class: 'card-title' }, 'Report Branding'),
        el(
          'div',
          { class: 'form-grid' },
          el('div', { class: 'field' }, el('label', { for: 'br-name', class: 'label' }, 'Report Brand Name'), brandName),
          el('div', { class: 'field' }, el('label', { for: 'br-color', class: 'label' }, 'Accent Color'), accentColor),
          el('div', { class: 'field' }, el('label', { for: 'br-email', class: 'label' }, 'Support Email'), supportEmail),
          el('div', { class: 'field' }, el('label', { for: 'br-logo-file', class: 'label' }, 'Upload Logo (PNG/SVG/WEBP, max 200 KB)'), logoFile),
          el('div', { class: 'field' }, el('label', { for: 'br-logo', class: 'label' }, 'Stored Logo (local only — no external URLs)'), logoUrl),
          el('div', { class: 'field' }, el('label', { for: 'br-footer', class: 'label' }, 'Footer Note'), footerNote),
        ),
        el('div', { class: 'btn-row' }, el('button', { type: 'submit', class: 'btn btn--primary' }, 'Save Branding')),
      ),
    );
  }

  async function renderAuditDataTab() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const ws = workspaceDetail || ctx.getWorkspace() || {};
    const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/audit-events`).catch(() => ({ events: [] }));
    auditEvents = Array.isArray(res) ? res : Array.isArray(res?.events) ? res.events : Array.isArray(res?.auditEvents) ? res.auditEvents : [];
    if (destroyed) return;

    clearEl(panelSlot);

    // SQLite Backup + Danger Zone
    panelSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Backup and Data Management' },
        el('h2', { class: 'card-title' }, 'Backups & Workspace Data'),
        el(
          'div',
          { class: 'btn-row' },
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--secondary',
              onclick: async () => {
                try {
                  await downloadArtifact(
                    `/api/workspaces/${encodeURIComponent(wsId)}/export-sqlite`,
                    `freightparity-${ws.slug || wsId}.sqlite`,
                  );
                  ctx.toast('Backup downloaded.', 'success');
                } catch (err) {
                  ctx.toast(err instanceof Error ? err.message : 'Backup download failed.', 'error');
                }
              },
            },
            'Download Full Backup',
          ),
          ws.isDemo
            ? el(
                'button',
                {
                  type: 'button',
                  class: 'btn btn--secondary',
                  onclick: async () => {
                    try {
                      await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/reset-demo`, { method: 'POST' });
                      ctx.toast('Demo workspace data reset.', 'success');
                      if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
                    } catch (err) {
                      ctx.toast(err instanceof Error ? err.message : 'Reset demo failed.', 'error');
                    }
                  },
                },
                'Reset Demo Data',
              )
            : null,
        ),
        ws.isDemo
          ? el('p', { class: 'text-sm text-muted' }, 'Destructive account actions (Clear Data & Delete Workspace) are hidden in the sample workspace. Use "Reset Demo Data" above anytime.')
          : el('hr', { class: 'divider' }),
        ws.isDemo ? null : el('h3', { class: 'section-subtitle text-danger' }, 'Danger Zone'),
        ws.isDemo
          ? null
          : el(
              'div',
              { class: 'btn-row' },
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--danger',
              onclick: () => {
                const confirmInput = el('input', { type: 'text', class: 'input mono', placeholder: 'Type PURGE to confirm' });
                ctx.openModal({
                  title: 'Clear Workspace Data',
                  content: el(
                    'div',
                    { class: 'form-stack' },
                    el(
                      'p',
                      {},
                      'This permanently removes imported invoices, findings, packets, and audit runs from this workspace while preserving the workspace shell.',
                    ),
                    el('div', { class: 'field' }, el('label', { class: 'label' }, 'Confirmation'), confirmInput),
                    el(
                      'div',
                      { class: 'btn-row' },
                      el('button', { type: 'button', class: 'btn btn--secondary', onclick: () => ctx.closeModal() }, 'Cancel'),
                      el(
                        'button',
                        {
                          type: 'button',
                          class: 'btn btn--danger',
                          onclick: async () => {
                            if (confirmInput.value.trim().toUpperCase() !== 'PURGE') {
                              ctx.toast('Type PURGE to confirm.', 'warning');
                              return;
                            }
                            try {
                              await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/purge`, { method: 'POST', body: {} });
                              ctx.closeModal();
                              ctx.toast('Workspace data purged.', 'success');
                              await renderAuditDataTab();
                              if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
                            } catch (err) {
                              ctx.toast(err instanceof Error ? err.message : 'Purge failed.', 'error');
                            }
                          },
                        },
                        'Clear Workspace Data',
                      ),
                    ),
                  ),
                });
              },
            },
            'Clear Workspace Data',
          ),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--ghost btn--danger',
              onclick: () => {
                const expected = ws.name || wsId;
                const confirmInput = el('input', { type: 'text', class: 'input', placeholder: `Type "${expected}" to confirm` });
                ctx.openModal({
                  title: 'Delete Workspace',
                  content: el(
                    'div',
                    { class: 'form-stack' },
                    el('p', {}, `Permanently delete workspace "${expected}" and all associated records? This action cannot be undone.`),
                    el('div', { class: 'field' }, el('label', { class: 'label' }, 'Confirm Workspace Name'), confirmInput),
                    el(
                      'div',
                      { class: 'btn-row' },
                      el('button', { type: 'button', class: 'btn btn--secondary', onclick: () => ctx.closeModal() }, 'Cancel'),
                      el(
                        'button',
                        {
                          type: 'button',
                          class: 'btn btn--danger',
                          onclick: async () => {
                            if (confirmInput.value.trim() !== expected) {
                              ctx.toast(`Type "${expected}" exactly to confirm deletion.`, 'warning');
                              return;
                            }
                            try {
                              await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}`, { method: 'DELETE' });
                              ctx.closeModal();
                              ctx.toast('Workspace deleted.', 'success');
                              ctx.navigate('#/dashboard');
                            } catch (err) {
                              ctx.toast(err instanceof Error ? err.message : 'Delete workspace failed.', 'error');
                            }
                          },
                        },
                        'Delete Workspace',
                      ),
                    ),
                  ),
                });
              },
            },
            'Delete Workspace',
          ),
        ),
      ),
    );

    // Append-only audit_events log viewer
    panelSlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Append-Only Audit Events Log' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Activity History'),
          el('button', { type: 'button', class: 'btn btn--secondary btn--sm', onclick: () => void renderAuditDataTab() }, 'Refresh'),
        ),
        auditEvents.length === 0
          ? el('p', { class: 'text-muted' }, 'No audit events recorded yet.')
          : el(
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
                    el('th', { scope: 'col' }, 'Timestamp'),
                    el('th', { scope: 'col' }, 'Action'),
                    el('th', { scope: 'col' }, 'Entity'),
                    el('th', { scope: 'col' }, 'Actor'),
                    el('th', { scope: 'col' }, 'Details'),
                  ),
                ),
                el(
                  'tbody',
                  {},
                  ...auditEvents.slice(0, 150).map((ev) =>
                    el(
                      'tr',
                      {},
                      el('td', { class: 'mono' }, formatDate(ev.createdAt)),
                      el('td', {}, el('span', { class: 'code-pill mono' }, ev.action || 'EVENT')),
                      el('td', { class: 'mono' }, [ev.entityType, ev.entityId].filter(Boolean).join(':') || '—'),
                      el('td', {}, ev.actor || 'system'),
                      el(
                        'td',
                        { class: 'mono cell-truncate' },
                        ev.details == null ? '—' : typeof ev.details === 'string' ? ev.details : JSON.stringify(ev.details),
                      ),
                    ),
                  ),
                ),
              ),
            ),
      ),
    );
  }

  async function renderActiveTab() {
    clearEl(panelSlot);
    panelSlot.appendChild(el('div', { class: 'loading-state', 'aria-live': 'polite' }, 'Loading…'));
    switch (activeTab) {
      case 'policy':
        await renderPolicyTab();
        break;
      case 'vendors':
        await renderVendorsTab();
        break;
      case 'presets':
        await renderPresetsTab();
        break;
      case 'billing':
        await renderBillingTab();
        break;
      case 'branding':
        renderBrandingTab();
        break;
      case 'audit-data':
        await renderAuditDataTab();
        break;
      default:
        await renderPolicyTab();
        break;
    }
  }

  async function loadWorkspace() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) {
      workspaceDetail = null;
      renderHeader();
      renderTabBar();
      await renderActiveTab();
      return;
    }
    const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}`).catch(() => null);
    workspaceDetail = res?.workspace || res || ctx.getWorkspace();
    if (destroyed) return;
    renderHeader();
    renderTabBar();
    await renderActiveTab();
  }

  void loadWorkspace();

  let lastWsId = ctx.getWorkspaceId();
  if (ctx.store && typeof ctx.store.subscribe === 'function') {
    unsub = ctx.store.subscribe(() => {
      const next = ctx.getWorkspaceId();
      if (next !== lastWsId) {
        lastWsId = next;
        void loadWorkspace();
      }
    });
  }

  return () => {
    destroyed = true;
    if (typeof unsub === 'function') unsub();
  };
}
