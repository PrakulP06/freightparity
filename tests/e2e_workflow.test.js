/**
 * FreightParity — Full E2E HTTP Workflow & Security Middleware Tests
 *
 * Covers:
 * - Full user journey: register -> webhook upgrade -> create workspace -> add vendor ->
 *   add rate card -> upload dirty EU/VAT CSV -> run audit -> dashboard & findings ->
 *   create dispute packet -> export HTML (no inline SVG, no external CDN, disclaimer) & CSV ->
 *   forgot-password local outbox fallback -> workspace purge + audit_events check
 * - Security controls: CSP headers, CSRF 403, Host DNS-rebinding 403,
 *   bounded token-bucket rate limiter 429, and 10 MiB payload cap 413
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { MAX_UPLOAD_BYTES_DEFAULT } from '../src/contracts.js';
import {
  createTestServer,
  readSample,
  signDodoWebhook,
} from './helpers.js';

test('E2E HTTP workflow: register -> workspace -> vendor -> rate card -> dirty EU CSV -> audit -> packet export -> forgot-password -> webhook -> purge', async (t) => {
  const dodoSecret = `whsec_${Buffer.from('e2e-dodo-webhook-secret-value-!!').toString('base64')}`;
  const srv = await createTestServer({
    rateLimitEnabled: false,
    env: { DODO_WEBHOOK_SECRET: dodoSecret },
  });
  t.after(srv.cleanup);

  const client = srv.client;

  // 1. Register user
  const regRes = await client.request('POST', '/api/auth/register', {
    body: { email: 'e2e@example.com', password: 'strong-password-123', name: 'E2E Founder' },
  });
  assert.equal(regRes.status, 201);
  assert.ok(regRes.json.user.id);
  assert.ok(regRes.json.csrfToken);
  assert.match(String(regRes.headers['set-cookie'] || ''), /HttpOnly/i);

  const userId = regRes.json.user.id;

  // 2. Upgrade user via signed Dodo Payments webhook so multi-workspace & non-demo exports are unlocked
  const dodoPayload = Buffer.from(JSON.stringify({
    type: 'subscription.active',
    data: {
      subscription_id: 'sub_e2e_dodo_1',
      customer: { customer_id: 'cus_e2e_1', email: 'e2e@example.com' },
      metadata: { userId, tierId: 'agency', interval: 'monthly' },
    },
  }));
  const dodoHeaders = signDodoWebhook(dodoPayload, dodoSecret, { webhookId: 'e2e_dodo_wh_001' });
  const whRes = await srv.rawRequest({
    method: 'POST',
    path: '/api/webhooks/dodo',
    headers: {
      'content-type': 'application/json',
      ...dodoHeaders,
    },
    body: dodoPayload,
  });
  assert.equal(whRes.status, 200);
  assert.equal(whRes.json.status, 'processed');

  // Replayed webhook returns duplicate (idempotent)
  const whDup = await srv.rawRequest({
    method: 'POST',
    path: '/api/webhooks/dodo',
    headers: {
      'content-type': 'application/json',
      ...dodoHeaders,
    },
    body: dodoPayload,
  });
  assert.equal(whDup.status, 200);
  assert.equal(whDup.json.status, 'duplicate');

  // 3. Create workspace
  const wsRes = await client.request('POST', '/api/workspaces', {
    body: { name: 'EU Operations Audit', currency: 'EUR' },
  });
  assert.equal(wsRes.status, 201);
  const wsId = wsRes.json.workspace.id;
  assert.equal(wsRes.json.workspace.currency, 'EUR');

  // 4. Add parcel vendor
  const vendorRes = await client.request('POST', `/api/workspaces/${wsId}/vendors`, {
    body: { code: 'EU_PARCEL', name: 'EuroParcel Express', vendorType: 'parcel', disputeWindowDays: 180 },
  });
  assert.equal(vendorRes.status, 201);
  const vendorId = vendorRes.json.vendor.id;

  // 5. Add contracted rate card
  const rcRes = await client.request('POST', `/api/workspaces/${wsId}/rate-cards`, {
    body: {
      vendorId,
      name: '2026 EU Ground Contract',
      serviceCode: 'GROUND',
      effectiveFrom: '2026-01-01',
      discountPct: 0,
      minChargeCents: 1000,
      fuelSurchargePct: 0,
      tiers: [{ zone: '*', minWeightLb: 0, maxWeightLb: 50, baseRateCents: 100000, perLbOverCents: 0 }],
    },
  });
  assert.equal(rcRes.status, 201);

  // 6. Upload dirty EU/VAT CSV via /imports
  const dirtyCsv = readSample('adversarial/dirty_eu_decimals_vat.csv');
  const impRes = await client.request('POST', `/api/workspaces/${wsId}/imports`, {
    body: {
      vendorId,
      datasetType: 'invoices',
      filename: 'dirty_eu_decimals_vat.csv',
      content: dirtyCsv,
    },
  });
  assert.equal(impRes.status, 201);
  assert.ok(impRes.json.insertedRows >= 6);

  // 7. Run audit engine
  const auditRes = await client.request('POST', `/api/workspaces/${wsId}/audit/run`, {
    body: { asOfDate: '2026-12-20' },
  });
  assert.equal(auditRes.status, 200);
  assert.ok(auditRes.json.findingsCount >= 1);
  assert.ok(auditRes.json.totalTaxExcludedCents > 0);

  // 8. Inspect /dashboard and /findings
  const dashRes = await client.request('GET', `/api/workspaces/${wsId}/dashboard?asOfDate=2026-12-20`);
  assert.equal(dashRes.status, 200);
  assert.ok(dashRes.json.kpis.findingsCount >= 1);
  assert.ok(dashRes.json.kpis.totalTaxExcludedCents > 0);

  const findingsRes = await client.request('GET', `/api/workspaces/${wsId}/findings`);
  assert.equal(findingsRes.status, 200);
  const findingsList = findingsRes.json.findings || findingsRes.json.items || [];
  assert.ok(findingsList.length >= 1);
  assert.ok(
    findingsList.every((f) => !['TAX', 'VAT', 'GST', 'CGST', 'SGST'].includes(String(f.chargeCode || '').toUpperCase())),
    'VAT/GST/TAX lines must never appear in findings',
  );

  // 9. Create dispute packet
  const pktRes = await client.request('POST', `/api/workspaces/${wsId}/packets`, {
    body: {
      title: 'EU Duplicate & Rate Claims',
      findingIds: findingsList.map((f) => f.id),
    },
  });
  assert.equal(pktRes.status, 201);
  const packetId = pktRes.json.packet?.id || pktRes.json.id;
  assert.ok(packetId);

  // 10. Export HTML: NO hand-coded SVG charts, NO external CDN, automated-estimate disclaimer present
  const htmlRes = await client.request('GET', `/api/workspaces/${wsId}/packets/${packetId}/export?format=html`);
  assert.equal(htmlRes.status, 200);
  assert.match(String(htmlRes.headers['content-type'] || ''), /text\/html/i);
  assert.ok(htmlRes.headers['x-content-sha256'], 'expected X-Content-Sha256 digest header');

  const html = htmlRes.rawBody;
  assert.ok(!/<svg[\s>]/i.test(html), 'exported HTML must contain NO hand-coded <svg> charts');
  assert.ok(
    !/(?:src|href)=["']https?:\/\//i.test(html),
    'exported HTML must contain NO external CDN http(s) script/link/img URLs',
  );
  assert.ok(!/@import\s+url\(\s*['"]?https?:\/\//i.test(html), 'exported HTML must not @import external CSS');
  assert.match(html, /Automated audit estimates only/i, 'exported HTML must display automated-estimate disclaimer');

  // Export CSV
  const csvRes = await client.request('GET', `/api/workspaces/${wsId}/packets/${packetId}/export?format=csv`);
  assert.equal(csvRes.status, 200);
  assert.match(String(csvRes.headers['content-type'] || ''), /text\/csv/i);
  assert.ok(csvRes.rawBody.split(/\r?\n/).length >= 2);

  // 11. Forgot-password local outbox fallback
  const forgotRes = await srv.rawRequest({
    method: 'POST',
    path: '/api/auth/forgot-password',
    headers: { 'content-type': 'application/json' },
    body: { email: 'e2e@example.com' },
  });
  assert.equal(forgotRes.status, 200);
  assert.equal(forgotRes.json.ok, true);
  assert.ok(fs.existsSync(srv.outboxPath), 'expected local JSONL outbox file to be created');
  const outboxLines = fs.readFileSync(srv.outboxPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const resetMail = outboxLines.find((m) => m.type === 'password_reset' && m.to === 'e2e@example.com');
  assert.ok(resetMail, 'expected password_reset message persisted in local outbox');
  assert.equal(resetMail.channel, 'outbox');

  // 12. Purge workspace data and confirm wiped + audit_events logged
  const purgeRes = await client.request('POST', `/api/workspaces/${wsId}/purge`, {
    body: { confirm: true },
  });
  assert.equal(purgeRes.status, 200);
  assert.ok(purgeRes.json.totalDeleted > 0);

  const afterFindings = await client.request('GET', `/api/workspaces/${wsId}/findings`);
  const afterList = afterFindings.json.findings || afterFindings.json.items || [];
  assert.equal(afterList.length, 0);

  const afterInvoices = await client.request('GET', `/api/workspaces/${wsId}/invoices`);
  assert.equal(afterInvoices.json.invoices.length, 0);

  const eventsRes = await client.request('GET', `/api/workspaces/${wsId}/audit-events`);
  assert.equal(eventsRes.status, 200);
  assert.ok(
    eventsRes.json.events.some((e) => e.action === 'workspace.purge'),
    'expected workspace.purge event logged in audit_events',
  );
});

test('security headers (CSP), Host DNS-rebinding 403, CSRF 403, rate limit 429 & 10 MiB upload cap 413', async (t) => {
  const srv = await createTestServer({
    rateLimitEnabled: true,
    env: {
      RATE_LIMIT_PREVIEW_MAX: '3',
      RATE_LIMIT_AUTH_MAX: '20',
      RATE_LIMIT_WINDOW_MS: '60000',
    },
  });
  t.after(srv.cleanup);

  // 1. CSP & security headers on API + static HTML
  const health = await srv.rawRequest({ method: 'GET', path: '/api/health' });
  assert.equal(health.status, 200);
  const csp = String(health.headers['content-security-policy'] || '');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(health.headers['x-content-type-options'], 'nosniff');
  assert.equal(health.headers['x-frame-options'], 'DENY');
  assert.equal(health.headers['referrer-policy'], 'no-referrer');

  // 2. Host header DNS-rebinding guard -> 403
  const rebind = await srv.rawRequest({
    method: 'GET',
    path: '/api/health',
    headers: { host: 'evil.example.com' },
  });
  assert.equal(rebind.status, 403);
  assert.equal(rebind.json.code, 'CSRF_FAILED');

  // 3. CSRF 403 on authenticated cookie mutation without/with wrong token
  const client = srv.client;
  const reg = await client.request('POST', '/api/auth/register', {
    body: { email: 'csrf@example.com', password: 'strong-password-123', name: 'CSRF Tester' },
  });
  assert.equal(reg.status, 201);

  const missingCsrf = await client.request('POST', '/api/workspaces', {
    includeCsrf: false,
    includeOrigin: false,
    body: { name: 'Blocked Workspace', currency: 'USD' },
  });
  assert.equal(missingCsrf.status, 403);
  assert.equal(missingCsrf.json.code, 'CSRF_FAILED');

  const badCsrf = await client.request('POST', '/api/workspaces', {
    headers: { 'x-csrf-token': 'forged-invalid-csrf-token' },
    body: { name: 'Blocked Workspace 2', currency: 'USD' },
  });
  assert.equal(badCsrf.status, 403);
  assert.equal(badCsrf.json.code, 'CSRF_FAILED');

  // 4. Token-bucket rate limiter -> 429 on 4th preview request
  for (let i = 0; i < 3; i += 1) {
    const ok = await srv.rawRequest({
      method: 'POST',
      path: '/api/preview/roi',
      headers: { 'content-type': 'application/json' },
      body: { monthlyFreightSpendCents: 100000 },
    });
    assert.equal(ok.status, 200);
  }
  const limited = await srv.rawRequest({
    method: 'POST',
    path: '/api/preview/roi',
    headers: { 'content-type': 'application/json' },
    body: { monthlyFreightSpendCents: 100000 },
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.json.code, 'RATE_LIMITED');
  assert.ok(limited.headers['retry-after'], 'expected Retry-After header on 429');

  // 5. 10 MiB hard payload cap -> 413 PAYLOAD_TOO_LARGE
  const oversizeBuf = Buffer.alloc(MAX_UPLOAD_BYTES_DEFAULT + 1024, 0x41);
  const oversize = await srv.rawRequest({
    method: 'POST',
    path: '/api/workspaces/fake-ws/imports',
    headers: {
      'content-type': 'application/json',
      cookie: client.getCookieHeader(),
      'x-csrf-token': client.getCsrfToken(),
      origin: srv.baseUrl,
    },
    body: oversizeBuf,
  });
  // Expect 413 (note: route checks auth + workspace before reading body)
  const realWsId = reg.json.defaultWorkspace.id;
  const oversizeReal = await srv.rawRequest({
    method: 'POST',
    path: `/api/workspaces/${realWsId}/imports`,
    headers: {
      'content-type': 'application/json',
      cookie: client.getCookieHeader(),
      'x-csrf-token': client.getCsrfToken(),
      origin: srv.baseUrl,
    },
    body: oversizeBuf,
  });
  assert.equal(oversizeReal.status, 413);
  assert.equal(oversizeReal.json.code, 'PAYLOAD_TOO_LARGE');
  assert.ok(oversize.status === 404 || oversize.status === 413);
});
