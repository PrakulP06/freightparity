/**
 * FreightParity — CLI Subprocess & Security Tests (`bin/cli.js`)
 *
 * Covers:
 * - `init`
 * - `seed-demo`
 * - `audit --window-alerts` (exit code 1 on critical cliff alert!)
 * - `preview --json` (strictly pure stdout JSON)
 * - `backup` (SQLite VACUUM INTO readable & integrity_check === 'ok')
 * - `license-gen` requiring `--expires` + `license-verify`
 * - `purge` (requires `--confirm`, wipes rows & logs audit_events)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

import {
  CLI_PATH,
  SAMPLES_DIR,
  createTempDir,
  generateEd25519Keypair,
  removeTempDir,
} from './helpers.js';

const execFileAsync = promisify(execFile);

/**
 * Run `node bin/cli.js ...args` and always resolve with `{ code, stdout, stderr }`.
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 */
async function runCli(args, env = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
      env: { ...process.env, ...env },
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    };
  }
}

test('CLI lifecycle: init, seed-demo, audit --window-alerts (exit 1), backup VACUUM INTO, purge', async (t) => {
  const tmpDir = createTempDir('fp-cli-');
  t.after(() => removeTempDir(tmpDir));

  const dbPath = path.join(tmpDir, 'cli.sqlite');
  const backupPath = path.join(tmpDir, 'cli-backup.sqlite');

  // 1. init
  const initRes = await runCli(['init', '--db', dbPath, '--json']);
  assert.equal(initRes.code, 0, initRes.stderr);
  const initJson = JSON.parse(initRes.stdout);
  assert.equal(initJson.ok, true);
  assert.ok(fs.existsSync(dbPath));

  // 2. seed-demo
  const seedRes = await runCli(['seed-demo', '--db', dbPath, '--as-of', '2026-12-20', '--json']);
  assert.equal(seedRes.code, 0, seedRes.stderr);
  const seedJson = JSON.parse(seedRes.stdout);
  const wsId = seedJson.workspaceId;
  assert.ok(wsId);

  // 3. audit --window-alerts triggers exit code 1 when critical cliffs exist
  const auditRes = await runCli([
    'audit',
    '--db', dbPath,
    '--workspace', wsId,
    '--as-of', '2026-12-20',
    '--window-alerts',
    '--json',
  ]);
  assert.equal(auditRes.code, 1, `expected exit 1 on critical cliff alerts, got ${auditRes.code}: ${auditRes.stdout} ${auditRes.stderr}`);
  const auditJson = JSON.parse(auditRes.stdout);
  assert.ok(auditJson.criticalOpenCount > 0, 'expected criticalOpenCount > 0');

  // 4. backup creates a valid readable standalone SQLite database via VACUUM INTO
  const backupRes = await runCli(['backup', '--db', dbPath, '--out', backupPath, '--json']);
  assert.equal(backupRes.code, 0, backupRes.stderr);
  const backupJson = JSON.parse(backupRes.stdout);
  assert.ok(backupJson.bytes > 0);
  assert.ok(fs.existsSync(backupPath));

  const bakDb = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const integrity = bakDb.prepare('PRAGMA integrity_check').get();
    assert.equal(integrity.integrity_check, 'ok');
    const wsRow = bakDb.prepare('SELECT id FROM workspaces WHERE id = ?').get(wsId);
    assert.equal(wsRow.id, wsId);
    const findingsCnt = Number(bakDb.prepare('SELECT COUNT(*) AS c FROM audit_findings WHERE workspace_id = ?').get(wsId).c);
    assert.ok(findingsCnt > 0);
  } finally {
    bakDb.close();
  }

  // 5. purge requires --confirm (exit 2 without it)
  const purgeNoConfirm = await runCli(['purge', '--db', dbPath, '--workspace', wsId, '--json']);
  assert.equal(purgeNoConfirm.code, 2);

  // 6. purge with --confirm wipes operational rows and preserves audit_events
  const purgeRes = await runCli(['purge', '--db', dbPath, '--workspace', wsId, '--confirm', '--json']);
  assert.equal(purgeRes.code, 0, purgeRes.stderr);
  const purgeJson = JSON.parse(purgeRes.stdout);
  assert.ok(purgeJson.totalDeleted > 0);

  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(Number(checkDb.prepare('SELECT COUNT(*) AS c FROM audit_findings WHERE workspace_id = ?').get(wsId).c), 0);
    assert.equal(Number(checkDb.prepare('SELECT COUNT(*) AS c FROM invoices WHERE workspace_id = ?').get(wsId).c), 0);
    const purgeEvt = checkDb.prepare("SELECT action FROM audit_events WHERE workspace_id = ? AND action = 'workspace.purge'").get(wsId);
    assert.ok(purgeEvt, 'expected workspace.purge audit event after purge');
  } finally {
    checkDb.close();
  }
});

