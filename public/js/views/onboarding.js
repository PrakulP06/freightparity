/**
 * FreightParity — 3-Step Onboarding & Data Import View
 *
 * Step 1: Vendors setup (parcel, ltl, 3pl)
 * Step 2: Reference Masters (rate_cards, skus, addresses, wms_orders, storage_snapshots, ltl_bols)
 * Step 3: Invoices (CSV/TSV/JSON/EDI-210, Excel .xlsx, and .zip archives)
 *
 * Features interactive manual Column-Mapping UI:
 *   POST /imports/inspect -> remap every header dropdown + save custom preset (POST /presets)
 *   -> commit import (POST /imports), batch history w/ Undo/Delete, and Run 9-Rule Audit.
 */

import {
  apiFetch,
  el,
  clearEl,
  formatDate,
  formatBytes,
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
 * @typedef {Object} InspectResult
 * @property {string[]} headers
 * @property {Record<string, string>} [suggestedMapping]
 * @property {Array<Record<string, any> | any[]>} [sampleRows]
 * @property {string} [format]
 * @property {string} [encoding]
 * @property {string} [delimiter]
 * @property {number} [rowCount]
 * @property {string[]} [warnings]
 */

/**
 * @typedef {Object} ImportBatch
 * @property {string} id
 * @property {string} datasetType
 * @property {string} [filename]
 * @property {number} [rowsImported]
 * @property {number} [rowCount]
 * @property {number} [rowsSkipped]
 * @property {number} [errorCount]
 * @property {string} [status]
 * @property {string} [createdAt]
 */

const DEFAULT_MAX_TEXT_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const STREAM_TEXT_THRESHOLD_BYTES = 5 * 1024 * 1024;
const VENDOR_TYPES = ['parcel', 'ltl', '3pl'];
const REF_DATASETS = [
  { id: 'rate_cards', label: 'Rate Cards' },
  { id: 'skus', label: 'SKU Master' },
  { id: 'addresses', label: 'Addresses' },
  { id: 'wms_orders', label: 'WMS Orders' },
  { id: 'storage_snapshots', label: 'Storage Snapshots' },
  { id: 'ltl_bols', label: 'LTL BOLs' },
];

/** Canonical target fields per dataset for manual column remapping. */
const TARGET_FIELDS = {
  invoices: [
    'invoice_number', 'invoice_date', 'vendor_name', 'tracking_number', 'order_id',
    'bol_number', 'sku', 'charge_type', 'charge_code', 'description', 'amount',
    'currency', 'service_level', 'zone', 'weight', 'length', 'width', 'height',
    'quantity', 'ship_date', 'delivery_date', 'promised_date', 'destination_zip',
    'residential_flag', 'freight_class', 'billed_weight',
  ],
  rate_cards: [
    'vendor_name', 'charge_type', 'service_level', 'zone', 'min_weight', 'max_weight',
    'weight_unit', 'rate', 'currency', 'effective_from', 'effective_to', 'notes',
  ],
  skus: [
    'sku', 'description', 'weight', 'length', 'width', 'height', 'dim_unit',
    'weight_unit', 'is_kit', 'unit_cubic_ft', 'declared_class',
  ],
  addresses: [
    'address_id', 'order_id', 'name', 'company', 'street', 'city', 'state', 'zip',
    'country', 'is_residential', 'has_dock', 'liftgate_required',
  ],
  wms_orders: [
    'order_id', 'tracking_number', 'ship_date', 'service_level', 'sku', 'quantity',
    'unit_count', 'kit_count', 'vas_authorized', 'notes',
  ],
  storage_snapshots: [
    'snapshot_date', 'sku', 'location', 'pallet_count', 'bin_count', 'cubic_ft',
    'unit_count', 'warehouse', 'notes',
  ],
  ltl_bols: [
    'bol_number', 'pro_number', 'ship_date', 'freight_class', 'actual_weight',
    'pieces', 'length', 'width', 'height', 'liftgate_authorized', 'origin_zip',
    'destination_zip', 'notes',
  ],
};

/**
 * Decode an ArrayBuffer handling UTF-16LE BOM, UTF-16BE BOM, and UTF-8 BOM.
 * @param {ArrayBuffer} buf
 * @returns {{ text: string, encoding: string }}
 */
function decodeUploadBuffer(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8-bom' };
  }
  return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' };
}

/**
 * Extract sample cell string for a given header index from sample rows.
 * @param {InspectResult} inspect
 * @param {string} header
 * @param {number} idx
 * @returns {string}
 */
function sampleCell(inspect, header, idx) {
  const rows = Array.isArray(inspect?.sampleRows) ? inspect.sampleRows : [];
  for (const r of rows) {
    if (Array.isArray(r) && r[idx] != null && r[idx] !== '') return String(r[idx]).slice(0, 48);
    if (r && typeof r === 'object' && r[header] != null && r[header] !== '') return String(r[header]).slice(0, 48);
  }
  return '—';
}

/**
 * Mount the 3-step Onboarding & Imports view.
 * @param {HTMLElement} container
 * @param {ViewContext} ctx
 * @returns {() => void}
 */
