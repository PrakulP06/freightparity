/**
 * FreightParity — Frozen Machine-Readable Cross-Layer Interface Contract
 *
 * Single source of truth shared conceptually across src/server.js, bin/cli.js,
 * public/js/api.js, public/js/views/*.js, and tests/*.test.js.
 * Zero external dependencies. Pure ESM.
 */

export const CONTRACT_VERSION = '1.1.0';

export const SUPPORTED_CURRENCIES = Object.freeze(['USD', 'EUR', 'GBP', 'INR', 'CAD']);

export const VENDOR_TYPES = Object.freeze(['parcel', 'ltl', '3pl']);

export const CHARGE_TYPES = Object.freeze([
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

export const DATASET_TYPES = Object.freeze([
  'invoices',
  'rate_cards',
  'skus',
  'addresses',
  'wms_orders',
  'storage_snapshots',
  'ltl_bols',
]);

export const FINDING_STATUSES = Object.freeze(['OPEN', 'DISPUTED', 'CREDITED', 'REJECTED', 'WAIVED']);
export const PACKET_STATUSES = Object.freeze(['DRAFT', 'SUBMITTED', 'CLOSED']);
export const WINDOW_BUCKETS = Object.freeze(['EXPIRED', 'CRITICAL', 'URGENT', 'SOON', 'OPEN']);
export const EXPORT_FORMATS = Object.freeze(['csv', 'md', 'html', 'json']);
export const REPORT_TYPES = Object.freeze(['executive', 'disputes', 'findings', 'roi']);
export const RULE_CODES = Object.freeze([
  'DUP-001',
  'DUP-002',
  'PAR-RATE',
  'PAR-MBG',
  'PAR-DIM',
  'ACC-RESI',
  'ACC-LIFT',
  'ACC-AUTH',
  '3PL-PICK',
  '3PL-KIT',
  '3PL-STOR',
  '3PL-VAS',
  'LTL-REWT',
  'LTL-CLSS',
]);

export const MAX_UPLOAD_BYTES_DEFAULT = 10 * 1024 * 1024; // 10 MiB text/JSON default cap
export const MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT = 100 * 1024 * 1024; // 100 MiB .zip / .xlsx streamed upload cap
export const MAX_ARCHIVE_ENTRY_BYTES_DEFAULT = 100 * 1024 * 1024; // 100 MiB max uncompressed single member
export const MAX_ARCHIVE_TOTAL_BYTES_DEFAULT = 250 * 1024 * 1024; // 250 MiB max declared total archive size
export const MAX_ARCHIVE_ENTRIES_DEFAULT = 100;
export const MAX_ARCHIVE_RATIO_DEFAULT = 100;
export const MAX_XLSX_ROWS_DEFAULT = 100_000;
export const MAX_XLSX_COLS_DEFAULT = 128;
export const SUPPORTED_UPLOAD_EXTENSIONS = Object.freeze([
  '.csv', '.tsv', '.txt', '.json', '.edi', '.210', '.x12', '.zip', '.xlsx',
]);

export const DISCLAIMERS = Object.freeze({
  automatedEstimate:
    'Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.',
  asIsNoSla:
    'Provided "as-is" without warranty or uptime SLA. Not legal, tariff, tax, or CPA advice.',
  demoBadge: 'SAMPLE — DEMO DATA',
  localFirst: 'Org-isolated cloud workspaces. Zero tracking pixels, zero third-party ad scripts.',
});

export const BILLING_PROVIDERS = Object.freeze([
  'dodo', // Individual-friendly MoR with UPI / UPI AutoPay + global tax/VAT/GST handling
]);

export const API_ROUTES = Object.freeze({
  health: 'GET /api/health',
  meta: 'GET /api/meta',
  contracts: 'GET /api/contracts',
  previewRoi: 'POST /api/preview/roi',
  previewAnalyze: 'POST /api/preview/analyze',
  authRegister: 'POST /api/auth/register',
  authLogin: 'POST /api/auth/login',
  authLogout: 'POST /api/auth/logout',
  authMe: 'GET /api/auth/me',
  authForgotPassword: 'POST /api/auth/forgot-password',
  demoStart: 'POST /api/demo/start',
  workspaces: 'GET /api/workspaces',
  workspaceCreate: 'POST /api/workspaces',
  workspaceDetail: 'GET /api/workspaces/:workspaceId',
  workspaceUpdate: 'PATCH /api/workspaces/:workspaceId',
  workspaceDelete: 'DELETE /api/workspaces/:workspaceId',
  workspacePurge: 'POST /api/workspaces/:workspaceId/purge',
  workspaceResetDemo: 'POST /api/workspaces/:workspaceId/reset-demo',
  workspaceExportSqlite: 'GET /api/workspaces/:workspaceId/export-sqlite',
  workspaceAuditEvents: 'GET /api/workspaces/:workspaceId/audit-events',
  vendors: 'GET /api/workspaces/:workspaceId/vendors',
  vendorCreate: 'POST /api/workspaces/:workspaceId/vendors',
  vendorUpdate: 'PATCH /api/workspaces/:workspaceId/vendors/:vendorId',
  vendorDelete: 'DELETE /api/workspaces/:workspaceId/vendors/:vendorId',
  presets: 'GET /api/workspaces/:workspaceId/presets',
  presetCreate: 'POST /api/workspaces/:workspaceId/presets',
  presetUpdate: 'PATCH /api/workspaces/:workspaceId/presets/:presetId',
  presetDelete: 'DELETE /api/workspaces/:workspaceId/presets/:presetId',
  rateCards: 'GET /api/workspaces/:workspaceId/rate-cards',
  rateCardCreate: 'POST /api/workspaces/:workspaceId/rate-cards',
  rateCardUpdate: 'PATCH /api/workspaces/:workspaceId/rate-cards/:rateCardId',
  rateCardDelete: 'DELETE /api/workspaces/:workspaceId/rate-cards/:rateCardId',
  skus: 'GET /api/workspaces/:workspaceId/skus',
  skuUpsert: 'POST /api/workspaces/:workspaceId/skus',
  skuUpdate: 'PATCH /api/workspaces/:workspaceId/skus/:skuId',
  skuDelete: 'DELETE /api/workspaces/:workspaceId/skus/:skuId',
  addresses: 'GET /api/workspaces/:workspaceId/addresses',
  addressUpsert: 'POST /api/workspaces/:workspaceId/addresses',
  addressUpdate: 'PATCH /api/workspaces/:workspaceId/addresses/:addressId',
  addressDelete: 'DELETE /api/workspaces/:workspaceId/addresses/:addressId',
  wmsOrders: 'GET /api/workspaces/:workspaceId/wms-orders',
  storageSnapshots: 'GET /api/workspaces/:workspaceId/storage-snapshots',
  ltlBols: 'GET /api/workspaces/:workspaceId/ltl-bols',
  importsUploadFile: 'POST /api/workspaces/:workspaceId/imports/files',
  importsDeleteFile: 'DELETE /api/workspaces/:workspaceId/imports/files/:uploadId',
  importsInspect: 'POST /api/workspaces/:workspaceId/imports/inspect',
  importsCommit: 'POST /api/workspaces/:workspaceId/imports',
  importsList: 'GET /api/workspaces/:workspaceId/imports',
  importDetail: 'GET /api/workspaces/:workspaceId/imports/:batchId',
  importDelete: 'DELETE /api/workspaces/:workspaceId/imports/:batchId',
  invoicesList: 'GET /api/workspaces/:workspaceId/invoices',
  invoiceDetail: 'GET /api/workspaces/:workspaceId/invoices/:invoiceId',
  auditRun: 'POST /api/workspaces/:workspaceId/audit/run',
  auditRuns: 'GET /api/workspaces/:workspaceId/audit/runs',
  auditRunDetail: 'GET /api/workspaces/:workspaceId/audit/runs/:runId',
  dashboard: 'GET /api/workspaces/:workspaceId/dashboard',
  alerts: 'GET /api/workspaces/:workspaceId/alerts',
  agencyRollup: 'GET /api/agency/rollup',
  findingsList: 'GET /api/workspaces/:workspaceId/findings',
  findingDetail: 'GET /api/workspaces/:workspaceId/findings/:findingId',
  findingUpdate: 'PATCH /api/workspaces/:workspaceId/findings/:findingId',
  findingsBulkStatus: 'POST /api/workspaces/:workspaceId/findings/bulk-status',
  packetsList: 'GET /api/workspaces/:workspaceId/packets',
  packetCreate: 'POST /api/workspaces/:workspaceId/packets',
  packetDetail: 'GET /api/workspaces/:workspaceId/packets/:packetId',
  packetUpdate: 'PATCH /api/workspaces/:workspaceId/packets/:packetId',
  packetExport: 'GET /api/workspaces/:workspaceId/packets/:packetId/export',
  reportExport: 'GET /api/workspaces/:workspaceId/reports/export',
  billingStatus: 'GET /api/billing/status',
  billingCheckout: 'POST /api/billing/checkout',
  billingLicenseActivate: 'POST /api/billing/license/activate',
  billingLicenseRevoke: 'DELETE /api/billing/license/:licenseId',
  webhookDodo: 'POST /api/webhooks/dodo',
});

export const CANONICAL_DTO_KEYS = Object.freeze({
  error: ['error', 'code', 'details?'],
  workspace: [
    'id', 'slug', 'name', 'currency', 'isDemo', 'defaultToleranceCents',
    'criticalWindowDays', 'urgentWindowDays', 'soonWindowDays',
    'monthlyFreightSpendCents', 'benchmarkContingencyPct', 'branding', 'createdAt', 'updatedAt',
  ],
  finding: [
    'id', 'workspaceId', 'vendorId', 'vendorName', 'invoiceId', 'invoiceNumber',
    'ruleCode', 'ruleModule', 'severity', 'title', 'referenceId', 'sku', 'chargeCode',
    'currency', 'expectedCents', 'billedCents', 'varianceCents', 'creditedCents',
    'invoiceDate', 'claimDeadlineDate', 'daysRemaining', 'windowBucket',
    'status', 'disputeRef', 'notes', 'evidence',
  ],
  dashboardKpis: [
    'totalBilledCents', 'totalTaxExcludedCents', 'totalRecoverableCents',
    'openCents', 'disputedCents', 'creditedCents', 'forfeitedCents',
    'criticalExpiringCents', 'criticalCount', 'findingsCount',
    'contingencyTaxSavedEstimateCents', 'subscriptionAnnualizedCents', 'netRoiCents',
  ],
  licensePayload: ['v', 'tierId', 'email', 'maxWorkspaces', 'issuedAt', 'exp', 'lid'],
});
