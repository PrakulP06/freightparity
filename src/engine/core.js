/**
 * FreightParity — Multi-Format Ingestion, Normalization, Presets & Import Pipeline
 *
 * Pure ESM, zero external runtime dependencies. Uses Node.js built-ins only
 * (node:crypto) plus sibling modules ../config.js and ../db.js.
 *
 * Matches docs/ARCHITECTURE.md §7.2 and docs/DOMAIN_ENGINE.md §3.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import readline from 'node:readline';
import { Transform } from 'node:stream';
import { AppError } from '../config.js';
import { MAX_UPLOAD_BYTES_DEFAULT } from '../contracts.js';
import { newId, nowIso, rowToObj, rowsToArr, withTransaction } from '../db.js';

const MAX_BYTES = MAX_UPLOAD_BYTES_DEFAULT; // 10 MiB hard guard
const MAX_ROWS = 500_000;
const MAX_CELL_CHARS = 102_400; // 100 KB per cell
const MAX_JSON_DEPTH = 16;
const MAX_EDI_SEGMENTS = 200_000;

const VALID_DATASET_TYPES = new Set([
  'invoices',
  'rate_cards',
  'skus',
  'addresses',
  'wms_orders',
  'storage_snapshots',
  'ltl_bols',
]);

const VALID_FORMATS = new Set(['csv', 'tsv', 'json', 'edi210']);
const VALID_VENDOR_TYPES = new Set(['parcel', 'ltl', '3pl', 'reference']);
const VALID_CHARGE_TYPES = new Set([
  'FREIGHT',
  'ACCESSORIAL',
  'FUEL',
  'PICK_PACK',
  'KIT',
  'STORAGE',
  'VAS',
  'TAX',
  'OTHER',
]);
const VALID_STORAGE_UNITS = new Set(['PALLET', 'BIN', 'CUBIC_FT']);
const VALID_ADDRESS_TYPES = new Set(['COMMERCIAL_DOCK', 'RESIDENTIAL', 'LIMITED_ACCESS', 'UNKNOWN']);
const VALID_WMS_STATUSES = new Set(['SHIPPED', 'CANCELLED', 'VOID', 'PENDING', 'VAS_COMPLETE']);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NULL_PLACEHOLDERS = new Set(['', '-', '--', 'n/a', 'na', 'null', 'none', '#n/a', '#ref!', '#value!', '#div/0!', '#name?']);

const PRESET_CODE_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/i;
const EXCEL_TEXT_WRAP_RE = /^="([A-Za-z0-9._\-\s/+]+)"$/;
const SCI_NOTATION_RE = /^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/;
const FOOTER_ROW_RE = /^(grand\s*total|sub\s*-?\s*total|total|page\s+\d+\s+of\s+\d+|end\s+of\s+report)\b/i;

const VALID_NMFC_CLASSES = new Set([
  '50', '55', '60', '65', '70', '77.5', '85', '92.5', '100',
  '110', '125', '150', '175', '200', '250', '300', '400', '500',
]);

const JSON_ENVELOPE_KEYS = [
  'rows',
  'data',
  'lines',
  'invoices',
  'records',
  'items',
  'orders',
  'shipments',
  'bols',
  'snapshots',
];

const MONTH_NAME_MAP = Object.freeze({
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
});

const US_STATE_CODES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID',
  'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO',
  'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA',
  'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'PR',
  'VI', 'GU', 'AS', 'MP',
]);

const US_STATE_NAME_MAP = Object.freeze({
  ALABAMA: 'AL', ALASKA: 'AK', ARIZONA: 'AZ', ARKANSAS: 'AR', CALIFORNIA: 'CA',
  COLORADO: 'CO', CONNECTICUT: 'CT', DELAWARE: 'DE', 'DISTRICT OF COLUMBIA': 'DC',
  FLORIDA: 'FL', GEORGIA: 'GA', HAWAII: 'HI', IDAHO: 'ID', ILLINOIS: 'IL',
  INDIANA: 'IN', IOWA: 'IA', KANSAS: 'KS', KENTUCKY: 'KY', LOUISIANA: 'LA',
  MAINE: 'ME', MARYLAND: 'MD', MASSACHUSETTS: 'MA', MICHIGAN: 'MI', MINNESOTA: 'MN',
  MISSISSIPPI: 'MS', MISSOURI: 'MO', MONTANA: 'MT', NEBRASKA: 'NE', NEVADA: 'NV',
  'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ', 'NEW MEXICO': 'NM', 'NEW YORK': 'NY',
  'NORTH CAROLINA': 'NC', 'NORTH DAKOTA': 'ND', OHIO: 'OH', OKLAHOMA: 'OK',
  OREGON: 'OR', PENNSYLVANIA: 'PA', 'RHODE ISLAND': 'RI', 'SOUTH CAROLINA': 'SC',
  'SOUTH DAKOTA': 'SD', TENNESSEE: 'TN', TEXAS: 'TX', UTAH: 'UT', VERMONT: 'VT',
  VIRGINIA: 'VA', WASHINGTON: 'WA', 'WEST VIRGINIA': 'WV', WISCONSIN: 'WI',
  WYOMING: 'WY', 'PUERTO RICO': 'PR',
});

const DIRECTIONAL_MAP = Object.freeze({
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
});

const STREET_TOKEN_MAP = Object.freeze({
  STREET: 'ST', STR: 'ST',
  AVENUE: 'AVE', AV: 'AVE', AVEN: 'AVE',
  BOULEVARD: 'BLVD', BOUL: 'BLVD', BLVD: 'BLVD',
  DRIVE: 'DR', DRV: 'DR',
  ROAD: 'RD',
  LANE: 'LN',
  COURT: 'CT', CRT: 'CT',
  CIRCLE: 'CIR', CIRC: 'CIR',
  PARKWAY: 'PKWY', PKY: 'PKWY', PRKWY: 'PKWY',
  HIGHWAY: 'HWY', HGHWY: 'HWY',
  EXPRESSWAY: 'EXPY', EXPWY: 'EXPY',
  FREEWAY: 'FWY',
  TURNPIKE: 'TPKE', TRNPK: 'TPKE',
  PLACE: 'PL',
  TERRACE: 'TER', TERR: 'TER',
  TRAIL: 'TRL',
  SQUARE: 'SQ', SQR: 'SQ',
  CROSSING: 'XING',
  CENTER: 'CTR', CENTRE: 'CTR',
  BUILDING: 'BLDG',
  SUITE: 'STE', SUIT: 'STE',
  APARTMENT: 'APT', APMT: 'APT',
  FLOOR: 'FL', FLR: 'FL',
  ROOM: 'RM',
  DEPARTMENT: 'DEPT',
  MOUNT: 'MT',
  ALLEY: 'ALY',
  PLAZA: 'PLZ',
  POINT: 'PT',
  RIDGE: 'RDG',
  VIEW: 'VW',
  WAY: 'WAY',
});

const HEADER_SYNONYM_MAP = Object.freeze({
  wt: 'weight', wgt: 'weight',
  qty: 'quantity', qnty: 'quantity',
  inv: 'invoice', invc: 'invoice',
  dt: 'date',
  chg: 'charge', chrg: 'charge',
  amt: 'amount',
  trk: 'tracking', trkg: 'tracking', awb: 'tracking', waybill: 'tracking',
  resi: 'residential', resid: 'residential',
  comm: 'commercial',
  acc: 'accessorial', access: 'accessorial',
  dim: 'dimension', dims: 'dimension',
  cust: 'customer',
  addr: 'address',
  svc: 'service', serv: 'service',
  orig: 'origin',
  dest: 'destination', rcpt: 'destination', recv: 'destination', receiver: 'destination', recipient: 'destination',
  uom: 'unit of measure',
  num: 'number', no: 'number',
  desc: 'description',
  ref: 'reference',
  plt: 'pallet', plts: 'pallet',
  clss: 'class', cls: 'class',
  pkg: 'package',
  ord: 'order',
  del: 'delivery', deliv: 'delivery',
  bldg: 'building',
  zip: 'postal',
  fsc: 'fuel',
  disc: 'discount',
  tot: 'total',
  len: 'length',
  wid: 'width',
  hgt: 'height',
  prov: 'state', province: 'state',
});

/**
 * Recursively freeze an object graph.
 * @template T
 * @param {T} obj
 * @returns {Readonly<T>}
 */
function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

/**
 * All 13 built-in vendor & reference mapping presets (6 required + 7 companion).
 * Matches docs/ARCHITECTURE.md §7.2 and docs/DOMAIN_ENGINE.md §3.7.
 */
export const BUILTIN_PRESETS = deepFreeze([
  {
    id: 'sys_ups_billing_center',
    workspaceId: null,
    code: 'ups_billing_center',
    name: 'UPS Billing Center (CSV)',
    vendorType: 'parcel',
    datasetType: 'invoices',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      invoiceNumber: 'Invoice Number',
      invoiceDate: 'Invoice Date',
      trackingOrPro: 'Tracking Number',
      orderId: 'Reference Number 1',
      shipDate: 'Shipment Date',
      promisedDeliveryDate: 'Guaranteed Delivery Date',
      actualDeliveryDate: 'Delivery Date',
      serviceCode: 'Charge Classification Code',
      zone: 'Zone',
      description: 'Charge Description',
      chargeCode: 'Charge Description',
      qty: 'Quantity',
      billedWeightLb: 'Billed Weight',
      billedLengthIn: 'Length',
      billedWidthIn: 'Width',
      billedHeightIn: 'Height',
      billedDimDivisor: 'Dim Divisor',
      destStreet1: 'Receiver Address Line 1',
      destCity: 'Receiver City',
      destState: 'Receiver State',
      destPostalCode: 'Receiver Postal Code',
      destCountry: 'Receiver Country',
      baseAmount: 'Published Charge',
      incentiveAmount: 'Incentive Amount',
      billedAmount: 'Net Amount',
    },
    isSystem: true,
  },
  {
    id: 'sys_fedex_billing_online',
    workspaceId: null,
    code: 'fedex_billing_online',
    name: 'FedEx Billing Online (CSV)',
    vendorType: 'parcel',
    datasetType: 'invoices',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      invoiceNumber: 'Invoice Number',
      invoiceDate: 'Invoice Date',
      trackingOrPro: 'Express or Ground Tracking ID',
      orderId: 'Original Customer Reference',
      shipDate: 'Shipment Date',
      actualDeliveryDate: 'POD Delivery Date',
      serviceCode: 'Service Type',
      zone: 'Zone Code',
      billedWeightLb: 'Rated Weight Amount',
      billedLengthIn: 'Dim Length',
      billedWidthIn: 'Dim Width',
      billedHeightIn: 'Dim Height',
      billedDimDivisor: 'Dim Divisor',
      destStreet1: 'Recipient Address Line 1',
      destCity: 'Recipient City',
      destState: 'Recipient State',
      destPostalCode: 'Recipient Zip Code',
      destCountry: 'Recipient Country/Territory',
      baseAmount: 'Transportation Charge Amount',
      billedAmount: 'Net Charge Amount',
      description: 'Tracking ID Charge Description',
      chargeCode: 'Tracking ID Charge Description',
    },
    isSystem: true,
  },
  {
    id: 'sys_shopify_fulfillment',
    workspaceId: null,
    code: 'shopify_fulfillment',
    name: 'Shopify Orders / Fulfillment Export (CSV)',
    vendorType: '3pl',
    datasetType: 'wms_orders',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      orderId: 'Name',
      orderDate: 'Created at',
      shipDate: 'Fulfilled at',
      status: 'Fulfillment Status',
      cancelledAt: 'Cancelled at',
      sku: 'Lineitem sku',
      qty: 'Lineitem quantity',
      destStreet1: 'Shipping Street',
      destCity: 'Shipping City',
      destState: 'Shipping Province',
      destPostalCode: 'Shipping Zip',
      destCountry: 'Shipping Country',
    },
    isSystem: true,
  },
  {
    id: 'sys_shipstation_shipments',
    workspaceId: null,
    code: 'shipstation_shipments',
    name: 'ShipStation Shipments Export (CSV)',
    vendorType: 'parcel',
    datasetType: 'wms_orders',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      orderId: 'Order #',
      orderDate: 'Order Date',
      shipDate: 'Ship Date',
      status: 'Order Status',
      sku: 'Item SKU',
      qty: 'Item Qty',
      shippedWeightLb: 'Weight',
      dimensions: 'Dimensions',
      destStreet1: 'Ship To Address 1',
      destCity: 'Ship To City',
      destState: 'Ship To State',
      destPostalCode: 'Ship To Postal Code',
      destCountry: 'Ship To Country',
    },
    isSystem: true,
  },
  {
    id: 'sys_generic_3pl_invoice',
    workspaceId: null,
    code: 'generic_3pl_invoice',
    name: 'Generic 3PL Fulfillment Invoice (CSV)',
    vendorType: '3pl',
    datasetType: 'invoices',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      invoiceNumber: 'invoice_number',
      invoiceDate: 'invoice_date',
      dueDate: 'due_date',
      orderId: 'order_id',
      workOrderRef: 'work_order_ref',
      sku: 'sku',
      shipDate: 'ship_date',
      serviceCode: 'service_code',
      chargeType: 'charge_type',
      chargeCode: 'charge_code',
      description: 'description',
      qty: 'qty',
      storageUnit: 'storage_unit',
      billedAmount: 'billed_amount',
    },
    isSystem: true,
  },
  {
    id: 'sys_generic_ltl_invoice',
    workspaceId: null,
    code: 'generic_ltl_invoice',
    name: 'Generic LTL Carrier Invoice (CSV)',
    vendorType: 'ltl',
    datasetType: 'invoices',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      invoiceNumber: 'invoice_number',
      invoiceDate: 'invoice_date',
      dueDate: 'due_date',
      trackingOrPro: 'pro_number',
      bolNumber: 'bol_number',
      shipDate: 'ship_date',
      serviceCode: 'service_code',
      chargeType: 'charge_type',
      chargeCode: 'charge_code',
      description: 'description',
      qty: 'qty',
      billedWeightLb: 'billed_weight_lb',
      billedNmfcClass: 'billed_nmfc_class',
      destStreet1: 'dest_street1',
      destCity: 'dest_city',
      destState: 'dest_state',
      destPostalCode: 'dest_postal_code',
      destCountry: 'dest_country',
      billedAmount: 'billed_amount',
    },
    isSystem: true,
  },
  {
    id: 'sys_generic_3pl_wms_orders',
    workspaceId: null,
    code: 'generic_3pl_wms_orders',
    name: 'Generic 3PL WMS Orders (CSV)',
    vendorType: '3pl',
    datasetType: 'wms_orders',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      orderId: 'order_id',
      workOrderRef: 'work_order_ref',
      orderDate: 'order_date',
      shipDate: 'ship_date',
      status: 'status',
      lineCount: 'line_count',
      unitCount: 'unit_count',
      isSingleSku: 'is_single_sku',
      hasKit: 'has_kit',
      sku: 'sku',
      qty: 'qty',
      shippedWeightLb: 'shipped_weight_lb',
      shippedLengthIn: 'shipped_length_in',
      shippedWidthIn: 'shipped_width_in',
      shippedHeightIn: 'shipped_height_in',
    },
    isSystem: true,
  },
  {
    id: 'sys_generic_3pl_storage',
    workspaceId: null,
    code: 'generic_3pl_storage',
    name: 'Generic 3PL Storage Snapshots (CSV)',
    vendorType: '3pl',
    datasetType: 'storage_snapshots',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      snapshotDate: 'snapshot_date',
      sku: 'sku',
      storageUnit: 'storage_unit',
      qty: 'qty',
      workOrderRef: 'work_order_ref',
    },
    isSystem: true,
  },
  {
    id: 'sys_generic_ltl_bol',
    workspaceId: null,
    code: 'generic_ltl_bol',
    name: 'Generic Signed LTL BOL Register (CSV)',
    vendorType: 'ltl',
    datasetType: 'ltl_bols',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      bolNumber: 'bol_number',
      proNumber: 'pro_number',
      shipDate: 'ship_date',
      signedWeightLb: 'signed_weight_lb',
      lengthIn: 'length_in',
      widthIn: 'width_in',
      heightIn: 'height_in',
      palletCount: 'pallet_count',
      nmfcCode: 'nmfc_code',
      nmfcClass: 'nmfc_class',
      authorizedAccessorials: 'authorized_accessorials',
    },
    isSystem: true,
  },
  {
    id: 'sys_rate_card_csv',
    workspaceId: null,
    code: 'rate_card_csv',
    name: 'Contract Rate Card & Tiers (CSV)',
    vendorType: 'reference',
    datasetType: 'rate_cards',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      vendorCode: 'vendor_code',
      name: 'name',
      serviceCode: 'service_code',
      effectiveFrom: 'effective_from',
      effectiveTo: 'effective_to',
      discountPct: 'discount_pct',
      minCharge: 'min_charge',
      fuelSurchargePct: 'fuel_surcharge_pct',
      dimDivisor: 'dim_divisor',
      zone: 'zone',
      minWeightLb: 'min_weight_lb',
      maxWeightLb: 'max_weight_lb',
      baseRate: 'base_rate',
      perLbOver: 'per_lb_over',
      accessorialScheduleJson: 'accessorial_schedule_json',
      feeScheduleJson: 'fee_schedule_json',
      notes: 'notes',
    },
    isSystem: true,
  },
  {
    id: 'sys_sku_master_csv',
    workspaceId: null,
    code: 'sku_master_csv',
    name: 'SKU Box & Kit BOM Master (CSV)',
    vendorType: 'reference',
    datasetType: 'skus',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      sku: 'sku',
      description: 'description',
      lengthIn: 'length_in',
      widthIn: 'width_in',
      heightIn: 'height_in',
      actualWeightLb: 'actual_weight_lb',
      isKit: 'is_kit',
      kitComponentCount: 'kit_component_count',
      kitBomJson: 'kit_bom_json',
      palletSlotFactor: 'pallet_slot_factor',
      effectiveFrom: 'effective_from',
      effectiveTo: 'effective_to',
    },
    isSystem: true,
  },
  {
    id: 'sys_address_book_csv',
    workspaceId: null,
    code: 'address_book_csv',
    name: 'Verified Address Book (CSV)',
    vendorType: 'reference',
    datasetType: 'addresses',
    format: 'csv',
    skipRows: 0,
    columnMap: {
      companyName: 'company_name',
      street1: 'street1',
      city: 'city',
      state: 'state',
      postalCode: 'postal_code',
      country: 'country',
      addressType: 'address_type',
      hasLiftgateRequired: 'has_liftgate_required',
      verificationSource: 'verification_source',
    },
    isSystem: true,
  },
  {
    id: 'sys_edi_210_default',
    workspaceId: null,
    code: 'edi_210_default',
    name: 'ANSI X12 EDI-210 Freight Invoice (v004010)',
    vendorType: 'ltl',
    datasetType: 'invoices',
    format: 'edi210',
    skipRows: 0,
    columnMap: {
      invoiceNumber: 'invoice_number',
      invoiceDate: 'invoice_date',
      shipDate: 'ship_date',
      promisedDeliveryDate: 'promised_delivery_date',
      actualDeliveryDate: 'actual_delivery_date',
      trackingOrPro: 'tracking_or_pro',
      bolNumber: 'bol_number',
      orderId: 'order_id',
      workOrderRef: 'work_order_ref',
      serviceCode: 'service_code',
      chargeType: 'charge_type',
      chargeCode: 'charge_code',
      description: 'description',
      qty: 'qty',
      billedWeightLb: 'billed_weight_lb',
      billedNmfcClass: 'billed_nmfc_class',
      destStreet1: 'dest_street1',
      destCity: 'dest_city',
      destState: 'dest_state',
      destPostalCode: 'dest_postal_code',
      destCountry: 'dest_country',
      billedAmount: 'billed_amount',
    },
    isSystem: true,
  },
]);

/**
 * Canonical field definitions and matching aliases for all 7 dataset types.
 */
const CANONICAL_FIELDS_BY_DATASET = deepFreeze({
  invoices: [
    { key: 'invoiceNumber', label: 'Invoice Number', required: true, aliases: ['invoice_number', 'invoice #', 'invoice no', 'inv number', 'inv #', 'invoice num', 'invoice'] },
    { key: 'invoiceDate', label: 'Invoice Date', required: true, aliases: ['invoice_date', 'inv date', 'bill date', 'statement date', 'date'] },
    { key: 'dueDate', label: 'Due Date', required: false, aliases: ['due_date', 'payment due', 'net due date'] },
    { key: 'trackingOrPro', label: 'Tracking / PRO #', required: false, aliases: ['tracking_or_pro', 'tracking_number', 'tracking number', 'pro_number', 'pro number', 'pro #', 'express or ground tracking id', 'tracking id', 'tracking', 'pro', 'awb', 'waybill'] },
    { key: 'bolNumber', label: 'BOL Number', required: false, aliases: ['bol_number', 'bol #', 'bill of lading', 'bol', 'lading number'] },
    { key: 'orderId', label: 'Order ID', required: false, aliases: ['order_id', 'order #', 'order number', 'reference number 1', 'original customer reference', 'customer reference', 'order ref', 'order'] },
    { key: 'workOrderRef', label: 'Work Order Ref', required: false, aliases: ['work_order_ref', 'work order', 'work order #', 'wo #', 'wo ref', 'vas ref', 'project ref'] },
    { key: 'sku', label: 'SKU', required: false, aliases: ['sku', 'item sku', 'item code', 'product sku', 'part number'] },
    { key: 'shipDate', label: 'Ship Date', required: false, aliases: ['ship_date', 'shipment date', 'pickup date', 'shipped date', 'manifest date'] },
    { key: 'promisedDeliveryDate', label: 'Promised Delivery Date', required: false, aliases: ['promised_delivery_date', 'guaranteed delivery date', 'committed delivery date', 'scheduled delivery date', 'expected delivery date'] },
    { key: 'actualDeliveryDate', label: 'Actual Delivery Date', required: false, aliases: ['actual_delivery_date', 'delivery date', 'pod delivery date', 'delivered date'] },
    { key: 'serviceCode', label: 'Service Code', required: false, aliases: ['service_code', 'service type', 'service level', 'service', 'charge classification code', 'mode'] },
    { key: 'zone', label: 'Zone', required: false, aliases: ['zone', 'zone code', 'shipping zone', 'tariff zone'] },
    { key: 'chargeType', label: 'Charge Type', required: false, aliases: ['charge_type', 'fee category', 'line type', 'category'] },
    { key: 'chargeCode', label: 'Charge Code', required: false, aliases: ['charge_code', 'fee code', 'fee type', 'accessorial code', 'tracking id charge description', 'special charge code'] },
    { key: 'description', label: 'Description', required: false, aliases: ['description', 'charge description', 'line description', 'memo', 'notes', 'item description'] },
    { key: 'qty', label: 'Quantity', required: false, aliases: ['qty', 'quantity', 'units', 'count', 'billed qty', 'billed quantity', 'pieces'] },
    { key: 'billedWeightLb', label: 'Billed Weight (lb)', required: false, aliases: ['billed_weight_lb', 'billed weight', 'rated weight amount', 'rated weight', 'chargeable weight', 'weight lb', 'weight'] },
    { key: 'billedLengthIn', label: 'Billed Length (in)', required: false, aliases: ['billed_length_in', 'dim length', 'length in', 'length'] },
    { key: 'billedWidthIn', label: 'Billed Width (in)', required: false, aliases: ['billed_width_in', 'dim width', 'width in', 'width'] },
    { key: 'billedHeightIn', label: 'Billed Height (in)', required: false, aliases: ['billed_height_in', 'dim height', 'height in', 'height'] },
    { key: 'dimensions', label: 'Dimensions (LxWxH)', required: false, aliases: ['dimensions', 'dims', 'package dimensions', 'box dimensions'] },
    { key: 'billedDimDivisor', label: 'DIM Divisor', required: false, aliases: ['billed_dim_divisor', 'dim divisor', 'divisor'] },
    { key: 'billedNmfcClass', label: 'Billed NMFC Class', required: false, aliases: ['billed_nmfc_class', 'billed class', 'nmfc class', 'freight class', 'class'] },
    { key: 'storageUnit', label: 'Storage Unit', required: false, aliases: ['storage_unit', 'storage uom', 'unit type'] },
    { key: 'destStreet1', label: 'Dest Street 1', required: false, aliases: ['dest_street1', 'receiver address line 1', 'recipient address line 1', 'ship to address 1', 'consignee street', 'destination address', 'street1', 'street'] },
    { key: 'destCity', label: 'Dest City', required: false, aliases: ['dest_city', 'receiver city', 'recipient city', 'ship to city', 'consignee city', 'city'] },
    { key: 'destState', label: 'Dest State', required: false, aliases: ['dest_state', 'receiver state', 'recipient state', 'ship to state', 'consignee state', 'state', 'province'] },
    { key: 'destPostalCode', label: 'Dest Postal Code', required: false, aliases: ['dest_postal_code', 'receiver postal code', 'recipient zip code', 'ship to postal code', 'dest zip', 'zip code', 'postal code', 'zip'] },
    { key: 'destCountry', label: 'Dest Country', required: false, aliases: ['dest_country', 'receiver country', 'recipient country/territory', 'ship to country', 'country'] },
    { key: 'baseAmount', label: 'Base Charge Amount', required: false, aliases: ['base_amount', 'base_charge', 'base charge', 'published charge', 'transportation charge amount', 'freight charge'] },
    { key: 'fuelAmount', label: 'Fuel Charge Amount', required: false, aliases: ['fuel_amount', 'fuel_charge', 'fuel charge', 'fuel surcharge'] },
    { key: 'incentiveAmount', label: 'Incentive / Discount Amount', required: false, aliases: ['incentive_amount', 'incentive amount', 'discount amount', 'rebate amount'] },
    { key: 'billedAmount', label: 'Billed Amount', required: true, aliases: ['billed_amount', 'net amount', 'net charge amount', 'total amount', 'extended amount', 'charge amount', 'amount', 'total charge', 'total'] },
    { key: 'billedCents', label: 'Billed Cents (Integer)', required: false, aliases: ['billed_cents'] },
    { key: 'currency', label: 'Currency (ISO)', required: false, aliases: ['currency', 'currency_code', 'currency code', 'curr', 'ccy'] },
  ],
  rate_cards: [
    { key: 'vendorCode', label: 'Vendor Code', required: false, aliases: ['vendor_code', 'vendor', 'carrier code', 'carrier'] },
    { key: 'name', label: 'Rate Card Name', required: false, aliases: ['name', 'rate card name', 'tariff name', 'schedule name'] },
    { key: 'serviceCode', label: 'Service Code', required: true, aliases: ['service_code', 'service', 'service level', 'service type'] },
    { key: 'effectiveFrom', label: 'Effective From', required: true, aliases: ['effective_from', 'start date', 'valid from', 'effective date'] },
    { key: 'effectiveTo', label: 'Effective To', required: false, aliases: ['effective_to', 'end date', 'valid to', 'expiration date'] },
    { key: 'discountPct', label: 'Discount %', required: false, aliases: ['discount_pct', 'discount percent', 'discount'] },
    { key: 'minCharge', label: 'Min Charge', required: false, aliases: ['min_charge', 'minimum charge', 'min charge'] },
    { key: 'minChargeCents', label: 'Min Charge (Cents)', required: false, aliases: ['min_charge_cents'] },
    { key: 'fuelSurchargePct', label: 'Fuel Surcharge %', required: false, aliases: ['fuel_surcharge_pct', 'fuel pct', 'fsc pct', 'fuel %'] },
    { key: 'dimDivisor', label: 'DIM Divisor', required: false, aliases: ['dim_divisor', 'divisor'] },
    { key: 'zone', label: 'Zone / Class', required: false, aliases: ['zone', 'zone code', 'class', 'freight class', 'rate zone'] },
    { key: 'minWeightLb', label: 'Min Weight (lb)', required: false, aliases: ['min_weight_lb', 'min weight', 'weight min', 'wt min', 'from weight'] },
    { key: 'maxWeightLb', label: 'Max Weight (lb)', required: false, aliases: ['max_weight_lb', 'max weight', 'weight max', 'wt max', 'to weight'] },
    { key: 'baseRate', label: 'Base Rate', required: false, aliases: ['base_rate', 'rate', 'list rate', 'flat rate', 'tier rate'] },
    { key: 'baseRateCents', label: 'Base Rate (Cents)', required: false, aliases: ['base_rate_cents'] },
    { key: 'perLbOver', label: 'Per-Lb Over Rate', required: false, aliases: ['per_lb_over', 'additional lb rate', 'overweight rate'] },
    { key: 'perLbOverCents', label: 'Per-Lb Over (Cents)', required: false, aliases: ['per_lb_over_cents'] },
    { key: 'accessorialScheduleJson', label: 'Accessorial Schedule JSON', required: false, aliases: ['accessorial_schedule_json', 'accessorial schedule'] },
    { key: 'feeScheduleJson', label: 'Fee Schedule JSON', required: false, aliases: ['fee_schedule_json', 'fee schedule'] },
    { key: 'feeCode', label: 'Fee Code', required: false, aliases: ['fee_code', 'charge_code', 'charge code'] },
    { key: 'notes', label: 'Notes', required: false, aliases: ['notes', 'description', 'comments'] },
  ],
  skus: [
    { key: 'sku', label: 'SKU', required: true, aliases: ['sku', 'item sku', 'product sku', 'item code', 'part number'] },
    { key: 'description', label: 'Description', required: false, aliases: ['description', 'item name', 'title', 'product name'] },
    { key: 'lengthIn', label: 'Length (in)', required: true, aliases: ['length_in', 'length', 'len', 'box length'] },
    { key: 'widthIn', label: 'Width (in)', required: true, aliases: ['width_in', 'width', 'wid', 'box width'] },
    { key: 'heightIn', label: 'Height (in)', required: true, aliases: ['height_in', 'height', 'hgt', 'box height'] },
    { key: 'dimensions', label: 'Dimensions (LxWxH)', required: false, aliases: ['dimensions', 'dims', 'box dimensions'] },
    { key: 'actualWeightLb', label: 'Actual Weight (lb)', required: true, aliases: ['actual_weight_lb', 'actual weight', 'weight_lb', 'weight', 'unit weight'] },
    { key: 'isKit', label: 'Is Kit', required: false, aliases: ['is_kit', 'kit', 'is bundle', 'bundle'] },
    { key: 'kitComponentCount', label: 'Kit Component Count', required: false, aliases: ['kit_component_count', 'component count', 'bom count'] },
    { key: 'kitBomJson', label: 'Kit BOM JSON', required: false, aliases: ['kit_bom_json', 'kit bom', 'bom', 'components'] },
    { key: 'palletSlotFactor', label: 'Pallet Slot Factor', required: false, aliases: ['pallet_slot_factor', 'pallet factor', 'slots per unit'] },
    { key: 'effectiveFrom', label: 'Effective From', required: false, aliases: ['effective_from', 'start date'] },
    { key: 'effectiveTo', label: 'Effective To', required: false, aliases: ['effective_to', 'end date'] },
  ],
  addresses: [
    { key: 'companyName', label: 'Company Name', required: false, aliases: ['company_name', 'company', 'consignee', 'location name', 'name'] },
    { key: 'street1', label: 'Street Address', required: true, aliases: ['street1', 'street', 'address', 'address 1', 'address line 1', 'street address'] },
    { key: 'city', label: 'City', required: true, aliases: ['city', 'town'] },
    { key: 'state', label: 'State', required: true, aliases: ['state', 'province', 'region', 'st'] },
    { key: 'postalCode', label: 'Postal Code', required: true, aliases: ['postal_code', 'zip', 'zip code', 'postal'] },
    { key: 'country', label: 'Country', required: false, aliases: ['country', 'country code'] },
    { key: 'addressType', label: 'Address Type', required: true, aliases: ['address_type', 'type', 'location type', 'classification', 'dock type'] },
    { key: 'hasLiftgateRequired', label: 'Liftgate Required', required: false, aliases: ['has_liftgate_required', 'liftgate required', 'needs liftgate', 'liftgate'] },
    { key: 'verificationSource', label: 'Verification Source', required: false, aliases: ['verification_source', 'source', 'verified by'] },
  ],
  wms_orders: [
    { key: 'orderId', label: 'Order ID', required: true, aliases: ['order_id', 'order #', 'order number', 'name', 'wms order id', 'order'] },
    { key: 'workOrderRef', label: 'Work Order Ref', required: false, aliases: ['work_order_ref', 'work order', 'wo #', 'wo ref', 'po #'] },
    { key: 'orderDate', label: 'Order Date', required: true, aliases: ['order_date', 'created at', 'placed date', 'date'] },
    { key: 'shipDate', label: 'Ship Date', required: false, aliases: ['ship_date', 'fulfilled at', 'shipped date', 'dispatch date'] },
    { key: 'cancelledAt', label: 'Cancelled At', required: false, aliases: ['cancelled_at', 'cancelled at', 'canceled at', 'void date'] },
    { key: 'status', label: 'Status', required: false, aliases: ['status', 'order status', 'fulfillment status', 'wms status'] },
    { key: 'lineCount', label: 'Line Count', required: false, aliases: ['line_count', 'lines', 'distinct skus', 'sku count'] },
    { key: 'unitCount', label: 'Unit Count', required: false, aliases: ['unit_count', 'total units', 'units'] },
    { key: 'isSingleSku', label: 'Is Single SKU', required: false, aliases: ['is_single_sku', 'single sku'] },
    { key: 'hasKit', label: 'Has Kit', required: false, aliases: ['has_kit', 'kit order', 'contains kit'] },
    { key: 'sku', label: 'SKU', required: false, aliases: ['sku', 'lineitem sku', 'item sku', 'product sku'] },
    { key: 'qty', label: 'Quantity', required: false, aliases: ['qty', 'quantity', 'lineitem quantity', 'item qty'] },
    { key: 'shippedWeightLb', label: 'Shipped Weight (lb)', required: false, aliases: ['shipped_weight_lb', 'weight', 'shipped weight', 'actual weight'] },
    { key: 'shippedLengthIn', label: 'Shipped Length (in)', required: false, aliases: ['shipped_length_in', 'length'] },
    { key: 'shippedWidthIn', label: 'Shipped Width (in)', required: false, aliases: ['shipped_width_in', 'width'] },
    { key: 'shippedHeightIn', label: 'Shipped Height (in)', required: false, aliases: ['shipped_height_in', 'height'] },
    { key: 'dimensions', label: 'Dimensions (LxWxH)', required: false, aliases: ['dimensions', 'dims', 'box dimensions'] },
  ],
  storage_snapshots: [
    { key: 'snapshotDate', label: 'Snapshot Date', required: true, aliases: ['snapshot_date', 'date', 'as of date', 'count date', 'period date'] },
    { key: 'sku', label: 'SKU', required: false, aliases: ['sku', 'item sku', 'product'] },
    { key: 'storageUnit', label: 'Storage Unit', required: false, aliases: ['storage_unit', 'unit', 'unit type', 'uom', 'storage type'] },
    { key: 'qty', label: 'Quantity', required: false, aliases: ['qty', 'quantity', 'count', 'on hand', 'occupied'] },
    { key: 'pallets', label: 'Pallets (Wide)', required: false, aliases: ['pallets', 'pallet count', 'pallet qty'] },
    { key: 'bins', label: 'Bins (Wide)', required: false, aliases: ['bins', 'bin count', 'bin qty'] },
    { key: 'cubicFeet', label: 'Cubic Feet (Wide)', required: false, aliases: ['cubic_feet', 'cubic ft', 'cu ft', 'cuft'] },
    { key: 'workOrderRef', label: 'Work Order Ref', required: false, aliases: ['work_order_ref', 'work order', 'wo ref'] },
  ],
  ltl_bols: [
    { key: 'bolNumber', label: 'BOL Number', required: true, aliases: ['bol_number', 'bol #', 'bill of lading', 'bol'] },
    { key: 'proNumber', label: 'PRO Number', required: false, aliases: ['pro_number', 'pro #', 'carrier pro', 'pro'] },
    { key: 'shipDate', label: 'Ship Date', required: true, aliases: ['ship_date', 'pickup date', 'date'] },
    { key: 'signedWeightLb', label: 'Signed Weight (lb)', required: true, aliases: ['signed_weight_lb', 'total weight', 'bol weight', 'signed weight', 'original weight', 'weight'] },
    { key: 'lengthIn', label: 'Length (in)', required: false, aliases: ['length_in', 'length'] },
    { key: 'widthIn', label: 'Width (in)', required: false, aliases: ['width_in', 'width'] },
    { key: 'heightIn', label: 'Height (in)', required: false, aliases: ['height_in', 'height'] },
    { key: 'dimensions', label: 'Pallet Dimensions', required: false, aliases: ['pallet dimensions', 'dimensions', 'dims'] },
    { key: 'palletCount', label: 'Pallet Count', required: false, aliases: ['pallet_count', 'pallets', 'hu count', 'handling units'] },
    { key: 'nmfcCode', label: 'NMFC Code', required: false, aliases: ['nmfc_code', 'nmfc', 'nmfc #'] },
    { key: 'nmfcClass', label: 'NMFC Class', required: false, aliases: ['nmfc_class', 'freight class', 'class', 'bol class'] },
    { key: 'authorizedAccessorials', label: 'Authorized Accessorials', required: false, aliases: ['authorized_accessorials', 'authorized accessorials json', 'approved accessorials', 'accessorials'] },
    { key: 'destStreet1', label: 'Dest Street 1', required: false, aliases: ['dest_street1', 'street1', 'consignee street', 'destination street'] },
    { key: 'destCity', label: 'Dest City', required: false, aliases: ['dest_city', 'city', 'consignee city'] },
    { key: 'destState', label: 'Dest State', required: false, aliases: ['dest_state', 'state', 'consignee state'] },
    { key: 'destPostalCode', label: 'Dest Postal Code', required: false, aliases: ['dest_postal_code', 'postal_code', 'zip', 'consignee zip'] },
    { key: 'destCountry', label: 'Dest Country', required: false, aliases: ['dest_country', 'country'] },
  ],
});

