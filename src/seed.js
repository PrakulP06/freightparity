/**
 * FreightParity — Synthetic Demo Workspace Seeder & Sample Fixture Loader
 *
 * Pure ESM, zero external dependencies. All seeded data is 100% synthetic
 * (`is_demo = 1`, labeled `SAMPLE — DEMO DATA`), uses dates relative to
 * `opts.asOfDate` (default `todayUtc()`) so CRITICAL/URGENT/SOON/OPEN claim
 * windows are always populated, and runs through the real `commitImport()` and
 * `runAuditEngine()` pipelines rather than inserting fake `audit_findings` rows.
 *
 * Matches docs/ARCHITECTURE.md §6 and §13.6.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from './config.js';
import { newId, nowIso, todayUtc, rowToObj, withTransaction } from './db.js';
import { commitImport } from './engine/core.js';
import { runAuditEngine } from './engine/rules.js';

const DEFAULT_SAMPLES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'samples',
);

const ALLOWED_SAMPLE_EXTS = new Set(['.csv', '.tsv', '.json', '.edi', '.txt', '.md']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Shift a UTC ISO date (`YYYY-MM-DD`) by an integer number of calendar days.
 * @param {string} isoDate
 * @param {number} deltaDays
 * @returns {string}
 */
function shiftUtcDate(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map((n) => Number.parseInt(n, 10));
  const ms = Date.UTC(y, m - 1, d) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Convert `YYYY-MM-DD` to compact `YYYYMMDD` for X12 EDI-210 segments.
 * @param {string} isoDate
 * @returns {string}
 */
function toCompactDate(isoDate) {
  return isoDate.replace(/-/g, '');
}

/**
 * Validate a calendar ISO date string, falling back to `todayUtc()` if omitted.
 * @param {string | undefined} raw
 * @returns {string}
 */
function resolveAsOfDate(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return todayUtc();
  }
  const value = String(raw).trim();
  if (!ISO_DATE_RE.test(value)) {
    throw new AppError('VALIDATION_ERROR', 400, 'asOfDate must use YYYY-MM-DD format.');
  }
  const [y, m, d] = value.split('-').map((n) => Number.parseInt(n, 10));
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y
    || check.getUTCMonth() + 1 !== m
    || check.getUTCDate() !== d
  ) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid calendar date: ${value}`);
  }
  return value;
}

/**
 * Serialize a matrix of values into strict RFC-4180 CSV text.
 * @param {string[]} headers
 * @param {Array<Array<string | number | null | undefined>>} rows
 * @returns {string}
 */
function toCsv(headers, rows) {
  const escapeCell = (value) => {
    if (value === null || value === undefined) {
      return '';
    }
    const str = String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Load all synthetic sample files from disk keyed by filename.
 * @param {string} [samplesDir]
 * @returns {Record<string, string>}
 */
export function loadSampleFilesFromDisk(samplesDir) {
  const resolvedDir = samplesDir ? path.resolve(samplesDir) : DEFAULT_SAMPLES_DIR;
  const entries = fs.readdirSync(resolvedDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && ALLOWED_SAMPLE_EXTS.has(path.extname(entry.name).toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));

  /** @type {Record<string, string>} */
  const files = {};
  for (const entry of entries) {
    files[entry.name] = fs.readFileSync(path.join(resolvedDir, entry.name), 'utf8');
  }
  return files;
}

/**
 * Delete all domain rows scoped strictly to a single demo workspace.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 */
function purgeWorkspaceDomainRows(db, workspaceId) {
  const orderedTables = [
    'audit_events',
    'dispute_packets',
    'audit_findings',
    'audit_runs',
    'invoice_lines',
    'invoices',
    'ltl_bols',
    'storage_snapshots',
    'wms_order_lines',
    'wms_orders',
    'address_book',
    'sku_master',
    'rate_card_tiers',
    'rate_cards',
    'import_batches',
    'mapping_presets',
    'vendors',
  ];
  for (const table of orderedTables) {
    db.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).run(workspaceId);
  }
}

/**
 * Collect current table counts and latest audit metrics for a workspace.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @returns {{ vendors: number, invoices: number, invoiceLines: number, findingsCount: number, totalVarianceCents: number, criticalCount: number }}
 */
function readWorkspaceSummary(db, workspaceId) {
  const vendors = Number(db.prepare('SELECT COUNT(*) AS c FROM vendors WHERE workspace_id = ?').get(workspaceId).c);
  const invoices = Number(db.prepare('SELECT COUNT(*) AS c FROM invoices WHERE workspace_id = ?').get(workspaceId).c);
  const invoiceLines = Number(db.prepare('SELECT COUNT(*) AS c FROM invoice_lines WHERE workspace_id = ?').get(workspaceId).c);
  const latestRun = rowToObj(
    db.prepare(
      'SELECT findings_count, total_variance_cents, critical_count FROM audit_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1',
    ).get(workspaceId),
  );
  return {
    vendors,
    invoices,
    invoiceLines,
    findingsCount: latestRun ? Number(latestRun.findings_count) : 0,
    totalVarianceCents: latestRun ? Number(latestRun.total_variance_cents) : 0,
    criticalCount: latestRun ? Number(latestRun.critical_count) : 0,
  };
}

/**
 * Insert the 3 synthetic demo vendors and return a code -> vendorId map.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} ts
 * @returns {Record<'UPS_US' | 'ACME_3PL' | 'APEX_LTL', string>}
 */
function insertDemoVendors(db, workspaceId, ts) {
  const insertStmt = db.prepare(`
    INSERT INTO vendors (
      id, workspace_id, code, name, vendor_type, payment_terms_days,
      dispute_window_days, mbg_window_days, damage_window_days, prepay_window_days,
      mbg_waived, dim_divisor, weight_tolerance_lb, weight_tolerance_pct,
      storage_billing_basis, require_accessorial_approval, active, notes,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsId = newId('vnd');
  insertStmt.run(
    upsId,
    workspaceId,
    'UPS_US',
    'UPS Small Parcel (Demo)',
    'parcel',
    30,
    180,
    15,
    60,
    14,
    0, // mbg_waived = 0 intentionally so PAR-MBG triggers in the synthetic demo workspace.
    166,
    0.5,
    2.0,
    'avg',
    1,
    1,
    'SAMPLE — DEMO DATA: Synthetic parcel carrier contract (MBG active, 166 in3/lb DIM divisor).',
    ts,
    ts,
  );

  const tplId = newId('vnd');
  insertStmt.run(
    tplId,
    workspaceId,
    'ACME_3PL',
    'Acme Fulfillment East 3PL (Demo)',
    '3pl',
    14,
    30,
    15,
    60,
    14,
    1,
    139,
    1.0,
    2.0,
    'avg',
    1,
    1,
    'SAMPLE — DEMO DATA: Synthetic East Coast 3PL warehouse (14-day pre-pay dispute window, average daily storage).',
    ts,
    ts,
  );

  const ltlId = newId('vnd');
  insertStmt.run(
    ltlId,
    workspaceId,
    'APEX_LTL',
    'Apex LTL Freight (Demo)',
    'ltl',
    30,
    180,
    15,
    60,
    14,
    1,
    139,
    10.0,
    2.0,
    'avg',
    1,
    1,
    'SAMPLE — DEMO DATA: Synthetic regional LTL carrier (signed BOL weight/NMFC verification, liftgate pre-approval required).',
    ts,
    ts,
  );

  return {
    UPS_US: upsId,
    ACME_3PL: tplId,
    APEX_LTL: ltlId,
  };
}