export function mount(container, ctx) {
  let destroyed = false;
  let unsub = null;

  /** @type {1 | 2 | 3} */
  let step = 1;
  let activeDataset = 'rate_cards';
  let selectedVendorId = '';
  let selectedPresetId = '';

  /** @type {Array<{ id: string, name: string, vendorType: string, mbgWaived?: boolean, claimWindowDays?: number }>} */
  let vendors = [];
  /** @type {Array<{ id: string, name: string, datasetType?: string, mapping?: Record<string, string>, vendorId?: string }>} */
  let presets = [];
  /** @type {ImportBatch[]} */
  let batches = [];

  let maxTextBytes = DEFAULT_MAX_TEXT_BYTES;
  let maxArchiveBytes = DEFAULT_MAX_ARCHIVE_BYTES;
  let isUploading = false;

  /** @type {{ filename: string, content?: string, encoding: string, sizeBytes: number, fromArchive?: boolean } | null} */
  let stagedFile = null;
  /** @type {{ uploadId: string, filename: string, sizeBytes: number, kind: 'zip'|'xlsx'|'text', members: Array<{name:string,ext:string,compressedSize:number,uncompressedSize:number}>, skippedEntries: string[], sheets: Array<{name:string,index:number,state:string}>, warnings: string[], selectedMember: string, selectedSheet: string } | null} */
  let stagedArchive = null;
  /** @type {InspectResult | null} */
  let inspectData = null;
  /** @type {Record<string, string>} */
  let mapping = {};
  let auditResult = null;

  const root = el('section', { class: 'view view-onboarding', 'aria-label': 'Onboarding and Data Import' });
  const headerSlot = el('div', {});
  const stepperSlot = el('div', {});
  const bodySlot = el('div', {});
  const auditSlot = el('div', {});
  const historySlot = el('div', {});

  clearEl(container);
  container.appendChild(root);
  root.appendChild(headerSlot);
  root.appendChild(stepperSlot);
  root.appendChild(bodySlot);
  root.appendChild(auditSlot);
  root.appendChild(historySlot);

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
          el('h1', { class: 'view-title' }, 'Onboarding & Data Import'),
          el(
            'p',
            { class: 'view-subtitle' },
            `${ws?.name || 'Workspace'} · CSV, TSV, JSON, EDI-210, Excel (.xlsx) & .zip archives (up to ${formatBytes(maxArchiveBytes)})`,
          ),
        ),
        el(
          'div',
          { class: 'view-actions' },
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--primary',
              onclick: () => void runAudit(),
            },
            'Run Audit (14 Checks)',
          ),
        ),
      ),
    );
  }

  function renderStepper() {
    clearEl(stepperSlot);
    const steps = [
      { n: 1, title: '1. Vendors', desc: `${vendors.length} configured` },
      { n: 2, title: '2. Reference Masters', desc: 'Rates, SKUs, WMS, BOLs' },
      { n: 3, title: '3. Invoices', desc: 'CSV / Excel / ZIP / EDI-210' },
    ];
    stepperSlot.appendChild(
      el(
        'nav',
        { class: 'stepper', 'aria-label': 'Onboarding steps' },
        ...steps.map((s) =>
          el(
            'button',
            {
              type: 'button',
              class: `stepper-step ${step === s.n ? 'is-active' : ''}`,
              'aria-current': step === s.n ? 'step' : null,
              onclick: () => {
                step = /** @type {1 | 2 | 3} */ (s.n);
                stagedFile = null;
                stagedArchive = null;
                inspectData = null;
                mapping = {};
                if (step === 3) activeDataset = 'invoices';
                else if (step === 2 && activeDataset === 'invoices') activeDataset = 'rate_cards';
                renderStepper();
                renderStepBody();
              },
            },
            el('span', { class: 'stepper-title' }, s.title),
            el('span', { class: 'stepper-desc' }, s.desc),
          ),
        ),
      ),
    );
  }

  async function runAudit() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    try {
      auditResult = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/audit/run`, {
        method: 'POST',
        body: {},
      });
      ctx.toast('Audit completed.', 'success');
      renderAuditResult();
      if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : 'Audit run failed.', 'error');
    }
  }

  function renderAuditResult() {
    clearEl(auditSlot);
    if (!auditResult) return;
    const count = auditResult?.findingsCount ?? auditResult?.createdCount ?? auditResult?.totalFindings ?? 0;
    const runId = auditResult?.runId || auditResult?.id || '';
    auditSlot.appendChild(
      el(
        'div',
        { class: 'card callout callout--ok', role: 'status' },
        el(
          'div',
          { class: 'callout-body' },
          el('strong', {}, 'Audit complete'),
          ` · ${count} finding(s) generated${runId ? ` (run ${runId})` : ''}.`,
        ),
        el(
          'div',
          { class: 'btn-row' },
          el('button', { type: 'button', class: 'btn btn--secondary btn--sm', onclick: () => ctx.navigate('#/dashboard') }, 'View Dashboard'),
          el('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: () => ctx.navigate('#/workbench') }, 'Open Workbench'),
        ),
      ),
    );
  }

  async function clearStagedArchive({ silent = false } = {}) {
    const wsId = ctx.getWorkspaceId();
    const prev = stagedArchive;
    stagedArchive = null;
    stagedFile = null;
    inspectData = null;
    mapping = {};
    if (prev?.uploadId && wsId) {
      await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/imports/files/${encodeURIComponent(prev.uploadId)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
    if (!silent && !destroyed) renderStepBody();
  }

  /**
   * Convert server `columnMap` (`canonicalKey -> sourceHeader`) into UI dropdown state
   * (`sourceHeader -> canonicalKey`).
   * @param {string[]} headers
   * @param {any} res
   * @returns {Record<string, string>}
   */
  function buildHeaderToCanonicalMap(headers, res) {
    /** @type {Record<string, string>} */
    const out = {};
    for (const h of headers) out[h] = '';
    if (res?.columnMap && typeof res.columnMap === 'object') {
      const headerSet = new Set(headers);
      for (const [canonKey, srcHeader] of Object.entries(res.columnMap)) {
        if (typeof srcHeader === 'string' && headerSet.has(srcHeader)) {
          out[srcHeader] = canonKey;
        }
      }
      return out;
    }
    const legacy = res?.suggestedMapping || res?.mapping || {};
    for (const h of headers) {
      if (typeof legacy[h] === 'string') out[h] = legacy[h];
    }
    return out;
  }

  /**
   * Convert UI dropdown state (`sourceHeader -> canonicalKey`) back to API
   * `columnMap` (`canonicalKey -> sourceHeader`).
   * @param {Record<string, string>} headerMap
   * @returns {Record<string, string>}
   */
  function buildCanonicalColumnMap(headerMap) {
    /** @type {Record<string, string>} */
    const out = {};
    for (const [src, canonKey] of Object.entries(headerMap || {})) {
      if (canonKey && src) out[canonKey] = src;
    }
    return out;
  }

  /**
   * Inspect a selected member inside a staged `.zip` or worksheet inside a staged `.xlsx`.
   * @param {string} datasetType
   * @param {{ memberName?: string, sheetName?: string }} selection
   */
  async function inspectStagedSelection(datasetType, { memberName = '', sheetName = '' } = {}) {
    const wsId = ctx.getWorkspaceId();
    if (!wsId || !stagedArchive) return;
    isUploading = true;
    renderStepBody();
    try {
      const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/imports/inspect`, {
        method: 'POST',
        body: {
          uploadId: stagedArchive.uploadId,
          memberName: memberName || undefined,
          sheetName: sheetName || undefined,
          datasetType,
          vendorId: selectedVendorId || undefined,
          presetId: selectedPresetId || undefined,
        },
      });
      if (destroyed) return;
      stagedArchive.selectedMember = memberName || res?.memberName || '';
      stagedArchive.selectedSheet = sheetName || res?.sheetName || '';
      const label = stagedArchive.selectedMember
        ? `${stagedArchive.filename} → ${stagedArchive.selectedMember}`
        : (stagedArchive.selectedSheet ? `${stagedArchive.filename} → ${stagedArchive.selectedSheet}` : stagedArchive.filename);
      const memberMeta = stagedArchive.members.find((m) => m.name === stagedArchive.selectedMember);
      stagedFile = {
        filename: label,
        encoding: res?.encoding || 'utf-8',
        sizeBytes: memberMeta ? memberMeta.uncompressedSize : stagedArchive.sizeBytes,
        fromArchive: true,
      };
      inspectData = res;
      const headers = Array.isArray(res?.headers) ? res.headers : [];
      mapping = buildHeaderToCanonicalMap(headers, res);
      ctx.toast(`Inspected ${label} (${headers.length} columns).`, 'success');
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : 'Failed to inspect selected file or sheet.', 'error');
    } finally {
      isUploading = false;
      if (!destroyed) renderStepBody();
    }
  }

  /**
   * Handle file selection or drop. Streams `.zip`, `.xlsx`, and large files to disk via
   * POST /imports/files (zero browser base64/JSON bloat). Small text files use fast inline inspect.
   * @param {File} file
   * @param {string} datasetType
   */
  async function handleFile(file, datasetType) {
    const wsId = ctx.getWorkspaceId();
    if (!wsId || !file || isUploading) return;

    const lowerName = String(file.name || '').toLowerCase();
    const isXls = lowerName.endsWith('.xls');
    if (isXls) {
      ctx.toast('Legacy Excel (.xls) files aren\'t supported. Save as .xlsx or .csv and re-upload.', 'error');
      return;
    }
    const isZip = lowerName.endsWith('.zip');
    const isXlsx = lowerName.endsWith('.xlsx');
    const shouldStream = isZip || isXlsx || file.size > STREAM_TEXT_THRESHOLD_BYTES;

    if (shouldStream) {
      if (file.size > maxArchiveBytes) {
        ctx.toast(`File exceeds ${formatBytes(maxArchiveBytes)} upload limit (${formatBytes(file.size)}).`, 'error');
        return;
      }
      await clearStagedArchive({ silent: true });
      isUploading = true;
      renderStepBody();
      try {
        const uploaded = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/imports/files`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Filename': encodeURIComponent(file.name || 'upload'),
          },
          body: file,
        });
        if (destroyed) return;
        stagedArchive = {
          uploadId: uploaded.uploadId,
          filename: uploaded.filename || file.name,
          sizeBytes: uploaded.sizeBytes ?? file.size,
          kind: uploaded.kind,
          members: Array.isArray(uploaded.members) ? uploaded.members : [],
          skippedEntries: Array.isArray(uploaded.skippedEntries) ? uploaded.skippedEntries : [],
          sheets: Array.isArray(uploaded.sheets) ? uploaded.sheets : [],
          warnings: Array.isArray(uploaded.warnings) ? uploaded.warnings : [],
          selectedMember: '',
          selectedSheet: '',
        };
        isUploading = false;

        if (stagedArchive.kind === 'xlsx' && stagedArchive.sheets.length > 0) {
          ctx.toast(`Loaded Excel workbook "${stagedArchive.filename}" (${stagedArchive.sheets.length} sheet(s)).`, 'success');
          await inspectStagedSelection(datasetType, { sheetName: stagedArchive.sheets[0].name });
          return;
        }
        if (stagedArchive.kind === 'zip' && stagedArchive.members.length === 1) {
          ctx.toast(`Opened ZIP "${stagedArchive.filename}" — inspecting ${stagedArchive.members[0].name}.`, 'success');
          await inspectStagedSelection(datasetType, { memberName: stagedArchive.members[0].name });
          return;
        }
        if (stagedArchive.kind === 'text') {
          await inspectStagedSelection(datasetType);
          return;
        }
        ctx.toast(`Opened ZIP "${stagedArchive.filename}" — pick a file below to inspect.`, 'success');
        renderStepBody();
      } catch (err) {
        isUploading = false;
        ctx.toast(err instanceof Error ? err.message : 'Failed to upload file.', 'error');
        if (!destroyed) renderStepBody();
      }
      return;
    }

    if (file.size > maxTextBytes) {
      ctx.toast(`File exceeds ${formatBytes(maxTextBytes)} limit (${formatBytes(file.size)}).`, 'error');
      return;
    }

    await clearStagedArchive({ silent: true });
    try {
      const buf = await file.arrayBuffer();
      const { text, encoding } = decodeUploadBuffer(buf);
      stagedFile = {
        filename: file.name,
        content: text,
        encoding,
        sizeBytes: file.size,
      };
      inspectData = null;
      mapping = {};
      renderStepBody();

      const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/imports/inspect`, {
        method: 'POST',
        body: {
          filename: file.name,
          content: text,
          encoding,
          datasetType,
          vendorId: selectedVendorId || undefined,
          presetId: selectedPresetId || undefined,
        },
      });
      if (destroyed) return;
      inspectData = res;
      const headers = Array.isArray(res?.headers) ? res.headers : [];
      mapping = buildHeaderToCanonicalMap(headers, res);
      ctx.toast(`Inspected ${file.name} (${encoding}, ${headers.length} columns).`, 'success');
      renderStepBody();
    } catch (err) {
      ctx.toast(err instanceof Error ? err.message : 'Failed to inspect uploaded file.', 'error');
    }
  }

  /**
   * Render file picker for `.zip` archives or sheet picker for `.xlsx` workbooks.
   * @param {string} datasetType
   * @returns {HTMLElement | null}
   */
  function renderArchivePicker(datasetType) {
    if (!stagedArchive || (stagedArchive.kind !== 'zip' && stagedArchive.kind !== 'xlsx')) return null;

    const clearBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn--ghost btn--sm',
        disabled: isUploading ? 'disabled' : null,
        onclick: () => void clearStagedArchive(),
      },
      'Clear File',
    );

    const warningsEl = stagedArchive.warnings.length > 0
      ? el(
          'ul',
          { class: 'warning-list', role: 'status' },
          ...stagedArchive.warnings.map((w) => el('li', {}, String(w))),
        )
      : null;

    if (stagedArchive.kind === 'xlsx') {
      return el(
        'div',
        { class: 'card' },
        el(
          'div',
          { class: 'card-header' },
          el('h3', { class: 'card-title' }, `Excel Sheets — ${stagedArchive.filename}`),
          el(
            'div',
            { class: 'badge-row' },
            el('span', { class: 'badge badge--neutral mono' }, formatBytes(stagedArchive.sizeBytes)),
            el('span', { class: 'badge badge--accent' }, `${stagedArchive.sheets.length} sheet(s)`),
            clearBtn,
          ),
        ),
        warningsEl,
        el(
          'div',
          { class: 'dataset-chips', role: 'tablist', 'aria-label': 'Excel worksheets' },
          ...stagedArchive.sheets.map((s) =>
            el(
              'button',
              {
                type: 'button',
                role: 'tab',
                disabled: isUploading ? 'disabled' : null,
                class: `chip-btn ${stagedArchive.selectedSheet === s.name ? 'is-active' : ''}`,
                'aria-selected': String(stagedArchive.selectedSheet === s.name),
                onclick: () => void inspectStagedSelection(datasetType, { sheetName: s.name }),
              },
              s.state === 'hidden' ? `${s.name} (hidden)` : s.name,
            ),
          ),
        ),
      );
    }

    return el(
      'div',
      { class: 'card' },
      el(
        'div',
        { class: 'card-header' },
        el('h3', { class: 'card-title' }, `Files Inside ZIP — ${stagedArchive.filename}`),
        el(
          'div',
          { class: 'badge-row' },
          el('span', { class: 'badge badge--neutral mono' }, formatBytes(stagedArchive.sizeBytes)),
          el('span', { class: 'badge badge--accent' }, `${stagedArchive.members.length} file(s)`),
          clearBtn,
        ),
      ),
      warningsEl,
      el('p', { class: 'text-muted' }, 'Choose which CSV, TSV, JSON, or EDI-210 file inside this archive to inspect and import.'),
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
              el('th', { scope: 'col' }, 'File inside ZIP'),
              el('th', { scope: 'col', class: 'num' }, 'Uncompressed'),
              el('th', { scope: 'col', class: 'num' }, 'Action'),
            ),
          ),
          el(
            'tbody',
            {},
            ...stagedArchive.members.map((m) => {
              const isSelected = stagedArchive.selectedMember === m.name;
              return el(
                'tr',
                {},
                el('td', { class: 'mono font-medium' }, m.name),
                el('td', { class: 'num tabular mono' }, formatBytes(m.uncompressedSize)),
                el(
                  'td',
                  { class: 'num' },
                  el(
                    'button',
                    {
                      type: 'button',
                      disabled: isUploading ? 'disabled' : null,
                      class: `btn btn--sm ${isSelected ? 'btn--primary' : 'btn--secondary'}`,
                      onclick: () => void inspectStagedSelection(datasetType, { memberName: m.name }),
                    },
                    isSelected ? 'Selected' : 'Inspect',
                  ),
                ),
              );
            }),
          ),
        ),
      ),
    );
  }

  /**
   * Render interactive manual Column-Mapping UI.
   * @param {string} datasetType
   * @returns {HTMLElement}
   */
  function renderColumnMapper(datasetType) {
    if (!stagedFile || !inspectData) return el('div', {});
    const headers = Array.isArray(inspectData.headers) ? inspectData.headers : [];
    const targetOptions = Array.isArray(inspectData.canonicalFields) && inspectData.canonicalFields.length > 0
      ? inspectData.canonicalFields
      : (TARGET_FIELDS[datasetType] || TARGET_FIELDS.invoices).map((k) => ({ key: k, label: k, required: false }));
    const rowTotal = inspectData.totalRows ?? inspectData.rowCount;
    const warnings = Array.isArray(inspectData.warnings) ? inspectData.warnings : [];
    const presetNameInput = el('input', {
      type: 'text',
      class: 'input input--sm',
      placeholder: `Custom preset name (${datasetType})`,
      'aria-label': 'Custom preset name',
    });

    const commitBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn--primary',
        onclick: async () => {
          const wsId = ctx.getWorkspaceId();
          if (!wsId || !stagedFile) return;
          commitBtn.disabled = true;
          try {
            const columnMap = buildCanonicalColumnMap(mapping);
            const commitPayload = stagedArchive
              ? {
                  uploadId: stagedArchive.uploadId,
                  memberName: stagedArchive.selectedMember || undefined,
                  sheetName: stagedArchive.selectedSheet || undefined,
                  datasetType,
                  vendorId: selectedVendorId || undefined,
                  presetId: selectedPresetId || undefined,
                  columnMap,
                  delimiter: inspectData?.delimiter || undefined,
                }
              : {
                  filename: stagedFile.filename,
                  content: stagedFile.content,
                  encoding: stagedFile.encoding,
                  datasetType,
                  vendorId: selectedVendorId || undefined,
                  presetId: selectedPresetId || undefined,
                  columnMap,
                  delimiter: inspectData?.delimiter || undefined,
                };
            const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/imports`, {
              method: 'POST',
              body: commitPayload,
            });
            const imported = res?.insertedRows ?? res?.rowsImported ?? res?.rowCount ?? res?.imported ?? 0;
            const labelName = stagedFile.filename;
            const hasMoreInArchive = stagedArchive && (
              (stagedArchive.kind === 'zip' && stagedArchive.members.length > 1) ||
              (stagedArchive.kind === 'xlsx' && stagedArchive.sheets.length > 1)
            );
            ctx.toast(
              hasMoreInArchive
                ? `Imported ${imported} row(s) from ${labelName}. Pick another file/sheet or click Clear File.`
                : `Imported ${imported} row(s) from ${labelName}.`,
              'success',
            );
            stagedFile = null;
            inspectData = null;
            mapping = {};
            if (!hasMoreInArchive && stagedArchive) {
              await clearStagedArchive({ silent: true });
            }
            await loadHistory();
            renderStepBody();
          } catch (err) {
            ctx.toast(err instanceof Error ? err.message : 'Import commit failed.', 'error');
          } finally {
            commitBtn.disabled = false;
          }
        },
      },
      'Commit Import',
    );

    const savePresetBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn--secondary btn--sm',
        onclick: async () => {
          const wsId = ctx.getWorkspaceId();
          const name = presetNameInput.value.trim();
          if (!wsId || !name) {
            ctx.toast('Enter a name for the custom mapping preset.', 'warning');
            return;
          }
          const columnMap = buildCanonicalColumnMap(mapping);
          try {
            await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/presets`, {
              method: 'POST',
              body: {
                name,
                datasetType,
                vendorId: selectedVendorId || null,
                columnMap,
                delimiter: inspectData?.delimiter || null,
              },
            });
            ctx.toast(`Saved custom preset "${name}".`, 'success');
            presetNameInput.value = '';
            await loadPresets();
          } catch (err) {
            ctx.toast(err instanceof Error ? err.message : 'Failed to save preset.', 'error');
          }
        },
      },
      'Save Custom Preset',
    );

    const sampleRows = Array.isArray(inspectData.sampleRows) ? inspectData.sampleRows.slice(0, 5) : [];

    return el(
      'div',
      { class: 'card mapper-card' },
      el(
        'div',
        { class: 'card-header' },
        el('h3', { class: 'card-title' }, `Column Mapping — ${stagedFile.filename}`),
        el(
          'div',
          { class: 'badge-row' },
          el('span', { class: 'badge badge--neutral mono' }, stagedFile.encoding),
          inspectData.format ? el('span', { class: 'badge badge--accent mono' }, inspectData.format) : null,
          rowTotal != null
            ? el('span', { class: 'badge badge--neutral tabular mono' }, `${rowTotal} rows`)
            : null,
        ),
      ),
      warnings.length > 0
        ? el(
            'ul',
            { class: 'warning-list', role: 'alert' },
            ...warnings.map((w) => el('li', {}, String(w))),
          )
        : null,
      headers.length === 0
        ? el(
            'p',
            { class: 'text-muted' },
            'Structured format detected (e.g. EDI-210 or pre-normalized JSON) — no header remapping required. Review and click Commit Import.',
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
                  el('th', { scope: 'col' }, 'Source Header'),
                  el('th', { scope: 'col' }, 'Sample Value'),
                  el('th', { scope: 'col' }, 'Map to Canonical Field'),
                ),
              ),
              el(
                'tbody',
                {},
                ...headers.map((header, idx) => {
                  const sel = el(
                    'select',
                    {
                      class: 'input input--sm',
                      'aria-label': `Map column ${header}`,
                      onchange: (e) => {
                        mapping[header] = e.target.value;
                      },
                    },
                    el('option', { value: '' }, '— Ignore column —'),
                    ...targetOptions.map((field) =>
                      el(
                        'option',
                        { value: field.key, selected: mapping[header] === field.key ? 'selected' : null },
                        field.required ? `${field.label} *` : field.label,
                      ),
                    ),
                  );
                  return el(
                    'tr',
                    {},
                    el('td', { class: 'mono font-medium' }, header),
                    el('td', { class: 'text-muted mono' }, sampleCell(inspectData, header, idx)),
                    el('td', {}, sel),
                  );
                }),
              ),
            ),
          ),
      sampleRows.length > 0 && headers.length > 0
        ? el(
            'details',
            { class: 'sample-preview' },
            el('summary', {}, `Preview first ${sampleRows.length} sample row(s)`),
            el(
              'div',
              { class: 'table-wrap' },
              el(
                'table',
                { class: 'data-table data-table--compact' },
                el('thead', {}, el('tr', {}, ...headers.map((h) => el('th', { scope: 'col', class: 'mono' }, h)))),
                el(
                  'tbody',
                  {},
                  ...sampleRows.map((row) =>
                    el(
                      'tr',
                      {},
                      ...headers.map((h, idx) =>
                        el('td', { class: 'mono' }, String((Array.isArray(row) ? row[idx] : row?.[h]) ?? '')),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,
      el(
        'div',
        { class: 'mapper-footer' },
        el('div', { class: 'preset-save-group' }, presetNameInput, savePresetBtn),
        el(
          'div',
          { class: 'btn-row' },
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--ghost',
              onclick: () => {
                if (stagedArchive && (stagedArchive.kind === 'zip' || stagedArchive.kind === 'xlsx')) {
                  stagedFile = null;
                  inspectData = null;
                  mapping = {};
                  renderStepBody();
                } else {
                  void clearStagedArchive();
                }
              },
            },
            'Cancel',
          ),
          commitBtn,
        ),
      ),
    );
  }

  /**
   * Render a drag-and-drop upload card for a given dataset type.
   * @param {string} datasetType
   * @param {string} title
   * @param {string} acceptHint
   * @returns {HTMLElement}
   */
  function renderDropzoneCard(datasetType, title, acceptHint) {
    const fileInput = el('input', {
      type: 'file',
      class: 'sr-only',
      id: `upload-${datasetType}`,
      accept: '.csv,.tsv,.txt,.json,.edi,.210,.x12,.zip,.xlsx',
      onchange: (e) => {
        const file = e.target.files?.[0];
        if (file) void handleFile(file, datasetType);
        e.target.value = '';
      },
    });

    const zone = el(
      'div',
      {
        class: 'dropzone',
        role: 'button',
        tabindex: '0',
        'aria-label': `Drop ${title} file or click to browse`,
        onclick: () => fileInput.click(),
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInput.click();
          }
        },
        ondragover: (e) => {
          e.preventDefault();
          zone.classList.add('is-dragover');
        },
        ondragleave: () => zone.classList.remove('is-dragover'),
        ondrop: (e) => {
          e.preventDefault();
          zone.classList.remove('is-dragover');
          const file = e.dataTransfer?.files?.[0];
          if (file) void handleFile(file, datasetType);
        },
      },
      el('div', { class: 'dropzone-title' }, isUploading ? 'Uploading & inspecting file…' : `Drop ${title} file here or click to browse`),
      el('div', { class: 'dropzone-hint' }, acceptHint),
      stagedFile
        ? el(
            'div',
            { class: 'badge badge--accent mono' },
            `Staged: ${stagedFile.filename} (${formatBytes(stagedFile.sizeBytes)}, ${stagedFile.encoding})`,
          )
        : (stagedArchive && (stagedArchive.kind === 'zip' || stagedArchive.kind === 'xlsx')
            ? el(
                'div',
                { class: 'badge badge--accent mono' },
                `Archive loaded: ${stagedArchive.filename} (${formatBytes(stagedArchive.sizeBytes)})`,
              )
            : null),
      fileInput,
    );

    const matchingPresets = presets.filter((p) => !p.datasetType || p.datasetType === datasetType);

    return el(
      'div',
      { class: 'card' },
      el('h2', { class: 'card-title' }, title),
      el(
        'div',
        { class: 'form-grid' },
        el(
          'div',
          { class: 'field' },
          el('label', { for: 'import-vendor', class: 'label' }, 'Vendor (optional)'),
          el(
            'select',
            {
              id: 'import-vendor',
              class: 'input',
              onchange: (e) => {
                selectedVendorId = e.target.value;
              },
            },
            el('option', { value: '' }, 'Auto-detect / Multi-vendor'),
            ...vendors.map((v) =>
              el('option', { value: v.id, selected: v.id === selectedVendorId ? 'selected' : null }, v.name),
            ),
          ),
        ),
        el(
          'div',
          { class: 'field' },
          el('label', { for: 'import-preset', class: 'label' }, 'Saved Preset (optional)'),
          el(
            'select',
            {
              id: 'import-preset',
              class: 'input',
              onchange: (e) => {
                selectedPresetId = e.target.value;
                const found = matchingPresets.find((p) => p.id === selectedPresetId);
                if (found?.columnMap && typeof found.columnMap === 'object' && inspectData) {
                  const headers = Array.isArray(inspectData.headers) ? inspectData.headers : [];
                  mapping = buildHeaderToCanonicalMap(headers, { columnMap: found.columnMap });
                  renderStepBody();
                } else if (found?.mapping && typeof found.mapping === 'object') {
                  mapping = { ...mapping, ...found.mapping };
                  if (inspectData) renderStepBody();
                }
              },
            },
            el('option', { value: '' }, 'Auto-detect / Manual mapping'),
            ...matchingPresets.map((p) =>
              el('option', { value: p.id, selected: p.id === selectedPresetId ? 'selected' : null }, p.name),
            ),
          ),
        ),
      ),
      zone,
    );
  }

  /**
   * Render Step 1 (Vendors), Step 2 (Reference Masters), or Step 3 (Invoices).
   */
  function renderStepBody() {
    clearEl(bodySlot);

    if (step === 1) {
      const nameInput = el('input', { id: 'ob-v-name', type: 'text', class: 'input', placeholder: 'e.g. UPS Parcel, FedEx, ShipBob 3PL', required: 'required' });
      const typeSelect = el(
        'select',
        { id: 'ob-v-type', class: 'input' },
        ...VENDOR_TYPES.map((t) => el('option', { value: t }, t.toUpperCase())),
      );
      const claimWinInput = el('input', { id: 'ob-v-win', type: 'number', min: '1', class: 'input mono', value: '15' });
      const mbgInput = el('input', { id: 'ob-v-mbg', type: 'checkbox' });

      bodySlot.appendChild(
        el(
          'div',
          { class: 'card' },
          el(
            'div',
            { class: 'card-header' },
            el('h2', { class: 'card-title' }, 'Step 1 — Configure Carriers & 3PL Vendors'),
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn--secondary btn--sm',
                onclick: () => {
                  step = 2;
                  activeDataset = 'rate_cards';
                  renderStepper();
                  renderStepBody();
                },
              },
              'Next: Reference Masters →',
            ),
          ),
          el(
            'form',
            {
              class: 'form-grid',
              onsubmit: async (e) => {
                e.preventDefault();
                const wsId = ctx.getWorkspaceId();
                if (!wsId || !nameInput.value.trim()) return;
                try {
                  await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/vendors`, {
                    method: 'POST',
                    body: {
                      name: nameInput.value.trim(),
                      vendorType: typeSelect.value,
                      claimWindowDays: Number(claimWinInput.value) || 15,
                      mbgWaived: Boolean(mbgInput.checked),
                    },
                  });
                  ctx.toast(`Added vendor "${nameInput.value.trim()}".`, 'success');
                  nameInput.value = '';
                  await loadVendors();
                  renderStepper();
                  renderStepBody();
                } catch (err) {
                  ctx.toast(err instanceof Error ? err.message : 'Failed to add vendor.', 'error');
                }
              },
            },
            el('div', { class: 'field' }, el('label', { for: 'ob-v-name', class: 'label' }, 'Vendor Name'), nameInput),
            el('div', { class: 'field' }, el('label', { for: 'ob-v-type', class: 'label' }, 'Vendor Type'), typeSelect),
            el('div', { class: 'field' }, el('label', { for: 'ob-v-win', class: 'label' }, 'Claim Window (days)'), claimWinInput),
            el(
              'div',
              { class: 'field field--checkbox' },
              el('label', { for: 'ob-v-mbg', class: 'checkbox-label' }, mbgInput, ' MBG Waived in Contract'),
            ),
            el('div', { class: 'field field--submit' }, el('button', { type: 'submit', class: 'btn btn--primary' }, 'Add Vendor')),
          ),
          vendors.length === 0
            ? el('p', { class: 'text-muted' }, 'No vendors added yet. Add at least one carrier or 3PL above.')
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
                      el('th', { scope: 'col' }, 'MBG Status'),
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
                        el('td', {}, v.mbgWaived ? 'Waived' : 'Active'),
                      ),
                    ),
                  ),
                ),
              ),
        ),
      );
      return;
    }

    if (step === 2) {
      bodySlot.appendChild(
        el(
          'div',
          { class: 'dataset-chips', role: 'tablist', 'aria-label': 'Reference master dataset type' },
          ...REF_DATASETS.map((ds) =>
            el(
              'button',
              {
                type: 'button',
                role: 'tab',
                class: `chip-btn ${activeDataset === ds.id ? 'is-active' : ''}`,
                'aria-selected': String(activeDataset === ds.id),
                onclick: () => {
                  activeDataset = ds.id;
                  stagedFile = null;
                  inspectData = null;
                  mapping = {};
                  renderStepBody();
                },
              },
              ds.label,
            ),
          ),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn--secondary btn--sm ml-auto',
              onclick: () => {
                step = 3;
                activeDataset = 'invoices';
                stagedFile = null;
                stagedArchive = null;
                inspectData = null;
                mapping = {};
                renderStepper();
                renderStepBody();
              },
            },
            'Next: Invoices →',
          ),
        ),
      );
      const label = REF_DATASETS.find((d) => d.id === activeDataset)?.label || activeDataset;
      bodySlot.appendChild(
        renderDropzoneCard(
          activeDataset,
          `Step 2 — Upload ${label}`,
          `Accepts CSV, TSV, JSON, Excel (.xlsx), or .zip archive. Max ${formatBytes(maxArchiveBytes)} (.zip/.xlsx).`,
        ),
      );
      const picker2 = renderArchivePicker(activeDataset);
      if (picker2) bodySlot.appendChild(picker2);
      if (inspectData) bodySlot.appendChild(renderColumnMapper(activeDataset));
      return;
    }

    // Step 3: Invoices
    bodySlot.appendChild(
      renderDropzoneCard(
        'invoices',
        'Step 3 — Upload Carrier / 3PL Invoices',
        `Accepts CSV, TSV, JSON, EDI-210, Excel (.xlsx), or .zip archive. Max ${formatBytes(maxArchiveBytes)} (.zip/.xlsx).`,
      ),
    );
    const picker3 = renderArchivePicker('invoices');
    if (picker3) bodySlot.appendChild(picker3);
    if (inspectData) bodySlot.appendChild(renderColumnMapper('invoices'));
  }

  /**
   * Render recent import batch history with Undo / Delete.
   */
  function renderHistory() {
    clearEl(historySlot);
    historySlot.appendChild(
      el(
        'section',
        { class: 'card', 'aria-label': 'Recent Import Batch History' },
        el(
          'div',
          { class: 'card-header' },
          el('h2', { class: 'card-title' }, 'Recent Import Batches'),
          el('span', { class: 'text-muted' }, `${batches.length} batch(es)`),
        ),
        batches.length === 0
          ? el('p', { class: 'text-muted' }, 'No import batches recorded yet.')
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
                    el('th', { scope: 'col' }, 'Dataset'),
                    el('th', { scope: 'col' }, 'Filename'),
                    el('th', { scope: 'col', class: 'num' }, 'Imported'),
                    el('th', { scope: 'col', class: 'num' }, 'Skipped'),
                    el('th', { scope: 'col' }, 'Date'),
                    el('th', { scope: 'col' }, 'Actions'),
                  ),
                ),
                el(
                  'tbody',
                  {},
                  ...batches.map((b) =>
                    el(
                      'tr',
                      {},
                      el('td', {}, el('span', { class: 'code-pill mono' }, b.datasetType)),
                      el('td', { class: 'mono' }, b.filename || b.id),
                      el('td', { class: 'num tabular mono' }, String(b.rowsImported ?? b.rowCount ?? 0)),
                      el('td', { class: 'num tabular mono' }, String(b.rowsSkipped ?? b.errorCount ?? 0)),
                      el('td', {}, formatDate(b.createdAt)),
                      el(
                        'td',
                        {},
                        el(
                          'button',
                          {
                            type: 'button',
                            class: 'btn btn--ghost btn--danger btn--sm',
                            onclick: () =>
                              ctx.openModal({
                                title: 'Undo / Delete Import Batch',
                                content: el(
                                  'div',
                                  {},
                                  el('p', {}, `Delete batch "${b.filename || b.id}" (${b.datasetType}) and roll back its imported records?`),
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
                                          const wsId = ctx.getWorkspaceId();
                                          if (!wsId) return;
                                          try {
                                            await apiFetch(
                                              `/api/workspaces/${encodeURIComponent(wsId)}/imports/${encodeURIComponent(b.id)}`,
                                              { method: 'DELETE' },
                                            );
                                            ctx.closeModal();
                                            ctx.toast('Import batch deleted.', 'success');
                                            await loadHistory();
                                            if (typeof ctx.refreshDashboard === 'function') void ctx.refreshDashboard();
                                          } catch (err) {
                                            ctx.toast(err instanceof Error ? err.message : 'Failed to delete batch.', 'error');
                                          }
                                        },
                                      },
                                      'Undo & Delete',
                                    ),
                                  ),
                                ),
                              }),
                          },
                          'Undo / Delete',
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

  async function loadVendors() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/vendors`).catch(() => ({ vendors: [] }));
    vendors = Array.isArray(res) ? res : Array.isArray(res?.vendors) ? res.vendors : [];
  }

  async function loadPresets() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/presets`).catch(() => ({ presets: [] }));
    presets = Array.isArray(res) ? res : Array.isArray(res?.presets) ? res.presets : [];
  }

  async function loadHistory() {
    const wsId = ctx.getWorkspaceId();
    if (!wsId) return;
    const res = await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/imports`).catch(() => ({ batches: [] }));
    batches = Array.isArray(res) ? res : Array.isArray(res?.batches) ? res.batches : Array.isArray(res?.imports) ? res.imports : [];
    if (!destroyed) renderHistory();
  }

  async function loadMetaLimits() {
    const meta = await apiFetch('/api/meta').catch(() => null);
    if (meta && Number.isFinite(Number(meta.maxUploadBytes)) && Number(meta.maxUploadBytes) > 0) {
      maxTextBytes = Number(meta.maxUploadBytes);
    }
    if (meta && Number.isFinite(Number(meta.maxArchiveBytes)) && Number(meta.maxArchiveBytes) > 0) {
      maxArchiveBytes = Number(meta.maxArchiveBytes);
    }
  }

  async function loadAll() {
    await loadMetaLimits();
    renderHeader();
    await Promise.all([loadVendors(), loadPresets(), loadHistory()]);
    if (destroyed) return;
    renderStepper();
    renderStepBody();
    renderAuditResult();
    renderHistory();
  }

  void loadAll();

  let lastWsId = ctx.getWorkspaceId();
  if (ctx.store && typeof ctx.store.subscribe === 'function') {
    unsub = ctx.store.subscribe(() => {
      const next = ctx.getWorkspaceId();
      if (next !== lastWsId) {
        lastWsId = next;
        stagedFile = null;
        inspectData = null;
        mapping = {};
        auditResult = null;
        void loadAll();
      }
    });
  }

  return () => {
    destroyed = true;
    if (typeof unsub === 'function') unsub();
  };
}