/**
 * Exact normalized charge code synonym dictionary -> { chargeCode, chargeType }.
 */
const CHARGE_CODE_EXACT_MAP = deepFreeze({
  // Freight / Base
  BASE: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  FREIGHT: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  FRT: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  LHC: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  LINEHAUL: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  'LINE HAUL': { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  MIN: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  TRANSPORTATION: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  'TRANSPORTATION CHARGE': { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  'PUBLISHED CHARGE': { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  'NET CHARGE': { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  'BASE FREIGHT': { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  'FREIGHT CHARGE': { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  SHIPPING: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  GROUND: { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  '2DAY': { chargeCode: 'BASE', chargeType: 'FREIGHT' },
  NEXTDAY: { chargeCode: 'BASE', chargeType: 'FREIGHT' },

  // Fuel
  FUEL: { chargeCode: 'FUEL', chargeType: 'FUEL' },
  FSC: { chargeCode: 'FUEL', chargeType: 'FUEL' },
  FUE: { chargeCode: 'FUEL', chargeType: 'FUEL' },
  FS1: { chargeCode: 'FUEL', chargeType: 'FUEL' },
  FSP: { chargeCode: 'FUEL', chargeType: 'FUEL' },
  '405': { chargeCode: 'FUEL', chargeType: 'FUEL' },
  'FUEL SURCHARGE': { chargeCode: 'FUEL', chargeType: 'FUEL' },
  'FUEL CHARGE': { chargeCode: 'FUEL', chargeType: 'FUEL' },

  // Residential
  RES: { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  RSD: { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  RD: { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  RDL: { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  RESI: { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  RESIDENTIAL: { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  'RESIDENTIAL SURCHARGE': { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  'RESIDENTIAL DELIVERY': { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  'RESIDENTIAL DELIVERY SURCHARGE': { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },
  'HOME DELIVERY': { chargeCode: 'RES', chargeType: 'ACCESSORIAL' },

  // Liftgate
  LIFT: { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  LGT: { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  LFT: { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  LGD: { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  LGP: { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  LG: { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  LIFTGATE: { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  'LIFT GATE': { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  'LIFTGATE DELIVERY': { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  'LIFTGATE SERVICE': { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },
  'LIFTGATE PICKUP': { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' },

  // Limited access
  'LIMITED ACCESS': { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' },
  'LIMITED ACCESS DELIVERY': { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' },
  LMD: { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' },
  LTD: { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' },
  LAD: { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' },
  LAP: { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' },
  LA: { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' },

  // Inside delivery
  INSIDE: { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' },
  IND: { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' },
  INP: { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' },
  INS: { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' },
  ID: { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' },
  'INSIDE DELIVERY': { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' },
  'INSIDE PICKUP': { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' },

  // Delivery area / extended / remote
  DAS: { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' },
  EDAS: { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' },
  'DELIVERY AREA SURCHARGE': { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' },
  'EXTENDED AREA': { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' },
  'EXTENDED DELIVERY AREA': { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' },
  'REMOTE AREA': { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' },

  // Additional handling / oversize / peak
  AHS: { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  OVR: { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  OVL: { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  OVERSIZE: { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  'ADDITIONAL HANDLING': { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  'ADDITIONAL HANDLING SURCHARGE': { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  'LARGE PACKAGE': { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  'LARGE PACKAGE SURCHARGE': { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  'DEMAND SURCHARGE': { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },
  'PEAK SURCHARGE': { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' },

  // Address correction
  ADDR_CORR: { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' },
  'ADDR CORR': { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' },
  ADC: { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' },
  ADR: { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' },
  ADD: { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' },
  COR: { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' },
  'ADDRESS CORRECTION': { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' },

  // Appointment / notification / detention / redelivery
  APPT: { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' },
  APT: { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' },
  'DELIVERY APPOINTMENT': { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' },
  'APPOINTMENT FEE': { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' },
  NOTIFY: { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' },
  NOTIFICATION: { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' },
  DETENTION: { chargeCode: 'DETENTION', chargeType: 'ACCESSORIAL' },
  DET: { chargeCode: 'DETENTION', chargeType: 'ACCESSORIAL' },
  LAYOVER: { chargeCode: 'DETENTION', chargeType: 'ACCESSORIAL' },
  'WAITING TIME': { chargeCode: 'DETENTION', chargeType: 'ACCESSORIAL' },
  REDELIVERY: { chargeCode: 'REDELIVERY', chargeType: 'ACCESSORIAL' },
  RED: { chargeCode: 'REDELIVERY', chargeType: 'ACCESSORIAL' },
  SIGNATURE: { chargeCode: 'SIGNATURE', chargeType: 'ACCESSORIAL' },
  ASR: { chargeCode: 'SIGNATURE', chargeType: 'ACCESSORIAL' },
  DSR: { chargeCode: 'SIGNATURE', chargeType: 'ACCESSORIAL' },
  'ADULT SIGNATURE': { chargeCode: 'SIGNATURE', chargeType: 'ACCESSORIAL' },

  // Reweigh / reclass
  'REWEIGH FEE': { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  REWEIGH: { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  'RE WEIGH': { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  RWT: { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  WGT: { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  WC: { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  RWG: { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  'WEIGHT CORRECTION': { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' },
  'RECLASS FEE': { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },
  RECLASS: { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },
  'RE CLASS': { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },
  RCL: { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },
  CLS: { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },
  'W&I': { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },
  WAI: { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },
  'CLASS ADJUSTMENT': { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' },

  // 3PL Accessorials
  RUSH: { chargeCode: 'RUSH', chargeType: 'ACCESSORIAL' },
  'RUSH FEE': { chargeCode: 'RUSH', chargeType: 'ACCESSORIAL' },
  EXPEDITE: { chargeCode: 'RUSH', chargeType: 'ACCESSORIAL' },
  'SPECIAL HANDLING': { chargeCode: 'SPECIAL_HANDLING', chargeType: 'ACCESSORIAL' },
  'PALLET IN': { chargeCode: 'PALLET_IN', chargeType: 'ACCESSORIAL' },
  'INBOUND PALLET': { chargeCode: 'PALLET_IN', chargeType: 'ACCESSORIAL' },
  RECEIVING: { chargeCode: 'PALLET_IN', chargeType: 'ACCESSORIAL' },
  UNLOADING: { chargeCode: 'PALLET_IN', chargeType: 'ACCESSORIAL' },
  LUMPER: { chargeCode: 'PALLET_IN', chargeType: 'ACCESSORIAL' },

  // 3PL Pick & Pack
  'BASE PICK': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  PICK: { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'PICK FEE': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'ORDER PICK': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'FIRST PICK': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'INITIAL PICK': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  PICKING: { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'PICK PACK': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'PICK & PACK': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'FULFILLMENT PICK': { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' },
  'ADDITIONAL PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'ADDL PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'EXTRA PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'MULTI PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'SUBSEQUENT PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'ADDITIONAL ITEM PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'EACH PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'UNIT PICK': { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' },
  'PACK BOX': { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' },
  PACK: { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' },
  PACKING: { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' },
  'PACK FEE': { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' },
  DUNNAGE: { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' },
  CARTON: { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' },

  // 3PL Kit
  'KIT PICK': { chargeCode: 'KIT_PICK', chargeType: 'KIT' },
  KIT: { chargeCode: 'KIT_PICK', chargeType: 'KIT' },
  'BUNDLE PICK': { chargeCode: 'KIT_PICK', chargeType: 'KIT' },
  BUNDLE: { chargeCode: 'KIT_PICK', chargeType: 'KIT' },
  'KIT FULFILLMENT': { chargeCode: 'KIT_PICK', chargeType: 'KIT' },
  KITTING: { chargeCode: 'KITTING', chargeType: 'VAS' },
  'KIT ASSEMBLY': { chargeCode: 'KITTING', chargeType: 'VAS' },
  'BUNDLE ASSEMBLY': { chargeCode: 'KITTING', chargeType: 'VAS' },
  SUBASSEMBLY: { chargeCode: 'KITTING', chargeType: 'VAS' },

  // 3PL Storage
  'PALLET STORAGE': { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  'STORAGE PALLET': { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  'MONTHLY PALLET STORAGE': { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  'PLT STORAGE': { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  'PALLET STOR': { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  STORAGE: { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  STOR: { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  'WAREHOUSE STORAGE': { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  WAREHOUSING: { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' },
  'BIN STORAGE': { chargeCode: 'BIN_STORAGE', chargeType: 'STORAGE' },
  'BIN STOR': { chargeCode: 'BIN_STORAGE', chargeType: 'STORAGE' },
  'BIN FEE': { chargeCode: 'BIN_STORAGE', chargeType: 'STORAGE' },
  'SHELF STORAGE': { chargeCode: 'BIN_STORAGE', chargeType: 'STORAGE' },
  'CUBIC FT STORAGE': { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' },
  'CUFT STORAGE': { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' },
  'CU FT STORAGE': { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' },
  'CF STORAGE': { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' },
  'CUBIC FOOT STORAGE': { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' },

  // 3PL VAS
  LABEL: { chargeCode: 'LABEL', chargeType: 'VAS' },
  LABELING: { chargeCode: 'LABEL', chargeType: 'VAS' },
  RELABEL: { chargeCode: 'LABEL', chargeType: 'VAS' },
  RELABELING: { chargeCode: 'LABEL', chargeType: 'VAS' },
  BARCODE: { chargeCode: 'LABEL', chargeType: 'VAS' },
  POLYBAG: { chargeCode: 'LABEL', chargeType: 'VAS' },
  FNSKU: { chargeCode: 'LABEL', chargeType: 'VAS' },
  TICKETING: { chargeCode: 'LABEL', chargeType: 'VAS' },
  STICKERING: { chargeCode: 'LABEL', chargeType: 'VAS' },
  REWORK: { chargeCode: 'REWORK', chargeType: 'VAS' },
  REPACK: { chargeCode: 'REWORK', chargeType: 'VAS' },
  REPACKAGING: { chargeCode: 'REWORK', chargeType: 'VAS' },
  SORTING: { chargeCode: 'REWORK', chargeType: 'VAS' },
  INSPECTION: { chargeCode: 'REWORK', chargeType: 'VAS' },
  QC: { chargeCode: 'REWORK', chargeType: 'VAS' },
  INSERT: { chargeCode: 'REWORK', chargeType: 'VAS' },
  VAS: { chargeCode: 'VAS', chargeType: 'VAS' },
  'VALUE ADDED': { chargeCode: 'VAS', chargeType: 'VAS' },
  'VALUE ADDED SERVICE': { chargeCode: 'VAS', chargeType: 'VAS' },
  'WORK ORDER': { chargeCode: 'VAS', chargeType: 'VAS' },
  'PROJECT LABOR': { chargeCode: 'VAS', chargeType: 'VAS' },

  // Discounts, Credits, Taxes
  DSC: { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  ALL: { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  '400': { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  '500': { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  DISCOUNT: { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  INCENTIVE: { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  CREDIT: { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  REBATE: { chargeCode: 'DISCOUNT', chargeType: 'OTHER' },
  TAX: { chargeCode: 'TAX', chargeType: 'TAX' },
  GST: { chargeCode: 'TAX', chargeType: 'TAX' },
  CGST: { chargeCode: 'TAX', chargeType: 'TAX' },
  SGST: { chargeCode: 'TAX', chargeType: 'TAX' },
  IGST: { chargeCode: 'TAX', chargeType: 'TAX' },
  HST: { chargeCode: 'TAX', chargeType: 'TAX' },
  VAT: { chargeCode: 'TAX', chargeType: 'TAX' },
  'SALES TAX': { chargeCode: 'TAX', chargeType: 'TAX' },
  'VALUE ADDED TAX': { chargeCode: 'TAX', chargeType: 'TAX' },
  DUT: { chargeCode: 'TAX', chargeType: 'TAX' },
  DUTY: { chargeCode: 'TAX', chargeType: 'TAX' },
  TARIFF: { chargeCode: 'TAX', chargeType: 'TAX' },
});

/**
 * Word-boundary tax matcher so words like "ELEVATOR", "RESERVATION", or "ACTIVATION"
 * are never misclassified as VAT/TAX.
 */
const TAX_TOKEN_RE = /\b(?:TAX|VAT|GST|CGST|SGST|IGST|HST|DUTY|TARIFF|SALES\s+TAX|VALUE\s+ADDED\s+TAX)\b/;

/**
 * Ordered keyword fallback rules for multi-word descriptions.
 */
const CHARGE_CODE_SUBSTRING_RULES = deepFreeze([
  ['ADDITIONAL PICK', { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' }],
  ['ADDL PICK', { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' }],
  ['MULTI PICK', { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' }],
  ['EXTRA PICK', { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' }],
  ['SUBSEQUENT PICK', { chargeCode: 'ADDITIONAL_PICK', chargeType: 'PICK_PACK' }],
  ['KIT PICK', { chargeCode: 'KIT_PICK', chargeType: 'KIT' }],
  ['BUNDLE PICK', { chargeCode: 'KIT_PICK', chargeType: 'KIT' }],
  ['KIT ASSEMBLY', { chargeCode: 'KITTING', chargeType: 'VAS' }],
  ['KITTING', { chargeCode: 'KITTING', chargeType: 'VAS' }],
  ['PICK FEE', { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' }],
  ['PICK PACK', { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' }],
  ['ORDER PICK', { chargeCode: 'BASE_PICK', chargeType: 'PICK_PACK' }],
  ['PACK BOX', { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' }],
  ['PACKING', { chargeCode: 'PACK_BOX', chargeType: 'PICK_PACK' }],
  ['CUBIC FT', { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' }],
  ['CUBIC FOOT', { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' }],
  ['CUFT', { chargeCode: 'CUBIC_FT_STORAGE', chargeType: 'STORAGE' }],
  ['BIN STOR', { chargeCode: 'BIN_STORAGE', chargeType: 'STORAGE' }],
  ['SHELF STOR', { chargeCode: 'BIN_STORAGE', chargeType: 'STORAGE' }],
  ['PALLET STOR', { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' }],
  ['STORAGE', { chargeCode: 'PALLET_STORAGE', chargeType: 'STORAGE' }],
  ['RELABEL', { chargeCode: 'LABEL', chargeType: 'VAS' }],
  ['LABEL', { chargeCode: 'LABEL', chargeType: 'VAS' }],
  ['BARCODE', { chargeCode: 'LABEL', chargeType: 'VAS' }],
  ['POLYBAG', { chargeCode: 'LABEL', chargeType: 'VAS' }],
  ['REWORK', { chargeCode: 'REWORK', chargeType: 'VAS' }],
  ['REPACK', { chargeCode: 'REWORK', chargeType: 'VAS' }],
  ['VALUE ADDED TAX', { chargeCode: 'TAX', chargeType: 'TAX' }],
  ['SALES TAX', { chargeCode: 'TAX', chargeType: 'TAX' }],
  ['VALUE ADDED', { chargeCode: 'VAS', chargeType: 'VAS' }],
  ['FUEL SURCHARGE', { chargeCode: 'FUEL', chargeType: 'FUEL' }],
  ['FUEL', { chargeCode: 'FUEL', chargeType: 'FUEL' }],
  ['RESIDENTIAL', { chargeCode: 'RES', chargeType: 'ACCESSORIAL' }],
  ['HOME DELIVERY', { chargeCode: 'RES', chargeType: 'ACCESSORIAL' }],
  ['LIFTGATE', { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' }],
  ['LIFT GATE', { chargeCode: 'LIFT', chargeType: 'ACCESSORIAL' }],
  ['LIMITED ACCESS', { chargeCode: 'LIMITED_ACCESS', chargeType: 'ACCESSORIAL' }],
  ['INSIDE DELIVER', { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' }],
  ['INSIDE PICKUP', { chargeCode: 'INSIDE', chargeType: 'ACCESSORIAL' }],
  ['ADDRESS CORRECTION', { chargeCode: 'ADDR_CORR', chargeType: 'ACCESSORIAL' }],
  ['DELIVERY AREA', { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' }],
  ['EXTENDED AREA', { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' }],
  ['REMOTE AREA', { chargeCode: 'DAS', chargeType: 'ACCESSORIAL' }],
  ['ADDITIONAL HANDLING', { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' }],
  ['LARGE PACKAGE', { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' }],
  ['OVERSIZE', { chargeCode: 'AHS', chargeType: 'ACCESSORIAL' }],
  ['APPOINTMENT', { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' }],
  ['NOTIFICATION', { chargeCode: 'APPT', chargeType: 'ACCESSORIAL' }],
  ['DETENTION', { chargeCode: 'DETENTION', chargeType: 'ACCESSORIAL' }],
  ['REDELIVERY', { chargeCode: 'REDELIVERY', chargeType: 'ACCESSORIAL' }],
  ['REWEIGH', { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' }],
  ['RE WEIGH', { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' }],
  ['WEIGHT CORRECTION', { chargeCode: 'REWEIGH_FEE', chargeType: 'ACCESSORIAL' }],
  ['RECLASS', { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' }],
  ['RE CLASS', { chargeCode: 'RECLASS_FEE', chargeType: 'ACCESSORIAL' }],
  ['ADULT SIGNATURE', { chargeCode: 'SIGNATURE', chargeType: 'ACCESSORIAL' }],
  ['SIGNATURE', { chargeCode: 'SIGNATURE', chargeType: 'ACCESSORIAL' }],
  ['RUSH FEE', { chargeCode: 'RUSH', chargeType: 'ACCESSORIAL' }],
  ['SPECIAL HANDLING', { chargeCode: 'SPECIAL_HANDLING', chargeType: 'ACCESSORIAL' }],
  ['PALLET IN', { chargeCode: 'PALLET_IN', chargeType: 'ACCESSORIAL' }],
  ['RECEIVING', { chargeCode: 'PALLET_IN', chargeType: 'ACCESSORIAL' }],
  ['TRANSPORTATION', { chargeCode: 'BASE', chargeType: 'FREIGHT' }],
  ['LINEHAUL', { chargeCode: 'BASE', chargeType: 'FREIGHT' }],
  ['FREIGHT', { chargeCode: 'BASE', chargeType: 'FREIGHT' }],
  ['INCENTIVE', { chargeCode: 'DISCOUNT', chargeType: 'OTHER' }],
  ['DISCOUNT', { chargeCode: 'DISCOUNT', chargeType: 'OTHER' }],
  ['CREDIT', { chargeCode: 'DISCOUNT', chargeType: 'OTHER' }],
]);

// ---------------------------------------------------------------------------
// Hashing & Low-Level Helpers
// ---------------------------------------------------------------------------

/**
 * Compute lowercase SHA-256 hex digest of a UTF-8 string.
 * @param {string} input
 * @returns {string}
 */
export function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input ?? ''), 'utf8').digest('hex');
}

/**
 * Compute deterministic SHA-256 line hash from canonicalized tuple parts.
 * Uses ASCII Unit Separator (`\x1f`) so values containing `|` cannot collide.
 * @param {Array<string | number | null | undefined>} parts
 * @returns {string}
 */
export function computeLineHash(parts) {
  if (!Array.isArray(parts)) {
    throw new AppError('VALIDATION_ERROR', 400, 'computeLineHash expects an array of parts.');
  }
  const canonical = parts.map((p) => {
    if (p === null || p === undefined) {
      return '';
    }
    return String(p).trim();
  }).join('\u001f');
  return sha256Hex(canonical);
}

/**
 * Enforce upload payload byte-size safety limit (defaults to 10 MiB from src/contracts.js).
 * @param {string | Buffer | Uint8Array | ArrayBuffer} content
 * @param {number} [maxBytes=MAX_BYTES]
 */
function assertMaxBytes(content, maxBytes = MAX_BYTES) {
  const limit = (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0)
    ? Math.floor(maxBytes)
    : MAX_BYTES;
  let byteLength = 0;
  if (content instanceof ArrayBuffer) {
    byteLength = content.byteLength;
  } else if (ArrayBuffer.isView(content)) {
    byteLength = content.byteLength;
  } else {
    byteLength = Buffer.byteLength(String(content ?? ''), 'utf8');
  }
  if (byteLength > limit) {
    const mb = Math.round((limit / (1024 * 1024)) * 10) / 10;
    throw new AppError('PAYLOAD_TOO_LARGE', 413, `Input payload exceeds maximum allowed size (${mb} MB).`);
  }
}

/**
 * Decode a raw Buffer/Uint8Array/ArrayBuffer into text by detecting UTF-8 BOM (EF BB BF),
 * UTF-16LE BOM (FF FE), or UTF-16BE BOM (FE FF), falling back to UTF-8 via TextDecoder.
 * Strings are returned with any leading BOM stripped.
 *
 * @param {Buffer | Uint8Array | ArrayBuffer | string} buf
 * @returns {string}
 */
export function decodeTextBuffer(buf) {
  if (typeof buf === 'string') {
    return stripBom(buf);
  }
  if (buf === null || buf === undefined) {
    return '';
  }
  /** @type {Uint8Array} */
  let bytes;
  if (buf instanceof ArrayBuffer) {
    bytes = new Uint8Array(buf);
  } else if (ArrayBuffer.isView(buf)) {
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `Unsupported text buffer type: ${typeof buf}`);
  }

  if (bytes.length === 0) {
    return '';
  }
  // UTF-8 BOM: EF BB BF
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(3));
  }
  // UTF-16LE BOM: FF FE
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(bytes.subarray(2));
  }
  // UTF-16BE BOM: FE FF
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(bytes.subarray(2));
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/**
 * Strip leading UTF-8 BOM and zero-width markers.
 * @param {string} text
 * @returns {string}
 */
function stripBom(text) {
  if (typeof text !== 'string') {
    return '';
  }
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
}

/**
 * Strip Excel formula-text wrapper like `="07105"` or `="1Z999AA1"` to preserve leading zeros.
 * Leaves genuine formulas such as `=CMD()` untouched.
 * @param {string} raw
 * @returns {string}
 */
function unwrapExcelTextId(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  const match = EXCEL_TEXT_WRAP_RE.exec(raw);
  if (match) {
    return match[1];
  }
  return raw;
}

/**
 * Clean identifier cells (tracking, PRO, BOL, order_id, sku) and flag scientific-notation corruption.
 * @param {unknown} raw
 * @param {string} fieldName
 * @param {string[]} warnings
 * @param {number} rowNum
 * @returns {string | null}
 */
function cleanIdValue(raw, fieldName, warnings, rowNum) {
  if (raw === null || raw === undefined) {
    return null;
  }
  let str = String(raw).trim();
  if (str.length === 0 || NULL_PLACEHOLDERS.has(str.toLowerCase())) {
    return null;
  }
  str = unwrapExcelTextId(str).trim();
  if (str.startsWith("'") && /^[0-9A-Za-z._\-/]+$/.test(str.slice(1))) {
    str = str.slice(1);
  }
  if (SCI_NOTATION_RE.test(str)) {
    warnings.push(`Row ${rowNum}: ${fieldName} appears corrupted by Excel scientific notation ("${str}").`);
  }
  return str || null;
}

/**
 * Check if a raw value is blank or a recognized spreadsheet null placeholder.
 * @param {unknown} raw
 * @returns {boolean}
 */
function isNullishCell(raw) {
  if (raw === null || raw === undefined) {
    return true;
  }
  const s = String(raw).trim().toLowerCase();
  return s.length === 0 || NULL_PLACEHOLDERS.has(s);
}

/**
 * Set a property on a plain object safely, skipping prototype-pollution keys.
 * @param {Record<string, unknown>} obj
 * @param {string} key
 * @param {unknown} value
 */
function safeSet(obj, key, value) {
  if (DANGEROUS_KEYS.has(key)) {
    return;
  }
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * Convert integer cents to exact decimal string (e.g., 12345 -> "123.45", -99 -> "-0.99").
 * Pure string arithmetic, zero floating point.
 * @param {number} cents
 * @returns {string}
 */
function centsToDecimalString(cents) {
  const safe = Number.isSafeInteger(cents) ? cents : 0;
  const neg = safe < 0;
  const absStr = String(neg ? -safe : safe).padStart(3, '0');
  const whole = absStr.slice(0, -2);
  const frac = absStr.slice(-2);
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/**
 * Expand a plain decimal or scientific-notation JS number string into `{ sign, intPart, fracPart }`.
 * @param {string} numStr
 * @returns {{ neg: boolean, intPart: string, fracPart: string } | null}
 */
function expandDecimalLiteral(numStr) {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(numStr);
  if (!m) {
    return null;
  }
  const neg = m[1] === '-';
  const intDigits = m[2];
  const fracDigits = m[3] || '';
  const exp = m[4] ? Number.parseInt(m[4], 10) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 100) {
    return null;
  }
  const allDigits = intDigits + fracDigits;
  const decimalPos = intDigits.length + exp;
  if (decimalPos <= 0) {
    return { neg, intPart: '0', fracPart: '0'.repeat(-decimalPos) + allDigits };
  }
  if (decimalPos >= allDigits.length) {
    return { neg, intPart: allDigits + '0'.repeat(decimalPos - allDigits.length), fracPart: '' };
  }
  return { neg, intPart: allDigits.slice(0, decimalPos), fracPart: allDigits.slice(decimalPos) };
}

/**
 * Convert `{ neg, intPart, fracPart }` to exact integer cents using BigInt half-away-from-zero rounding.
 * @param {boolean} neg
 * @param {string} intPart
 * @param {string} fracPart
 * @param {string} originalInput
 * @returns {number}
 */
function decimalPartsToCents(neg, intPart, fracPart, originalInput) {
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const extraDigits = fracPart.length > 2 ? fracPart.slice(2) : '';
  const cleanInt = intPart.replace(/^0+/, '') || '0';

  let centsBig = BigInt(cleanInt + paddedFrac);
  if (extraDigits.length > 0 && extraDigits.charCodeAt(0) >= 53 /* '5' */) {
    centsBig += 1n;
  }
  if (neg && centsBig !== 0n) {
    centsBig = -centsBig;
  }
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  if (centsBig > maxSafe || centsBig < -maxSafe) {
    throw new AppError('VALIDATION_ERROR', 400, `Currency amount exceeds safe integer cents: "${originalInput}".`);
  }
  const result = Number(centsBig);
  return result === 0 ? 0 : result;
}

// ---------------------------------------------------------------------------
// Currency, Date, Number, Address, Charge Code & NMFC Normalizers
// ---------------------------------------------------------------------------

const CURRENCY_TOKEN_TO_ISO = Object.freeze({
  'US$': 'USD',
  USD: 'USD',
  '$': 'USD',
  'CA$': 'CAD',
  'C$': 'CAD',
  CAD: 'CAD',
  EUR: 'EUR',
  '€': 'EUR',
  GBP: 'GBP',
  '£': 'GBP',
  INR: 'INR',
  '₹': 'INR',
  'MX$': 'MXN',
  MXN: 'MXN',
  'A$': 'AUD',
  AUD: 'AUD',
});

const CURRENCY_TOKEN_PREFIX_RE = /^(US\$|CA\$|C\$|MX\$|A\$|USD|CAD|EUR|GBP|INR|MXN|AUD|\$|€|£|₹)\s*/i;
const CURRENCY_TOKEN_SUFFIX_RE = /\s*(US\$|CA\$|C\$|MX\$|A\$|USD|CAD|EUR|GBP|INR|MXN|AUD|\$|€|£|₹)$/i;
const GROUPED_THOUSANDS_US_OR_IN_RE = /^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})$/;

/**
 * Strictly parse a currency string or number into `{ cents, currency }` using exact string/BigInt math.
 * Never executes `parseFloat(s) * 100`.
 *
 * Supports `$`, `€`, `£`, `₹`, `INR`, `USD`, `EUR`, `GBP`, `CAD`, `MXN`, `AUD`,
 * EU comma decimals (`1.240,50` -> `124050`, `14,50` -> `1450`), US (`$1,234.56` -> `123456`),
 * Indian digit grouping (`₹1,23,456.78` -> `12345678`), accounting parens (`(45.20)` -> `-4520`),
 * and trailing `CR`/`DR`.
 *
 * @param {string | number | null | undefined} raw
 * @param {{ defaultCurrency?: string | null }} [opts]
 * @returns {{ cents: number, currency: string | null }}
 */
export function parseCurrencyWithMeta(raw, opts = {}) {
  const defaultCurrency = (opts && typeof opts.defaultCurrency === 'string' && /^[A-Za-z]{3}$/.test(opts.defaultCurrency.trim()))
    ? opts.defaultCurrency.trim().toUpperCase()
    : null;

  if (raw === null || raw === undefined) {
    return { cents: 0, currency: defaultCurrency };
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new AppError('VALIDATION_ERROR', 400, `Invalid currency number: ${raw}`);
    }
    const parts = expandDecimalLiteral(String(raw));
    if (!parts) {
      throw new AppError('VALIDATION_ERROR', 400, `Invalid currency number: ${raw}`);
    }
    return {
      cents: decimalPartsToCents(parts.neg, parts.intPart, parts.fracPart, String(raw)),
      currency: defaultCurrency,
    };
  }

  if (typeof raw !== 'string') {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid currency value type: ${typeof raw}`);
  }

  const original = raw;
  let s = stripBom(raw)
    .replace(/[\u00A0\u202F\u2009\u200B-\u200D]/g, ' ')
    .trim();

  if (s.length === 0) {
    return { cents: 0, currency: defaultCurrency };
  }

  let detectedCurrency = null;
  let hasParenNeg = false;
  let hasSignNeg = false;
  let hasSignPos = false;
  let hasCrNeg = false;
  let hasDrPos = false;

  const captureCurrencyToken = (token) => {
    const key = token.toUpperCase();
    const mapped = CURRENCY_TOKEN_TO_ISO[key] || null;
    if (mapped && !detectedCurrency) {
      detectedCurrency = mapped;
    }
  };

  // Detect accounting parentheses wrapping the value (allowing currency symbol outside or inside).
  if (/^\((.*)\)$/.test(s)) {
    hasParenNeg = true;
    s = s.slice(1, -1).trim();
  }

  // Strip trailing CR / DR tags (cannot combine with parens or explicit signs).
  const crMatch = /\s*(CR|DR)$/i.exec(s);
  if (crMatch) {
    const tag = crMatch[1].toUpperCase();
    if (tag === 'CR') {
      hasCrNeg = true;
    } else {
      hasDrPos = true;
    }
    s = s.slice(0, crMatch.index).trim();
  }

  // Strip trailing currency ISO code or symbol (e.g., "14.50 USD", "1.240,50 €", "500 INR").
  const suffixCurrMatch = CURRENCY_TOKEN_SUFFIX_RE.exec(s);
  if (suffixCurrMatch) {
    captureCurrencyToken(suffixCurrMatch[1]);
    s = s.slice(0, suffixCurrMatch.index).trim();
  }

  // Strip leading sign before currency symbol (e.g., "-$0.99", "+€10.00", "-₹50").
  if (s.startsWith('-')) {
    hasSignNeg = true;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    hasSignPos = true;
    s = s.slice(1).trim();
  }

  // Strip currency symbol or ISO code prefix (e.g., "US$", "CA$", "USD", "INR", "$", "€", "£", "₹").
  const prefixCurrMatch = CURRENCY_TOKEN_PREFIX_RE.exec(s);
  if (prefixCurrMatch) {
    captureCurrencyToken(prefixCurrMatch[1]);
    s = s.slice(prefixCurrMatch[0].length).trim();
  }

  // Check parens again if currency symbol sat outside: "$(45.20)" or "€(14,50)".
  if (/^\((.*)\)$/.test(s)) {
    if (hasParenNeg) {
      throw new AppError('VALIDATION_ERROR', 400, `Ambiguous parentheses in currency value: "${original}".`);
    }
    hasParenNeg = true;
    s = s.slice(1, -1).trim();
  }

  // Re-check trailing currency symbol/code inside parens: "(45.20 EUR)".
  const innerSuffixCurr = CURRENCY_TOKEN_SUFFIX_RE.exec(s);
  if (innerSuffixCurr) {
    captureCurrencyToken(innerSuffixCurr[1]);
    s = s.slice(0, innerSuffixCurr.index).trim();
  }

  // Re-check leading currency symbol/code inside parens: "($45.20)" or "(INR 100.00)".
  const innerPrefixCurr = CURRENCY_TOKEN_PREFIX_RE.exec(s);
  if (innerPrefixCurr) {
    captureCurrencyToken(innerPrefixCurr[1]);
    s = s.slice(innerPrefixCurr[0].length).trim();
  }

  // Check leading sign after currency symbol (e.g., "$-0.99").
  if (s.startsWith('-')) {
    if (hasSignNeg || hasSignPos) {
      throw new AppError('VALIDATION_ERROR', 400, `Conflicting signs in currency value: "${original}".`);
    }
    hasSignNeg = true;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    if (hasSignNeg || hasSignPos) {
      throw new AppError('VALIDATION_ERROR', 400, `Conflicting signs in currency value: "${original}".`);
    }
    hasSignPos = true;
    s = s.slice(1).trim();
  }

  // Check trailing minus/plus sign (e.g., "14.50-").
  if (s.endsWith('-')) {
    if (hasSignNeg || hasSignPos) {
      throw new AppError('VALIDATION_ERROR', 400, `Conflicting signs in currency value: "${original}".`);
    }
    hasSignNeg = true;
    s = s.slice(0, -1).trim();
  } else if (s.endsWith('+')) {
    if (hasSignNeg || hasSignPos) {
      throw new AppError('VALIDATION_ERROR', 400, `Conflicting signs in currency value: "${original}".`);
    }
    hasSignPos = true;
    s = s.slice(0, -1).trim();
  }

  // Reject conflicting negative/positive indicators (e.g., "(-14.50)", "-14.50 CR", "(14.50) DR").
  const indicatorCount = (hasParenNeg ? 1 : 0) + (hasSignNeg ? 1 : 0) + (hasSignPos ? 1 : 0) + (hasCrNeg ? 1 : 0) + (hasDrPos ? 1 : 0);
  if (indicatorCount > 1) {
    throw new AppError('VALIDATION_ERROR', 400, `Ambiguous sign indicators in currency value: "${original}".`);
  }

  const isNeg = hasParenNeg || hasSignNeg || hasCrNeg;

  // Strip internal spaces and apostrophe thousands separators (Swiss format: 1'234.56).
  s = s.replace(/[\s']/g, '');

  if (s.length === 0 || !/^[\d.,]+$/.test(s)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid currency value: "${original}".`);
  }

  const hasComma = s.includes(',');
  const hasDot = s.includes('.');

  let intPart = '';
  let fracPart = '';

  if (hasComma && hasDot) {
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastDot > lastComma) {
      // US (1,234.56) or Indian (1,23,456.78) format.
      const [wholeRaw, fracRaw, ...extra] = s.split('.');
      if (extra.length > 0 || !GROUPED_THOUSANDS_US_OR_IN_RE.test(wholeRaw) || !/^\d+$/.test(fracRaw)) {
        throw new AppError('VALIDATION_ERROR', 400, `Invalid currency grouping: "${original}".`);
      }
      intPart = wholeRaw.replace(/,/g, '');
      fracPart = fracRaw;
    } else {
      // EU format: 1.240,50
      const [wholeRaw, fracRaw, ...extra] = s.split(',');
      if (extra.length > 0 || !/^\d{1,3}(\.\d{3})+$/.test(wholeRaw) || !/^\d+$/.test(fracRaw)) {
        throw new AppError('VALIDATION_ERROR', 400, `Invalid currency grouping: "${original}".`);
      }
      intPart = wholeRaw.replace(/\./g, '');
      fracPart = fracRaw;
    }
  } else if (hasComma) {
    const commaParts = s.split(',');
    if (commaParts.length > 2) {
      if (!GROUPED_THOUSANDS_US_OR_IN_RE.test(s)) {
        throw new AppError('VALIDATION_ERROR', 400, `Invalid currency grouping: "${original}".`);
      }
      intPart = s.replace(/,/g, '');
      fracPart = '';
    } else if (/^\d+,\d{1,2}$/.test(s)) {
      // Single comma with 1–2 trailing digits (e.g., "14,50").
      intPart = commaParts[0];
      fracPart = commaParts[1];
    } else if (/^\d{1,3},\d{3}$/.test(s)) {
      // Single comma with 3 trailing digits (US thousands: "1,234").
      intPart = commaParts[0] + commaParts[1];
      fracPart = '';
    } else {
      throw new AppError('VALIDATION_ERROR', 400, `Invalid currency format: "${original}".`);
    }
  } else if (hasDot) {
    const dotParts = s.split('.');
    if (dotParts.length > 2) {
      if (!/^\d{1,3}(\.\d{3})+$/.test(s)) {
        throw new AppError('VALIDATION_ERROR', 400, `Invalid currency decimal format: "${original}".`);
      }
      intPart = s.replace(/\./g, '');
      fracPart = '';
    } else {
      intPart = dotParts[0] || '0';
      fracPart = dotParts[1];
      if (!/^\d*$/.test(intPart) || !/^\d+$/.test(fracPart)) {
        throw new AppError('VALIDATION_ERROR', 400, `Invalid currency decimal format: "${original}".`);
      }
    }
  } else {
    intPart = s;
    fracPart = '';
  }

  return {
    cents: decimalPartsToCents(isNeg, intPart, fracPart, original),
    currency: detectedCurrency || defaultCurrency,
  };
}

/**
 * Strictly parse a currency string or number into integer cents using exact string/BigInt math.
 * Never executes `parseFloat(s) * 100`.
 *
 * Examples:
 *   "$1,234.56"  -> 123456
 *   "€1.240,50"  -> 124050
 *   "14,50"      -> 1450
 *   "₹1,23,456"  -> 12345600
 *   "(45.20)"    -> -4520
 *   "-$0.99"     -> -99
 *   "12.5"       -> 1250
 *   "14.50 CR"   -> -1450
 *
 * Empty/null/undefined returns 0; unparseable non-empty input throws AppError('VALIDATION_ERROR', 400).
 *
 * @param {string | number | null | undefined} raw
 * @param {{ defaultCurrency?: string | null }} [opts]
 * @returns {number}
 */
export function parseCurrencyToCents(raw, opts = {}) {
  return parseCurrencyWithMeta(raw, opts).cents;
}

/**
 * Validate a Gregorian calendar triple (no silent rollover like 2026-02-30 -> 2026-03-02).
 * @param {number} y
 * @param {number} m 1..12
 * @param {number} d 1..31
 * @returns {string | null}
 */
function formatValidatedIsoDate(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    return null;
  }
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Expand a 2-digit year using pivot YY < 70 -> 2000+YY, else 1900+YY.
 * @param {number} yy
 * @returns {number}
 */
function expandTwoDigitYear(yy) {
  return yy < 70 ? 2000 + yy : 1900 + yy;
}

/**
 * Convert an Excel serial date number (with Lotus 1-2-3 1900 leap-year bug correction) to ISO date.
 * @param {number} serial
 * @returns {string | null}
 */
function excelSerialToIso(serial) {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) {
    return null;
  }
  const wholeDays = Math.floor(serial);
  const epochMs = wholeDays >= 60 ? Date.UTC(1899, 11, 30) : Date.UTC(1899, 11, 31);
  const dt = new Date(epochMs + wholeDays * 86_400_000);
  return formatValidatedIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Parse common freight, invoice, EDI, and spreadsheet date formats into strict UTC `YYYY-MM-DD`.
 * Strictly rejects invalid calendar dates such as `2026-02-30` (returns `null`).
 *
 * Supported:
 *   - YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD
 *   - ISO timestamps (`2026-12-28T14:30:00Z`, `2026-12-28 14:30:00`)
 *   - Compact EDI `YYYYMMDD` and `YYMMDD`
 *   - `MM/DD/YYYY`, `M/D/YY`, `MM-DD-YYYY` (optional `opts.dateFormat = 'DMY'`)
 *   - Named months (`15-Nov-2026`, `Nov 15, 2026`)
 *   - Excel serial numbers (`20000..80000`)
 *
 * @param {string | number | null | undefined} raw
 * @param {{ dateFormat?: 'MDY' | 'DMY' }} [opts]
 * @returns {string | null}
 */
export function parseDateToIso(raw, opts = {}) {
  if (raw === null || raw === undefined) {
    return null;
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return null;
    }
    if (Number.isInteger(raw) && raw >= 19000101 && raw <= 22001231) {
      const s = String(raw);
      return formatValidatedIsoDate(
        Number.parseInt(s.slice(0, 4), 10),
        Number.parseInt(s.slice(4, 6), 10),
        Number.parseInt(s.slice(6, 8), 10),
      );
    }
    return excelSerialToIso(raw);
  }

  if (typeof raw !== 'string') {
    return null;
  }

  const s = stripBom(unwrapExcelTextId(raw.trim())).trim();
  if (s.length === 0 || NULL_PLACEHOLDERS.has(s.toLowerCase())) {
    return null;
  }

  // 1. ISO date or ISO timestamp: YYYY-MM-DD[T| ]HH:mm...
  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(s);
  if (isoMatch) {
    return formatValidatedIsoDate(
      Number.parseInt(isoMatch[1], 10),
      Number.parseInt(isoMatch[2], 10),
      Number.parseInt(isoMatch[3], 10),
    );
  }

  // 2. Compact EDI CCYYMMDD (8 digits)
  const edi8 = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (edi8) {
    return formatValidatedIsoDate(
      Number.parseInt(edi8[1], 10),
      Number.parseInt(edi8[2], 10),
      Number.parseInt(edi8[3], 10),
    );
  }

  // 3. Compact EDI YYMMDD (6 digits)
  const edi6 = /^(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (edi6) {
    return formatValidatedIsoDate(
      expandTwoDigitYear(Number.parseInt(edi6[1], 10)),
      Number.parseInt(edi6[2], 10),
      Number.parseInt(edi6[3], 10),
    );
  }

  // 4. Named month: DD-MMM-YYYY or DD MMM YYYY
  const dmyNamed = /^(\d{1,2})[\s\-/]+([A-Za-z]+)[\s\-/,]+(\d{2}|\d{4})$/.exec(s);
  if (dmyNamed) {
    const mon = MONTH_NAME_MAP[dmyNamed[2].toLowerCase()];
    if (mon) {
      const yrRaw = Number.parseInt(dmyNamed[3], 10);
      const yr = dmyNamed[3].length === 2 ? expandTwoDigitYear(yrRaw) : yrRaw;
      return formatValidatedIsoDate(yr, mon, Number.parseInt(dmyNamed[1], 10));
    }
  }

  // 5. Named month: MMM DD, YYYY
  const mdyNamed = /^([A-Za-z]+)[\s\-]+(\d{1,2}),?[\s\-]+(\d{2}|\d{4})$/.exec(s);
  if (mdyNamed) {
    const mon = MONTH_NAME_MAP[mdyNamed[1].toLowerCase()];
    if (mon) {
      const yrRaw = Number.parseInt(mdyNamed[3], 10);
      const yr = mdyNamed[3].length === 2 ? expandTwoDigitYear(yrRaw) : yrRaw;
      return formatValidatedIsoDate(yr, mon, Number.parseInt(mdyNamed[2], 10));
    }
  }

  // 6. Numeric slash/dash/dot: M/D/YYYY, M/D/YY, or DMY if specified
  const slashMatch = /^(\d{1,2})([/\-.])(\d{1,2})\2(\d{2}|\d{4})(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?$/i.exec(s);
  if (slashMatch) {
    const a = Number.parseInt(slashMatch[1], 10);
    const b = Number.parseInt(slashMatch[3], 10);
    const yrRaw = Number.parseInt(slashMatch[4], 10);
    const yr = slashMatch[4].length === 2 ? expandTwoDigitYear(yrRaw) : yrRaw;
    if (opts && opts.dateFormat === 'DMY') {
      return formatValidatedIsoDate(yr, b, a);
    }
    if (opts && opts.dateFormat === 'MDY') {
      return formatValidatedIsoDate(yr, a, b);
    }
    // Unspecified: default MDY, unless first token > 12 and second <= 12 (unambiguous DMY).
    if (a > 12 && b >= 1 && b <= 12) {
      return formatValidatedIsoDate(yr, b, a);
    }
    return formatValidatedIsoDate(yr, a, b);
  }

  // 7. Excel serial date string (5 digits with optional time fraction)
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    return excelSerialToIso(Number(s));
  }

  return null;
}

/**
 * Parse a numeric cell into a finite JS number or `null`.
 * Handles thousands commas, European comma decimal (`1.234,56` / `14,50`), and parentheses.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseNumber(raw) {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return null;
    }
    return raw === 0 ? 0 : raw;
  }
  if (typeof raw !== 'string') {
    return null;
  }

  let s = stripBom(raw).replace(/[\u00A0\u202F\u2009]/g, ' ').trim();
  if (s.length === 0 || NULL_PLACEHOLDERS.has(s.toLowerCase())) {
    return null;
  }

  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('-')) {
    if (neg) {
      return null;
    }
    neg = true;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    if (neg) {
      return null;
    }
    s = s.slice(1).trim();
  }

  s = s.replace(/[\s']/g, '');
  if (s.length === 0 || !/^[\d.,]+$/.test(s)) {
    return null;
  }

  let normalized = s;
  const hasComma = s.includes(',');
  const hasDot = s.includes('.');

  if (hasComma && hasDot) {
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastDot > lastComma) {
      const [whole, frac, ...rest] = s.split('.');
      if (rest.length > 0 || !/^\d{1,3}(,\d{3})+$/.test(whole)) {
        return null;
      }
      normalized = `${whole.replace(/,/g, '')}.${frac}`;
    } else {
      const [whole, frac, ...rest] = s.split(',');
      if (rest.length > 0 || !/^\d{1,3}(\.\d{3})+$/.test(whole)) {
        return null;
      }
      normalized = `${whole.replace(/\./g, '')}.${frac}`;
    }
  } else if (hasComma) {
    const parts = s.split(',');
    if (parts.length > 2) {
      if (!/^\d{1,3}(,\d{3})+$/.test(s)) {
        return null;
      }
      normalized = s.replace(/,/g, '');
    } else if (/^\d{1,3},\d{3}$/.test(s)) {
      normalized = s.replace(/,/g, '');
    } else if (/^\d+,\d+$/.test(s)) {
      normalized = s.replace(',', '.');
    } else {
      return null;
    }
  } else if (hasDot) {
    const parts = s.split('.');
    if (parts.length > 2) {
      if (!/^\d{1,3}(\.\d{3})+$/.test(s)) {
        return null;
      }
      normalized = s.replace(/\./g, '');
    }
  }

  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) {
    return null;
  }
  const n = Number(normalized);
  if (!Number.isFinite(n)) {
    return null;
  }
  const signed = neg ? -n : n;
  return signed === 0 ? 0 : signed;
}

/**
 * Parse a weight string including units (`"4.2 lb"`, `"4 lb 8 oz"`, `"24 oz"`, `"1.5 kg"`, `"750 g"`) into pounds.
 * @param {unknown} raw
 * @returns {number | null}
 */
function parseWeightLb(raw) {
  if (isNullishCell(raw)) {
    return null;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const s = stripBom(String(raw)).trim();
  const plain = parseNumber(s);
  if (plain !== null) {
    return plain;
  }

  // Compound imperial: "4 lb 8 oz"
  const lbOz = /^(\d+(?:\.\d+)?)\s*(?:lbs?|pounds?)\s+(\d+(?:\.\d+)?)\s*(?:oz|ounces?)$/i.exec(s);
  if (lbOz) {
    const lb = Number(lbOz[1]);
    const oz = Number(lbOz[2]);
    return Number.isFinite(lb) && Number.isFinite(oz) ? Math.round((lb + oz / 16) * 1000) / 1000 : null;
  }

  // Single unit suffix
  const unitMatch = /^(\d+(?:[.,]\d+)?)\s*(lbs?|pounds?|oz|ounces?|kgs?|kilograms?|g|grams?)$/i.exec(s);
  if (unitMatch) {
    const val = parseNumber(unitMatch[1]);
    if (val === null) {
      return null;
    }
    const unit = unitMatch[2].toLowerCase();
    if (unit.startsWith('lb') || unit.startsWith('pound')) {
      return val;
    }
    if (unit === 'oz' || unit.startsWith('ounce')) {
      return Math.round((val / 16) * 1000) / 1000;
    }
    if (unit.startsWith('kg') || unit.startsWith('kilogram')) {
      return Math.round((val / 0.45359237) * 1000) / 1000;
    }
    if (unit === 'g' || unit.startsWith('gram')) {
      return Math.round((val / 453.59237) * 1000) / 1000;
    }
  }
  return null;
}

/**
 * Parse a compound dimension string (`"12 x 10 x 8 in"`, `"30*20*15 cm"`, `"100x80x120 mm"`) into inches.
 * @param {unknown} raw
 * @returns {{ lengthIn: number, widthIn: number, heightIn: number } | null}
 */
function parseCompoundDimensions(raw) {
  if (isNullishCell(raw)) {
    return null;
  }
  const s = stripBom(String(raw)).trim();
  const m = /^(\d+(?:\.\d+)?)\s*["']?\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*["']?\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*["']?\s*(in|inch|inches|cm|mm)?$/i.exec(s);
  if (!m) {
    return null;
  }
  let l = Number(m[1]);
  let w = Number(m[2]);
  let h = Number(m[3]);
  if (!(l > 0 && w > 0 && h > 0)) {
    return null;
  }
  const unit = (m[4] || 'in').toLowerCase();
  if (unit === 'cm') {
    l = Math.round((l / 2.54) * 100) / 100;
    w = Math.round((w / 2.54) * 100) / 100;
    h = Math.round((h / 2.54) * 100) / 100;
  } else if (unit === 'mm') {
    l = Math.round((l / 25.4) * 100) / 100;
    w = Math.round((w / 25.4) * 100) / 100;
    h = Math.round((h / 25.4) * 100) / 100;
  }
  return { lengthIn: l, widthIn: w, heightIn: h };
}

/**
 * Strip diacritics, uppercase, remove punctuation, and collapse whitespace.
 * @param {unknown} val
 * @returns {string}
 */
function cleanAddressPart(val) {
  if (val === null || val === undefined) {
    return '';
  }
  return unwrapExcelTextId(String(val).trim())
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[.,;:'"#/\\()[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize a postal address with USPS suffix/directional mapping, ZIP5 extraction, and SHA-256 hash.
 *
 * @param {{ street1?: string, city?: string, state?: string, postalCode?: string, country?: string }} addr
 * @returns {{ normalized: string, postal5: string, addressHash: string }}
 */
export function normalizeAddress(addr = {}) {
  const input = addr && typeof addr === 'object' ? addr : {};
  const rawStreet = cleanAddressPart(input.street1);
  const rawCity = cleanAddressPart(input.city);
  let normState = cleanAddressPart(input.state);
  let normCountry = cleanAddressPart(input.country);

  if (!normCountry || normCountry === 'USA' || normCountry === 'UNITED STATES' || normCountry === 'UNITED STATES OF AMERICA' || normCountry === 'U S' || normCountry === 'U S A') {
    normCountry = 'US';
  } else if (normCountry === 'CANADA') {
    normCountry = 'CA';
  } else if (normCountry === 'UNITED KINGDOM' || normCountry === 'GREAT BRITAIN') {
    normCountry = 'GB';
  }

  if (US_STATE_NAME_MAP[normState]) {
    normState = US_STATE_NAME_MAP[normState];
  }

  const streetTokens = rawStreet ? rawStreet.split(' ') : [];
  const normStreetTokens = streetTokens.map((tok, idx) => {
    if (idx > 0 && STREET_TOKEN_MAP[tok]) {
      return STREET_TOKEN_MAP[tok];
    }
    if (DIRECTIONAL_MAP[tok]) {
      return DIRECTIONAL_MAP[tok];
    }
    if (STREET_TOKEN_MAP[tok] && idx === streetTokens.length - 1) {
      return STREET_TOKEN_MAP[tok];
    }
    return tok;
  });
  const normStreet = normStreetTokens.join(' ');

  const rawPostal = unwrapExcelTextId(String(input.postalCode ?? '').trim()).toUpperCase();
  let postal5 = '';
  if (rawPostal.length > 0) {
    if (normCountry === 'US') {
      const digits = rawPostal.replace(/\D/g, '');
      if (digits.length === 4) {
        postal5 = `0${digits}`;
      } else if (digits.length >= 5) {
        postal5 = digits.slice(0, 5);
      } else {
        postal5 = digits;
      }
    } else {
      postal5 = rawPostal.replace(/[^A-Z0-9]/g, '').slice(0, 10);
    }
  }

  if (!normStreet && !rawCity && !normState && !postal5) {
    return { normalized: '', postal5: '', addressHash: '' };
  }

  const normalized = `${normStreet}|${rawCity}|${normState}|${postal5}|${normCountry}`;
  return {
    normalized,
    postal5,
    addressHash: sha256Hex(normalized),
  };
}

/**
 * Normalize vendor charge codes and descriptions into canonical `{ chargeCode, chargeType }`.
 *
 * @param {string | null | undefined} raw
 * @param {string} [vendorType]
 * @returns {{ chargeCode: string, chargeType: 'FREIGHT' | 'ACCESSORIAL' | 'FUEL' | 'PICK_PACK' | 'KIT' | 'STORAGE' | 'VAS' | 'TAX' | 'OTHER' }}
 */
export function normalizeChargeCode(raw, vendorType) {
  const vt = typeof vendorType === 'string' ? vendorType.trim().toLowerCase() : '';
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    if (vt === '3pl') {
      return { chargeCode: 'OTHER', chargeType: 'OTHER' };
    }
    return { chargeCode: 'BASE', chargeType: 'FREIGHT' };
  }

  const cleaned = stripBom(String(raw))
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^A-Z0-9& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return vt === '3pl'
      ? { chargeCode: 'OTHER', chargeType: 'OTHER' }
      : { chargeCode: 'BASE', chargeType: 'FREIGHT' };
  }

  if (CHARGE_CODE_EXACT_MAP[cleaned]) {
    return { ...CHARGE_CODE_EXACT_MAP[cleaned] };
  }

  if (TAX_TOKEN_RE.test(cleaned)) {
    return { chargeCode: 'TAX', chargeType: 'TAX' };
  }

  for (const [needle, mapped] of CHARGE_CODE_SUBSTRING_RULES) {
    if (cleaned.includes(needle)) {
      return { ...mapped };
    }
  }

  const slug = cleaned.replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'OTHER';
  return { chargeCode: slug, chargeType: 'OTHER' };
}

/**
 * Normalize NMFC freight class values (e.g., `'070'` -> `'70'`, `'Class 92.5'` -> `'92.5'`).
 * Returns `null` for blank or unrecognized freight class values.
 *
 * @param {string | number | null | undefined} raw
 * @returns {string | null}
 */
export function normalizeNmfcClass(raw) {
  if (raw === null || raw === undefined) {
    return null;
  }
  let s = stripBom(String(raw)).trim().toUpperCase();
  if (s.length === 0 || NULL_PLACEHOLDERS.has(s.toLowerCase())) {
    return null;
  }
  s = s.replace(/^(?:NMFC\s*)?(?:FREIGHT\s*)?(?:CLASS|CLSS|CLS)[\s_:#-]*/i, '').trim();
  s = s.replace(/^0+(?=\d)/, '');
  if (!/^\d+(?:\.\d+)?$/.test(s)) {
    return null;
  }
  const num = Number(s);
  if (!Number.isFinite(num)) {
    return null;
  }
  const canonical = String(num);
  return VALID_NMFC_CLASSES.has(canonical) ? canonical : null;
}

// ---------------------------------------------------------------------------
// Format Detection & Parsers (RFC-4180 CSV/TSV, JSON/NDJSON, X12 EDI-210)
// ---------------------------------------------------------------------------

/**
 * Check delimiter column consistency across the first 25 non-empty lines (quote-aware).
 * @param {string} text
 * @param {string} delimiter
 * @returns {{ median: number, score: number }}
 */
function scoreDelimiter(text, delimiter) {
  const lines = [];
  let start = 0;
  while (start < text.length && lines.length < 25) {
    let end = text.indexOf('\n', start);
    if (end === -1) {
      end = text.length;
    }
    const line = text.slice(start, end).replace(/\r$/, '');
    start = end + 1;
    if (line.trim().length > 0) {
      lines.push(line);
    }
  }
  if (lines.length === 0) {
    return { median: 0, score: 0 };
  }

  const counts = lines.map((line) => {
    let inQuotes = false;
    let count = 1;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        count++;
      }
    }
    return count;
  });

  const sorted = [...counts].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (median < 2) {
    return { median, score: 0 };
  }
  const mean = counts.reduce((sum, v) => sum + v, 0) / counts.length;
  const variance = counts.reduce((sum, v) => sum + (v - mean) ** 2, 0) / counts.length;
  const stddev = Math.sqrt(variance);
  const penalty = stddev / Math.max(1, mean);
  return { median, score: median * Math.max(0, 1 - penalty) };
}

/**
 * Detect payload format from content signatures and optional filename extension.
 * @param {string} content
 * @param {string} [filename]
 * @returns {'csv' | 'tsv' | 'json' | 'edi210'}
 */
export function detectFormat(content, filename = '') {
  const clean = stripBom(typeof content === 'string' ? content : '');
  const trimmed = clean.trimStart();
  const ext = String(filename || '').toLowerCase().trim();

  // X12 EDI-210 detection via ISA header (standard '*' or dynamic element separator at index 3).
  if (
    /^ISA\*/.test(trimmed)
    || (trimmed.startsWith('ISA') && trimmed.length >= 106 && !/[A-Za-z0-9]/.test(trimmed[3]))
  ) {
    return 'edi210';
  }

  // JSON / NDJSON detection
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    return 'json';
  }

  if (ext.endsWith('.edi') || ext.endsWith('.x12') || ext.endsWith('.210')) {
    return 'edi210';
  }
  if (ext.endsWith('.json') || ext.endsWith('.ndjson')) {
    return 'json';
  }
  if (ext.endsWith('.tsv') || ext.endsWith('.tab')) {
    return 'tsv';
  }

  const tabStats = scoreDelimiter(clean, '\t');
  const commaStats = scoreDelimiter(clean, ',');
  if (tabStats.median >= 2 && tabStats.score > commaStats.score) {
    return 'tsv';
  }
  return 'csv';
}

/**
 * Disambiguate duplicate/empty headers deterministically (`Amount`, `Amount__2`, `Amount__3`).
 * @param {string[]} rawHeaders
 * @returns {string[]}
 */
function deduplicateHeaders(rawHeaders) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  return rawHeaders.map((raw, idx) => {
    const base = stripBom(String(raw ?? '')).trim() || `col_${idx + 1}`;
    const safeBase = DANGEROUS_KEYS.has(base) ? `col_${base}` : base;
    const seen = counts.get(safeBase) ?? 0;
    counts.set(safeBase, seen + 1);
    return seen === 0 ? safeBase : `${safeBase}__${seen + 1}`;
  });
}

/**
 * Score a candidate header row for preamble/title-banner skipping (DOMAIN_ENGINE.md §3.2.4).
 * @param {string[]} cells
 * @returns {number}
 */
function scoreHeaderRow(cells) {
  if (cells.length < 2) {
    return 0;
  }
  let nonEmpty = 0;
  let textTokens = 0;
  let numericTokens = 0;
  let aliasHits = 0;
  const allAliases = new Set();
  for (const fields of Object.values(CANONICAL_FIELDS_BY_DATASET)) {
    for (const f of fields) {
      allAliases.add(normalizeHeaderToken(f.key));
      for (const a of f.aliases) {
        allAliases.add(normalizeHeaderToken(a));
      }
    }
  }

  for (const cell of cells) {
    const t = String(cell ?? '').trim();
    if (!t) {
      continue;
    }
    nonEmpty++;
    if (/^[+-]?\$?\d[\d.,]*%?$/.test(t) || parseDateToIso(t) !== null) {
      numericTokens++;
    } else if (/[A-Za-z]/.test(t)) {
      textTokens++;
      const norm = normalizeHeaderToken(t);
      if (allAliases.has(norm)) {
        aliasHits++;
      }
    }
  }

  const total = cells.length;
  return (0.40 * (nonEmpty / total))
    + (0.35 * (textTokens / total))
    + (0.25 * (aliasHits / total))
    - (0.30 * (numericTokens / total));
}

/**
 * Determine if a parsed data row is a trailing subtotal/footer summary row.
 * @param {string[]} cells
 * @param {string[]} headers
 * @returns {boolean}
 */
function isFooterSummaryRow(cells, headers) {
  const firstFew = cells.slice(0, 3).map((c) => String(c ?? '').trim()).filter(Boolean);
  if (!firstFew.some((c) => FOOTER_ROW_RE.test(c))) {
    return false;
  }
  // Keep row if it actually contains a tracking/order/BOL/date identifier in another column.
  for (let i = 0; i < headers.length; i++) {
    const h = normalizeHeaderToken(headers[i]);
    if (/(tracking|pro|bol|order|invoice date|ship date|snapshot date)/.test(h)) {
      const v = String(cells[i] ?? '').trim();
      if (v.length > 0 && !FOOTER_ROW_RE.test(v)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Parse RFC-4180 CSV/TSV with full diagnostics for internal callers.
 * @param {string} content
 * @param {{ delimiter?: ',' | '\t' | ';' | '|', skipRows?: number }} [opts]
 * @returns {{ headers: string[], rows: Record<string, string>[], delimiter: string, warnings: string[] }}
 */
function parseDelimitedDetailed(content, opts = {}) {
  if (typeof content !== 'string') {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Delimited input must be a string.');
  }
  assertMaxBytes(content, opts.maxBytes);

  const text = stripBom(content);
  if (text.trim().length === 0) {
    return { headers: [], rows: [], delimiter: opts.delimiter || ',', warnings: [] };
  }

  /** @type {string} */
  let delimiter = ',';
  if (opts.delimiter === '\t' || opts.delimiter === ',' || opts.delimiter === ';' || opts.delimiter === '|') {
    delimiter = opts.delimiter;
  } else {
    const tabStats = scoreDelimiter(text, '\t');
    const commaStats = scoreDelimiter(text, ',');
    delimiter = (tabStats.median >= 2 && tabStats.score > commaStats.score) ? '\t' : ',';
  }

  // Character-by-character RFC-4180 state machine.
  const FIELD_START = 0;
  const IN_UNQUOTED = 1;
  const IN_QUOTED = 2;
  const AFTER_QUOTE = 3;

  /** @type {string[][]} */
  const rawRows = [];
  /** @type {string[]} */
  let currentRow = [];
  let field = '';
  let leadingWs = '';
  let state = FIELD_START;
  let line = 1;
  let quoteOpenLine = 1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (state === FIELD_START) {
      if (ch === '"') {
        leadingWs = '';
        state = IN_QUOTED;
        quoteOpenLine = line;
      } else if (ch === delimiter) {
        currentRow.push(leadingWs.trim());
        leadingWs = '';
        field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') {
          i++;
        }
        if (currentRow.length > 0 || leadingWs.length > 0) {
          currentRow.push('');
          rawRows.push(currentRow);
          currentRow = [];
        }
        leadingWs = '';
        field = '';
        line++;
      } else if (ch === ' ' || (ch === '\t' && delimiter !== '\t')) {
        leadingWs += ch;
      } else {
        field = leadingWs + ch;
        leadingWs = '';
        state = IN_UNQUOTED;
      }
    } else if (state === IN_UNQUOTED) {
      if (ch === delimiter) {
        currentRow.push(unwrapExcelTextId(field.trim()));
        field = '';
        state = FIELD_START;
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') {
          i++;
        }
        currentRow.push(unwrapExcelTextId(field.trim()));
        rawRows.push(currentRow);
        currentRow = [];
        field = '';
        state = FIELD_START;
        line++;
      } else {
        if (field.length >= MAX_CELL_CHARS) {
          throw new AppError('BAD_IMPORT_FORMAT', 400, `Cell exceeds maximum length (${MAX_CELL_CHARS} chars) on line ${line}.`);
        }
        field += ch;
      }
    } else if (state === IN_QUOTED) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          if (field.length >= MAX_CELL_CHARS) {
            throw new AppError('BAD_IMPORT_FORMAT', 400, `Cell exceeds maximum length (${MAX_CELL_CHARS} chars) on line ${line}.`);
          }
          field += '"';
          i++;
        } else {
          state = AFTER_QUOTE;
        }
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') {
          i++;
        }
        field += '\n';
        line++;
      } else if (ch === '\n') {
        field += '\n';
        line++;
      } else {
        if (field.length >= MAX_CELL_CHARS) {
          throw new AppError('BAD_IMPORT_FORMAT', 400, `Cell exceeds maximum length (${MAX_CELL_CHARS} chars) on line ${line}.`);
        }
        field += ch;
      }
    } else if (state === AFTER_QUOTE) {
      if (ch === delimiter) {
        currentRow.push(field);
        field = '';
        state = FIELD_START;
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') {
          i++;
        }
        currentRow.push(field);
        rawRows.push(currentRow);
        currentRow = [];
        field = '';
        state = FIELD_START;
        line++;
      } else if (ch === ' ' || (ch === '\t' && delimiter !== '\t')) {
        // Allow trailing spaces between closing quote and delimiter/EOL.
      } else {
        throw new AppError('BAD_IMPORT_FORMAT', 400, `Malformed quoted field on line ${line}: unexpected character "${ch}".`);
      }
    }

    if (rawRows.length > MAX_ROWS) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, `Input exceeds maximum row limit (${MAX_ROWS}).`);
    }
  }

  if (state === IN_QUOTED) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `Unclosed quoted field starting on line ${quoteOpenLine}.`);
  }
  if (state === IN_UNQUOTED) {
    currentRow.push(unwrapExcelTextId(field.trim()));
    rawRows.push(currentRow);
  } else if (state === AFTER_QUOTE) {
    currentRow.push(field);
    rawRows.push(currentRow);
  } else if (state === FIELD_START && currentRow.length > 0) {
    currentRow.push('');
    rawRows.push(currentRow);
  }

  // Filter strictly blank rows before header selection.
  const nonEmptyRows = rawRows.filter((row) => row.some((cell) => String(cell ?? '').trim().length > 0));
  if (nonEmptyRows.length === 0) {
    return { headers: [], rows: [], delimiter, warnings: [] };
  }

  /** @type {string[]} */
  const warnings = [];
  let headerIdx = 0;

  if (typeof opts.skipRows === 'number' && opts.skipRows > 0) {
    headerIdx = Math.min(Math.floor(opts.skipRows), nonEmptyRows.length - 1);
  } else if (nonEmptyRows.length >= 2) {
    const scanLimit = Math.min(14, nonEmptyRows.length - 1);
    for (let r = 0; r < scanLimit; r++) {
      const candidate = nonEmptyRows[r];
      const next = nonEmptyRows[r + 1];
      if (candidate.length >= 2 && scoreHeaderRow(candidate) >= 0.55 && next.length >= candidate.length * 0.7) {
        headerIdx = r;
        break;
      }
    }
    if (headerIdx > 0) {
      warnings.push(`Skipped ${headerIdx} preamble row(s) before detected header row.`);
    }
  }

  const rawHeaderRow = nonEmptyRows[headerIdx];
  const blankHeaderCount = rawHeaderRow.filter((h) => stripBom(String(h ?? '')).trim().length === 0).length;
  if (blankHeaderCount > 0) {
    warnings.push(`Header row contains ${blankHeaderCount} missing/blank header(s); assigned placeholder col_N name(s).`);
  }
  const allHeaderCellsNumeric = rawHeaderRow.length > 0 && rawHeaderRow.every((h) => {
    const t = stripBom(String(h ?? '')).trim();
    return t.length === 0 || /^[+-]?[$€£₹]?\d[\d.,]*%?$/.test(t) || parseDateToIso(t) !== null;
  });
  if (allHeaderCellsNumeric) {
    warnings.push('Missing or non-text header row detected; verify column mapping before importing.');
  }

  const headers = deduplicateHeaders(rawHeaderRow);
  /** @type {Record<string, string>[]} */
  const rows = [];
  let footerSkipped = 0;
  let shiftedRows = 0;

  for (let r = headerIdx + 1; r < nonEmptyRows.length; r++) {
    const cells = nonEmptyRows[r];
    if (isFooterSummaryRow(cells, headers)) {
      footerSkipped++;
      continue;
    }
    if (cells.length !== headers.length) {
      shiftedRows++;
      if (shiftedRows <= 5) {
        warnings.push(`Row ${r + 1}: shifted column count (expected ${headers.length}, got ${cells.length}).`);
      }
    }
    /** @type {Record<string, string>} */
    const rowObj = {};
    for (let c = 0; c < headers.length; c++) {
      safeSet(rowObj, headers[c], c < cells.length ? cells[c] : '');
    }
    rows.push(rowObj);
  }

  if (shiftedRows > 5) {
    warnings.push(`Additional ${shiftedRows - 5} row(s) had shifted column counts (total ${shiftedRows}).`);
  }
  if (footerSkipped > 0) {
    warnings.push(`Skipped ${footerSkipped} summary/footer row(s).`);
  }

  return { headers, rows, delimiter, warnings };
}

/**
 * Parse a single logical RFC-4180 record string into field cells.
 * @param {string} record
 * @param {string} delimiter
 * @returns {string[]}
 */
function parseDelimitedRecord(record, delimiter) {
  /** @type {string[]} */
  const cells = [];
  let field = '';
  let inQuotes = false;
  let fieldStartedQuoted = false;

  for (let i = 0; i < record.length; i++) {
    const ch = record[i];
    if (inQuotes) {
      if (ch === '"') {
        if (record[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
      fieldStartedQuoted = true;
    } else if (ch === delimiter) {
      cells.push(fieldStartedQuoted ? field : unwrapExcelTextId(field.trim()));
      field = '';
      fieldStartedQuoted = false;
    } else {
      field += ch;
    }
  }
  cells.push(fieldStartedQuoted ? field : unwrapExcelTextId(field.trim()));
  return cells;
}

/**
 * Count unescaped double quotes in a line chunk to detect multi-line quoted CSV records.
 * @param {string} line
 * @returns {number}
 */
function countRawQuotes(line) {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') {
      count++;
    }
  }
  return count;
}

/**
 * Memory-safe line-by-line delimited stream parser using `node:readline`.
 * Accepts a file path or any Node.js Readable stream. Handles UTF-8/UTF-16LE/UTF-16BE BOM
 * when given a file path, multi-line quoted fields, shifted columns, and missing headers.
 *
 * When `opts.onRow` is provided, rows are streamed with O(1) memory (`rows` in result is `[]`).
 *
 * @param {string | import('node:stream').Readable} readableOrPath
 * @param {{
 *   delimiter?: ',' | '\t' | ';' | '|',
 *   skipRows?: number,
 *   maxBytes?: number,
 *   maxRows?: number,
 *   onRow?: (row: Record<string, string>, meta: { rowIndex: number, headers: string[] }) => void | Promise<void>,
 * }} [opts]
 * @returns {Promise<{ headers: string[], rows: Record<string, string>[], delimiter: string, warnings: string[], rowCount: number }>}
 */
export async function parseDelimitedStream(readableOrPath, opts = {}) {
  const maxBytes = (typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0)
    ? Math.floor(opts.maxBytes)
    : MAX_BYTES;
  const maxRows = (typeof opts.maxRows === 'number' && Number.isFinite(opts.maxRows) && opts.maxRows > 0)
    ? Math.floor(opts.maxRows)
    : MAX_ROWS;
  const skipRows = (typeof opts.skipRows === 'number' && opts.skipRows > 0)
    ? Math.floor(opts.skipRows)
    : 0;
  const onRow = typeof opts.onRow === 'function' ? opts.onRow : null;

  /** @type {import('node:stream').Readable} */
  let sourceStream;
  let ownsStream = false;
  /** @type {import('node:stream').Readable} */
  let lineInput;

  if (typeof readableOrPath === 'string') {
    const stat = fs.statSync(readableOrPath);
    if (stat.size > maxBytes) {
      const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
      throw new AppError('PAYLOAD_TOO_LARGE', 413, `Input payload exceeds maximum allowed size (${mb} MB).`);
    }
    const bomBuf = Buffer.alloc(3);
    const fd = fs.openSync(readableOrPath, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, bomBuf, 0, 3, 0);
    } finally {
      fs.closeSync(fd);
    }

    ownsStream = true;
    if (bytesRead >= 3 && bomBuf[0] === 0xEF && bomBuf[1] === 0xBB && bomBuf[2] === 0xBF) {
      sourceStream = fs.createReadStream(readableOrPath, { start: 3, encoding: 'utf8' });
      lineInput = sourceStream;
    } else if (bytesRead >= 2 && bomBuf[0] === 0xFF && bomBuf[1] === 0xFE) {
      sourceStream = fs.createReadStream(readableOrPath, { start: 2, encoding: 'utf16le' });
      lineInput = sourceStream;
    } else if (bytesRead >= 2 && bomBuf[0] === 0xFE && bomBuf[1] === 0xFF) {
      sourceStream = fs.createReadStream(readableOrPath, { start: 2 });
      const decoder = new TextDecoder('utf-16be', { fatal: false });
      const decodeTransform = new Transform({
        decodeStrings: true,
        transform(chunk, _enc, cb) {
          cb(null, decoder.decode(chunk, { stream: true }));
        },
        flush(cb) {
          cb(null, decoder.decode());
        },
      });
      lineInput = sourceStream.pipe(decodeTransform);
    } else {
      sourceStream = fs.createReadStream(readableOrPath, { encoding: 'utf8' });
      lineInput = sourceStream;
    }
  } else if (readableOrPath && typeof readableOrPath[Symbol.asyncIterator] === 'function') {
    sourceStream = readableOrPath;
    lineInput = readableOrPath;
  } else {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'parseDelimitedStream requires a file path or Readable stream.');
  }

  const rl = readline.createInterface({ input: lineInput, crlfDelay: Infinity });
  /** @type {string[]} */
  const warnings = [];
  /** @type {string[]} */
  let headers = [];
  /** @type {Record<string, string>[]} */
  const rows = [];
  let delimiter = (opts.delimiter === '\t' || opts.delimiter === ',' || opts.delimiter === ';' || opts.delimiter === '|')
    ? opts.delimiter
    : '';
  let nonEmptySeen = 0;
  let rowCount = 0;
  let shiftedRows = 0;
  let footerSkipped = 0;
  let bytesSeen = 0;
  let isFirstLine = true;
  let pendingRecord = '';
  let pendingQuotes = 0;

  try {
    for await (let line of rl) {
      if (isFirstLine) {
        line = stripBom(line);
        isFirstLine = false;
      }
      bytesSeen += Buffer.byteLength(line, 'utf8') + 1;
      if (bytesSeen > maxBytes) {
        const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
        throw new AppError('PAYLOAD_TOO_LARGE', 413, `Stream payload exceeds maximum allowed size (${mb} MB).`);
      }

      if (pendingRecord.length > 0) {
        pendingRecord += `\n${line}`;
        pendingQuotes += countRawQuotes(line);
        if (pendingQuotes % 2 !== 0) {
          continue;
        }
      } else {
        if (line.trim().length === 0) {
          continue;
        }
        const qCount = countRawQuotes(line);
        if (qCount % 2 !== 0) {
          pendingRecord = line;
          pendingQuotes = qCount;
          continue;
        }
        pendingRecord = line;
      }

      const logicalLine = pendingRecord;
      pendingRecord = '';
      pendingQuotes = 0;

      if (!delimiter) {
        const tabStats = scoreDelimiter(logicalLine, '\t');
        const commaStats = scoreDelimiter(logicalLine, ',');
        delimiter = (tabStats.median >= 2 && tabStats.score > commaStats.score) ? '\t' : ',';
      }

      const cells = parseDelimitedRecord(logicalLine, delimiter);
      if (!cells.some((c) => String(c ?? '').trim().length > 0)) {
        continue;
      }

      nonEmptySeen++;
      if (headers.length === 0) {
        if (nonEmptySeen <= skipRows) {
          continue;
        }
        const blankCount = cells.filter((h) => stripBom(String(h ?? '')).trim().length === 0).length;
        if (blankCount > 0) {
          warnings.push(`Header row contains ${blankCount} missing/blank header(s); assigned placeholder col_N name(s).`);
        }
        const allNumeric = cells.length > 0 && cells.every((h) => {
          const t = stripBom(String(h ?? '')).trim();
          return t.length === 0 || /^[+-]?[$€£₹]?\d[\d.,]*%?$/.test(t) || parseDateToIso(t) !== null;
        });
        if (allNumeric) {
          warnings.push('Missing or non-text header row detected; verify column mapping before importing.');
        }
        headers = deduplicateHeaders(cells);
        continue;
      }

      if (isFooterSummaryRow(cells, headers)) {
        footerSkipped++;
        continue;
      }

      if (cells.length !== headers.length) {
        shiftedRows++;
        if (shiftedRows <= 5) {
          warnings.push(`Row ${rowCount + 1}: shifted column count (expected ${headers.length}, got ${cells.length}).`);
        }
      }

      rowCount++;
      if (rowCount > maxRows) {
        throw new AppError('BAD_IMPORT_FORMAT', 400, `Input exceeds maximum row limit (${maxRows}).`);
      }

      /** @type {Record<string, string>} */
      const rowObj = {};
      for (let c = 0; c < headers.length; c++) {
        safeSet(rowObj, headers[c], c < cells.length ? cells[c] : '');
      }

      if (onRow) {
        await onRow(rowObj, { rowIndex: rowCount - 1, headers });
      } else {
        rows.push(rowObj);
      }
    }

    if (pendingRecord.length > 0) {
      warnings.push('Unclosed quoted record at end of stream; parsed best-effort.');
      if (headers.length === 0) {
        headers = deduplicateHeaders(parseDelimitedRecord(pendingRecord, delimiter || ','));
      } else {
        const cells = parseDelimitedRecord(pendingRecord, delimiter || ',');
        /** @type {Record<string, string>} */
        const rowObj = {};
        for (let c = 0; c < headers.length; c++) {
          safeSet(rowObj, headers[c], c < cells.length ? cells[c] : '');
        }
        rowCount++;
        if (onRow) {
          await onRow(rowObj, { rowIndex: rowCount - 1, headers });
        } else {
          rows.push(rowObj);
        }
      }
    }
  } finally {
    rl.close();
    if (ownsStream && sourceStream && typeof sourceStream.destroy === 'function') {
      sourceStream.destroy();
    }
  }

  if (shiftedRows > 5) {
    warnings.push(`Additional ${shiftedRows - 5} row(s) had shifted column counts (total ${shiftedRows}).`);
  }
  if (footerSkipped > 0) {
    warnings.push(`Skipped ${footerSkipped} summary/footer row(s).`);
  }

  return { headers, rows, delimiter: delimiter || ',', warnings, rowCount };
}

/**
 * Full RFC-4180 CSV/TSV parser (BOM, CRLF/LF, quoted commas, escaped `""`, embedded newlines, duplicate headers).
 * @param {string} content
 * @param {{ delimiter?: ',' | '\t' | ';' | '|', skipRows?: number }} [opts]
 * @returns {{ headers: string[], rows: Record<string, string>[] }}
 */
export function parseDelimited(content, opts = {}) {
  const result = parseDelimitedDetailed(content, opts);
  return { headers: result.headers, rows: result.rows };
}

/**
 * Flatten a nested JSON object up to depth 3 using `.` separator, guarding against prototype pollution.
 * @param {unknown} node
 * @param {string} prefix
 * @param {number} depth
 * @param {Record<string, unknown>} out
 */
function flattenJsonObject(node, prefix, depth, out) {
  if (depth > MAX_JSON_DEPTH) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `JSON nesting exceeds maximum depth (${MAX_JSON_DEPTH}).`);
  }
  if (node === null || node === undefined || typeof node !== 'object' || Array.isArray(node)) {
    if (prefix) {
      safeSet(out, prefix, node === undefined ? null : node);
    }
    return;
  }
  for (const key of Object.keys(node)) {
    if (DANGEROUS_KEYS.has(key)) {
      continue;
    }
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const val = node[key];
    if (val !== null && typeof val === 'object' && !Array.isArray(val) && depth < 3) {
      flattenJsonObject(val, fullKey, depth + 1, out);
    } else if (Array.isArray(val)) {
      safeSet(out, fullKey, JSON.stringify(val));
    } else {
      safeSet(out, fullKey, val === undefined ? null : val);
    }
  }
}

/**
 * Verify JSON nesting depth recursively to protect against deeply nested DoS inputs.
 * @param {unknown} node
 * @param {number} depth
 */
function assertJsonDepth(node, depth) {
  if (depth > MAX_JSON_DEPTH) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `JSON nesting exceeds maximum depth (${MAX_JSON_DEPTH}).`);
  }
  if (node === null || typeof node !== 'object') {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      assertJsonDepth(item, depth + 1);
    }
  } else {
    for (const key of Object.keys(node)) {
      assertJsonDepth(node[key], depth + 1);
    }
  }
}

/**
 * Parse a JSON array, envelope object (`rows|data|lines|invoices|...`), or NDJSON stream into tabular records.
 * @param {string} content
 * @returns {{ headers: string[], rows: Record<string, unknown>[] }}
 */
export function parseJsonRecords(content) {
  if (typeof content !== 'string') {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'JSON input must be a string.');
  }
  assertMaxBytes(content);
  const clean = stripBom(content).trim();
  if (!clean) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'JSON payload is empty.');
  }

  /** @type {unknown[]} */
  let records = [];
  let parsed;

  try {
    parsed = JSON.parse(clean);
  } catch {
    // Attempt NDJSON (one JSON object per non-empty line).
    const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, 'Invalid JSON payload.');
    }
    try {
      records = lines.map((line) => JSON.parse(line));
    } catch (ndErr) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, `Unable to parse JSON/NDJSON payload: ${ndErr.message}`);
    }
  }

  if (parsed !== undefined) {
    assertJsonDepth(parsed, 0);
    if (Array.isArray(parsed)) {
      records = parsed;
    } else if (parsed && typeof parsed === 'object') {
      let foundKey = null;
      for (const key of JSON_ENVELOPE_KEYS) {
        if (Array.isArray(parsed[key])) {
          foundKey = key;
          break;
        }
      }
      if (!foundKey) {
        throw new AppError(
          'BAD_IMPORT_FORMAT',
          400,
          `JSON envelope object must contain an array under one of: ${JSON_ENVELOPE_KEYS.join(', ')}.`,
        );
      }
      records = parsed[foundKey];
    } else {
      throw new AppError('BAD_IMPORT_FORMAT', 400, 'JSON payload must be an array of objects or an envelope object.');
    }
  }

  if (records.length > MAX_ROWS) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `JSON payload exceeds maximum row limit (${MAX_ROWS}).`);
  }

  /** @type {string[]} */
  const headers = [];
  const headerSet = new Set();
  /** @type {Record<string, unknown>[]} */
  const rows = [];

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, `JSON record at index ${i} must be an object.`);
    }
    /** @type {Record<string, unknown>} */
    const flat = {};
    flattenJsonObject(rec, '', 0, flat);
    for (const key of Object.keys(flat)) {
      if (!headerSet.has(key)) {
        headerSet.add(key);
        headers.push(key);
      }
    }
    rows.push(flat);
  }

  return { headers, rows };
}

/**
 * Parse an X12 `N2` implied-cents monetary element (e.g., `"34500"` -> `34500`, `"-1500"` -> `-1500`),
 * or explicit decimal if `.` is present (e.g., `"345.00"` -> `34500`).
 * @param {string | undefined} raw
 * @returns {number}
 */
function parseEdiAmountCents(raw) {
  if (raw === undefined || raw === null) {
    return 0;
  }
  const s = String(raw).trim();
  if (!s) {
    return 0;
  }
  if (s.includes('.') || s.includes(',')) {
    return parseCurrencyToCents(s);
  }
  if (/^[+-]?\d+$/.test(s)) {
    const val = Number(s);
    if (!Number.isSafeInteger(val)) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, `EDI N2 amount exceeds safe integer cents: "${s}".`);
    }
    return val === 0 ? 0 : val;
  }
  return parseCurrencyToCents(s);
}

/**
 * Convert weight value with X12 unit code (`K` = kg, `L`/`G` = lb) to pounds.
 * @param {string | undefined} rawWeight
 * @param {string | undefined} unitCode
 * @returns {string}
 */
function ediWeightToLbStr(rawWeight, unitCode) {
  const w = parseNumber(rawWeight);
  if (w === null) {
    return '';
  }
  const u = String(unitCode || 'L').trim().toUpperCase();
  if (u === 'K') {
    return String(Math.round((w / 0.45359237) * 1000) / 1000);
  }
  return String(w);
}

const EDI210_HEADERS = Object.freeze([
  'invoice_number',
  'invoice_date',
  'ship_date',
  'promised_delivery_date',
  'actual_delivery_date',
  'tracking_or_pro',
  'bol_number',
  'order_id',
  'work_order_ref',
  'po_number',
  'scac',
  'payment_method',
  'purpose_code',
  'service_code',
  'line_number',
  'charge_type',
  'charge_code',
  'description',
  'qty',
  'billed_weight_lb',
  'billed_nmfc_class',
  'nmfc_code',
  'volume',
  'volume_qualifier',
  'dest_name',
  'dest_street1',
  'dest_city',
  'dest_state',
  'dest_postal_code',
  'dest_country',
  'rate',
  'billed_amount',
  'billed_cents',
  'invoice_total_cents',
  'currency',
]);

/**
 * Parse ANSI X12 EDI-210 (v004010) Freight Details and Invoice with detailed warnings.
 * Handles dynamic element separator `ISA[3]`, subelement separator `ISA[104]`, segment terminator `ISA[105]`,
 * implied-cents `N2` (`B307`, `L104`, `L305`), explicit decimals, negative credits, and `L7` NMFC class.
 *
 * @param {string} content
 * @returns {{
 *   headers: string[],
 *   rows: Record<string, string>[],
 *   meta: { interchangeControlNo: string, isaDate: string, segmentCount: number, scac: string },
 *   warnings: string[],
 * }}
 */
function parseEdi210Detailed(content, opts = {}) {
  if (typeof content !== 'string') {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'EDI-210 input must be a string.');
  }
  assertMaxBytes(content, opts.maxBytes);

  const text = stripBom(content).replace(/^\s+/, '');
  if (!text.startsWith('ISA') || text.length < 106) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Invalid EDI-210: payload must start with a 106-character ISA header.');
  }

  const elementSep = text[3];
  const segmentTerm = text[105];
  if (!elementSep || !segmentTerm || /[A-Za-z0-9]/.test(elementSep)) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Invalid EDI-210: malformed ISA delimiter positions.');
  }

  /** @type {string[]} */
  const warnings = [];
  const trimmedEnd = text.trimEnd();
  if (segmentTerm !== '\n' && segmentTerm !== '\r' && !trimmedEnd.endsWith(segmentTerm)) {
    warnings.push(`EDI_TRUNCATED: Payload does not end with segment terminator "${segmentTerm}".`);
  }

  const rawSegments = segmentTerm === '\n' || segmentTerm === '\r'
    ? text.split(/\r?\n/)
    : text.split(segmentTerm);

  const segments = rawSegments
    .map((seg) => seg.replace(/^[\r\n]+|[\r\n]+$/g, '').trim())
    .filter((seg) => seg.length > 0);

  if (segments.length > MAX_EDI_SEGMENTS) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `EDI-210 exceeds maximum segment limit (${MAX_EDI_SEGMENTS}).`);
  }

  /** @type {Record<string, string>[]} */
  const rows = [];

  let interchangeControlNo = '';
  let isaDate = '';
  let primaryScac = '';
  let stCount = 0;
  let sawIea = false;

  // Transaction-set (ST..SE) scoped state.
  let inSt210 = false;
  let stSegmentCount = 0;
  let lineSeq = 0;
  let invoiceNumber = '';
  let trackingOrPro = '';
  let bolNumber = '';
  let orderId = '';
  let workOrderRef = '';
  let poNumber = '';
  let invoiceDate = '';
  let shipDate = '';
  let promisedDeliveryDate = '';
  let actualDeliveryDate = '';
  let paymentMethod = '';
  let purposeCode = '00';
  let weightUnitDefault = 'L';
  let scac = '';
  let invoiceTotalCents = 0;
  let l3TotalCents = 0;
  let currency = 'USD';

  // Address loop state.
  let currentPartyQual = '';
  let destName = '';
  let destStreet1 = '';
  let destCity = '';
  let destState = '';
  let destPostalCode = '';
  let destCountry = '';

  // LX loop state.
  let loopQty = '';
  let loopWeightLb = '';
  let loopVolume = '';
  let loopVolumeQual = '';
  let loopDesc = '';
  let loopNmfcCode = '';
  let loopNmfcClass = '';
  /** @type {Record<string, string>[]} */
  let loopRows = [];
  /** @type {Record<string, string>[]} */
  let invoiceRows = [];

  const resetTransaction = () => {
    stSegmentCount = 0;
    lineSeq = 0;
    invoiceNumber = '';
    trackingOrPro = '';
    bolNumber = '';
    orderId = '';
    workOrderRef = '';
    poNumber = '';
    invoiceDate = '';
    shipDate = '';
    promisedDeliveryDate = '';
    actualDeliveryDate = '';
    paymentMethod = '';
    purposeCode = '00';
    weightUnitDefault = 'L';
    scac = '';
    invoiceTotalCents = 0;
    l3TotalCents = 0;
    currency = 'USD';
    currentPartyQual = '';
    destName = '';
    destStreet1 = '';
    destCity = '';
    destState = '';
    destPostalCode = '';
    destCountry = '';
    loopQty = '';
    loopWeightLb = '';
    loopVolume = '';
    loopVolumeQual = '';
    loopDesc = '';
    loopNmfcCode = '';
    loopNmfcClass = '';
    loopRows = [];
    invoiceRows = [];
  };

  const finalizeInvoiceRows = () => {
    // If ST*210 carried no L1 segments but had a non-zero B307/L305 total, synthesize one FREIGHT line.
    if (invoiceRows.length === 0 && (invoiceTotalCents !== 0 || l3TotalCents !== 0)) {
      const amt = invoiceTotalCents !== 0 ? invoiceTotalCents : l3TotalCents;
      warnings.push(`EDI-210 invoice ${invoiceNumber || trackingOrPro || '(unknown)'} had no L1 segments; synthesized FREIGHT line from total.`);
      invoiceRows.push({
        invoice_number: invoiceNumber || trackingOrPro,
        invoice_date: invoiceDate,
        ship_date: shipDate,
        promised_delivery_date: promisedDeliveryDate,
        actual_delivery_date: actualDeliveryDate,
        tracking_or_pro: trackingOrPro,
        bol_number: bolNumber,
        order_id: orderId,
        work_order_ref: workOrderRef,
        po_number: poNumber,
        scac,
        payment_method: paymentMethod,
        purpose_code: purposeCode,
        service_code: 'LTL_FAK',
        line_number: '1',
        charge_type: 'FREIGHT',
        charge_code: 'BASE',
        description: 'EDI-210 Freight Charge',
        qty: loopQty || '1',
        billed_weight_lb: loopWeightLb,
        billed_nmfc_class: loopNmfcClass,
        nmfc_code: loopNmfcCode,
        volume: loopVolume,
        volume_qualifier: loopVolumeQual,
        dest_name: destName,
        dest_street1: destStreet1,
        dest_city: destCity,
        dest_state: destState,
        dest_postal_code: destPostalCode,
        dest_country: destCountry || (US_STATE_CODES.has(destState.toUpperCase()) ? 'US' : ''),
        rate: centsToDecimalString(amt),
        billed_amount: centsToDecimalString(amt),
        billed_cents: String(amt),
        invoice_total_cents: String(amt),
        currency,
      });
    }

    // Back-fill header/address values discovered anywhere in ST..SE (e.g., if N1*CN appeared after B3 or L3 after L1).
    const resolvedTotalCents = invoiceTotalCents !== 0 ? invoiceTotalCents : l3TotalCents;
    const resolvedCountry = destCountry || (US_STATE_CODES.has(destState.toUpperCase()) ? 'US' : '');
    for (const r of invoiceRows) {
      if (!r.invoice_number) {
        r.invoice_number = invoiceNumber || trackingOrPro;
      }
      if (!r.bol_number && bolNumber) {
        r.bol_number = bolNumber;
      }
      if (!r.order_id && orderId) {
        r.order_id = orderId;
      }
      if (!r.work_order_ref && workOrderRef) {
        r.work_order_ref = workOrderRef;
      }
      if (!r.po_number && poNumber) {
        r.po_number = poNumber;
      }
      if (!r.dest_name && destName) {
        r.dest_name = destName;
      }
      if (!r.dest_street1 && destStreet1) {
        r.dest_street1 = destStreet1;
      }
      if (!r.dest_city && destCity) {
        r.dest_city = destCity;
      }
      if (!r.dest_state && destState) {
        r.dest_state = destState;
      }
      if (!r.dest_postal_code && destPostalCode) {
        r.dest_postal_code = destPostalCode;
      }
      if (!r.dest_country && resolvedCountry) {
        r.dest_country = resolvedCountry;
      }
      if (!r.ship_date && shipDate) {
        r.ship_date = shipDate;
      }
      if (!r.promised_delivery_date && promisedDeliveryDate) {
        r.promised_delivery_date = promisedDeliveryDate;
      }
      if (!r.actual_delivery_date && actualDeliveryDate) {
        r.actual_delivery_date = actualDeliveryDate;
      }
      r.invoice_total_cents = String(resolvedTotalCents);
      rows.push(r);
    }
  };

  for (const seg of segments) {
    const el = seg.split(elementSep);
    const tag = (el[0] || '').trim().toUpperCase();

    if (tag === 'ISA') {
      isaDate = parseDateToIso((el[9] || '').trim()) || (el[9] || '').trim();
      interchangeControlNo = (el[13] || '').trim();
      continue;
    }

    if (tag === 'IEA') {
      sawIea = true;
      continue;
    }

    if (tag === 'GS' || tag === 'GE') {
      continue;
    }

    if (tag === 'ST') {
      if (inSt210) {
        warnings.push('EDI_TRUNCATED: ST*210 transaction set missing closing SE before next ST segment.');
        finalizeInvoiceRows();
        inSt210 = false;
      }
      const txType = (el[1] || '').trim();
      if (txType === '210') {
        inSt210 = true;
        stCount++;
        resetTransaction();
        stSegmentCount = 1;
      } else {
        inSt210 = false;
        warnings.push(`Skipped non-210 EDI transaction set: ST*${txType}.`);
      }
      continue;
    }

    if (!inSt210) {
      continue;
    }

    stSegmentCount++;

    if (tag === 'SE') {
      if (el.length < 2) {
        warnings.push('EDI_TRUNCATED: Truncated SE segment missing segment count.');
      } else {
        const declaredCount = Number.parseInt((el[1] || '').trim(), 10);
        if (Number.isInteger(declaredCount) && declaredCount !== stSegmentCount) {
          warnings.push(`EDI-210 SE01 segment count mismatch: declared ${declaredCount}, observed ${stSegmentCount}.`);
        }
      }
      finalizeInvoiceRows();
      inSt210 = false;
      continue;
    }

    if (tag === 'B3') {
      if (el.length < 8) {
        warnings.push(`EDI_TRUNCATED: Truncated B3 segment (${el.length - 1} element(s)); parsed available fields.`);
      }
      trackingOrPro = (el[2] || '').trim();
      invoiceNumber = (el[3] || '').trim() || trackingOrPro;
      paymentMethod = (el[4] || '').trim();
      weightUnitDefault = (el[5] || 'L').trim().toUpperCase() || 'L';
      invoiceDate = parseDateToIso((el[6] || '').trim()) || '';
      if (el[7] !== undefined && String(el[7]).trim() !== '') {
        try {
          invoiceTotalCents = parseEdiAmountCents(el[7]);
        } catch (err) {
          warnings.push(`EDI_TRUNCATED: Malformed B307 amount "${el[7]}" (${err.message}).`);
        }
      }
      shipDate = parseDateToIso((el[9] || '').trim()) || shipDate;
      scac = (el[11] || '').trim();
      if (!primaryScac && scac) {
        primaryScac = scac;
      }
    } else if (tag === 'B3A') {
      purposeCode = (el[1] || '00').trim() || '00';
      if (purposeCode === '01' || purposeCode === '04') {
        warnings.push(`EDI-210 invoice ${invoiceNumber || '(pending)'} has purpose code ${purposeCode} (cancel/change).`);
      }
    } else if (tag === 'C3') {
      const curr = (el[1] || '').trim().toUpperCase();
      if (/^[A-Z]{3}$/.test(curr)) {
        currency = curr;
      }
    } else if (tag === 'N9') {
      const qual = (el[1] || '').trim().toUpperCase();
      const val = (el[2] || '').trim();
      if (!val) {
        continue;
      }
      if (qual === 'BM' && !bolNumber) {
        bolNumber = val;
      } else if (qual === 'PO' && !poNumber) {
        poNumber = val;
      } else if ((qual === 'IK' || qual === 'CR' || qual === 'CN') && !orderId) {
        orderId = val;
      } else if (qual === 'WO' && !workOrderRef) {
        workOrderRef = val;
      } else if (qual === '2I' && !trackingOrPro) {
        trackingOrPro = val;
      }
    } else if (tag === 'G62') {
      const qual = (el[1] || '').trim().toUpperCase();
      const dt = parseDateToIso((el[2] || '').trim());
      if (!dt) {
        continue;
      }
      if (qual === '11' || qual === '86') {
        shipDate = dt;
      } else if (qual === '37' || qual === '17') {
        promisedDeliveryDate = dt;
      } else if (qual === 'X1' || qual === 'D1') {
        actualDeliveryDate = dt;
      }
    } else if (tag === 'N1') {
      currentPartyQual = (el[1] || '').trim().toUpperCase();
      if (currentPartyQual === 'CN') {
        destName = (el[2] || '').trim();
      }
    } else if (tag === 'N3') {
      if (currentPartyQual === 'CN') {
        destStreet1 = [el[1], el[2]].map((v) => String(v || '').trim()).filter(Boolean).join(' ');
      }
    } else if (tag === 'N4') {
      if (currentPartyQual === 'CN') {
        destCity = (el[1] || '').trim();
        destState = (el[2] || '').trim().toUpperCase();
        destPostalCode = (el[3] || '').trim();
        destCountry = (el[4] || '').trim().toUpperCase();
      }
    } else if (tag === 'LX') {
      loopQty = '';
      loopWeightLb = '';
      loopVolume = '';
      loopVolumeQual = '';
      loopDesc = '';
      loopNmfcCode = '';
      loopNmfcClass = '';
      loopRows = [];
    } else if (tag === 'L5') {
      loopDesc = (el[2] || '').trim();
      if (!loopNmfcCode && el[3]) {
        loopNmfcCode = (el[3] || '').trim();
      }
    } else if (tag === 'L0') {
      if (el.length < 2) {
        warnings.push('EDI_TRUNCATED: Truncated L0 segment.');
        continue;
      }
      loopQty = (el[2] || el[8] || '').trim();
      const wtUnit = (el[5] || weightUnitDefault || 'L').trim().toUpperCase();
      if (el[4] !== undefined && String(el[4]).trim() !== '') {
        loopWeightLb = ediWeightToLbStr(el[4], wtUnit);
      }
      if (el[6] !== undefined && String(el[6]).trim() !== '') {
        loopVolume = String(el[6]).trim();
        loopVolumeQual = String(el[7] || '').trim();
      }
    } else if (tag === 'L1') {
      if (el.length < 5) {
        warnings.push(`EDI_TRUNCATED: Truncated L1 segment (${el.length - 1} element(s)); skipped.`);
        continue;
      }
      lineSeq++;
      let chargeCents = 0;
      try {
        chargeCents = parseEdiAmountCents(el[4]);
      } catch (err) {
        warnings.push(`EDI_TRUNCATED: Malformed L104 amount "${el[4]}" (${err.message}); skipped line.`);
        continue;
      }
      const rawRate = (el[2] || '').trim();
      const rawCode = (el[5] || '').trim();
      const l106Class = normalizeNmfcClass(el[6]);
      const rawDesc = (el[8] || '').trim() || loopDesc;
      const lookupCode = rawCode || rawDesc || (lineSeq === 1 ? 'FREIGHT' : '');
      const normalizedCharge = normalizeChargeCode(lookupCode, 'ltl');
      const resolvedClass = loopNmfcClass || l106Class || '';

      /** @type {Record<string, string>} */
      const lineRow = {
        invoice_number: invoiceNumber || trackingOrPro,
        invoice_date: invoiceDate,
        ship_date: shipDate,
        promised_delivery_date: promisedDeliveryDate,
        actual_delivery_date: actualDeliveryDate,
        tracking_or_pro: trackingOrPro,
        bol_number: bolNumber,
        order_id: orderId,
        work_order_ref: workOrderRef,
        po_number: poNumber,
        scac,
        payment_method: paymentMethod,
        purpose_code: purposeCode,
        service_code: 'LTL_FAK',
        line_number: String(lineSeq),
        charge_type: normalizedCharge.chargeType,
        charge_code: normalizedCharge.chargeCode,
        description: rawDesc || rawCode || normalizedCharge.chargeCode,
        qty: loopQty || '1',
        billed_weight_lb: loopWeightLb,
        billed_nmfc_class: resolvedClass,
        nmfc_code: loopNmfcCode,
        volume: loopVolume,
        volume_qualifier: loopVolumeQual,
        dest_name: destName,
        dest_street1: destStreet1,
        dest_city: destCity,
        dest_state: destState,
        dest_postal_code: destPostalCode,
        dest_country: destCountry,
        rate: rawRate,
        billed_amount: centsToDecimalString(chargeCents),
        billed_cents: String(chargeCents),
        invoice_total_cents: String(invoiceTotalCents),
        currency,
      };
      loopRows.push(lineRow);
      invoiceRows.push(lineRow);
    } else if (tag === 'L7') {
      const candidateCode = (el[5] || el[3] || el[4] || '').trim();
      const candidateClass = normalizeNmfcClass(el[7]) || normalizeNmfcClass(el[6]) || '';
      if (candidateCode) {
        loopNmfcCode = candidateCode;
      }
      if (candidateClass) {
        loopNmfcClass = candidateClass;
      }
      // Retroactively attach L7 NMFC code/class to L1 lines emitted earlier inside the same LX loop.
      for (const lr of loopRows) {
        if (candidateCode && !lr.nmfc_code) {
          lr.nmfc_code = candidateCode;
        }
        if (candidateClass && !lr.billed_nmfc_class) {
          lr.billed_nmfc_class = candidateClass;
        }
      }
    } else if (tag === 'L3') {
      if (el.length < 2) {
        warnings.push('EDI_TRUNCATED: Truncated L3 segment.');
        continue;
      }
      if (el.length < 6) {
        warnings.push(`EDI_TRUNCATED: Truncated L3 segment (${el.length - 1} element(s)); parsed available fields.`);
      }
      const wtUnit = (el[2] || weightUnitDefault || 'L').trim().toUpperCase();
      if (el[1] !== undefined && String(el[1]).trim() !== '' && !loopWeightLb) {
        loopWeightLb = ediWeightToLbStr(el[1], wtUnit);
      }
      if (el[5] !== undefined && String(el[5]).trim() !== '') {
        try {
          l3TotalCents = parseEdiAmountCents(el[5]);
        } catch (err) {
          warnings.push(`EDI_TRUNCATED: Malformed L305 amount "${el[5]}" (${err.message}).`);
        }
      }
    }
  }

  // Flush if file ended before SE.
  if (inSt210) {
    warnings.push('EDI_TRUNCATED: EDI-210 transaction set missing closing SE segment.');
    finalizeInvoiceRows();
  }
  if (stCount > 0 && !sawIea) {
    warnings.push('EDI_TRUNCATED: Interchange missing closing IEA segment.');
  }

  if (stCount === 0) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'EDI payload contains no ST*210 freight invoice transaction sets.');
  }

  return {
    headers: [...EDI210_HEADERS],
    rows,
    meta: {
      interchangeControlNo,
      isaDate,
      segmentCount: segments.length,
      scac: primaryScac,
    },
    warnings,
  };
}

/**
 * Parse an ANSI X12 EDI-210 interchange into canonical invoice line rows + metadata.
 * @param {string} content
 * @returns {{
 *   headers: string[],
 *   rows: Record<string, string>[],
 *   meta: { interchangeControlNo: string, isaDate: string, segmentCount: number, scac: string },
 * }}
 */
export function parseEdi210(content) {
  const res = parseEdi210Detailed(content);
  return {
    headers: res.headers,
    rows: res.rows,
    meta: res.meta,
  };
}

/**
 * Auto-detect and parse CSV, TSV, JSON/NDJSON, or X12 EDI-210 documents.
 * Accepts strings or raw Buffer/Uint8Array/ArrayBuffer inputs (BOM-aware UTF-8/UTF-16LE/UTF-16BE).
 * Enforces 10 MiB default safety cap (`opts.maxBytes` override supported).
 * @param {string | Buffer | Uint8Array | ArrayBuffer} content
 * @param {{ format?: 'auto' | 'csv' | 'tsv' | 'json' | 'edi210', filename?: string, skipRows?: number, maxBytes?: number }} [opts]
 */
export function parseDocument(content, opts = {}) {
  const isBuf = content instanceof ArrayBuffer || ArrayBuffer.isView(content);
  if (!isBuf && typeof content !== 'string') {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Uploaded content is empty.');
  }
  assertMaxBytes(content, opts.maxBytes);
  const text = isBuf ? decodeTextBuffer(content) : content;
  if (text.trim().length === 0) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Uploaded content is empty.');
  }
  const requestedFormat = opts.format && opts.format !== 'auto' ? String(opts.format).toLowerCase() : 'auto';
  const format = requestedFormat === 'auto' ? detectFormat(text, opts.filename) : requestedFormat;

  if (!VALID_FORMATS.has(format)) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `Unsupported format "${format}". Supported: csv, tsv, json, edi210.`);
  }

  if (format === 'edi210') {
    const edi = parseEdi210Detailed(text, { maxBytes: opts.maxBytes });
    return { format: 'edi210', headers: edi.headers, rows: edi.rows, meta: edi.meta, warnings: edi.warnings };
  }
  if (format === 'json') {
    const j = parseJsonRecords(text);
    return { format: 'json', headers: j.headers, rows: j.rows, meta: null, warnings: [] };
  }
  const delim = format === 'tsv' ? '\t' : ',';
  const parsed = parseDelimitedDetailed(text, { delimiter: delim, skipRows: opts.skipRows, maxBytes: opts.maxBytes });
  return { format, headers: parsed.headers, rows: parsed.rows, meta: null, warnings: parsed.warnings };
}

// ---------------------------------------------------------------------------
// Header Normalization, Preset Suggestion & Upload Inspection
// ---------------------------------------------------------------------------

/**
 * Normalize a column header for deterministic fuzzy matching.
 * @param {string} raw
 * @returns {string}
 */
function normalizeHeaderToken(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  let s = stripBom(raw)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

  // Strip parenthetical unit hints (e.g. "Weight (lb)" -> "Weight").
  s = s.replace(/\s*[([][A-Za-z0-9 %/$]+[\])]\s*/g, ' ');
  // Split camelCase / PascalCase.
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  s = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!s) {
    return '';
  }
  return s.split(' ').map((tok) => HEADER_SYNONYM_MAP[tok] || tok).join(' ');
}

/**
 * Compute bounded Damerau-Levenshtein similarity (0..1).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function damerauSimilarity(a, b) {
  if (a === b) {
    return 1;
  }
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) {
    return 0;
  }
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return 1 - dp[m][n] / Math.max(m, n);
}

/**
 * Token Jaccard similarity (0..1).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function tokenJaccard(a, b) {
  if (!a || !b) {
    return 0;
  }
  const setA = new Set(a.split(' '));
  const setB = new Set(b.split(' '));
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) {
      inter++;
    }
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Auto-map headers to canonical fields for a datasetType using 4-tier deterministic scoring.
 * @param {string[]} headers
 * @param {string} datasetType
 * @returns {{ columnMap: Record<string, string>, avgScore: number }}
 */
function autoMapHeaders(headers, datasetType) {
  const fields = CANONICAL_FIELDS_BY_DATASET[datasetType] || CANONICAL_FIELDS_BY_DATASET.invoices;
  const normHeaders = headers.map((h) => ({ raw: h, norm: normalizeHeaderToken(h), lower: h.trim().toLowerCase() }));

  /** @type {Array<{ headerIdx: number, headerRaw: string, fieldKey: string, score: number, priority: number }>} */
  const candidates = [];

  for (let fi = 0; fi < fields.length; fi++) {
    const field = fields[fi];
    const normAliases = [normalizeHeaderToken(field.key), ...field.aliases.map(normalizeHeaderToken)].filter(Boolean);
    const lowerAliases = new Set([field.key.toLowerCase(), ...field.aliases.map((a) => a.toLowerCase())]);

    for (let hi = 0; hi < normHeaders.length; hi++) {
      const h = normHeaders[hi];
      if (!h.norm) {
        continue;
      }
      let best = 0;
      if (lowerAliases.has(h.lower)) {
        best = 1.0;
      } else if (normAliases.includes(h.norm)) {
        best = 0.98;
      } else {
        for (const alias of normAliases) {
          const jacc = tokenJaccard(h.norm, alias);
          if (jacc >= 0.5) {
            best = Math.max(best, 0.80 + 0.14 * jacc);
          }
          const dl = damerauSimilarity(h.norm, alias);
          if (dl >= 0.78) {
            best = Math.max(best, 0.89 * dl);
          }
        }
      }
      if (best >= 0.65) {
        candidates.push({ headerIdx: hi, headerRaw: h.raw, fieldKey: field.key, score: best, priority: fi });
      }
    }
  }

  candidates.sort((a, b) => (b.score - a.score) || (a.priority - b.priority) || (a.headerIdx - b.headerIdx));

  /** @type {Record<string, string>} */
  const columnMap = {};
  const usedFields = new Set();
  const usedHeaders = new Set();
  let scoreSum = 0;
  let scoreCount = 0;

  for (const c of candidates) {
    if (usedFields.has(c.fieldKey) || usedHeaders.has(c.headerRaw)) {
      continue;
    }
    columnMap[c.fieldKey] = c.headerRaw;
    usedFields.add(c.fieldKey);
    usedHeaders.add(c.headerRaw);
    scoreSum += c.score;
    scoreCount++;
  }

  return {
    columnMap,
    avgScore: scoreCount > 0 ? scoreSum / scoreCount : 0,
  };
}

/**
 * Score a mapping preset against uploaded headers.
 * @param {string[]} headers
 * @param {object} preset
 * @returns {{ score: number, mapped: Record<string, string>, hitCount: number }}
 */
function scorePreset(headers, preset) {
  const byLower = new Map();
  const byNorm = new Map();
  for (const h of headers) {
    byLower.set(h.trim().toLowerCase(), h);
    const n = normalizeHeaderToken(h);
    if (n && !byNorm.has(n)) {
      byNorm.set(n, h);
    }
  }

  const presetMap = preset && preset.columnMap && typeof preset.columnMap === 'object' ? preset.columnMap : {};
  const entries = Object.entries(presetMap);
  if (entries.length === 0) {
    return { score: 0, mapped: {}, hitCount: 0 };
  }

  /** @type {Record<string, string>} */
  const mapped = {};
  let hitCount = 0;

  for (const [canonical, sourceHeader] of entries) {
    if (typeof sourceHeader !== 'string' || !sourceHeader.trim()) {
      continue;
    }
    const lower = sourceHeader.trim().toLowerCase();
    const exact = byLower.get(lower);
    if (exact) {
      mapped[canonical] = exact;
      hitCount++;
      continue;
    }
    const normMatch = byNorm.get(normalizeHeaderToken(sourceHeader));
    if (normMatch) {
      mapped[canonical] = normMatch;
      hitCount++;
    }
  }

  const coverage = hitCount / entries.length;
  const headerUtilization = headers.length > 0 ? hitCount / headers.length : 0;
  // Blend preset coverage (75%) and file header utilization (25%); custom presets get tiny tie-break bonus.
  const score = (0.75 * coverage) + (0.25 * Math.min(1, headerUtilization));
  return { score, mapped, hitCount };
}

/**
 * Detect most likely datasetType from uploaded headers when omitted.
 * @param {string[]} headers
 * @returns {'invoices' | 'rate_cards' | 'skus' | 'addresses' | 'wms_orders' | 'storage_snapshots' | 'ltl_bols'}
 */
function inferDatasetType(headers) {
  const normSet = new Set(headers.map((h) => normalizeHeaderToken(h)));
  const lowerSet = new Set(headers.map((h) => h.trim().toLowerCase()));

  if (lowerSet.has('bol_number') && lowerSet.has('signed_weight_lb')) return 'ltl_bols';
  if (lowerSet.has('snapshot_date') && (lowerSet.has('storage_unit') || lowerSet.has('pallets'))) return 'storage_snapshots';
  if (lowerSet.has('address_type') && (lowerSet.has('street1') || lowerSet.has('postal_code'))) return 'addresses';
  if (lowerSet.has('actual_weight_lb') && lowerSet.has('length_in') && !lowerSet.has('invoice_number')) return 'skus';
  if (lowerSet.has('effective_from') && (lowerSet.has('discount_pct') || lowerSet.has('fee_schedule_json') || lowerSet.has('min_weight_lb'))) return 'rate_cards';
  if ((lowerSet.has('order_id') || lowerSet.has('name') || lowerSet.has('order #'))
    && !lowerSet.has('invoice_number') && !lowerSet.has('billed_amount') && !lowerSet.has('net amount')) {
    return 'wms_orders';
  }
  if (lowerSet.has('invoice_number') || lowerSet.has('billed_amount') || normSet.has('invoice number')) {
    return 'invoices';
  }

  let bestType = 'invoices';
  let bestScore = -1;
  for (const ds of VALID_DATASET_TYPES) {
    const auto = autoMapHeaders(headers, ds);
    const fields = CANONICAL_FIELDS_BY_DATASET[ds];
    const reqHit = fields.filter((f) => f.required && auto.columnMap[f.key]).length;
    const reqTotal = Math.max(1, fields.filter((f) => f.required).length);
    const mappedCount = Object.keys(auto.columnMap).length;
    const score = (reqHit / reqTotal) * 2 + (mappedCount / Math.max(1, fields.length));
    if (score > bestScore) {
      bestScore = score;
      bestType = ds;
    }
  }
  return /** @type {any} */ (bestType);
}

/**
 * Suggest the best matching built-in or custom mapping preset and generate a canonical columnMap.
 *
 * @param {string[]} headers
 * @param {string} [datasetType]
 * @param {Array<object>} [customPresets=[]]
 * @returns {{ matchedPreset: string | null, confidence: number, columnMap: Record<string, string> }}
 */
export function suggestPresetAndMap(headers, datasetType, customPresets = []) {
  const safeHeaders = Array.isArray(headers) ? headers.map((h) => String(h ?? '')) : [];
  if (safeHeaders.length === 0) {
    return { matchedPreset: null, confidence: 0, columnMap: {} };
  }

  const targetDataset = datasetType && VALID_DATASET_TYPES.has(datasetType) ? datasetType : null;
  const customList = Array.isArray(customPresets) ? customPresets : [];
  const allPresets = [
    ...customList.map((p) => ({ preset: p, isCustom: true })),
    ...BUILTIN_PRESETS.map((p) => ({ preset: p, isCustom: false })),
  ].filter(({ preset }) => !targetDataset || preset.datasetType === targetDataset);

  let bestPreset = null;
  let bestScore = 0;
  let bestMapped = {};
  let bestHits = 0;

  for (const { preset, isCustom } of allPresets) {
    const { score, mapped, hitCount } = scorePreset(safeHeaders, preset);
    const adjusted = score + (isCustom ? 0.005 : 0);
    if (hitCount >= 2 && adjusted > bestScore) {
      bestScore = adjusted;
      bestPreset = preset;
      bestMapped = mapped;
      bestHits = hitCount;
    }
  }

  const effectiveDataset = targetDataset || (bestPreset ? bestPreset.datasetType : inferDatasetType(safeHeaders));
  const auto = autoMapHeaders(safeHeaders, effectiveDataset);

  if (bestPreset && bestScore >= 0.35 && bestHits >= 2) {
    // Preserve preset mappings first, fill any unmapped canonical fields from header auto-match.
    /** @type {Record<string, string>} */
    const merged = { ...auto.columnMap, ...bestMapped };
    const confidence = Math.min(1, Math.round(Math.max(0, bestScore - (bestPreset.isSystem ? 0 : 0.005)) * 1000) / 1000);
    return {
      matchedPreset: bestPreset.code,
      confidence,
      columnMap: merged,
    };
  }

  const fieldCount = (CANONICAL_FIELDS_BY_DATASET[effectiveDataset] || []).length || 1;
  const mappedCount = Object.keys(auto.columnMap).length;
  const fallbackConfidence = mappedCount > 0
    ? Math.min(0.95, Math.round(((mappedCount / Math.min(fieldCount, safeHeaders.length)) * 0.8 + auto.avgScore * 0.2) * 1000) / 1000)
    : 0;

  return {
    matchedPreset: null,
    confidence: fallbackConfidence,
    columnMap: auto.columnMap,
  };
}

/**
 * Format a `mapping_presets` DB row to camelCase DTO.
 * @param {Record<string, unknown>} row
 */
function formatPresetRow(row) {
  let columnMap = {};
  try {
    const parsed = JSON.parse(String(row.column_map_json || '{}'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      columnMap = parsed;
    }
  } catch {
    columnMap = {};
  }
  return {
    id: String(row.id),
    workspaceId: row.workspace_id ? String(row.workspace_id) : null,
    code: String(row.code),
    name: String(row.name),
    vendorType: row.vendor_type ? String(row.vendor_type) : null,
    datasetType: String(row.dataset_type),
    format: String(row.format || 'csv'),
    skipRows: Number(row.skip_rows || 0),
    columnMap,
    isSystem: Number(row.is_system) === 1,
    createdAt: row.created_at ? String(row.created_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}

/**
 * Read-only inspection of uploaded content: detects format, datasetType, sample rows, preset & column map.
 *
 * @param {import('node:sqlite').DatabaseSync | null} db
 * @param {string | null} workspaceId
 * @param {{ content: string, filename?: string, format?: string, datasetType?: string, skipRows?: number }} input
 */
export function inspectUpload(db, workspaceId, input) {
  if (!input || input.content === null || input.content === undefined) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Upload content is required.');
  }
  assertMaxBytes(input.content, input.maxBytes);
  const decodedContent = (input.content instanceof ArrayBuffer || ArrayBuffer.isView(input.content))
    ? decodeTextBuffer(input.content)
    : input.content;
  if (typeof decodedContent !== 'string' || decodedContent.trim().length === 0) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Upload content is required.');
  }

  const parsed = parseDocument(decodedContent, {
    format: /** @type {any} */ (input.format || 'auto'),
    filename: input.filename || '',
    skipRows: input.skipRows,
    maxBytes: input.maxBytes,
  });

  /** @type {Array<object>} */
  let customPresets = [];
  if (db && workspaceId) {
    const rows = rowsToArr(
      db.prepare('SELECT * FROM mapping_presets WHERE workspace_id = ? ORDER BY name ASC').all(workspaceId),
    );
    customPresets = rows.map(formatPresetRow);
  }

  const requestedDataset = input.datasetType && VALID_DATASET_TYPES.has(input.datasetType)
    ? input.datasetType
    : null;
  const detectedDatasetType = requestedDataset
    || (parsed.format === 'edi210' ? 'invoices' : inferDatasetType(parsed.headers));

  const suggestion = suggestPresetAndMap(parsed.headers, detectedDatasetType, customPresets);
  const warnings = [...parsed.warnings];

  const canonicalFields = (CANONICAL_FIELDS_BY_DATASET[detectedDatasetType] || []).map((f) => ({
    key: f.key,
    label: f.label,
    required: f.required,
  }));

  if (parsed.rows.length === 0) {
    warnings.push('No data rows detected in uploaded file.');
  }

  // Flag missing required canonical mappings to guide the UI mapper.
  for (const field of canonicalFields) {
    if (field.required && !suggestion.columnMap[field.key]) {
      if (detectedDatasetType === 'invoices' && field.key === 'billedAmount' && (suggestion.columnMap.billedCents || suggestion.columnMap.baseAmount)) {
        continue;
      }
      if (detectedDatasetType === 'skus' && ['lengthIn', 'widthIn', 'heightIn'].includes(field.key) && suggestion.columnMap.dimensions) {
        continue;
      }
      warnings.push(`Required column "${field.label}" (${field.key}) is not automatically mapped.`);
    }
  }

  return {
    format: parsed.format,
    detectedDatasetType,
    headers: parsed.headers,
    totalRows: parsed.rows.length,
    sampleRows: parsed.rows.slice(0, 10),
    suggestedPreset: suggestion.matchedPreset,
    confidence: suggestion.confidence,
    columnMap: suggestion.columnMap,
    canonicalFields,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Custom Mapping Preset CRUD
// ---------------------------------------------------------------------------

/**
 * List all built-in system presets plus custom presets belonging to `workspaceId`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 */
export function listPresets(db, workspaceId) {
  const customRows = rowsToArr(
    db.prepare(
      'SELECT * FROM mapping_presets WHERE workspace_id IS NULL OR workspace_id = ? ORDER BY is_system DESC, name ASC',
    ).all(workspaceId),
  );

  const byCode = new Map();
  for (const bp of BUILTIN_PRESETS) {
    byCode.set(bp.code, {
      ...bp,
      columnMap: { ...bp.columnMap },
      createdAt: null,
      updatedAt: null,
    });
  }

  /** @type {Array<object>} */
  const customPresets = [];
  for (const row of customRows) {
    const dto = formatPresetRow(row);
    if (dto.isSystem || dto.workspaceId === null) {
      byCode.set(dto.code, dto);
    } else {
      customPresets.push(dto);
    }
  }

  return [...byCode.values(), ...customPresets];
}

/**
 * Validate and normalize a user-supplied `columnMap`.
 * @param {unknown} rawMap
 * @returns {Record<string, string>}
 */
function validateColumnMap(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    throw new AppError('VALIDATION_ERROR', 400, 'columnMap must be a non-empty JSON object.');
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(rawMap)) {
    if (DANGEROUS_KEYS.has(k)) {
      continue;
    }
    const key = String(k).trim();
    if (!key || typeof v !== 'string') {
      continue;
    }
    const val = v.trim();
    if (val) {
      safeSet(out, key, val);
    }
  }
  if (Object.keys(out).length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'columnMap must map at least one canonical field to a source column.');
  }
  return out;
}

/**
 * Create a custom workspace-scoped mapping preset.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {{ code: string, name: string, vendorType?: string | null, datasetType: string, format?: string, skipRows?: number, columnMap: Record<string, string> }} input
 */
export function createCustomPreset(db, workspaceId, input) {
  if (!input || typeof input !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'Preset payload is required.');
  }
  const ws = rowToObj(db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId));
  if (!ws) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }

  const code = String(input.code || '').trim().toLowerCase();
  if (!PRESET_CODE_RE.test(code)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Preset code must be 2-64 characters (letters, digits, _, -).');
  }
  const name = String(input.name || '').trim();
  if (!name) {
    throw new AppError('VALIDATION_ERROR', 400, 'Preset name is required.');
  }
  const datasetType = String(input.datasetType || '').trim();
  if (!VALID_DATASET_TYPES.has(datasetType)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid datasetType "${datasetType}".`);
  }
  const vendorType = input.vendorType !== undefined && input.vendorType !== null && String(input.vendorType).trim() !== ''
    ? String(input.vendorType).trim().toLowerCase()
    : null;
  if (vendorType !== null && !VALID_VENDOR_TYPES.has(vendorType)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid vendorType "${vendorType}".`);
  }
  const format = String(input.format || 'csv').trim().toLowerCase();
  if (!VALID_FORMATS.has(format)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid format "${format}".`);
  }
  const skipRows = input.skipRows === undefined || input.skipRows === null ? 0 : Number(input.skipRows);
  if (!Number.isInteger(skipRows) || skipRows < 0 || skipRows > 100) {
    throw new AppError('VALIDATION_ERROR', 400, 'skipRows must be an integer between 0 and 100.');
  }
  const columnMap = validateColumnMap(input.columnMap);

  const dup = rowToObj(
    db.prepare('SELECT id FROM mapping_presets WHERE workspace_id = ? AND code = ?').get(workspaceId, code),
  );
  if (dup) {
    throw new AppError('CONFLICT', 409, `A mapping preset with code "${code}" already exists in this workspace.`);
  }

  const id = newId('pre');
  const ts = nowIso();
  db.prepare(`
    INSERT INTO mapping_presets (
      id, workspace_id, code, name, vendor_type, dataset_type, format, skip_rows,
      column_map_json, is_system, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(id, workspaceId, code, name, vendorType, datasetType, format, skipRows, JSON.stringify(columnMap), ts, ts);

  const created = rowToObj(db.prepare('SELECT * FROM mapping_presets WHERE id = ?').get(id));
  return formatPresetRow(created);
}

/**
 * Update a custom workspace-scoped mapping preset. System presets cannot be modified.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} presetId
 * @param {Partial<{ code: string, name: string, vendorType: string | null, datasetType: string, format: string, skipRows: number, columnMap: Record<string, string> }>} patch
 */
export function updateCustomPreset(db, workspaceId, presetId, patch) {
  if (!patch || typeof patch !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'Patch payload is required.');
  }
  const existing = rowToObj(
    db.prepare('SELECT * FROM mapping_presets WHERE id = ? AND workspace_id = ?').get(presetId, workspaceId),
  );
  if (!existing) {
    const sys = BUILTIN_PRESETS.find((p) => p.id === presetId || p.code === presetId)
      || rowToObj(db.prepare('SELECT id FROM mapping_presets WHERE id = ? AND workspace_id IS NULL').get(presetId));
    if (sys) {
      throw new AppError('VALIDATION_ERROR', 400, 'Built-in system presets cannot be modified.');
    }
    throw new AppError('NOT_FOUND', 404, 'Mapping preset not found.');
  }
  if (Number(existing.is_system) === 1) {
    throw new AppError('VALIDATION_ERROR', 400, 'Built-in system presets cannot be modified.');
  }

  const nextCode = patch.code !== undefined ? String(patch.code).trim().toLowerCase() : String(existing.code);
  if (!PRESET_CODE_RE.test(nextCode)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Preset code must be 2-64 characters (letters, digits, _, -).');
  }
  if (nextCode !== existing.code) {
    const conflict = rowToObj(
      db.prepare('SELECT id FROM mapping_presets WHERE workspace_id = ? AND code = ? AND id <> ?').get(workspaceId, nextCode, presetId),
    );
    if (conflict) {
      throw new AppError('CONFLICT', 409, `Another preset already uses code "${nextCode}".`);
    }
  }

  const nextName = patch.name !== undefined ? String(patch.name).trim() : String(existing.name);
  if (!nextName) {
    throw new AppError('VALIDATION_ERROR', 400, 'Preset name cannot be empty.');
  }

  const nextDataset = patch.datasetType !== undefined ? String(patch.datasetType).trim() : String(existing.dataset_type);
  if (!VALID_DATASET_TYPES.has(nextDataset)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid datasetType "${nextDataset}".`);
  }

  let nextVendorType = existing.vendor_type ? String(existing.vendor_type) : null;
  if (patch.vendorType !== undefined) {
    nextVendorType = (patch.vendorType === null || String(patch.vendorType).trim() === '')
      ? null
      : String(patch.vendorType).trim().toLowerCase();
    if (nextVendorType !== null && !VALID_VENDOR_TYPES.has(nextVendorType)) {
      throw new AppError('VALIDATION_ERROR', 400, `Invalid vendorType "${nextVendorType}".`);
    }
  }

  const nextFormat = patch.format !== undefined ? String(patch.format).trim().toLowerCase() : String(existing.format);
  if (!VALID_FORMATS.has(nextFormat)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid format "${nextFormat}".`);
  }

  const nextSkipRows = patch.skipRows !== undefined ? Number(patch.skipRows) : Number(existing.skip_rows);
  if (!Number.isInteger(nextSkipRows) || nextSkipRows < 0 || nextSkipRows > 100) {
    throw new AppError('VALIDATION_ERROR', 400, 'skipRows must be an integer between 0 and 100.');
  }

  const nextColumnMapJson = patch.columnMap !== undefined
    ? JSON.stringify(validateColumnMap(patch.columnMap))
    : String(existing.column_map_json);

  const ts = nowIso();
  db.prepare(`
    UPDATE mapping_presets
    SET code = ?, name = ?, vendor_type = ?, dataset_type = ?, format = ?, skip_rows = ?,
        column_map_json = ?, updated_at = ?
    WHERE id = ? AND workspace_id = ?
  `).run(nextCode, nextName, nextVendorType, nextDataset, nextFormat, nextSkipRows, nextColumnMapJson, ts, presetId, workspaceId);

  const updated = rowToObj(
    db.prepare('SELECT * FROM mapping_presets WHERE id = ? AND workspace_id = ?').get(presetId, workspaceId),
  );
  return formatPresetRow(updated);
}

/**
 * Delete a custom workspace-scoped mapping preset.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} presetId
 * @returns {{ deletedPresetId: string }}
 */
export function deleteCustomPreset(db, workspaceId, presetId) {
  const existing = rowToObj(
    db.prepare('SELECT id, is_system FROM mapping_presets WHERE id = ? AND workspace_id = ?').get(presetId, workspaceId),
  );
  if (!existing) {
    const sys = BUILTIN_PRESETS.find((p) => p.id === presetId || p.code === presetId)
      || rowToObj(db.prepare('SELECT id FROM mapping_presets WHERE id = ? AND workspace_id IS NULL').get(presetId));
    if (sys) {
      throw new AppError('VALIDATION_ERROR', 400, 'Built-in system presets cannot be deleted.');
    }
    throw new AppError('NOT_FOUND', 404, 'Mapping preset not found.');
  }
  if (Number(existing.is_system) === 1) {
    throw new AppError('VALIDATION_ERROR', 400, 'Built-in system presets cannot be deleted.');
  }
  db.prepare('DELETE FROM mapping_presets WHERE id = ? AND workspace_id = ?').run(presetId, workspaceId);
  return { deletedPresetId: presetId };
}

// ---------------------------------------------------------------------------
// Ingestion Pipeline (commitImport & deleteImportBatch)
// ---------------------------------------------------------------------------

/**
 * Format an `import_batches` DB row to camelCase DTO.
 * @param {Record<string, unknown>} row
 */
function formatBatchRow(row) {
  let warnings = [];
  let columnMap = {};
  try {
    const parsedW = JSON.parse(String(row.warnings_json || '[]'));
    if (Array.isArray(parsedW)) {
      warnings = parsedW;
    }
  } catch {
    warnings = [];
  }
  try {
    const parsedM = JSON.parse(String(row.column_map_json || '{}'));
    if (parsedM && typeof parsedM === 'object' && !Array.isArray(parsedM)) {
      columnMap = parsedM;
    }
  } catch {
    columnMap = {};
  }
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    vendorId: row.vendor_id ? String(row.vendor_id) : null,
    datasetType: String(row.dataset_type),
    sourceFilename: String(row.source_filename),
    format: String(row.format),
    presetCode: row.preset_code ? String(row.preset_code) : null,
    fileSha256: String(row.file_sha256),
    totalRows: Number(row.total_rows || 0),
    insertedRows: Number(row.inserted_rows || 0),
    skippedDuplicateRows: Number(row.skipped_duplicate_rows || 0),
    errorRows: Number(row.error_rows || 0),
    warnings,
    columnMap,
    createdAt: String(row.created_at),
  };
}

/**
 * Add an integer number of UTC days to an ISO `YYYY-MM-DD` date string (DST-immune).
 * @param {string} isoDate
 * @param {number} days
 * @returns {string}
 */
function addDaysUtc(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map((n) => Number.parseInt(n, 10));
  const ms = Date.UTC(y, m - 1, d) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Extract a mapped value from a row object using `columnMap`, falling back to normalized aliases.
 * @param {Record<string, unknown>} row
 * @param {Record<string, string>} columnMap
 * @param {string} canonicalKey
 * @param {string[]} [fallbacks]
 * @returns {unknown}
 */
function getMappedCell(row, columnMap, canonicalKey, fallbacks = []) {
  const mappedHeader = columnMap[canonicalKey];
  if (mappedHeader && Object.prototype.hasOwnProperty.call(row, mappedHeader)) {
    return row[mappedHeader];
  }
  if (Object.prototype.hasOwnProperty.call(row, canonicalKey)) {
    return row[canonicalKey];
  }
  for (const fb of fallbacks) {
    if (Object.prototype.hasOwnProperty.call(row, fb)) {
      return row[fb];
    }
  }
  return undefined;
}

/**
 * Parse a boolean cell (`1`, `true`, `yes`, `y`) safely.
 * @param {unknown} raw
 * @returns {number}
 */
function parseBoolFlag(raw) {
  if (raw === true || raw === 1) {
    return 1;
  }
  if (raw === false || raw === 0 || raw === null || raw === undefined) {
    return 0;
  }
  const s = String(raw).trim().toLowerCase();
  return (s === '1' || s === 'true' || s === 'yes' || s === 'y') ? 1 : 0;
}

/**
 * Parse an optional currency cell into cents; returns `null` for blank/null placeholders.
 * @param {unknown} raw
 * @returns {number | null}
 */
function parseOptionalCents(raw) {
  if (isNullishCell(raw)) {
    return null;
  }
  return parseCurrencyToCents(/** @type {any} */ (raw));
}

/**
 * Parse an integer-cents cell or currency string into integer cents.
 * @param {unknown} raw
 * @returns {number}
 */
function parseCentsField(raw) {
  if (isNullishCell(raw)) {
    return 0;
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) {
    return raw;
  }
  const s = String(raw).trim();
  if (/^[+-]?\d+$/.test(s)) {
    const val = Number(s);
    if (Number.isSafeInteger(val)) {
      return val === 0 ? 0 : val;
    }
  }
  return parseCurrencyToCents(s);
}

/**
 * Normalize a storage unit string into `'PALLET' | 'BIN' | 'CUBIC_FT' | null`.
 * @param {unknown} raw
 * @returns {'PALLET' | 'BIN' | 'CUBIC_FT' | null}
 */
function normalizeStorageUnit(raw) {
  if (isNullishCell(raw)) {
    return null;
  }
  const s = String(raw).trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_');
  if (s === 'PALLET' || s === 'PALLETS' || s === 'PLT' || s === 'PLTS') return 'PALLET';
  if (s === 'BIN' || s === 'BINS' || s === 'SHELF') return 'BIN';
  if (s === 'CUBIC_FT' || s === 'CUFT' || s === 'CU_FT' || s === 'CF' || s === 'CUBIC_FOOT' || s === 'CUBIC_FEET') return 'CUBIC_FT';
  return VALID_STORAGE_UNITS.has(s) ? /** @type {any} */ (s) : null;
}

/**
 * Normalize an address_type string into the SQLite enum values.
 * @param {unknown} raw
 * @returns {'COMMERCIAL_DOCK' | 'RESIDENTIAL' | 'LIMITED_ACCESS' | 'UNKNOWN'}
 */
function normalizeAddressType(raw) {
  if (isNullishCell(raw)) {
    return 'UNKNOWN';
  }
  const s = String(raw).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (VALID_ADDRESS_TYPES.has(s)) {
    return /** @type {any} */ (s);
  }
  if (s.includes('COMMERCIAL') || s.includes('DOCK') || s.includes('BUSINESS') || s === 'COMM') {
    return 'COMMERCIAL_DOCK';
  }
  if (s.includes('RESI') || s.includes('HOME')) {
    return 'RESIDENTIAL';
  }
  if (s.includes('LIMITED')) {
    return 'LIMITED_ACCESS';
  }
  return 'UNKNOWN';
}

/**
 * Normalize a WMS order status string into the SQLite enum values.
 * @param {unknown} rawStatus
 * @param {unknown} cancelledAt
 * @returns {'SHIPPED' | 'CANCELLED' | 'VOID' | 'PENDING' | 'VAS_COMPLETE'}
 */
function normalizeWmsStatus(rawStatus, cancelledAt) {
  if (!isNullishCell(cancelledAt)) {
    return 'CANCELLED';
  }
  if (isNullishCell(rawStatus)) {
    return 'SHIPPED';
  }
  const s = String(rawStatus).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (VALID_WMS_STATUSES.has(s)) {
    return /** @type {any} */ (s);
  }
  if (s.includes('CANCEL')) return 'CANCELLED';
  if (s.includes('VOID')) return 'VOID';
  if (s.includes('VAS') || s === 'COMPLETE' || s === 'COMPLETED') return 'VAS_COMPLETE';
  if (s.includes('PEND') || s.includes('UNFULFILL') || s === 'OPEN') return 'PENDING';
  return 'SHIPPED';
}

/**
 * Parse a JSON object string (or pass through plain object) for rate-card schedules.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeJsonObjectString(raw) {
  if (isNullishCell(raw)) {
    return '{}';
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return JSON.stringify(raw);
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return JSON.stringify(parsed);
    }
  } catch {
    // Fall back to empty JSON object below if invalid.
  }
  return '{}';
}

/**
 * Parse a JSON array string (or semicolon/comma-delimited list) of authorized accessorial codes.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeAuthorizedAccessorialsJson(raw) {
  if (isNullishCell(raw)) {
    return '[]';
  }
  /** @type {string[]} */
  let items = [];
  if (Array.isArray(raw)) {
    items = raw.map((v) => String(v));
  } else {
    const s = String(raw).trim();
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) {
          items = parsed.map((v) => String(v));
        }
      } catch {
        items = s.slice(1, -1).split(/[;,]/);
      }
    } else {
      items = s.split(/[;,|]/);
    }
  }
  const normalized = new Set();
  for (const item of items) {
    const t = String(item || '').trim();
    if (!t || NULL_PLACEHOLDERS.has(t.toLowerCase())) {
      continue;
    }
    normalized.add(normalizeChargeCode(t, 'ltl').chargeCode);
  }
  return JSON.stringify([...normalized].sort());
}

/**
 * Parse kit BOM definition (JSON array or `"SKU-A:1;SKU-B:2"` shorthand).
 * @param {unknown} raw
 * @returns {Array<{ sku: string, qty: number }>}
 */
function parseKitBom(raw) {
  if (isNullishCell(raw)) {
    return [];
  }
  if (Array.isArray(raw)) {
    return raw
      .filter((item) => item && typeof item === 'object' && item.sku)
      .map((item) => ({ sku: String(item.sku).trim(), qty: Math.max(1, Math.round(parseNumber(item.qty) ?? 1)) }));
  }
  const s = String(raw).trim();
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => item && typeof item === 'object' && item.sku)
          .map((item) => ({ sku: String(item.sku).trim(), qty: Math.max(1, Math.round(parseNumber(item.qty) ?? 1)) }));
      }
    } catch {
      return [];
    }
  }
  const out = [];
  for (const part of s.split(/[;,]/)) {
    const t = part.trim();
    if (!t) continue;
    const [skuPart, qtyPart] = t.split(/[:xX*]/);
    const sku = String(skuPart || '').trim();
    if (sku) {
      out.push({ sku, qty: Math.max(1, Math.round(parseNumber(qtyPart) ?? 1)) });
    }
  }
  return out;
}

/**
 * Expand FedEx Billing Online wide rows containing paired `Tracking ID Charge Description` /
 * `Tracking ID Charge Amount` columns (including suffixed pairs) into normalized line items.
 * @param {Record<string, unknown>[]} rows
 * @param {string[]} headers
 * @returns {Array<{ row: Record<string, unknown>, extraChargeDesc?: string, extraChargeAmountRaw?: unknown, unpivoted?: boolean }>}
 */
function expandFedExWideRows(rows, headers) {
  /** @type {Array<{ descHeader: string, amtHeader: string }>} */
  const chargePairs = [];
  for (const h of headers) {
    const m = /^Tracking ID Charge Description(?:\s*(\d+))?$/i.exec(h.trim());
    if (m) {
      const suffix = m[1] ? ` ${m[1]}` : '';
      const amtHeader = headers.find((cand) => cand.trim().toLowerCase() === `tracking id charge amount${suffix}`.toLowerCase());
      if (amtHeader) {
        chargePairs.push({ descHeader: h, amtHeader });
      }
    }
  }
  if (chargePairs.length === 0) {
    return rows.map((row) => ({ row }));
  }

  const expanded = [];
  for (const row of rows) {
    const baseAmtRaw = row['Transportation Charge Amount'];
    const netAmtRaw = row['Net Charge Amount'];
    const hasPairedValues = chargePairs.some((p) => !isNullishCell(row[p.descHeader]) && !isNullishCell(row[p.amtHeader]));

    if (!hasPairedValues) {
      expanded.push({ row });
      continue;
    }

    if (!isNullishCell(baseAmtRaw) || !isNullishCell(netAmtRaw)) {
      expanded.push({
        row,
        extraChargeDesc: 'Transportation Charge',
        extraChargeAmountRaw: !isNullishCell(baseAmtRaw) ? baseAmtRaw : netAmtRaw,
        unpivoted: true,
      });
    }

    for (const pair of chargePairs) {
      const desc = row[pair.descHeader];
      const amt = row[pair.amtHeader];
      if (!isNullishCell(desc) && !isNullishCell(amt)) {
        expanded.push({
          row,
          extraChargeDesc: String(desc).trim(),
          extraChargeAmountRaw: amt,
          unpivoted: true,
        });
      }
    }
  }
  return expanded;
}

/**
 * Commit an upload into SQLite inside a single atomic transaction (`withTransaction(db)`).
 * Supports all 7 datasetTypes: `invoices`, `rate_cards`, `skus`, `addresses`, `wms_orders`,
 * `storage_snapshots`, `ltl_bols` with idempotent `line_hash` deduplication (preserving
 * legitimate same-file double-bills via within-file occurrence ordinal).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   workspaceId: string,
 *   vendorId?: string | null,
 *   datasetType: 'invoices' | 'rate_cards' | 'skus' | 'addresses' | 'wms_orders' | 'storage_snapshots' | 'ltl_bols',
 *   content: string,
 *   filename: string,
 *   format?: 'auto' | 'csv' | 'tsv' | 'json' | 'edi210',
 *   presetCode?: string | null,
 *   columnMap?: Record<string, string>,
 *   skipRows?: number,
 * }} input
 */
export function commitImport(db, input) {
  if (!db) {
    throw new AppError('VALIDATION_ERROR', 400, 'DatabaseSync instance is required.');
  }
  if (!input || typeof input !== 'object') {
    throw new AppError('VALIDATION_ERROR', 400, 'Import input payload is required.');
  }
  const workspaceId = String(input.workspaceId || '').trim();
  if (!workspaceId) {
    throw new AppError('VALIDATION_ERROR', 400, 'workspaceId is required.');
  }
  const datasetType = String(input.datasetType || '').trim();
  if (!VALID_DATASET_TYPES.has(datasetType)) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid datasetType "${datasetType}".`);
  }
  if (input.content === null || input.content === undefined) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Import content is empty.');
  }
  assertMaxBytes(input.content, input.maxBytes);
  const decodedContent = (input.content instanceof ArrayBuffer || ArrayBuffer.isView(input.content))
    ? decodeTextBuffer(input.content)
    : input.content;
  if (typeof decodedContent !== 'string' || decodedContent.trim().length === 0) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'Import content is empty.');
  }
  const filename = String(input.filename || 'upload.csv').trim() || 'upload.csv';

  const workspace = rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(workspaceId));
  if (!workspace) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'Workspace not found.');
  }

  let vendor = null;
  const vendorId = input.vendorId ? String(input.vendorId).trim() : null;
  if (vendorId) {
    vendor = rowToObj(db.prepare('SELECT * FROM vendors WHERE id = ? AND workspace_id = ?').get(vendorId, workspaceId));
    if (!vendor) {
      throw new AppError('NOT_FOUND', 404, 'Vendor not found in workspace.');
    }
  }
  if (datasetType === 'invoices' && !vendor) {
    throw new AppError('VALIDATION_ERROR', 400, 'vendorId is required when importing invoices.');
  }

  const parsed = parseDocument(decodedContent, {
    format: /** @type {any} */ (input.format || 'auto'),
    filename,
    skipRows: input.skipRows,
    maxBytes: input.maxBytes,
  });

  const fileSha256 = sha256Hex(decodedContent);
  const warnings = [...parsed.warnings];

  // Resolve mapping preset and columnMap.
  const customRows = rowsToArr(
    db.prepare('SELECT * FROM mapping_presets WHERE workspace_id = ?').all(workspaceId),
  );
  const customPresets = customRows.map(formatPresetRow);

  let presetCode = input.presetCode ? String(input.presetCode).trim() : null;
  /** @type {Record<string, string>} */
  let resolvedMap = {};

  if (presetCode) {
    const foundPreset = customPresets.find((p) => p.code === presetCode)
      || BUILTIN_PRESETS.find((p) => p.code === presetCode);
    if (foundPreset) {
      resolvedMap = { ...foundPreset.columnMap };
    } else {
      warnings.push(`Requested preset "${presetCode}" was not found; falling back to auto-mapping.`);
      presetCode = null;
    }
  }

  const suggested = suggestPresetAndMap(parsed.headers, datasetType, customPresets);
  if (!presetCode && suggested.matchedPreset) {
    presetCode = suggested.matchedPreset;
    resolvedMap = { ...suggested.columnMap };
  } else if (Object.keys(resolvedMap).length === 0) {
    resolvedMap = { ...suggested.columnMap };
  }

  if (input.columnMap && typeof input.columnMap === 'object' && !Array.isArray(input.columnMap)) {
    for (const [k, v] of Object.entries(input.columnMap)) {
      if (!DANGEROUS_KEYS.has(k) && typeof v === 'string' && v.trim()) {
        safeSet(resolvedMap, k.trim(), v.trim());
      }
    }
  }

  if (parsed.format === 'edi210' && !presetCode) {
    presetCode = 'edi_210_default';
  }

  const batchId = newId('imp');
  const ts = nowIso();

  let totalRows = parsed.rows.length;
  let insertedRows = 0;
  let skippedDuplicateRows = 0;
  let errorRows = 0;

  withTransaction(db, () => {
    db.prepare(`
      INSERT INTO import_batches (
        id, workspace_id, vendor_id, dataset_type, source_filename, format,
        preset_code, file_sha256, total_rows, inserted_rows, skipped_duplicate_rows,
        error_rows, warnings_json, column_map_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, '[]', ?, ?)
    `).run(
      batchId,
      workspaceId,
      vendor ? vendor.id : null,
      datasetType,
      filename,
      parsed.format,
      presetCode,
      fileSha256,
      totalRows,
      JSON.stringify(resolvedMap),
      ts,
    );

    if (datasetType === 'invoices') {
      const workItems = (presetCode === 'fedex_billing_online' && parsed.format !== 'edi210')
        ? expandFedExWideRows(parsed.rows, parsed.headers)
        : parsed.rows.map((row) => ({ row }));

      totalRows = workItems.length;
      /** @type {Map<string, number>} */
      const seenCounts = new Map();
      /** @type {Map<string, string>} */
      const invoiceIdCache = new Map();
      /** @type {Map<string, number>} */
      const invoiceLineSeq = new Map();
      const touchedInvoiceIds = new Set();

      const findInvoiceStmt = db.prepare(
        'SELECT id FROM invoices WHERE workspace_id = ? AND vendor_id = ? AND invoice_number = ?',
      );
      const insertInvoiceStmt = db.prepare(`
        INSERT INTO invoices (
          id, workspace_id, vendor_id, import_batch_id, invoice_number, invoice_date,
          due_date, period_start, period_end, currency, total_billed_cents, line_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
      `);
      const insertLineStmt = db.prepare(`
        INSERT OR IGNORE INTO invoice_lines (
          id, workspace_id, invoice_id, vendor_id, import_batch_id, line_number, line_hash,
          tracking_or_pro, bol_number, order_id, work_order_ref, sku, ship_date,
          promised_delivery_date, actual_delivery_date, service_code, zone, charge_type,
          charge_code, description, qty, billed_weight_lb, billed_length_in, billed_width_in,
          billed_height_in, billed_dim_divisor, billed_nmfc_class, storage_unit,
          dest_street1, dest_city, dest_state, dest_postal_code, dest_country, dest_address_hash,
          billed_cents, base_charge_cents, fuel_charge_cents, raw_json
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?
        )
      `);

      for (let i = 0; i < workItems.length; i++) {
        const item = workItems[i];
        const row = item.row;
        const rowNum = i + 1;

        try {
          let invoiceNumber = cleanIdValue(getMappedCell(row, resolvedMap, 'invoiceNumber', ['invoice_number']), 'invoice_number', warnings, rowNum);
          const trackingOrPro = cleanIdValue(getMappedCell(row, resolvedMap, 'trackingOrPro', ['tracking_or_pro', 'tracking_number', 'pro_number']), 'tracking_or_pro', warnings, rowNum);
          const bolNumber = cleanIdValue(getMappedCell(row, resolvedMap, 'bolNumber', ['bol_number']), 'bol_number', warnings, rowNum);
          const orderId = cleanIdValue(getMappedCell(row, resolvedMap, 'orderId', ['order_id']), 'order_id', warnings, rowNum);
          const workOrderRef = cleanIdValue(getMappedCell(row, resolvedMap, 'workOrderRef', ['work_order_ref']), 'work_order_ref', warnings, rowNum);
          const sku = cleanIdValue(getMappedCell(row, resolvedMap, 'sku', ['sku']), 'sku', warnings, rowNum);

          const shipDate = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'shipDate', ['ship_date'])));
          let invoiceDate = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'invoiceDate', ['invoice_date'])));
          if (!invoiceDate && shipDate) {
            invoiceDate = shipDate;
            warnings.push(`Row ${rowNum}: missing invoice_date; defaulted to ship_date ${shipDate}.`);
          }
          if (!invoiceDate) {
            errorRows++;
            warnings.push(`Row ${rowNum}: missing or invalid invoice_date.`);
            continue;
          }

          if (!invoiceNumber) {
            invoiceNumber = `INV-${fileSha256.slice(0, 8).toUpperCase()}`;
            warnings.push(`Row ${rowNum}: missing invoice_number; defaulted to ${invoiceNumber}.`);
          }

          const rawDueDate = getMappedCell(row, resolvedMap, 'dueDate', ['due_date']);
          const dueDate = parseDateToIso(/** @type {any} */ (rawDueDate))
            || addDaysUtc(invoiceDate, Number(vendor.payment_terms_days || 30));

          const promisedDeliveryDate = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'promisedDeliveryDate', ['promised_delivery_date'])));
          const actualDeliveryDate = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'actualDeliveryDate', ['actual_delivery_date'])));
          const serviceCodeRaw = getMappedCell(row, resolvedMap, 'serviceCode', ['service_code']);
          const serviceCode = isNullishCell(serviceCodeRaw) ? null : String(serviceCodeRaw).trim().toUpperCase();
          const zoneRaw = getMappedCell(row, resolvedMap, 'zone', ['zone']);
          const zone = isNullishCell(zoneRaw) ? null : String(zoneRaw).trim().toUpperCase();

          // Monetary parsing (strict integer cents).
          const baseChargeCents = parseOptionalCents(getMappedCell(row, resolvedMap, 'baseAmount', ['base_amount', 'base_charge']));
          const fuelChargeCents = parseOptionalCents(getMappedCell(row, resolvedMap, 'fuelAmount', ['fuel_amount', 'fuel_charge']));
          const incentiveCents = parseOptionalCents(getMappedCell(row, resolvedMap, 'incentiveAmount', ['incentive_amount']));

          let billedCents;
          let detectedCurrency = null;
          if (item.unpivoted) {
            const parsedAmt = parseCurrencyWithMeta(/** @type {any} */ (item.extraChargeAmountRaw));
            billedCents = parsedAmt.cents;
            detectedCurrency = parsedAmt.currency;
          } else {
            const rawBilledAmt = getMappedCell(row, resolvedMap, 'billedAmount', ['billed_amount']);
            const rawBilledCents = getMappedCell(row, resolvedMap, 'billedCents', ['billed_cents']);
            if (!isNullishCell(rawBilledAmt)) {
              const parsedAmt = parseCurrencyWithMeta(/** @type {any} */ (rawBilledAmt));
              billedCents = parsedAmt.cents;
              detectedCurrency = parsedAmt.currency;
            } else if (!isNullishCell(rawBilledCents)) {
              billedCents = parseCentsField(rawBilledCents);
            } else if (baseChargeCents !== null && incentiveCents !== null) {
              billedCents = baseChargeCents + incentiveCents + (fuelChargeCents ?? 0);
            } else if (baseChargeCents !== null || fuelChargeCents !== null) {
              billedCents = (baseChargeCents ?? 0) + (fuelChargeCents ?? 0);
            } else {
              errorRows++;
              warnings.push(`Row ${rowNum}: missing billed_amount.`);
              continue;
            }
          }

          const rawDesc = item.unpivoted
            ? item.extraChargeDesc
            : getMappedCell(row, resolvedMap, 'description', ['description']);
          const description = isNullishCell(rawDesc) ? '' : String(rawDesc).trim();

          const rawChargeCode = item.unpivoted
            ? item.extraChargeDesc
            : getMappedCell(row, resolvedMap, 'chargeCode', ['charge_code']);
          const rawChargeType = item.unpivoted
            ? null
            : getMappedCell(row, resolvedMap, 'chargeType', ['charge_type']);

          const normalizedCharge = normalizeChargeCode(
            !isNullishCell(rawChargeCode) ? String(rawChargeCode) : description,
            String(vendor.vendor_type),
          );
          let chargeCode = normalizedCharge.chargeCode;
          let chargeType = normalizedCharge.chargeType;

          if (!isNullishCell(rawChargeType)) {
            const explicitType = String(rawChargeType).trim().toUpperCase();
            if (VALID_CHARGE_TYPES.has(explicitType)) {
              chargeType = /** @type {any} */ (explicitType);
              // Keep clean explicit charge codes (e.g., LABEL, REWORK, KIT_PICK, PALLET_STORAGE) intact.
              if (!isNullishCell(rawChargeCode)) {
                const candidateUpper = String(rawChargeCode).trim().toUpperCase().replace(/[\s-]+/g, '_');
                if (/^[A-Z0-9_]{2,32}$/.test(candidateUpper) && (normalizedCharge.chargeType === 'OTHER' || candidateUpper === normalizedCharge.chargeCode)) {
                  chargeCode = candidateUpper;
                }
              }
            }
          }

          const qtyParsed = parseNumber(getMappedCell(row, resolvedMap, 'qty', ['qty']));
          const qty = (qtyParsed !== null && qtyParsed !== 0) ? qtyParsed : 1;

          const billedWeightLb = parseWeightLb(getMappedCell(row, resolvedMap, 'billedWeightLb', ['billed_weight_lb']));
          const compoundDims = parseCompoundDimensions(getMappedCell(row, resolvedMap, 'dimensions', ['dimensions']));
          const billedLengthIn = parseNumber(getMappedCell(row, resolvedMap, 'billedLengthIn', ['billed_length_in'])) ?? (compoundDims ? compoundDims.lengthIn : null);
          const billedWidthIn = parseNumber(getMappedCell(row, resolvedMap, 'billedWidthIn', ['billed_width_in'])) ?? (compoundDims ? compoundDims.widthIn : null);
          const billedHeightIn = parseNumber(getMappedCell(row, resolvedMap, 'billedHeightIn', ['billed_height_in'])) ?? (compoundDims ? compoundDims.heightIn : null);
          const rawDivisor = parseNumber(getMappedCell(row, resolvedMap, 'billedDimDivisor', ['billed_dim_divisor']));
          const billedDimDivisor = (rawDivisor !== null && rawDivisor > 0) ? Math.round(rawDivisor) : null;
          const billedNmfcClass = normalizeNmfcClass(/** @type {any} */ (getMappedCell(row, resolvedMap, 'billedNmfcClass', ['billed_nmfc_class'])));
          const storageUnit = normalizeStorageUnit(getMappedCell(row, resolvedMap, 'storageUnit', ['storage_unit']));

          const destStreet1Raw = getMappedCell(row, resolvedMap, 'destStreet1', ['dest_street1']);
          const destCityRaw = getMappedCell(row, resolvedMap, 'destCity', ['dest_city']);
          const destStateRaw = getMappedCell(row, resolvedMap, 'destState', ['dest_state']);
          const destPostalRaw = getMappedCell(row, resolvedMap, 'destPostalCode', ['dest_postal_code']);
          const destCountryRaw = getMappedCell(row, resolvedMap, 'destCountry', ['dest_country']);

          const destStreet1 = isNullishCell(destStreet1Raw) ? null : String(destStreet1Raw).trim();
          const destCity = isNullishCell(destCityRaw) ? null : String(destCityRaw).trim();
          const destState = isNullishCell(destStateRaw) ? null : String(destStateRaw).trim().toUpperCase();
          const destPostalCode = isNullishCell(destPostalRaw) ? null : unwrapExcelTextId(String(destPostalRaw).trim());
          const destCountry = isNullishCell(destCountryRaw) ? 'US' : String(destCountryRaw).trim().toUpperCase();

          const addrNorm = normalizeAddress({
            street1: destStreet1 || '',
            city: destCity || '',
            state: destState || '',
            postalCode: destPostalCode || '',
            country: destCountry || 'US',
          });
          const destAddressHash = addrNorm.addressHash || null;

          // Resolve or insert parent invoice header.
          const invCacheKey = `${vendor.id}\u001f${invoiceNumber}`;
          let invoiceId = invoiceIdCache.get(invCacheKey) || null;
          if (!invoiceId) {
            const existingInv = rowToObj(findInvoiceStmt.get(workspaceId, vendor.id, invoiceNumber));
            if (existingInv) {
              invoiceId = String(existingInv.id);
            } else {
              invoiceId = newId('inv');
              const currRaw = getMappedCell(row, resolvedMap, 'currency', ['currency']);
              const curr = isNullishCell(currRaw)
                ? (detectedCurrency || String(workspace.currency || 'USD'))
                : String(currRaw).trim().toUpperCase();
              insertInvoiceStmt.run(
                invoiceId,
                workspaceId,
                vendor.id,
                batchId,
                invoiceNumber,
                invoiceDate,
                dueDate,
                null,
                null,
                curr,
                ts,
              );
            }
            invoiceIdCache.set(invCacheKey, invoiceId);
          }

          // Idempotency hash WITH within-file occurrence ordinal (preserves legitimate same-file double-bills!).
          const baseKey = computeLineHash([
            workspaceId,
            vendor.id,
            invoiceNumber,
            invoiceDate,
            trackingOrPro,
            bolNumber,
            orderId,
            chargeCode,
            billedCents,
            sku,
            qty,
          ]);
          const ordinal = (seenCounts.get(baseKey) ?? 0) + 1;
          seenCounts.set(baseKey, ordinal);
          const lineHash = computeLineHash([baseKey, ordinal]);

          const explicitLineNum = parseNumber(getMappedCell(row, resolvedMap, 'lineNumber', ['line_number']));
          const nextSeq = (invoiceLineSeq.get(invoiceId) ?? 0) + 1;
          invoiceLineSeq.set(invoiceId, nextSeq);
          const lineNumber = (explicitLineNum !== null && explicitLineNum >= 1 && !item.unpivoted)
            ? Math.round(explicitLineNum)
            : nextSeq;

          const runRes = insertLineStmt.run(
            newId('iln'),
            workspaceId,
            invoiceId,
            vendor.id,
            batchId,
            lineNumber,
            lineHash,
            trackingOrPro,
            bolNumber,
            orderId,
            workOrderRef,
            sku,
            shipDate,
            promisedDeliveryDate,
            actualDeliveryDate,
            serviceCode,
            zone,
            chargeType,
            chargeCode,
            description,
            qty,
            billedWeightLb,
            billedLengthIn,
            billedWidthIn,
            billedHeightIn,
            billedDimDivisor,
            billedNmfcClass,
            storageUnit,
            destStreet1,
            destCity,
            destState,
            destPostalCode,
            destCountry,
            destAddressHash,
            billedCents,
            item.unpivoted ? billedCents : baseChargeCents,
            item.unpivoted ? 0 : fuelChargeCents,
            JSON.stringify(row),
          );

          if (Number(runRes.changes) > 0) {
            insertedRows++;
            touchedInvoiceIds.add(invoiceId);
          } else {
            skippedDuplicateRows++;
          }
        } catch (err) {
          errorRows++;
          warnings.push(`Row ${rowNum}: ${err.message}`);
        }
      }

      // Recompute invoice header totals strictly from persisted integer-cent invoice_lines.
      const recalcStmt = db.prepare(`
        UPDATE invoices
        SET total_billed_cents = COALESCE((SELECT SUM(billed_cents) FROM invoice_lines WHERE invoice_id = ?), 0),
            line_count = (SELECT COUNT(*) FROM invoice_lines WHERE invoice_id = ?)
        WHERE id = ? AND workspace_id = ?
      `);
      for (const invId of touchedInvoiceIds) {
        recalcStmt.run(invId, invId, invId, workspaceId);
      }

      // Remove empty invoice headers created during a batch where every line errored or duplicated.
      for (const invId of invoiceIdCache.values()) {
        const cntRow = db.prepare('SELECT COUNT(*) AS c FROM invoice_lines WHERE invoice_id = ?').get(invId);
        if (Number(cntRow.c) === 0) {
          db.prepare('DELETE FROM invoices WHERE id = ? AND workspace_id = ?').run(invId, workspaceId);
        }
      }
    } else if (datasetType === 'rate_cards') {
      const vendorsByCode = new Map(
        rowsToArr(db.prepare('SELECT id, code FROM vendors WHERE workspace_id = ?').all(workspaceId))
          .map((v) => [String(v.code).toUpperCase(), String(v.id)]),
      );
      const cardCache = new Map();
      const seenTierKeys = new Set();

      const findCardStmt = db.prepare(`
        SELECT * FROM rate_cards
        WHERE workspace_id = ? AND vendor_id = ? AND service_code = ? AND effective_from = ?
        LIMIT 1
      `);
      const insertCardStmt = db.prepare(`
        INSERT INTO rate_cards (
          id, workspace_id, vendor_id, name, service_code, effective_from, effective_to,
          discount_pct, min_charge_cents, fuel_surcharge_pct, dim_divisor,
          accessorial_schedule_json, fee_schedule_json, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const findTierStmt = db.prepare(`
        SELECT id FROM rate_card_tiers
        WHERE rate_card_id = ? AND zone = ? AND min_weight_lb = ? AND max_weight_lb = ?
        LIMIT 1
      `);
      const insertTierStmt = db.prepare(`
        INSERT INTO rate_card_tiers (
          id, rate_card_id, workspace_id, zone, min_weight_lb, max_weight_lb,
          base_rate_cents, per_lb_over_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const updateSchedulesStmt = db.prepare(`
        UPDATE rate_cards
        SET accessorial_schedule_json = ?, fee_schedule_json = ?, updated_at = ?
        WHERE id = ? AND workspace_id = ?
      `);

      for (let i = 0; i < parsed.rows.length; i++) {
        const row = parsed.rows[i];
        const rowNum = i + 1;
        try {
          let rowVendorId = vendor ? String(vendor.id) : null;
          if (!rowVendorId) {
            const vCodeRaw = getMappedCell(row, resolvedMap, 'vendorCode', ['vendor_code', 'vendor']);
            if (!isNullishCell(vCodeRaw)) {
              rowVendorId = vendorsByCode.get(String(vCodeRaw).trim().toUpperCase()) || null;
            }
          }
          if (!rowVendorId) {
            errorRows++;
            warnings.push(`Row ${rowNum}: missing or unknown vendor for rate card.`);
            continue;
          }

          const serviceCodeRaw = getMappedCell(row, resolvedMap, 'serviceCode', ['service_code']);
          const serviceCode = isNullishCell(serviceCodeRaw) ? 'DEFAULT' : String(serviceCodeRaw).trim().toUpperCase();
          const effectiveFrom = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'effectiveFrom', ['effective_from']))) || '2020-01-01';
          const effectiveTo = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'effectiveTo', ['effective_to'])));
          const nameRaw = getMappedCell(row, resolvedMap, 'name', ['name']);
          const cardName = isNullishCell(nameRaw) ? `${serviceCode} Rate Card` : String(nameRaw).trim();

          const discountPct = parseNumber(getMappedCell(row, resolvedMap, 'discountPct', ['discount_pct'])) ?? 0;
          const fuelPct = parseNumber(getMappedCell(row, resolvedMap, 'fuelSurchargePct', ['fuel_surcharge_pct'])) ?? 0;
          const minChargeRaw = getMappedCell(row, resolvedMap, 'minCharge', ['min_charge']);
          const minChargeCentsRaw = getMappedCell(row, resolvedMap, 'minChargeCents', ['min_charge_cents']);
          const minChargeCents = !isNullishCell(minChargeRaw)
            ? parseCurrencyToCents(/** @type {any} */ (minChargeRaw))
            : (!isNullishCell(minChargeCentsRaw) ? parseCentsField(minChargeCentsRaw) : 0);
          const dimDivParsed = parseNumber(getMappedCell(row, resolvedMap, 'dimDivisor', ['dim_divisor']));
          const dimDivisor = (dimDivParsed !== null && dimDivParsed > 0) ? Math.round(dimDivParsed) : null;
          const accJson = normalizeJsonObjectString(getMappedCell(row, resolvedMap, 'accessorialScheduleJson', ['accessorial_schedule_json', 'accessorial_schedule']));
          const feeJson = normalizeJsonObjectString(getMappedCell(row, resolvedMap, 'feeScheduleJson', ['fee_schedule_json', 'fee_schedule']));
          const notesRaw = getMappedCell(row, resolvedMap, 'notes', ['notes']);
          const notes = isNullishCell(notesRaw) ? '' : String(notesRaw).trim();

          const cardKey = `${rowVendorId}\u001f${serviceCode}\u001f${effectiveFrom}`;
          let cardRow = cardCache.get(cardKey) || null;
          let cardCreated = false;
          if (!cardRow) {
            cardRow = rowToObj(findCardStmt.get(workspaceId, rowVendorId, serviceCode, effectiveFrom));
            if (!cardRow) {
              const newCardId = newId('rc');
              insertCardStmt.run(
                newCardId, workspaceId, rowVendorId, cardName, serviceCode, effectiveFrom, effectiveTo,
                discountPct, minChargeCents, fuelPct, dimDivisor, accJson, feeJson, notes, ts, ts,
              );
              cardRow = rowToObj(db.prepare('SELECT * FROM rate_cards WHERE id = ?').get(newCardId));
              cardCreated = true;
            }
            cardCache.set(cardKey, cardRow);
          }

          // Optional feeCode row merge (for flat 3PL fee schedule CSVs).
          const feeCodeRaw = getMappedCell(row, resolvedMap, 'feeCode', ['fee_code', 'charge_code']);
          const baseRateRaw = getMappedCell(row, resolvedMap, 'baseRate', ['base_rate', 'rate', 'unit_rate']);
          const baseRateCentsRaw = getMappedCell(row, resolvedMap, 'baseRateCents', ['base_rate_cents']);
          const zoneRaw = getMappedCell(row, resolvedMap, 'zone', ['zone', 'freight_class']);
          const minWt = parseNumber(getMappedCell(row, resolvedMap, 'minWeightLb', ['min_weight_lb']));
          const maxWt = parseNumber(getMappedCell(row, resolvedMap, 'maxWeightLb', ['max_weight_lb']));

          if (!isNullishCell(feeCodeRaw) && (!isNullishCell(baseRateRaw) || !isNullishCell(baseRateCentsRaw))) {
            const normFee = normalizeChargeCode(String(feeCodeRaw), '3pl');
            const feeValStr = String(!isNullishCell(baseRateRaw) ? baseRateRaw : baseRateCentsRaw).trim().toUpperCase();
            const feeVal = feeValStr === 'EXCLUDED'
              ? 'EXCLUDED'
              : (!isNullishCell(baseRateRaw) ? parseCurrencyToCents(/** @type {any} */ (baseRateRaw)) : parseCentsField(baseRateCentsRaw));
            const feeObj = JSON.parse(String(cardRow.fee_schedule_json || '{}'));
            const accObj = JSON.parse(String(cardRow.accessorial_schedule_json || '{}'));
            if (normFee.chargeType === 'ACCESSORIAL') {
              accObj[normFee.chargeCode] = feeVal;
            } else {
              feeObj[normFee.chargeCode] = feeVal;
            }
            cardRow.accessorial_schedule_json = JSON.stringify(accObj);
            cardRow.fee_schedule_json = JSON.stringify(feeObj);
            updateSchedulesStmt.run(cardRow.accessorial_schedule_json, cardRow.fee_schedule_json, ts, cardRow.id, workspaceId);
            insertedRows++;
          } else if (!isNullishCell(zoneRaw) && minWt !== null && maxWt !== null && (!isNullishCell(baseRateRaw) || !isNullishCell(baseRateCentsRaw))) {
            const zone = String(zoneRaw).trim().toUpperCase();
            const baseRateCents = !isNullishCell(baseRateRaw)
              ? parseCurrencyToCents(/** @type {any} */ (baseRateRaw))
              : parseCentsField(baseRateCentsRaw);
            const perLbRaw = getMappedCell(row, resolvedMap, 'perLbOver', ['per_lb_over']);
            const perLbCentsRaw = getMappedCell(row, resolvedMap, 'perLbOverCents', ['per_lb_over_cents']);
            const perLbOverCents = !isNullishCell(perLbRaw)
              ? parseCurrencyToCents(/** @type {any} */ (perLbRaw))
              : (!isNullishCell(perLbCentsRaw) ? parseCentsField(perLbCentsRaw) : 0);

            const tierKey = `${cardRow.id}\u001f${zone}\u001f${minWt}\u001f${maxWt}`;
            if (seenTierKeys.has(tierKey) || findTierStmt.get(cardRow.id, zone, minWt, maxWt)) {
              skippedDuplicateRows++;
            } else {
              seenTierKeys.add(tierKey);
              insertTierStmt.run(newId('rct'), cardRow.id, workspaceId, zone, minWt, maxWt, baseRateCents, perLbOverCents);
              insertedRows++;
            }
          } else if (cardCreated) {
            insertedRows++;
          } else {
            skippedDuplicateRows++;
          }
        } catch (err) {
          errorRows++;
          warnings.push(`Row ${rowNum}: ${err.message}`);
        }
      }
    } else if (datasetType === 'skus') {
      const findSkuStmt = db.prepare('SELECT * FROM sku_master WHERE workspace_id = ? AND sku = ?');
      const upsertSkuStmt = db.prepare(`
        INSERT INTO sku_master (
          id, workspace_id, sku, description, length_in, width_in, height_in,
          actual_weight_lb, is_kit, kit_component_count, kit_bom_json,
          pallet_slot_factor, effective_from, effective_to, import_batch_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, sku) DO UPDATE SET
          description = excluded.description,
          length_in = excluded.length_in,
          width_in = excluded.width_in,
          height_in = excluded.height_in,
          actual_weight_lb = excluded.actual_weight_lb,
          is_kit = excluded.is_kit,
          kit_component_count = excluded.kit_component_count,
          kit_bom_json = excluded.kit_bom_json,
          pallet_slot_factor = excluded.pallet_slot_factor,
          effective_from = excluded.effective_from,
          effective_to = excluded.effective_to,
          import_batch_id = excluded.import_batch_id,
          updated_at = excluded.updated_at
      `);

      for (let i = 0; i < parsed.rows.length; i++) {
        const row = parsed.rows[i];
        const rowNum = i + 1;
        try {
          const sku = cleanIdValue(getMappedCell(row, resolvedMap, 'sku', ['sku']), 'sku', warnings, rowNum);
          if (!sku) {
            errorRows++;
            warnings.push(`Row ${rowNum}: missing SKU.`);
            continue;
          }
          const compoundDims = parseCompoundDimensions(getMappedCell(row, resolvedMap, 'dimensions', ['dimensions']));
          const lengthIn = parseNumber(getMappedCell(row, resolvedMap, 'lengthIn', ['length_in'])) ?? (compoundDims ? compoundDims.lengthIn : null);
          const widthIn = parseNumber(getMappedCell(row, resolvedMap, 'widthIn', ['width_in'])) ?? (compoundDims ? compoundDims.widthIn : null);
          const heightIn = parseNumber(getMappedCell(row, resolvedMap, 'heightIn', ['height_in'])) ?? (compoundDims ? compoundDims.heightIn : null);
          const actualWeightLb = parseWeightLb(getMappedCell(row, resolvedMap, 'actualWeightLb', ['actual_weight_lb']));

          if (lengthIn === null || widthIn === null || heightIn === null || actualWeightLb === null
            || lengthIn < 0 || widthIn < 0 || heightIn < 0 || actualWeightLb < 0) {
            errorRows++;
            warnings.push(`Row ${rowNum}: SKU "${sku}" requires valid non-negative length, width, height, and actual_weight_lb.`);
            continue;
          }

          const descRaw = getMappedCell(row, resolvedMap, 'description', ['description']);
          const description = isNullishCell(descRaw) ? '' : String(descRaw).trim();
          const bom = parseKitBom(getMappedCell(row, resolvedMap, 'kitBomJson', ['kit_bom_json', 'kit_bom']));
          const isKitFlag = parseBoolFlag(getMappedCell(row, resolvedMap, 'isKit', ['is_kit']));
          const isKit = (isKitFlag === 1 || bom.length > 0) ? 1 : 0;
          const compCountRaw = parseNumber(getMappedCell(row, resolvedMap, 'kitComponentCount', ['kit_component_count']));
          const kitComponentCount = compCountRaw !== null ? Math.max(0, Math.round(compCountRaw)) : bom.length;
          const kitBomJson = JSON.stringify(bom);
          const palletSlotFactor = parseNumber(getMappedCell(row, resolvedMap, 'palletSlotFactor', ['pallet_slot_factor'])) ?? 0;
          const effectiveFrom = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'effectiveFrom', ['effective_from']))) || '2020-01-01';
          const effectiveTo = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'effectiveTo', ['effective_to'])));

          const existing = rowToObj(findSkuStmt.get(workspaceId, sku));
          if (
            existing
            && existing.description === description
            && Number(existing.length_in) === lengthIn
            && Number(existing.width_in) === widthIn
            && Number(existing.height_in) === heightIn
            && Number(existing.actual_weight_lb) === actualWeightLb
            && Number(existing.is_kit) === isKit
            && Number(existing.kit_component_count) === kitComponentCount
            && String(existing.kit_bom_json) === kitBomJson
            && Number(existing.pallet_slot_factor) === palletSlotFactor
            && String(existing.effective_from) === effectiveFrom
            && (existing.effective_to || null) === effectiveTo
          ) {
            skippedDuplicateRows++;
            continue;
          }

          upsertSkuStmt.run(
            newId('sku'), workspaceId, sku, description, lengthIn, widthIn, heightIn,
            actualWeightLb, isKit, kitComponentCount, kitBomJson, palletSlotFactor,
            effectiveFrom, effectiveTo, batchId, ts,
          );
          insertedRows++;
        } catch (err) {
          errorRows++;
          warnings.push(`Row ${rowNum}: ${err.message}`);
        }
      }
    } else if (datasetType === 'addresses') {
      const findAddrStmt = db.prepare('SELECT * FROM address_book WHERE workspace_id = ? AND address_hash = ?');
      const upsertAddrStmt = db.prepare(`
        INSERT INTO address_book (
          id, workspace_id, address_hash, company_name, street1, city, state,
          postal_code, country, address_type, has_liftgate_required,
          verification_source, import_batch_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, address_hash) DO UPDATE SET
          company_name = excluded.company_name,
          street1 = excluded.street1,
          city = excluded.city,
          state = excluded.state,
          postal_code = excluded.postal_code,
          country = excluded.country,
          address_type = excluded.address_type,
          has_liftgate_required = excluded.has_liftgate_required,
          verification_source = excluded.verification_source,
          import_batch_id = excluded.import_batch_id,
          updated_at = excluded.updated_at
      `);

      for (let i = 0; i < parsed.rows.length; i++) {
        const row = parsed.rows[i];
        const rowNum = i + 1;
        try {
          const companyRaw = getMappedCell(row, resolvedMap, 'companyName', ['company_name']);
          const companyName = isNullishCell(companyRaw) ? '' : String(companyRaw).trim();
          const street1 = isNullishCell(getMappedCell(row, resolvedMap, 'street1', ['street1'])) ? '' : String(getMappedCell(row, resolvedMap, 'street1', ['street1'])).trim();
          const city = isNullishCell(getMappedCell(row, resolvedMap, 'city', ['city'])) ? '' : String(getMappedCell(row, resolvedMap, 'city', ['city'])).trim();
          const state = isNullishCell(getMappedCell(row, resolvedMap, 'state', ['state'])) ? '' : String(getMappedCell(row, resolvedMap, 'state', ['state'])).trim().toUpperCase();
          const postalRaw = getMappedCell(row, resolvedMap, 'postalCode', ['postal_code']);
          const postalCode = isNullishCell(postalRaw) ? '' : unwrapExcelTextId(String(postalRaw).trim());
          const countryRaw = getMappedCell(row, resolvedMap, 'country', ['country']);
          const country = isNullishCell(countryRaw) ? 'US' : String(countryRaw).trim().toUpperCase();

          const norm = normalizeAddress({ street1, city, state, postalCode, country });
          if (!norm.addressHash) {
            errorRows++;
            warnings.push(`Row ${rowNum}: address fields are empty.`);
            continue;
          }

          const addressType = normalizeAddressType(getMappedCell(row, resolvedMap, 'addressType', ['address_type']));
          const hasLiftgate = parseBoolFlag(getMappedCell(row, resolvedMap, 'hasLiftgateRequired', ['has_liftgate_required']));
          const srcRaw = getMappedCell(row, resolvedMap, 'verificationSource', ['verification_source']);
          const verificationSource = isNullishCell(srcRaw) ? 'import' : String(srcRaw).trim();

          const existing = rowToObj(findAddrStmt.get(workspaceId, norm.addressHash));
          if (
            existing
            && existing.company_name === companyName
            && existing.address_type === addressType
            && Number(existing.has_liftgate_required) === hasLiftgate
            && existing.verification_source === verificationSource
          ) {
            skippedDuplicateRows++;
            continue;
          }

          upsertAddrStmt.run(
            newId('adr'), workspaceId, norm.addressHash, companyName, street1, city, state,
            norm.postal5 || postalCode, country, addressType, hasLiftgate, verificationSource, batchId, ts,
          );
          insertedRows++;
        } catch (err) {
          errorRows++;
          warnings.push(`Row ${rowNum}: ${err.message}`);
        }
      }
    } else if (datasetType === 'wms_orders') {
      const kitSkuSet = new Set(
        rowsToArr(db.prepare('SELECT sku FROM sku_master WHERE workspace_id = ? AND is_kit = 1').all(workspaceId))
          .map((r) => String(r.sku)),
      );

      // Group rows by orderId so multi-row exports (e.g., Shopify) aggregate cleanly while flat rows stay exact.
      /** @type {Map<string, Array<{ row: Record<string, unknown>, rowNum: number }>>} */
      const orderGroups = new Map();
      for (let i = 0; i < parsed.rows.length; i++) {
        const row = parsed.rows[i];
        const rowNum = i + 1;
        const oid = cleanIdValue(getMappedCell(row, resolvedMap, 'orderId', ['order_id']), 'order_id', warnings, rowNum);
        if (!oid) {
          errorRows++;
          warnings.push(`Row ${rowNum}: missing order_id.`);
          continue;
        }
        if (!orderGroups.has(oid)) {
          orderGroups.set(oid, []);
        }
        orderGroups.get(oid).push({ row, rowNum });
      }

      /** @type {Map<string, number>} */
      const seenCounts = new Map();
      const insertOrderStmt = db.prepare(`
        INSERT OR IGNORE INTO wms_orders (
          id, workspace_id, vendor_id, order_id, work_order_ref, order_date, ship_date,
          status, line_count, unit_count, is_single_sku, has_kit, shipped_weight_lb,
          shipped_length_in, shipped_width_in, shipped_height_in, import_batch_id, line_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertOrderLineStmt = db.prepare(`
        INSERT INTO wms_order_lines (
          id, workspace_id, wms_order_pk, order_id, sku, qty, is_kit_parent, is_kit_component
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const [orderId, group] of orderGroups.entries()) {
        try {
          const first = group[0].row;
          const workOrderRefRaw = getMappedCell(first, resolvedMap, 'workOrderRef', ['work_order_ref']);
          const workOrderRef = isNullishCell(workOrderRefRaw) ? null : String(workOrderRefRaw).trim();
          const shipDate = parseDateToIso(/** @type {any} */ (getMappedCell(first, resolvedMap, 'shipDate', ['ship_date'])));
          const orderDate = parseDateToIso(/** @type {any} */ (getMappedCell(first, resolvedMap, 'orderDate', ['order_date']))) || shipDate;
          if (!orderDate) {
            errorRows += group.length;
            warnings.push(`Order ${orderId}: missing or invalid order_date.`);
            continue;
          }
          const cancelledAt = getMappedCell(first, resolvedMap, 'cancelledAt', ['cancelled_at']);
          const status = normalizeWmsStatus(getMappedCell(first, resolvedMap, 'status', ['status']), cancelledAt);

          const lines = [];
          const distinctSkus = new Set();
          let computedUnits = 0;
          let computedHasKit = false;

          for (const entry of group) {
            const sku = cleanIdValue(getMappedCell(entry.row, resolvedMap, 'sku', ['sku']), 'sku', warnings, entry.rowNum);
            const qtyParsed = parseNumber(getMappedCell(entry.row, resolvedMap, 'qty', ['qty']));
            const qty = qtyParsed !== null ? Math.max(1, Math.round(qtyParsed)) : 1;
            if (sku) {
              distinctSkus.add(sku);
              const isKitParent = kitSkuSet.has(sku) ? 1 : 0;
              if (isKitParent) {
                computedHasKit = true;
              }
              lines.push({ sku, qty, isKitParent });
              computedUnits += qty;
            }
          }

          // Honor explicit summary columns when present (e.g., demo_wms_orders.csv ORD-1007).
          const explicitLineCount = parseNumber(getMappedCell(first, resolvedMap, 'lineCount', ['line_count']));
          const explicitUnitCount = parseNumber(getMappedCell(first, resolvedMap, 'unitCount', ['unit_count']));
          const explicitSingleRaw = getMappedCell(first, resolvedMap, 'isSingleSku', ['is_single_sku']);
          const explicitKitRaw = getMappedCell(first, resolvedMap, 'hasKit', ['has_kit']);

          const lineCount = (explicitLineCount !== null && group.length === 1)
            ? Math.max(1, Math.round(explicitLineCount))
            : Math.max(1, distinctSkus.size || group.length);
          const unitCount = (explicitUnitCount !== null && group.length === 1)
            ? Math.max(0, Math.round(explicitUnitCount))
            : Math.max(1, computedUnits || group.length);
          const isSingleSku = (!isNullishCell(explicitSingleRaw) && group.length === 1)
            ? parseBoolFlag(explicitSingleRaw)
            : (lineCount === 1 && distinctSkus.size <= 1 ? 1 : 0);
          const hasKit = (!isNullishCell(explicitKitRaw) && group.length === 1)
            ? parseBoolFlag(explicitKitRaw)
            : (computedHasKit ? 1 : 0);

          const compoundDims = parseCompoundDimensions(getMappedCell(first, resolvedMap, 'dimensions', ['dimensions']));
          const shippedWeightLb = parseWeightLb(getMappedCell(first, resolvedMap, 'shippedWeightLb', ['shipped_weight_lb']));
          const shippedLengthIn = parseNumber(getMappedCell(first, resolvedMap, 'shippedLengthIn', ['shipped_length_in'])) ?? (compoundDims ? compoundDims.lengthIn : null);
          const shippedWidthIn = parseNumber(getMappedCell(first, resolvedMap, 'shippedWidthIn', ['shipped_width_in'])) ?? (compoundDims ? compoundDims.widthIn : null);
          const shippedHeightIn = parseNumber(getMappedCell(first, resolvedMap, 'shippedHeightIn', ['shipped_height_in'])) ?? (compoundDims ? compoundDims.heightIn : null);

          const baseKey = computeLineHash([
            workspaceId,
            vendor ? vendor.id : '',
            orderId,
            workOrderRef || '',
            orderDate,
            shipDate || '',
            status,
            lineCount,
            unitCount,
            lines.map((l) => `${l.sku}:${l.qty}`).sort().join(','),
          ]);
          const ordinal = (seenCounts.get(baseKey) ?? 0) + 1;
          seenCounts.set(baseKey, ordinal);
          const lineHash = computeLineHash([baseKey, ordinal]);

          const pk = newId('wms');
          const res = insertOrderStmt.run(
            pk, workspaceId, vendor ? vendor.id : null, orderId, workOrderRef, orderDate, shipDate,
            status, lineCount, unitCount, isSingleSku, hasKit, shippedWeightLb,
            shippedLengthIn, shippedWidthIn, shippedHeightIn, batchId, lineHash, ts,
          );
          if (Number(res.changes) > 0) {
            for (const ln of lines) {
              insertOrderLineStmt.run(newId('wml'), workspaceId, pk, orderId, ln.sku, ln.qty, ln.isKitParent, 0);
            }
            insertedRows += group.length;
          } else {
            skippedDuplicateRows += group.length;
          }
        } catch (err) {
          errorRows += group.length;
          warnings.push(`Order ${orderId}: ${err.message}`);
        }
      }
    } else if (datasetType === 'storage_snapshots') {
      /** @type {Map<string, number>} */
      const seenCounts = new Map();
      const insertSnapStmt = db.prepare(`
        INSERT OR IGNORE INTO storage_snapshots (
          id, workspace_id, vendor_id, snapshot_date, sku, storage_unit, qty,
          work_order_ref, import_batch_id, line_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (let i = 0; i < parsed.rows.length; i++) {
        const row = parsed.rows[i];
        const rowNum = i + 1;
        try {
          const snapshotDate = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'snapshotDate', ['snapshot_date'])));
          if (!snapshotDate) {
            errorRows++;
            warnings.push(`Row ${rowNum}: missing or invalid snapshot_date.`);
            continue;
          }
          const sku = cleanIdValue(getMappedCell(row, resolvedMap, 'sku', ['sku']), 'sku', warnings, rowNum);
          const woRaw = getMappedCell(row, resolvedMap, 'workOrderRef', ['work_order_ref']);
          const workOrderRef = isNullishCell(woRaw) ? null : String(woRaw).trim();

          // Support both long format (storage_unit + qty) and wide format (pallets/bins/cubic_feet).
          const entries = [];
          const unitNorm = normalizeStorageUnit(getMappedCell(row, resolvedMap, 'storageUnit', ['storage_unit']));
          const qtyParsed = parseNumber(getMappedCell(row, resolvedMap, 'qty', ['qty']));
          if (unitNorm && qtyParsed !== null) {
            entries.push({ unit: unitNorm, qty: qtyParsed });
          } else {
            const pQty = parseNumber(getMappedCell(row, resolvedMap, 'pallets', ['pallets']));
            const bQty = parseNumber(getMappedCell(row, resolvedMap, 'bins', ['bins']));
            const cQty = parseNumber(getMappedCell(row, resolvedMap, 'cubicFeet', ['cubic_feet']));
            if (pQty !== null) entries.push({ unit: 'PALLET', qty: pQty });
            if (bQty !== null) entries.push({ unit: 'BIN', qty: bQty });
            if (cQty !== null) entries.push({ unit: 'CUBIC_FT', qty: cQty });
          }

          if (entries.length === 0) {
            errorRows++;
            warnings.push(`Row ${rowNum}: requires valid storage_unit + qty (or pallets/bins/cubic_feet).`);
            continue;
          }

          for (const e of entries) {
            const baseKey = computeLineHash([workspaceId, vendor ? vendor.id : '', snapshotDate, sku || '', e.unit, e.qty, workOrderRef || '']);
            const ordinal = (seenCounts.get(baseKey) ?? 0) + 1;
            seenCounts.set(baseKey, ordinal);
            const lineHash = computeLineHash([baseKey, ordinal]);
            const res = insertSnapStmt.run(newId('stg'), workspaceId, vendor ? vendor.id : null, snapshotDate, sku, e.unit, e.qty, workOrderRef, batchId, lineHash);
            if (Number(res.changes) > 0) {
              insertedRows++;
            } else {
              skippedDuplicateRows++;
            }
          }
        } catch (err) {
          errorRows++;
          warnings.push(`Row ${rowNum}: ${err.message}`);
        }
      }
    } else if (datasetType === 'ltl_bols') {
      /** @type {Map<string, number>} */
      const seenCounts = new Map();
      const insertBolStmt = db.prepare(`
        INSERT OR IGNORE INTO ltl_bols (
          id, workspace_id, vendor_id, bol_number, pro_number, ship_date, signed_weight_lb,
          length_in, width_in, height_in, pallet_count, nmfc_code, nmfc_class,
          authorized_accessorials_json, address_hash, import_batch_id, line_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (let i = 0; i < parsed.rows.length; i++) {
        const row = parsed.rows[i];
        const rowNum = i + 1;
        try {
          const bolNumber = cleanIdValue(getMappedCell(row, resolvedMap, 'bolNumber', ['bol_number']), 'bol_number', warnings, rowNum);
          const proNumber = cleanIdValue(getMappedCell(row, resolvedMap, 'proNumber', ['pro_number']), 'pro_number', warnings, rowNum);
          const shipDate = parseDateToIso(/** @type {any} */ (getMappedCell(row, resolvedMap, 'shipDate', ['ship_date'])));
          const signedWeightLb = parseWeightLb(getMappedCell(row, resolvedMap, 'signedWeightLb', ['signed_weight_lb']));
          if (!bolNumber || !shipDate || signedWeightLb === null || signedWeightLb <= 0) {
            errorRows++;
            warnings.push(`Row ${rowNum}: BOL requires bol_number, valid ship_date, and positive signed_weight_lb.`);
            continue;
          }

          const compoundDims = parseCompoundDimensions(getMappedCell(row, resolvedMap, 'dimensions', ['dimensions', 'pallet_dimensions']));
          const lengthIn = parseNumber(getMappedCell(row, resolvedMap, 'lengthIn', ['length_in'])) ?? (compoundDims ? compoundDims.lengthIn : null);
          const widthIn = parseNumber(getMappedCell(row, resolvedMap, 'widthIn', ['width_in'])) ?? (compoundDims ? compoundDims.widthIn : null);
          const heightIn = parseNumber(getMappedCell(row, resolvedMap, 'heightIn', ['height_in'])) ?? (compoundDims ? compoundDims.heightIn : null);
          const palletCountParsed = parseNumber(getMappedCell(row, resolvedMap, 'palletCount', ['pallet_count']));
          const palletCount = (palletCountParsed !== null && palletCountParsed > 0) ? Math.round(palletCountParsed) : 1;
          const nmfcCodeRaw = getMappedCell(row, resolvedMap, 'nmfcCode', ['nmfc_code']);
          const nmfcCode = isNullishCell(nmfcCodeRaw) ? null : String(nmfcCodeRaw).trim();
          const nmfcClass = normalizeNmfcClass(/** @type {any} */ (getMappedCell(row, resolvedMap, 'nmfcClass', ['nmfc_class'])));
          const authJson = normalizeAuthorizedAccessorialsJson(getMappedCell(row, resolvedMap, 'authorizedAccessorials', ['authorized_accessorials']));

          const addrNorm = normalizeAddress({
            street1: isNullishCell(getMappedCell(row, resolvedMap, 'destStreet1', ['dest_street1'])) ? '' : String(getMappedCell(row, resolvedMap, 'destStreet1', ['dest_street1'])),
            city: isNullishCell(getMappedCell(row, resolvedMap, 'destCity', ['dest_city'])) ? '' : String(getMappedCell(row, resolvedMap, 'destCity', ['dest_city'])),
            state: isNullishCell(getMappedCell(row, resolvedMap, 'destState', ['dest_state'])) ? '' : String(getMappedCell(row, resolvedMap, 'destState', ['dest_state'])),
            postalCode: isNullishCell(getMappedCell(row, resolvedMap, 'destPostalCode', ['dest_postal_code'])) ? '' : String(getMappedCell(row, resolvedMap, 'destPostalCode', ['dest_postal_code'])),
            country: isNullishCell(getMappedCell(row, resolvedMap, 'destCountry', ['dest_country'])) ? 'US' : String(getMappedCell(row, resolvedMap, 'destCountry', ['dest_country'])),
          });

          const baseKey = computeLineHash([
            workspaceId, vendor ? vendor.id : '', bolNumber, proNumber || '', shipDate, signedWeightLb, nmfcClass || '', authJson,
          ]);
          const ordinal = (seenCounts.get(baseKey) ?? 0) + 1;
          seenCounts.set(baseKey, ordinal);
          const lineHash = computeLineHash([baseKey, ordinal]);

          const res = insertBolStmt.run(
            newId('bol'), workspaceId, vendor ? vendor.id : null, bolNumber, proNumber, shipDate,
            signedWeightLb, lengthIn, widthIn, heightIn, palletCount, nmfcCode, nmfcClass,
            authJson, addrNorm.addressHash || null, batchId, lineHash,
          );
          if (Number(res.changes) > 0) {
            insertedRows++;
          } else {
            skippedDuplicateRows++;
          }
        } catch (err) {
          errorRows++;
          warnings.push(`Row ${rowNum}: ${err.message}`);
        }
      }
    }

    db.prepare(`
      UPDATE import_batches
      SET total_rows = ?, inserted_rows = ?, skipped_duplicate_rows = ?, error_rows = ?, warnings_json = ?
      WHERE id = ? AND workspace_id = ?
    `).run(totalRows, insertedRows, skippedDuplicateRows, errorRows, JSON.stringify(warnings), batchId, workspaceId);
  });

  const savedBatch = rowToObj(db.prepare('SELECT * FROM import_batches WHERE id = ? AND workspace_id = ?').get(batchId, workspaceId));
  return {
    batch: formatBatchRow(savedBatch),
    insertedRows,
    skippedDuplicateRows,
    errorRows,
    warnings,
  };
}

/**
 * Safely delete an import batch and its imported invoice lines, recalculating any shared invoice headers
 * and removing invoices left empty.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspaceId
 * @param {string} batchId
 * @returns {{ deletedBatchId: string, removedInvoices: number, removedLines: number }}
 */
export function deleteImportBatch(db, workspaceId, batchId) {
  let removedInvoices = 0;
  let removedLines = 0;

  withTransaction(db, () => {
    const batch = rowToObj(
      db.prepare('SELECT id FROM import_batches WHERE id = ? AND workspace_id = ?').get(batchId, workspaceId),
    );
    if (!batch) {
      throw new AppError('NOT_FOUND', 404, 'Import batch not found.');
    }

    const affectedInvoices = rowsToArr(
      db.prepare(`
        SELECT DISTINCT id FROM invoices
        WHERE workspace_id = ?
          AND (import_batch_id = ? OR id IN (SELECT DISTINCT invoice_id FROM invoice_lines WHERE workspace_id = ? AND import_batch_id = ?))
      `).all(workspaceId, batchId, workspaceId, batchId),
    ).map((r) => String(r.id));

    const delLinesRes = db.prepare('DELETE FROM invoice_lines WHERE workspace_id = ? AND import_batch_id = ?').run(workspaceId, batchId);
    removedLines = Number(delLinesRes.changes || 0);

    for (const invId of affectedInvoices) {
      const stats = rowToObj(
        db.prepare('SELECT COUNT(*) AS cnt, COALESCE(SUM(billed_cents), 0) AS total FROM invoice_lines WHERE workspace_id = ? AND invoice_id = ?').get(workspaceId, invId),
      );
      if (Number(stats.cnt) === 0) {
        const delInv = db.prepare('DELETE FROM invoices WHERE workspace_id = ? AND id = ?').run(workspaceId, invId);
        removedInvoices += Number(delInv.changes || 0);
      } else {
        const replacementBatch = rowToObj(
          db.prepare('SELECT import_batch_id FROM invoice_lines WHERE workspace_id = ? AND invoice_id = ? AND import_batch_id IS NOT NULL LIMIT 1').get(workspaceId, invId),
        );
        db.prepare(`
          UPDATE invoices
          SET total_billed_cents = ?, line_count = ?,
              import_batch_id = CASE WHEN import_batch_id = ? THEN ? ELSE import_batch_id END
          WHERE workspace_id = ? AND id = ?
        `).run(
          Number(stats.total),
          Number(stats.cnt),
          batchId,
          replacementBatch ? replacementBatch.import_batch_id : null,
          workspaceId,
          invId,
        );
      }
    }

    db.prepare('DELETE FROM import_batches WHERE id = ? AND workspace_id = ?').run(batchId, workspaceId);
  });

  return {
    deletedBatchId: batchId,
    removedInvoices,
    removedLines,
  };
}