/**
 * Insert effective-dated synthetic rate cards and zone/weight/class tiers.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {Record<'UPS_US' | 'ACME_3PL' | 'APEX_LTL', string>} vendorIds
 * @param {string} asOfDate
 * @param {string} ts
 */
function insertDemoRateCards(db, workspaceId, vendorIds, asOfDate, ts) {
  const effectiveFrom = shiftUtcDate(asOfDate, -365);

  const insertCard = db.prepare(`
    INSERT INTO rate_cards (
      id, workspace_id, vendor_id, name, service_code, effective_from, effective_to,
      discount_pct, min_charge_cents, fuel_surcharge_pct, dim_divisor,
      accessorial_schedule_json, fee_schedule_json, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertTier = db.prepare(`
    INSERT INTO rate_card_tiers (
      id, rate_card_id, workspace_id, zone, min_weight_lb, max_weight_lb,
      base_rate_cents, per_lb_over_cents
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // --- UPS Ground ---
  const upsGroundId = newId('rc');
  insertCard.run(
    upsGroundId,
    workspaceId,
    vendorIds.UPS_US,
    'UPS Ground Commercial 2026 (Demo)',
    'GROUND',
    effectiveFrom,
    null,
    25.0,
    850,
    12.0,
    166,
    JSON.stringify({ RES: 495, DAS: 395, AHS: 1800, LIFT: 'EXCLUDED', INSIDE: 'EXCLUDED' }),
    '{}',
    'SAMPLE — DEMO DATA: 25% off list, $8.50 min, 12% fuel, 166 DIM divisor.',
    ts,
    ts,
  );

  const groundBands = [
    [0, 1, 1080, 0],
    [1, 5, 1360, 0],
    [5, 10, 1720, 0],
    [10, 20, 2240, 0],
    [20, 50, 3160, 0],
    [50, 150, 4800, 65],
  ];
  const zoneAdders = [
    ['2', -160],
    ['4', -60],
    ['5', 0],
    ['6', 180],
    ['8', 420],
  ];
  for (const [zone, adder] of zoneAdders) {
    for (const [minLb, maxLb, baseCents, perLbOver] of groundBands) {
      insertTier.run(newId('rct'), upsGroundId, workspaceId, zone, minLb, maxLb, baseCents + adder, perLbOver);
    }
  }

  // --- UPS 2nd Day Air (MBG Guaranteed) ---
  const ups2DayId = newId('rc');
  insertCard.run(
    ups2DayId,
    workspaceId,
    vendorIds.UPS_US,
    'UPS 2nd Day Air Guaranteed (Demo)',
    '2DAY',
    effectiveFrom,
    null,
    20.0,
    1600,
    12.0,
    166,
    JSON.stringify({ RES: 495, DAS: 395 }),
    '{}',
    'SAMPLE — DEMO DATA: MBG-eligible guaranteed 2-day air tariff.',
    ts,
    ts,
  );
  for (const [zone, adder] of zoneAdders) {
    insertTier.run(newId('rct'), ups2DayId, workspaceId, zone, 0, 5, 2800 + adder * 2, 0);
    insertTier.run(newId('rct'), ups2DayId, workspaceId, zone, 5, 15, 4600 + adder * 3, 0);
    insertTier.run(newId('rct'), ups2DayId, workspaceId, zone, 15, 50, 7900 + adder * 4, 120);
  }

  // --- Acme 3PL Standard Fulfillment & Storage Schedule ---
  const tplCardId = newId('rc');
  insertCard.run(
    tplCardId,
    workspaceId,
    vendorIds.ACME_3PL,
    'Acme 3PL East MSA Fee Schedule (Demo)',
    '3PL_STD',
    effectiveFrom,
    null,
    0.0,
    0,
    0.0,
    null,
    JSON.stringify({ PALLET_IN: 1200, RUSH: 'EXCLUDED', SPECIAL_HANDLING: 2500 }),
    JSON.stringify({
      BASE_PICK: 250,
      ADDITIONAL_PICK: 65,
      KIT_PICK: 325,
      PACK_BOX: 125,
      PALLET_STORAGE: 1800,
      BIN_STORAGE: 250,
      CUBIC_FT_STORAGE: 65,
      LABEL: 50,
      KITTING: 175,
      REWORK: 3500,
    }),
    'SAMPLE — DEMO DATA: $2.50 base pick, $0.65 addl pick, $3.25 kit pick, $18.00/pallet storage, $0.50/label VAS.',
    ts,
    ts,
  );
  insertTier.run(newId('rct'), tplCardId, workspaceId, 'ALL', 0, 99999, 250, 0);

  // --- Apex LTL FAK Tariff ---
  const ltlCardId = newId('rc');
  insertCard.run(
    ltlCardId,
    workspaceId,
    vendorIds.APEX_LTL,
    'Apex LTL FAK Regional Tariff (Demo)',
    'LTL_FAK',
    effectiveFrom,
    null,
    0.0,
    12500,
    18.0,
    null,
    JSON.stringify({
      LIFT: 6500,
      RES: 8500,
      INSIDE: 'EXCLUDED',
      LIMITED_ACCESS: 7500,
      APPT: 3500,
      REWEIGH_FEE: 'EXCLUDED',
      DETENTION: 4500,
    }),
    '{}',
    'SAMPLE — DEMO DATA: Regional LTL tariff; INSIDE delivery and REWEIGH_FEE excluded.',
    ts,
    ts,
  );

  const ltlClasses = [
    ['CLASS_55', 21500, 18],
    ['CLASS_70', 24500, 22],
    ['CLASS_85', 29800, 26],
    ['CLASS_92.5', 32800, 29],
    ['CLASS_100', 41500, 34],
    ['CLASS_125', 48900, 41],
    ['CLASS_150', 56200, 48],
    ['ALL', 24500, 22],
  ];
  for (const [cls, base500, perLb] of ltlClasses) {
    insertTier.run(newId('rct'), ltlCardId, workspaceId, cls, 0, 500, Math.max(12500, base500 - 4500), 0);
    insertTier.run(newId('rct'), ltlCardId, workspaceId, cls, 500, 1000, base500, perLb);
    insertTier.run(newId('rct'), ltlCardId, workspaceId, cls, 1000, 2000, base500 + 11500, perLb + 4);
    insertTier.run(newId('rct'), ltlCardId, workspaceId, cls, 2000, 5000, base500 + 26000, perLb + 8);
  }
}

/**
 * Build valid X12 EDI-210 interchange referencing BOL-7704 / PRO-990104.
 * Exercises the EDI-210 parser plus LTL-REWT (+190 lb over signed BOL) and ACC-LIFT.
 * @param {string} asOfDate
 * @returns {string}
 */
function buildDemoEdi210(asOfDate) {
  const invoiceDate = shiftUtcDate(asOfDate, -8);
  const shipDate = shiftUtcDate(asOfDate, -11);
  const isaDate = toCompactDate(invoiceDate).slice(2); // YYMMDD

  // Exact 106-char X12 ISA header (index 3='*', index 104=':', index 105='~').
  const isa = [
    'ISA',
    '00',
    '          ',
    '00',
    '          ',
    'ZZ',
    'APEXLTL'.padEnd(15, ' '),
    'ZZ',
    'HARBORPEAK'.padEnd(15, ' '),
    isaDate,
    '1200',
    'U',
    '00401',
    '000000001',
    '0',
    'P',
    ':',
  ].join('*') + '~';

  const gs = `GS*IM*APEXLTL*HARBORPEAK*${toCompactDate(invoiceDate)}*1200*1*X*004010~`;

  const stBody = [
    'ST*210*0001~',
    `B3**PRO-990104*INV-LTL-EDI-01*PP*L*${toCompactDate(invoiceDate)}*41000**${toCompactDate(shipDate)}**APLT~`,
    'N9*BM*BOL-7704~',
    'N1*SH*HarborPeak Outdoor Co~',
    'N3*100 Distribution Way~',
    'N4*Denver*CO*80216*US~',
    'N1*CN*Pacific Retail Distribution~',
    'N3*880 Harbor Boulevard~',
    'N4*Tacoma*WA*98421*US~',
    'LX*1~',
    'L0*1*1*PLT*790*L***1*PLT~',
    'L1*1*345.00*FL*34500****FREIGHT~',
    ['L7', '1', '', '', '', '', '', '70', ''].join('*') + '~',
    'LX*2~',
    'L0*2*1*PLT*790*L***1*PLT~',
    'L1*2*65.00*FL*6500*LGT***LIFTGATE DELIVERY~',
    'L3*790*L***41000~',
  ];

  const se = `SE*${stBody.length + 1}*0001~`;
  const ge = 'GE*1*1~';
  const iea = 'IEA*1*000000001~';

  return [isa, gs, ...stBody, se, ge, iea].join('\n') + '\n';
}

/**
 * Build all synthetic CSV/EDI datasets relative to `asOfDate`.
 * @param {string} asOfDate
 */
function buildDemoDatasets(asOfDate) {
  // --- 1. SKU Master (includes kit HP-KIT-CAMP with 3 component SKUs) ---
  const skuCsv = toCsv(
    ['sku', 'description', 'length_in', 'width_in', 'height_in', 'actual_weight_lb', 'is_kit', 'kit_component_count', 'kit_bom_json', 'pallet_slot_factor'],
    [
      ['HP-PACK-20L', 'HarborPeak Daypack 20L', 18, 12, 6, 2.4, 0, 0, '[]', 0.05],
      ['HP-TENT-2P', 'Trailhead Tent 2-Person', 22, 8, 8, 5.8, 0, 0, '[]', 0.12],
      ['HP-STOVE-PRO', 'Alpine Camp Stove Pro', 10, 8, 6, 3.2, 0, 0, '[]', 0.04],
      ['HP-MUG-TI', 'Titanium Camp Mug 450ml', 5, 5, 5, 0.4, 0, 0, '[]', 0.01],
      ['HP-COOLER-45', 'Insulated Hard Cooler 45QT', 26, 17, 16, 24.0, 0, 0, '[]', 0.25],
      [
        'HP-KIT-CAMP',
        'Weekend Camp Bundle Kit (3-piece pre-kitted)',
        24,
        14,
        10,
        9.4,
        1,
        3,
        JSON.stringify([
          { sku: 'HP-TENT-2P', qty: 1 },
          { sku: 'HP-STOVE-PRO', qty: 1 },
          { sku: 'HP-MUG-TI', qty: 1 },
        ]),
        0.15,
      ],
    ],
  );

  // --- 2. Address Book (4 verified COMMERCIAL_DOCK + 1 genuine RESIDENTIAL) ---
  const addressCsv = toCsv(
    ['company_name', 'street1', 'city', 'state', 'postal_code', 'country', 'address_type', 'has_liftgate_required', 'verification_source'],
    [
      ['Summit Gear Warehouse', '1450 Industrial Parkway', 'Columbus', 'OH', '43228', 'US', 'COMMERCIAL_DOCK', 0, 'wms_verified'],
      ['Pacific Retail Distribution', '880 Harbor Boulevard', 'Tacoma', 'WA', '98421', 'US', 'COMMERCIAL_DOCK', 0, 'bol_signed'],
      ['Northgate Sporting DC', '2100 Commerce Drive', 'Dallas', 'TX', '75234', 'US', 'COMMERCIAL_DOCK', 0, 'wms_verified'],
      ['Metro Field Supply', '625 Freight Way', 'Newark', 'NJ', '07105', 'US', 'COMMERCIAL_DOCK', 0, 'bol_signed'],
      ['Cedar Creek Outfitters', '412 Oak Street', 'Boulder', 'CO', '80302', 'US', 'RESIDENTIAL', 1, 'manual'],
    ],
  );

  // --- 3. WMS Orders (normal, cancelled, single-SKU, kit, split-dup, VAS work order) ---
  const wmsCsv = toCsv(
    ['order_id', 'work_order_ref', 'order_date', 'ship_date', 'status', 'line_count', 'unit_count', 'is_single_sku', 'has_kit', 'sku', 'qty', 'shipped_weight_lb', 'shipped_length_in', 'shipped_width_in', 'shipped_height_in'],
    [
      ['ORD-1001', '', shiftUtcDate(asOfDate, -14), shiftUtcDate(asOfDate, -13), 'SHIPPED', 1, 1, 1, 0, 'HP-PACK-20L', 1, 2.4, 18, 12, 6],
      ['ORD-1002', '', shiftUtcDate(asOfDate, -15), '', 'CANCELLED', 1, 1, 1, 0, 'HP-STOVE-PRO', 1, 3.2, 10, 8, 6],
      ['ORD-1003', '', shiftUtcDate(asOfDate, -14), shiftUtcDate(asOfDate, -13), 'SHIPPED', 1, 1, 1, 0, 'HP-TENT-2P', 1, 5.8, 22, 8, 8],
      ['ORD-1004', '', shiftUtcDate(asOfDate, -14), shiftUtcDate(asOfDate, -12), 'SHIPPED', 1, 10, 1, 1, 'HP-KIT-CAMP', 10, 94.0, 24, 14, 10],
      ['ORD-1005', '', shiftUtcDate(asOfDate, -14), shiftUtcDate(asOfDate, -12), 'SHIPPED', 1, 1, 1, 0, 'HP-PACK-20L', 1, 2.4, 18, 12, 6],
      ['ORD-1006', 'WO-501', shiftUtcDate(asOfDate, -16), shiftUtcDate(asOfDate, -11), 'VAS_COMPLETE', 1, 120, 1, 0, 'HP-MUG-TI', 120, 48.0, 20, 16, 12],
      ['ORD-1007', '', shiftUtcDate(asOfDate, -13), shiftUtcDate(asOfDate, -12), 'SHIPPED', 2, 2, 0, 0, 'HP-STOVE-PRO', 2, 6.4, 14, 10, 8],
    ],
  );

  // --- 4. Storage Snapshots (avg = 40 pallets, 110 bins) ---
  const storageCsv = toCsv(
    ['snapshot_date', 'sku', 'storage_unit', 'qty', 'work_order_ref'],
    [
      [shiftUtcDate(asOfDate, -38), '', 'PALLET', 42, ''],
      [shiftUtcDate(asOfDate, -24), '', 'PALLET', 40, ''],
      [shiftUtcDate(asOfDate, -11), '', 'PALLET', 38, ''],
      [shiftUtcDate(asOfDate, -38), '', 'BIN', 110, ''],
      [shiftUtcDate(asOfDate, -24), '', 'BIN', 115, ''],
      [shiftUtcDate(asOfDate, -11), '', 'BIN', 105, ''],
    ],
  );

  // --- 5. Signed LTL BOLs (density = weight / ((L*W*H)/1728) -> Class 70) ---
  const bolCsv = toCsv(
    ['bol_number', 'pro_number', 'ship_date', 'signed_weight_lb', 'length_in', 'width_in', 'height_in', 'pallet_count', 'nmfc_code', 'nmfc_class', 'authorized_accessorials'],
    [
      ['BOL-7701', 'PRO-990101', shiftUtcDate(asOfDate, -176), 640, 48, 40, 32, 1, '169000', '70', '[]'],
      ['BOL-7702', 'PRO-990102', shiftUtcDate(asOfDate, -21), 720, 48, 40, 36, 1, '169000', '70', '[]'],
      ['BOL-7703', 'PRO-990103', shiftUtcDate(asOfDate, -19), 580, 48, 40, 30, 1, '169000', '70', JSON.stringify(['LIFT'])],
      ['BOL-7704', 'PRO-990104', shiftUtcDate(asOfDate, -11), 600, 48, 40, 32, 1, '169000', '70', '[]'],
    ],
  );

  // --- 6. UPS Parcel Invoice CSV (DUP-001, PAR-RATE, PAR-MBG, PAR-DIM, ACC-RESI) ---
  // Window dates relative to asOfDate:
  //   PAR-MBG (15d window): invDate = asOf - 13d -> 2d left (CRITICAL)
  //   DUP-001 dup copy (180d window): invDate = asOf - 178d -> 2d left (CRITICAL)
  //   PAR-DIM (180d window): invDate = asOf - 168d -> 12d left (SOON)
  //   PAR-RATE & ACC-RESI (180d window): invDate = asOf - 10d -> 170d left (OPEN)
  const upsInvHeaders = [
    'invoice_number', 'invoice_date', 'due_date', 'tracking_number', 'order_id', 'sku',
    'ship_date', 'promised_delivery_date', 'actual_delivery_date', 'service_code', 'zone',
    'charge_type', 'charge_code', 'description', 'qty', 'billed_weight_lb',
    'billed_length_in', 'billed_width_in', 'billed_height_in', 'billed_dim_divisor',
    'dest_street1', 'dest_city', 'dest_state', 'dest_postal_code', 'dest_country',
    'base_amount', 'fuel_amount', 'billed_amount',
  ];
  const upsCsv = toCsv(upsInvHeaders, [
    // DUP-001 original (older invoice, clean base line)
    ['INV-UPS-HIST-01', shiftUtcDate(asOfDate, -179), shiftUtcDate(asOfDate, -149), '1Z999AA10000000101', 'ORD-9001', 'HP-COOLER-45', shiftUtcDate(asOfDate, -180), '', '', '2DAY', '6', 'FREIGHT', 'BASE', 'UPS 2nd Day Air multi-piece commercial shipment', 1, 43.0, 26, 17, 16, 166, '1450 Industrial Parkway', 'Columbus', 'OH', '43228', 'US', '258.48', '31.02', '289.50'],
    // DUP-001 duplicate copy (CRITICAL: 180 - 178 = 2d remaining!)
    ['INV-UPS-CRIT-01', shiftUtcDate(asOfDate, -178), shiftUtcDate(asOfDate, -148), '1Z999AA10000000101', 'ORD-9001', 'HP-COOLER-45', shiftUtcDate(asOfDate, -180), '', '', '2DAY', '6', 'FREIGHT', 'BASE', 'UPS 2nd Day Air duplicate billing', 1, 43.0, 26, 17, 16, 166, '1450 Industrial Parkway', 'Columbus', 'OH', '43228', 'US', '258.48', '31.02', '289.50'],
    // PAR-DIM #1 (SOON: 180 - 168 = 12d remaining; scanned 24x18x14 at div 139 = 44 lb vs SKU 18x12x6 at div 166 = 8 lb)
    ['INV-UPS-SOON-01', shiftUtcDate(asOfDate, -168), shiftUtcDate(asOfDate, -138), '1Z999AA10000000401', 'ORD-9012', 'HP-PACK-20L', shiftUtcDate(asOfDate, -169), '', '', 'GROUND', '5', 'FREIGHT', 'BASE', 'UPS Ground laser-scan DIM audit hit', 1, 44.0, 24, 18, 14, 139, '2100 Commerce Drive', 'Dallas', 'TX', '75234', 'US', '40.00', '4.80', '44.80'],
    // PAR-DIM #2 (SOON: 12d remaining; scanned 28x16x16 at div 139 = 52 lb vs SKU 22x8x8 at div 166 = 9 lb)
    ['INV-UPS-SOON-01', shiftUtcDate(asOfDate, -168), shiftUtcDate(asOfDate, -138), '1Z999AA10000000402', 'ORD-9013', 'HP-TENT-2P', shiftUtcDate(asOfDate, -169), '', '', 'GROUND', '5', 'FREIGHT', 'BASE', 'UPS Ground oversized carton DIM divisor 139 vs 166', 1, 52.0, 28, 16, 16, 139, '625 Freight Way', 'Newark', 'NJ', '07105', 'US', '61.07', '7.33', '68.40'],
    // PAR-MBG late guaranteed delivery (CRITICAL: 15 - 13 = 2d remaining; mbg_waived = 0!)
    ['INV-UPS-MBG-01', shiftUtcDate(asOfDate, -13), shiftUtcDate(asOfDate, 17), '1Z999AA10000000201', 'ORD-1007', 'HP-COOLER-45', shiftUtcDate(asOfDate, -17), shiftUtcDate(asOfDate, -15), shiftUtcDate(asOfDate, -13), '2DAY', '8', 'FREIGHT', 'BASE', 'UPS 2nd Day Air delivered 2 days past commitment', 1, 43.0, 26, 17, 16, 166, '880 Harbor Boulevard', 'Tacoma', 'WA', '98421', 'US', '195.00', '23.40', '218.40'],
    // PAR-RATE #1 (OPEN: 170d remaining; billed way above discounted 25% + 12% fuel rate card)
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000301', 'ORD-1001', 'HP-STOVE-PRO', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '5', 'FREIGHT', 'BASE', 'UPS Ground list-rate drift + excess fuel surcharge', 1, 4.0, 10, 8, 6, 166, '1450 Industrial Parkway', 'Columbus', 'OH', '43228', 'US', '82.00', '16.40', '98.40'],
    // PAR-RATE #2 (OPEN: 170d remaining; Zone 6 heavy cooler rate drift)
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000302', 'ORD-1008', 'HP-COOLER-45', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '6', 'FREIGHT', 'BASE', 'UPS Ground contract discount not applied', 1, 43.0, 26, 17, 16, 166, '880 Harbor Boulevard', 'Tacoma', 'WA', '98421', 'US', '145.00', '24.65', '169.65'],
    // ACC-RESI bogus residential surcharges on 4 verified COMMERCIAL_DOCK addresses (OPEN)
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000501', 'ORD-1001', 'HP-PACK-20L', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '5', 'ACCESSORIAL', 'RES', 'Residential Delivery Surcharge', 1, 3.0, 18, 12, 6, 166, '1450 Industrial Parkway', 'Columbus', 'OH', '43228', 'US', '0.00', '0.00', '6.45'],
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000502', 'ORD-1003', 'HP-TENT-2P', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '6', 'ACCESSORIAL', 'RES', 'Residential Delivery Surcharge', 1, 6.0, 22, 8, 8, 166, '880 Harbor Boulevard', 'Tacoma', 'WA', '98421', 'US', '0.00', '0.00', '6.45'],
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000503', 'ORD-1007', 'HP-STOVE-PRO', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '4', 'ACCESSORIAL', 'RES', 'Residential Delivery Surcharge', 1, 4.0, 10, 8, 6, 166, '2100 Commerce Drive', 'Dallas', 'TX', '75234', 'US', '0.00', '0.00', '6.45'],
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000504', 'ORD-1008', 'HP-COOLER-45', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '2', 'ACCESSORIAL', 'RES', 'Residential Delivery Surcharge', 1, 43.0, 26, 17, 16, 166, '625 Freight Way', 'Newark', 'NJ', '07105', 'US', '0.00', '0.00', '6.45'],
    // Clean baseline RES surcharge on verified RESIDENTIAL address (zero false positive!)
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000505', 'ORD-1009', 'HP-MUG-TI', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '5', 'ACCESSORIAL', 'RES', 'Residential Delivery Surcharge (Verified Residence)', 1, 1.0, 5, 5, 5, 166, '412 Oak Street', 'Boulder', 'CO', '80302', 'US', '0.00', '0.00', '4.95'],
    // Clean baseline freight line matching rate card (Zone 5, 0-1 lb -> min $8.50 + 12% fuel = $9.52)
    ['INV-UPS-OPEN-01', shiftUtcDate(asOfDate, -10), shiftUtcDate(asOfDate, 20), '1Z999AA10000000505', 'ORD-1009', 'HP-MUG-TI', shiftUtcDate(asOfDate, -12), '', '', 'GROUND', '5', 'FREIGHT', 'BASE', 'UPS Ground clean baseline shipment', 1, 1.0, 5, 5, 5, 166, '412 Oak Street', 'Boulder', 'CO', '80302', 'US', '8.50', '1.02', '9.52'],
  ]);

  // --- 7. Acme 3PL Invoice CSV (DUP-002, 3PL-PICK, 3PL-KIT, 3PL-STOR, 3PL-VAS) ---
  // Pre-pay window = 14d:
  //   INV-3PL-CRIT-01: asOf - 12d -> 2d left (CRITICAL)
  //   INV-3PL-URG-01:  asOf - 9d  -> 5d left (URGENT)
  //   INV-3PL-SOON-01: asOf - 4d  -> 10d left (SOON)
  const tplCsv = toCsv(
    ['invoice_number', 'invoice_date', 'due_date', 'order_id', 'work_order_ref', 'sku', 'ship_date', 'service_code', 'charge_type', 'charge_code', 'description', 'qty', 'storage_unit', 'billed_amount'],
    [
      // 3PL-PICK cancelled order billed as shipped (CRITICAL)
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1002', '', 'HP-STOVE-PRO', '', '3PL_STD', 'PICK_PACK', 'BASE_PICK', 'Cancelled order billed pick fee', 1, '', '38.50'],
      // 3PL-PICK single-SKU order billed extra ADDITIONAL_PICK (CRITICAL)
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1003', '', 'HP-TENT-2P', shiftUtcDate(asOfDate, -13), '3PL_STD', 'PICK_PACK', 'BASE_PICK', 'Single-SKU base pick', 1, '', '2.50'],
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1003', '', 'HP-TENT-2P', shiftUtcDate(asOfDate, -13), '3PL_STD', 'PICK_PACK', 'ADDITIONAL_PICK', 'Bogus additional pick on single-SKU order', 1, '', '42.00'],
      // 3PL-KIT parent + child component picks double-counted (CRITICAL)
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1004', '', 'HP-KIT-CAMP', shiftUtcDate(asOfDate, -12), '3PL_STD', 'KIT', 'KIT_PICK', 'Pre-assembled kit parent pick (10 kits)', 10, '', '32.50'],
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1004', '', 'HP-TENT-2P', shiftUtcDate(asOfDate, -12), '3PL_STD', 'PICK_PACK', 'BASE_PICK', 'Duplicate child component pick - Tent', 10, '', '25.00'],
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1004', '', 'HP-STOVE-PRO', shiftUtcDate(asOfDate, -12), '3PL_STD', 'PICK_PACK', 'BASE_PICK', 'Duplicate child component pick - Stove', 10, '', '25.00'],
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1004', '', 'HP-MUG-TI', shiftUtcDate(asOfDate, -12), '3PL_STD', 'PICK_PACK', 'BASE_PICK', 'Duplicate child component pick - Mug', 10, '', '25.00'],
      // DUP-002 original line (cleaned against ORD-1005)
      ['INV-3PL-CRIT-01', shiftUtcDate(asOfDate, -12), shiftUtcDate(asOfDate, 2), 'ORD-1005', '', 'HP-PACK-20L', shiftUtcDate(asOfDate, -12), '3PL_STD', 'PICK_PACK', 'BASE_PICK', 'Order fulfillment pick batch fee', 1, '', '65.00'],
      // Clean baseline authorized VAS with matching work order WO-501
      ['INV-3PL-URG-01', shiftUtcDate(asOfDate, -9), shiftUtcDate(asOfDate, 5), 'ORD-1006', 'WO-501', 'HP-MUG-TI', shiftUtcDate(asOfDate, -11), '3PL_STD', 'VAS', 'LABEL', 'Authorized polybag barcode labeling', 120, '', '60.00'],
      // 3PL-STOR over-billed pallets (65 billed vs 40 avg snapshot -> 25 * $18 = $450) (URGENT)
      ['INV-3PL-URG-01', shiftUtcDate(asOfDate, -9), shiftUtcDate(asOfDate, 5), '', '', '', '', '3PL_STD', 'STORAGE', 'PALLET_STORAGE', 'Monthly pallet storage (includes 25 exited pallets)', 65, 'PALLET', '1170.00'],
      // Clean baseline BIN storage (110 bins * $2.50 = $275)
      ['INV-3PL-URG-01', shiftUtcDate(asOfDate, -9), shiftUtcDate(asOfDate, 5), '', '', '', '', '3PL_STD', 'STORAGE', 'BIN_STORAGE', 'Monthly bin slot storage', 110, 'BIN', '275.00'],
      // 3PL-VAS ghost VAS missing work_order_ref (URGENT)
      ['INV-3PL-URG-01', shiftUtcDate(asOfDate, -9), shiftUtcDate(asOfDate, 5), '', '', 'HP-PACK-20L', '', '3PL_STD', 'VAS', 'LABEL', 'Ghost relabeling fee (no WMS work order)', 350, '', '175.00'],
      ['INV-3PL-URG-01', shiftUtcDate(asOfDate, -9), shiftUtcDate(asOfDate, 5), '', '', 'HP-TENT-2P', '', '3PL_STD', 'VAS', 'REWORK', 'Unmatched carton rework project (no work order)', 7, '', '245.00'],
      // DUP-002 split-invoice duplicate pick fee re-billed on a later invoice (SOON: 14 - 4 = 10d remaining!)
      ['INV-3PL-SOON-01', shiftUtcDate(asOfDate, -4), shiftUtcDate(asOfDate, 10), 'ORD-1005', '', 'HP-PACK-20L', shiftUtcDate(asOfDate, -12), '3PL_STD', 'PICK_PACK', 'BASE_PICK', 'Split-invoice duplicate fulfillment pick fee', 1, '', '65.00'],
    ],
  );

  // --- 8. Apex LTL Invoice CSV (LTL-REWT, LTL-CLSS, ACC-LIFT, ACC-AUTH) ---
  // Dispute window = 180d:
  //   INV-LTL-URG-01:  asOf - 174d -> 6d left (URGENT)
  //   INV-LTL-OPEN-01: asOf - 18d  -> 162d left (OPEN)
  const ltlCsv = toCsv(
    ['invoice_number', 'invoice_date', 'due_date', 'pro_number', 'bol_number', 'ship_date', 'service_code', 'charge_type', 'charge_code', 'description', 'qty', 'billed_weight_lb', 'billed_nmfc_class', 'dest_street1', 'dest_city', 'dest_state', 'dest_postal_code', 'dest_country', 'billed_amount'],
    [
      // LTL-REWT post-delivery re-weigh (+185 lb over signed BOL 640 lb) (URGENT: 6d left!)
      ['INV-LTL-URG-01', shiftUtcDate(asOfDate, -174), shiftUtcDate(asOfDate, -144), 'PRO-990101', 'BOL-7701', shiftUtcDate(asOfDate, -176), 'LTL_FAK', 'FREIGHT', 'BASE', 'LTL freight re-weighed from 640 lb to 825 lb', 1, 825, '70', '1450 Industrial Parkway', 'Columbus', 'OH', '43228', 'US', '468.00'],
      // LTL-CLSS NMFC re-class 70 -> 100 vs signed BOL & 18.0 pcf density (OPEN)
      ['INV-LTL-OPEN-01', shiftUtcDate(asOfDate, -18), shiftUtcDate(asOfDate, 12), 'PRO-990102', 'BOL-7702', shiftUtcDate(asOfDate, -21), 'LTL_FAK', 'FREIGHT', 'BASE', 'LTL freight re-classed from NMFC 70 to 100', 1, 720, '100', '880 Harbor Boulevard', 'Tacoma', 'WA', '98421', 'US', '415.00'],
      // ACC-LIFT unauthorized liftgate surcharge on commercial dock BOL-7702 (OPEN)
      ['INV-LTL-OPEN-01', shiftUtcDate(asOfDate, -18), shiftUtcDate(asOfDate, 12), 'PRO-990102', 'BOL-7702', shiftUtcDate(asOfDate, -21), 'LTL_FAK', 'ACCESSORIAL', 'LIFT', 'Liftgate Delivery (not authorized on BOL)', 1, 720, '70', '880 Harbor Boulevard', 'Tacoma', 'WA', '98421', 'US', '65.00'],
      // ACC-AUTH excluded INSIDE delivery surcharge (OPEN)
      ['INV-LTL-OPEN-01', shiftUtcDate(asOfDate, -18), shiftUtcDate(asOfDate, 12), 'PRO-990102', 'BOL-7702', shiftUtcDate(asOfDate, -21), 'LTL_FAK', 'ACCESSORIAL', 'INSIDE', 'Inside Delivery (EXCLUDED by contract)', 1, 720, '70', '880 Harbor Boulevard', 'Tacoma', 'WA', '98421', 'US', '125.00'],
      // ACC-AUTH over-cap APPT fee ($85 billed vs $35 schedule cap) on BOL-7703 (OPEN)
      ['INV-LTL-OPEN-01', shiftUtcDate(asOfDate, -18), shiftUtcDate(asOfDate, 12), 'PRO-990103', 'BOL-7703', shiftUtcDate(asOfDate, -19), 'LTL_FAK', 'ACCESSORIAL', 'APPT', 'Delivery Appointment Fee (over $35 cap)', 1, 580, '70', '2100 Commerce Drive', 'Dallas', 'TX', '75234', 'US', '85.00'],
      // Clean baseline authorized LIFT surcharge on BOL-7703 (zero false positive!)
      ['INV-LTL-OPEN-01', shiftUtcDate(asOfDate, -18), shiftUtcDate(asOfDate, 12), 'PRO-990103', 'BOL-7703', shiftUtcDate(asOfDate, -19), 'LTL_FAK', 'ACCESSORIAL', 'LIFT', 'Authorized Liftgate Delivery per BOL-7703', 1, 580, '70', '2100 Commerce Drive', 'Dallas', 'TX', '75234', 'US', '65.00'],
      // Clean baseline freight line on BOL-7703
      ['INV-LTL-OPEN-01', shiftUtcDate(asOfDate, -18), shiftUtcDate(asOfDate, 12), 'PRO-990103', 'BOL-7703', shiftUtcDate(asOfDate, -19), 'LTL_FAK', 'FREIGHT', 'BASE', 'LTL freight clean baseline', 1, 580, '70', '2100 Commerce Drive', 'Dallas', 'TX', '75234', 'US', '245.00'],
    ],
  );

  // --- 9. Apex LTL X12 EDI-210 Interchange (LTL-REWT + ACC-LIFT on BOL-7704) ---
  const ltlEdi = buildDemoEdi210(asOfDate);

  return { skuCsv, addressCsv, wmsCsv, storageCsv, bolCsv, upsCsv, tplCsv, ltlCsv, ltlEdi };
}

/**
 * Seed (or idempotently return / reset) a 100% synthetic demo workspace (`is_demo = 1`)
 * by ingesting synthetic CSV & EDI-210 fixtures through `commitImport()` and executing
 * the live 9-rule engine via `runAuditEngine()`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 * @param {{
 *   workspaceId?: string,
 *   slug?: string,
 *   name?: string,
 *   asOfDate?: string,
 *   resetExisting?: boolean,
 * }} [opts={}]
 * @returns {{
 *   workspaceId: string,
 *   slug: string,
 *   summary: {
 *     vendors: number,
 *     invoices: number,
 *     invoiceLines: number,
 *     findingsCount: number,
 *     totalVarianceCents: number,
 *     criticalCount: number,
 *   }
 * }}
 */
export function seedDemoWorkspace(db, userId, opts = {}) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
  if (!userId || typeof userId !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, 'userId is required to seed a demo workspace.');
  }

  const asOfDate = resolveAsOfDate(opts.asOfDate);
  const slug = String(opts.slug || 'demo-harborpeak').trim() || 'demo-harborpeak';
  const name = String(opts.name || 'HarborPeak Outdoor Co. (SAMPLE — DEMO DATA)').trim();
  const resetExisting = Boolean(opts.resetExisting);
  const ts = nowIso();

  const existing = opts.workspaceId
    ? rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ? AND owner_user_id = ?').get(opts.workspaceId, userId))
    : rowToObj(db.prepare('SELECT * FROM workspaces WHERE owner_user_id = ? AND slug = ?').get(userId, slug));

  if (existing && existing.is_demo !== 1) {
    throw new AppError('DEMO_ONLY_ACTION', 403, 'Cannot seed or reset a non-demo workspace.');
  }

  if (existing && !resetExisting) {
    const summary = readWorkspaceSummary(db, existing.id);
    if (summary.vendors > 0 && summary.invoices > 0) {
      return {
        workspaceId: existing.id,
        slug: existing.slug,
        summary,
      };
    }
  }

  const workspaceId = existing ? existing.id : (opts.workspaceId || newId('ws'));
  const brandingJson = JSON.stringify({
    companyName: 'HarborPeak Outdoor Co.',
    accentHex: '#0D5C4B',
    footerNote: 'SAMPLE — DEMO DATA — Synthetic FreightParity demo ledger.',
  });

  const vendorIds = withTransaction(db, () => {
    if (existing) {
      purgeWorkspaceDomainRows(db, workspaceId);
      db.prepare(`
        UPDATE workspaces
        SET name = ?, slug = ?, is_demo = 1, default_tolerance_cents = 5,
            critical_window_days = 3, urgent_window_days = 7, soon_window_days = 14,
            monthly_freight_spend_cents = 1480000, benchmark_contingency_pct = 40.0,
            branding_json = ?, updated_at = ?
        WHERE id = ? AND owner_user_id = ?
      `).run(name, slug, brandingJson, ts, workspaceId, userId);
    } else {
      db.prepare(`
        INSERT INTO workspaces (
          id, owner_user_id, slug, name, currency, is_demo,
          default_tolerance_cents, critical_window_days, urgent_window_days, soon_window_days,
          monthly_freight_spend_cents, benchmark_contingency_pct, branding_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'USD', 1, 5, 3, 7, 14, 1480000, 40.0, ?, ?, ?)
      `).run(workspaceId, userId, slug, name, brandingJson, ts, ts);
    }

    const ids = insertDemoVendors(db, workspaceId, ts);
    insertDemoRateCards(db, workspaceId, ids, asOfDate, ts);
    return ids;
  });

  const datasets = buildDemoDatasets(asOfDate);

  // Run all reference masters and invoices through the real ingestion pipeline.
  commitImport(db, {
    workspaceId,
    vendorId: null,
    datasetType: 'skus',
    content: datasets.skuCsv,
    filename: 'demo_sku_master.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: null,
    datasetType: 'addresses',
    content: datasets.addressCsv,
    filename: 'demo_address_book.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: vendorIds.ACME_3PL,
    datasetType: 'wms_orders',
    content: datasets.wmsCsv,
    filename: 'demo_wms_orders.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: vendorIds.ACME_3PL,
    datasetType: 'storage_snapshots',
    content: datasets.storageCsv,
    filename: 'demo_storage_snapshots.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: vendorIds.APEX_LTL,
    datasetType: 'ltl_bols',
    content: datasets.bolCsv,
    filename: 'demo_ltl_bols.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: vendorIds.UPS_US,
    datasetType: 'invoices',
    content: datasets.upsCsv,
    filename: 'demo_invoice_ups.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: vendorIds.ACME_3PL,
    datasetType: 'invoices',
    content: datasets.tplCsv,
    filename: 'demo_invoice_3pl.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: vendorIds.APEX_LTL,
    datasetType: 'invoices',
    content: datasets.ltlCsv,
    filename: 'demo_invoice_ltl.csv',
    format: 'csv',
  });

  commitImport(db, {
    workspaceId,
    vendorId: vendorIds.APEX_LTL,
    datasetType: 'invoices',
    content: datasets.ltlEdi,
    filename: 'demo_invoice_ltl.edi',
    format: 'edi210',
  });

  // Execute the real 9-rule deterministic audit engine (no pre-baked fake findings).
  const auditResult = runAuditEngine(db, workspaceId, {
    asOfDate,
    toleranceCents: 5,
    preserveDispositions: false,
  });

  db.prepare(`
    INSERT INTO audit_events (id, workspace_id, user_id, action, entity_type, entity_id, meta_json, created_at)
    VALUES (?, ?, ?, 'workspace.demo_seeded', 'workspace', ?, ?, ?)
  `).run(
    newId('evt'),
    workspaceId,
    userId,
    workspaceId,
    JSON.stringify({
      isDemo: true,
      asOfDate,
      resetExisting,
      findingsCount: auditResult.findingsCount,
      totalVarianceCents: auditResult.totalVarianceCents,
      criticalCount: auditResult.criticalCount,
    }),
    nowIso(),
  );

  return {
    workspaceId,
    slug,
    summary: readWorkspaceSummary(db, workspaceId),
  };
}