test('CLI preview --json emits strictly pure JSON on stdout and excludes tax lines', async () => {
  const fixture = path.join(SAMPLES_DIR, 'adversarial', 'dirty_eu_decimals_vat.csv');
  const res = await runCli(['preview', '--file', fixture, '--as-of', '2026-12-20', '--json']);

  assert.equal(res.code, 0, res.stderr);
  const trimmed = res.stdout.trim();
  assert.ok(trimmed.startsWith('{') && trimmed.endsWith('}'), 'stdout must be pure JSON with no extra banners');

  const data = JSON.parse(trimmed);
  assert.equal(data.format, 'csv');
  assert.equal(data.rowsAnalyzed, 7);
  assert.equal(data.totalTaxExcludedCents, 26080);
  assert.equal(data.isEstimate, true);
});

test('CLI license-gen requires --expires and pairs cleanly with license-verify', async (t) => {
  const tmpDir = createTempDir('fp-lic-');
  t.after(() => removeTempDir(tmpDir));

  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const privPath = path.join(tmpDir, 'ed25519_priv.pem');
  const pubPath = path.join(tmpDir, 'ed25519_pub.pem');
  fs.writeFileSync(privPath, privateKeyPem, 'utf8');
  fs.writeFileSync(pubPath, publicKeyPem, 'utf8');

  // Missing --expires -> exit 2
  const missingExp = await runCli([
    'license-gen',
    '--tier', 'agency',
    '--email', 'ops@example.com',
    '--private-key', privPath,
    '--json',
  ]);
  assert.equal(missingExp.code, 2, `expected exit 2 without --expires, got ${missingExp.code}`);

  // Valid generation with --expires
  const genRes = await runCli([
    'license-gen',
    '--tier', 'agency',
    '--email', 'ops@example.com',
    '--expires', '2030-12-31',
    '--private-key', privPath,
    '--json',
  ]);
  assert.equal(genRes.code, 0, genRes.stderr);
  const genJson = JSON.parse(genRes.stdout);
  assert.match(genJson.licenseKey, /^FP1\./);

  // Verify valid key -> exit 0
  const verOk = await runCli([
    'license-verify',
    '--key', genJson.licenseKey,
    '--public-key', pubPath,
    '--json',
  ]);
  assert.equal(verOk.code, 0, verOk.stderr);
  const verOkJson = JSON.parse(verOk.stdout);
  assert.equal(verOkJson.valid, true);
  assert.equal(verOkJson.payload.tierId, 'agency');

  // Verify tampered key -> exit 3
  const verBad = await runCli([
    'license-verify',
    '--key', `${genJson.licenseKey.slice(0, -4)}AAAA`,
    '--public-key', pubPath,
    '--json',
  ]);
  assert.equal(verBad.code, 3);
  const verBadJson = JSON.parse(verBad.stdout);
  assert.equal(verBadJson.valid, false);
});
