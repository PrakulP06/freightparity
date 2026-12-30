/**
 * FreightParity — Domain Engine, Tenant Isolation, Migrations, Billing & License Tests
 *
 * Covers:
 * - Sequential migration idempotency & schema hardening checks
 * - db.forOrg(orgId) strict tenant isolation & SQL injection/bypass guards
 * - All 9 audit rule modules (Modules 1-7 findings + Module 8 windows + Module 9 ROI)
 * - TAX / VAT / GST exclusion from freight overcharge findings
 * - Cross-currency USD / EUR / INR safety guards
 * - mbg_waived = 1 guard & disposition preservation across re-audits
 * - processed_webhooks deduplication + Dodo Payments HMAC verification
 * - payment_failed -> past_due/grace, canceled downgrade, and 503 disabled fail-closed
 * - Ed25519 FP1.* offline licenses with mandatory `exp` enforcement
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { loadConfig } from '../src/config.js';
import {
  newId,
  nowIso,
  runMigrations,
  rowsToArr,
  rowToObj,
} from '../src/db.js';
import { registerUser } from '../src/auth.js';
import { commitImport } from '../src/engine/core.js';
import {
  addUtcDays,
  classifyWindowBucket,
  computeCubicDensityPcf,
  computeDimWeightLb,
  diffUtcDays,
  resolveClaimWindowDays,
  runAuditEngine,
} from '../src/engine/rules.js';
import { updateFindingDisposition } from '../src/engine/remediation.js';
import {
  activateLicenseKey,
  generateLicenseKey,
  getEntitlements,
  handleDodoWebhook,
  revokeLicense,
  verifyDodoSignature,
  verifyLicenseKey,
} from '../src/billing.js';
import { seedDemoWorkspace } from '../src/seed.js';
import {
  createTestDb,
  generateEd25519Keypair,
  readSample,
  signDodoWebhook,
} from './helpers.js';

test('migrations are idempotent and apply hardening tables & constraints', (t) => {
  const ctx = createTestDb();
  t.after(ctx.cleanup);

  const firstCheck = rowsToArr(
    ctx.db.prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC').all(),
  );
  assert.ok(firstCheck.length >= 2, 'expected at least migrations 001 and 002');
  assert.equal(firstCheck[0].version, 1);
  assert.equal(firstCheck[1].version, 2);

  // Re-running migrations must be a no-op
  const second = runMigrations(ctx.db);
  assert.deepEqual(second.applied, []);
  assert.ok(second.currentVersion >= 2);

  const tables = new Set(
    rowsToArr(ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).map((r) => r.name),
  );
  assert.ok(tables.has('processed_webhooks'));
  assert.ok(tables.has('password_reset_tokens'));
  assert.ok(tables.has('workspace_profiles'));

  const entSql = rowToObj(ctx.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'entitlements'").get()).sql;
  assert.match(entSql, /'dodo'/i);
  assert.match(entSql, /grace_until/i);

  const lineSql = rowToObj(ctx.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invoice_lines'").get()).sql;
  assert.match(lineSql, /'TAX'/i);
});

test('db.forOrg(orgId) enforces strict tenant isolation and rejects cross-org queries', (t) => {
  const ctx = createTestDb();
  t.after(ctx.cleanup);

  const userA = registerUser(ctx.db, { email: 'org-a@example.com', password: 'password-1234', name: 'Org A' });
  const userB = registerUser(ctx.db, { email: 'org-b@example.com', password: 'password-1234', name: 'Org B' });
  const wsA = userA.defaultWorkspace.id;
  const wsB = userB.defaultWorkspace.id;

  const dbA = ctx.db.forOrg(wsA);
  const dbB = ctx.db.forOrg(wsB);

  const ts = nowIso();
  dbA.insertScoped('vendors', {
    id: newId('vnd'),
    code: 'UPS_A',
    name: 'Tenant A Parcel',
    vendor_type: 'parcel',
    created_at: ts,
    updated_at: ts,
  });
  dbB.insertScoped('vendors', {
    id: newId('vnd'),
    code: 'UPS_B',
    name: 'Tenant B Parcel',
    vendor_type: 'parcel',
    created_at: ts,
    updated_at: ts,
  });

  // Strict row isolation
  const aVendors = dbA.selectAll('vendors');
  const bVendors = dbB.selectAll('vendors');
  assert.equal(aVendors.length, 1);
  assert.equal(aVendors[0].code, 'UPS_A');
  assert.equal(bVendors.length, 1);
  assert.equal(bVendors[0].code, 'UPS_B');
  assert.equal(dbA.count('vendors', { code: 'UPS_B' }), 0);

  // deleteScoped on A cannot delete B's rows
  const delRes = dbA.deleteScoped('vendors', { code: 'UPS_B' });
  assert.equal(delRes.changes, 0);
  assert.equal(dbB.count('vendors'), 1);

  // Reject cross-tenant overrides & unsafe raw SQL
  assert.throws(() => dbA.selectAll('vendors', { workspace_id: wsB }), /workspace_id/i);
  assert.throws(() => dbA.insertScoped('vendors', { id: newId('vnd'), workspace_id: wsB, code: 'X', name: 'X', vendor_type: 'parcel', created_at: ts, updated_at: ts }), /different workspace_id/i);
  assert.throws(() => dbA.selectAll('SELECT * FROM vendors'), /workspace_id = \?/i);
  assert.throws(() => dbA.selectAll('SELECT * FROM vendors WHERE workspace_id = ?', wsB), /Cross-tenant/i);
  assert.throws(() => dbA.selectAll('SELECT * FROM vendors WHERE workspace_id = ?; DROP TABLE vendors', wsA), /Multi-statement/i);
  assert.throws(() => ctx.db.forOrg(''), /orgId/i);
});

test('pure engine helpers calculate UTC dates, claim buckets, DIM weight, and NMFC density accurately', () => {
  assert.equal(addUtcDays('2026-12-28', 5), '2027-01-02');
  assert.equal(diffUtcDays('2027-01-02', '2026-12-28'), 5);
  assert.equal(classifyWindowBucket(-1), 'EXPIRED');
  assert.equal(classifyWindowBucket(3), 'CRITICAL');
  assert.equal(classifyWindowBucket(7), 'URGENT');
  assert.equal(classifyWindowBucket(14), 'SOON');
  assert.equal(classifyWindowBucket(15), 'OPEN');

  assert.equal(computeDimWeightLb({ lengthIn: 20, widthIn: 14, heightIn: 10 }, 139), 21);
  const density = computeCubicDensityPcf(700, { lengthIn: 48, widthIn: 40, heightIn: 48 });
  assert.ok(density.densityPcf > 10 && density.densityPcf < 20);
  assert.ok(density.guidelineNmfcClass !== null);

  assert.equal(resolveClaimWindowDays({ vendor_type: 'parcel', mbg_window_days: 15 }, 'PAR-MBG'), 15);
  assert.equal(resolveClaimWindowDays({ vendor_type: '3pl', prepay_window_days: 14 }, '3PL-PICK'), 14);
  assert.equal(resolveClaimWindowDays({ vendor_type: 'ltl', dispute_window_days: 180 }, 'LTL-REWT'), 180);
});

test('all 9 rule modules run cleanly, mbg_waived=1 skips PAR-MBG, and dispositions persist across re-audits', (t) => {
  const ctx = createTestDb();
  t.after(ctx.cleanup);

  const reg = registerUser(ctx.db, { email: 'engine@example.com', password: 'password-1234', name: 'Engine Tester' });
  const seeded = seedDemoWorkspace(ctx.db, reg.user.id, { asOfDate: '2026-12-20' });
  const wsId = seeded.workspaceId;

  const res = runAuditEngine(ctx.db, wsId, { asOfDate: '2026-12-20' });
  assert.ok(res.findingsCount > 0);
  assert.ok(res.totalVarianceCents > 0);

  const ruleCodes = new Set(res.byRule.map((r) => r.ruleCode));
  // Modules 1-7 dollar rules present in demo seed
  for (const code of ['DUP-001', 'PAR-RATE', 'PAR-MBG', 'PAR-DIM', 'ACC-RESI', 'ACC-LIFT', '3PL-PICK', '3PL-KIT', '3PL-STOR', '3PL-VAS', 'LTL-REWT', 'LTL-CLSS']) {
    assert.ok(ruleCodes.has(code), `expected rule ${code} to trigger on synthetic demo workspace`);
  }
  // Modules 8 & 9 are metadata-only (NEVER insert duplicate rows in audit_findings)
  assert.ok(!ruleCodes.has('WIN-ALERT'));
  assert.ok(!ruleCodes.has('REC-TRACK'));
  assert.ok(res.windowAlerts && typeof res.windowAlerts.criticalCount === 'number');
  assert.ok(res.roi && typeof res.roi.subscriptionAnnualizedCents === 'number');

  // Disposition preservation across re-audits
  const sampleFinding = rowToObj(ctx.db.prepare('SELECT id FROM audit_findings WHERE workspace_id = ? LIMIT 1').get(wsId));
  updateFindingDisposition(ctx.db, wsId, sampleFinding.id, reg.user.id, {
    status: 'DISPUTED',
    disputeRef: 'CASE-2026-881',
    notes: 'Filed with carrier portal',
  });
  runAuditEngine(ctx.db, wsId, { asOfDate: '2026-12-20' });
  const afterRerun = rowToObj(ctx.db.prepare('SELECT status, dispute_ref, notes FROM audit_findings WHERE id = ?').get(sampleFinding.id));
  assert.equal(afterRerun.status, 'DISPUTED');
  assert.equal(afterRerun.dispute_ref, 'CASE-2026-881');
  assert.equal(afterRerun.notes, 'Filed with carrier portal');

  // mbg_waived = 1 guard: must emit ZERO PAR-MBG findings when waived
  ctx.db.prepare("UPDATE vendors SET mbg_waived = 1 WHERE workspace_id = ? AND vendor_type = 'parcel'").run(wsId);
  // Reset any preserved PAR-MBG finding to OPEN first so stale OPEN cleanup removes it cleanly
  ctx.db.prepare("UPDATE audit_findings SET status = 'OPEN', dispute_ref = NULL, notes = '' WHERE workspace_id = ? AND rule_code = 'PAR-MBG'").run(wsId);
  const waivedRun = runAuditEngine(ctx.db, wsId, { asOfDate: '2026-12-20', preserveDispositions: false });
  const mbgAfterWaive = waivedRun.byRule.find((r) => r.ruleCode === 'PAR-MBG');
  assert.equal(mbgAfterWaive, undefined, 'mbg_waived=1 must suppress all PAR-MBG findings');
});

test('TAX/VAT/GST lines are strictly excluded from overcharge findings and cross-currency mismatches emit warnings', (t) => {
  const ctx = createTestDb();
  t.after(ctx.cleanup);

  const reg = registerUser(ctx.db, { email: 'tax-curr@example.com', password: 'password-1234', name: 'Tax Currency' });
  const wsId = reg.defaultWorkspace.id; // currency = 'USD'
  const vendorId = newId('vnd');
  const ts = nowIso();

  ctx.db.prepare(`
    INSERT INTO vendors (id, workspace_id, code, name, vendor_type, created_at, updated_at)
    VALUES (?, ?, 'PARCEL_US', 'US Parcel', 'parcel', ?, ?)
  `).run(vendorId, wsId, ts, ts);

  // Add an aggressive USD rate card so any unguarded EUR/INR or TAX comparison would scream overcharge
  const rcId = newId('rc');
  ctx.db.prepare(`
    INSERT INTO rate_cards (
      id, workspace_id, vendor_id, name, service_code, effective_from,
      discount_pct, min_charge_cents, fuel_surcharge_pct, created_at, updated_at
    ) VALUES (?, ?, ?, 'USD Ground Card', 'GROUND', '2026-01-01', 0, 500, 0, ?, ?)
  `).run(rcId, wsId, vendorId, ts, ts);
  ctx.db.prepare(`
    INSERT INTO rate_card_tiers (id, rate_card_id, workspace_id, zone, min_weight_lb, max_weight_lb, base_rate_cents, per_lb_over_cents)
    VALUES (?, ?, ?, '*', 0, 50, 1000, 0)
  `).run(newId('rct'), rcId, wsId);

  commitImport(ctx.db, {
    workspaceId: wsId,
    vendorId,
    datasetType: 'invoices',
    content: readSample('adversarial/dirty_eu_decimals_vat.csv'),
    filename: 'dirty_eu_decimals_vat.csv',
  });
  commitImport(ctx.db, {
    workspaceId: wsId,
    vendorId,
    datasetType: 'invoices',
    content: readSample('adversarial/dirty_inr_gst_invoice.csv'),
    filename: 'dirty_inr_gst_invoice.csv',
  });

  // Explicitly mark the imported EU invoice currency as EUR and INR invoice as INR
  ctx.db.prepare("UPDATE invoices SET currency = 'EUR' WHERE workspace_id = ? AND invoice_number LIKE 'INV-EU-%'").run(wsId);
  ctx.db.prepare("UPDATE invoices SET currency = 'INR' WHERE workspace_id = ? AND invoice_number LIKE 'INV-INR-%'").run(wsId);

  const audit = runAuditEngine(ctx.db, wsId, { asOfDate: '2026-12-20' });
  assert.ok(audit.totalTaxExcludedCents > 0, 'expected tax/VAT/GST cents to be tracked and excluded');

  // Verify zero findings were ever raised against TAX/VAT/GST/CGST/SGST lines
  const taxFindings = rowsToArr(
    ctx.db.prepare(`
      SELECT f.rule_code, f.charge_code, l.charge_type, l.charge_code AS line_code
      FROM audit_findings f
      LEFT JOIN invoice_lines l ON l.id = f.invoice_line_id
      WHERE f.workspace_id = ?
        AND (l.charge_type = 'TAX' OR UPPER(f.charge_code) IN ('TAX', 'VAT', 'GST', 'CGST', 'SGST', 'IGST'))
    `).all(wsId),
  );
  assert.equal(taxFindings.length, 0, `tax lines must never be flagged as overcharges: ${JSON.stringify(taxFindings)}`);

  // Verify cross-currency USD vs EUR/INR rate card delta was skipped with warning
  assert.ok(
    audit.warnings.some((w) => w.includes('CURRENCY_MISMATCH')),
    `expected CURRENCY_MISMATCH warning, got: ${JSON.stringify(audit.warnings)}`,
  );
  const parRateFindings = rowsToArr(
    ctx.db.prepare(`
      SELECT f.id, i.currency
      FROM audit_findings f
      JOIN invoices i ON i.id = f.invoice_id
      WHERE f.workspace_id = ? AND f.rule_code = 'PAR-RATE' AND i.currency IN ('EUR', 'INR')
    `).all(wsId),
  );
  assert.equal(parRateFindings.length, 0, 'must never emit PAR-RATE delta comparing EUR/INR against USD rate card');
});

test('billing webhooks enforce 503 disabled, HMAC signatures, processed_webhooks dedup, past_due grace & downgrade', (t) => {
  const ctx = createTestDb();
  t.after(ctx.cleanup);

  const reg = registerUser(ctx.db, { email: 'billing@example.com', password: 'password-1234', name: 'Billing User' });
  const userId = reg.user.id;

  // 1. Fail closed 503 when Dodo webhook secret is empty
  const disabledCfg = loadConfig({ NODE_ENV: 'test', DATA_DIR: ctx.dir || './data', DB_PATH: ctx.dbPath });
  assert.throws(
    () => handleDodoWebhook(ctx.db, '{}', {}, disabledCfg),
    (err) => err.code === 'BILLING_PROVIDER_DISABLED' && err.status === 503,
  );

  // 2. Dodo Standard Webhooks signature verification
  const dodoSecret = `whsec_${Buffer.from('test-dodo-32-byte-secret-value!!').toString('base64')}`;
  const sampleBody = Buffer.from('{"ok":true}', 'utf8');
  const dodoHeaders = signDodoWebhook(sampleBody, dodoSecret);
  assert.equal(verifyDodoSignature(sampleBody, dodoHeaders, dodoSecret).valid, true);
  assert.equal(verifyDodoSignature(Buffer.from('tampered'), dodoHeaders, dodoSecret).valid, false);
  const oldDodoHeaders = signDodoWebhook(sampleBody, dodoSecret, { timestamp: Math.floor(Date.now() / 1000) - 9999 });
  assert.equal(verifyDodoSignature(sampleBody, oldDodoHeaders, dodoSecret).valid, false);

  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: ctx.dir || './data',
    DB_PATH: ctx.dbPath,
    DODO_WEBHOOK_SECRET: dodoSecret,
  });

  // 3. Dodo Payments lifecycle: activate -> duplicate dedup -> payment_failed (past_due + 7d grace) -> cancelled (downgrade)
  const dodoActivate = Buffer.from(JSON.stringify({
    type: 'subscription.active',
    data: {
      subscription_id: 'dodo_sub_1',
      customer: { customer_id: 'dodo_cus_1', email: 'billing@example.com' },
      metadata: { userId, tierId: 'agency', interval: 'monthly' },
    },
  }));
  const dodoHdr1 = signDodoWebhook(dodoActivate, dodoSecret, { webhookId: 'dodo_wh_1' });
  assert.equal(handleDodoWebhook(ctx.db, dodoActivate, dodoHdr1, cfg).status, 'processed');
  assert.equal(getEntitlements(ctx.db, userId, cfg).tierId, 'agency');
  assert.equal(handleDodoWebhook(ctx.db, dodoActivate, dodoHdr1, cfg).status, 'duplicate');
  assert.equal(
    Number(ctx.db.prepare("SELECT COUNT(*) AS c FROM processed_webhooks WHERE provider = 'dodo' AND event_id = 'dodo_wh_1'").get().c),
    1,
  );

  const dodoFail = Buffer.from(JSON.stringify({
    type: 'subscription.payment_failed',
    data: { subscription_id: 'dodo_sub_1', customer: { customer_id: 'dodo_cus_1' } },
  }));
  handleDodoWebhook(ctx.db, dodoFail, signDodoWebhook(dodoFail, dodoSecret, { webhookId: 'dodo_wh_2' }), cfg);
  const entAfterFail = rowToObj(ctx.db.prepare('SELECT status, grace_until FROM entitlements WHERE user_id = ?').get(userId));
  assert.equal(entAfterFail.status, 'past_due');
  assert.ok(entAfterFail.grace_until && Date.parse(entAfterFail.grace_until) > Date.now());

  const dodoCancel = Buffer.from(JSON.stringify({
    type: 'subscription.cancelled',
    data: { subscription_id: 'dodo_sub_1', customer: { customer_id: 'dodo_cus_1' } },
  }));
  handleDodoWebhook(ctx.db, dodoCancel, signDodoWebhook(dodoCancel, dodoSecret, { webhookId: 'dodo_wh_3' }), cfg);
  assert.equal(getEntitlements(ctx.db, userId, cfg).tierId, 'free_preview');
});

test('Ed25519 FP1.* licenses strictly require future exp and reject missing, null, expired, or tampered keys', (t) => {
  const ctx = createTestDb();
  t.after(ctx.cleanup);

  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const privKeyObj = crypto.createPrivateKey(privateKeyPem);

  // generateLicenseKey rejects missing/null/past exp
  assert.throws(
    () => generateLicenseKey({ tierId: 'starter', email: 'a@example.com' }, privateKeyPem),
    (err) => err.details?.reason === 'MISSING_EXP',
  );
  assert.throws(
    () => generateLicenseKey({ tierId: 'starter', email: 'a@example.com', exp: null }, privateKeyPem),
    (err) => err.details?.reason === 'MISSING_EXP',
  );
  assert.throws(
    () => generateLicenseKey({ tierId: 'starter', email: 'a@example.com', exp: '2020-01-01' }, privateKeyPem),
    (err) => err.details?.reason === 'EXPIRED',
  );

  // Validly signed manual token WITHOUT exp -> verifyLicenseKey MUST return MISSING_EXP
  const signRaw = (payloadObj) => {
    const b64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto.sign(null, Buffer.from(`FP1.${b64}`, 'utf8'), privKeyObj).toString('base64url');
    return `FP1.${b64}.${sig}`;
  };

  const noExpKey = signRaw({
    v: 1,
    tierId: 'agency',
    email: 'owner@example.com',
    maxWorkspaces: null,
    issuedAt: new Date().toISOString(),
    lid: 'lic_noexp',
  });
  assert.deepEqual(verifyLicenseKey(noExpKey, publicKeyPem), { valid: false, reason: 'MISSING_EXP' });

  const nullExpKey = signRaw({
    v: 1,
    tierId: 'agency',
    email: 'owner@example.com',
    maxWorkspaces: null,
    issuedAt: new Date().toISOString(),
    exp: null,
    lid: 'lic_nullexp',
  });
  assert.deepEqual(verifyLicenseKey(nullExpKey, publicKeyPem), { valid: false, reason: 'MISSING_EXP' });

  // Valid future key
  const { licenseKey } = generateLicenseKey(
    { tierId: 'growth', email: 'owner@example.com', exp: '2030-12-31' },
    privateKeyPem,
  );
  const verified = verifyLicenseKey(licenseKey, publicKeyPem);
  assert.equal(verified.valid, true);
  assert.equal(verified.payload.tierId, 'growth');

  // Expired relative to future nowIso
  assert.deepEqual(
    verifyLicenseKey(licenseKey, publicKeyPem, { nowIso: '2031-01-02T00:00:00Z' }),
    { valid: false, reason: 'EXPIRED' },
  );

  // Tampered payload
  const parts = licenseKey.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...verified.payload, tierId: 'agency' }),
    'utf8',
  ).toString('base64url');
  assert.equal(verifyLicenseKey(`FP1.${tamperedPayload}.${parts[2]}`, publicKeyPem).reason, 'BAD_SIGNATURE');

  // Wrong public key
  const other = generateEd25519Keypair();
  assert.equal(verifyLicenseKey(licenseKey, other.publicKeyPem).reason, 'BAD_SIGNATURE');

  // Activate & revoke lifecycle
  const reg = registerUser(ctx.db, { email: 'lic@example.com', password: 'password-1234', name: 'License User' });
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: ctx.dir || './data',
    DB_PATH: ctx.dbPath,
    LICENSE_PUBLIC_KEY_PEM: publicKeyPem,
  });
  const activated = activateLicenseKey(ctx.db, reg.user.id, licenseKey, cfg);
  assert.equal(activated.entitlement.tierId, 'growth');
  revokeLicense(ctx.db, reg.user.id, activated.license.id);
  assert.equal(getEntitlements(ctx.db, reg.user.id, cfg).tierId, 'free_preview');
});
