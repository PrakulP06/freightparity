#!/usr/bin/env node
/**
 * FreightParity — Zero-Dependency CLI & Headless Cron Runner
 *
 * Pure ESM, Node.js v24 built-ins only (`node:util` parseArgs).
 *
 * Exit codes:
 *   0 — Success (no critical cliff alerts triggered under --window-alerts)
 *   1 — Critical claim-window cliff alert(s) found (--window-alerts)
 *   2 — Invalid CLI arguments / usage error
 *   3 — Runtime / parse / license / file I/O error
 *   4 — Entitlement / plan restriction error
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import {
  APP_VERSION,
  AppError,
  loadConfig,
} from '../src/config.js';
import {
  openDatabase,
  closeDatabase,
  backupDatabaseVacuumInto,
  purgeWorkspaceData,
  todayUtc,
  nowIso,
  newId,
  rowToObj,
  rowsToArr,
} from '../src/db.js';
import {
  commitImport,
} from '../src/engine/core.js';
import {
  runAuditEngine,
  runPreviewAnalysis,
} from '../src/engine/rules.js';
import {
  getClaimAlerts,
  getDashboardSummary,
  listDisputePackets,
  getDisputePacketDetail,
  createDisputePacket,
} from '../src/engine/remediation.js';
import {
  exportReport,
  exportDisputePacket,
} from '../src/exporters/index.js';
import {
  generateLicenseKey,
  verifyLicenseKey,
  getEntitlements,
  assertEntitlement,
} from '../src/billing.js';
import { seedDemoWorkspace } from '../src/seed.js';
import { createAppServer } from '../src/server.js';
import { createLogger } from '../src/logger.js';

const EXIT_OK = 0;
const EXIT_CRITICAL_ALERT = 1;
const EXIT_BAD_ARGS = 2;
const EXIT_RUNTIME_ERROR = 3;
const EXIT_ENTITLEMENT = 4;

const HELP_TEXT = `FreightParity CLI v${APP_VERSION}

Usage:
  freightparity <command> [options]

Commands:
  init                       Initialize SQLite database & run migrations
  seed-demo                  Seed a synthetic demo workspace (SAMPLE — DEMO DATA)
  import-rates               Import carrier/3PL rate cards (--file, --workspace, --vendor)
  import-skus                Import SKU master dims/weights/kits (--file, --workspace)
  import-addresses           Import verified address book (--file, --workspace)
  import-wms                 Import WMS orders & line counts (--file, --workspace)
  import-storage             Import 3PL storage snapshots (--file, --workspace)
  import-bols                Import signed LTL BOLs (--file, --workspace)
  import-invoice             Import parcel/LTL/3PL invoice (--file, --workspace, --vendor)
  audit                      Run deterministic 7-module audit (--workspace, --window-alerts, --critical-days)
  report                     Export report (--workspace, --type, --format, --out)
  export-disputes            Export dispute packets (--workspace, --format, --out, --packet)
  batch-audit                Run audit across all non-demo workspaces (or all with --include-demo)
  preview                    Stateless invoice preview without DB (--file, --vendor-type, --format)
  serve                      Start the FreightParity HTTP server (--host, --port)
  status                     Show DB health, workspaces, and active entitlements
  backup                     Online SQLite VACUUM INTO backup (--out <path>)
  purge                      Secure-delete all domain rows in a workspace (--workspace, --confirm)
  license-gen                Generate Ed25519-signed FP1.* license (--tier, --email, --expires, --private-key)
  license-verify             Verify an FP1.* license key (--key, --public-key)

Global Options:
  --db <path>                Override SQLite DB path
  --json                     Emit strictly pure JSON on stdout (logs to stderr)
  --help, -h                 Show this help text
  --version, -v              Print version
`;

const IMPORT_DATASET_BY_CMD = Object.freeze({
  'import-rates': 'rate_cards',
  'import-skus': 'skus',
  'import-addresses': 'addresses',
  'import-wms': 'wms_orders',
  'import-storage': 'storage_snapshots',
  'import-bols': 'ltl_bols',
  'import-invoice': 'invoices',
});

function output(data, jsonMode, textFormatter) {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else if (typeof textFormatter === 'function') {
    process.stdout.write(`${textFormatter(data)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  }
}

function outputError(err, jsonMode) {
  const code = err instanceof AppError ? err.code : 'RUNTIME_ERROR';
  const message = err?.message || String(err);
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify({ error: message, code })}\n`);
  } else {
    process.stderr.write(`Error [${code}]: ${message}\n`);
  }
}

function resolveWorkspace(db, selector) {
  if (selector && String(selector).trim()) {
    const val = String(selector).trim();
    const byId = rowToObj(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(val));
    if (byId) return byId;
    const bySlug = rowToObj(db.prepare('SELECT * FROM workspaces WHERE slug = ? LIMIT 1').get(val));
    if (bySlug) return bySlug;
    throw new AppError('WORKSPACE_NOT_FOUND', 404, `Workspace not found: ${val}`);
  }
  const first = rowToObj(db.prepare('SELECT * FROM workspaces ORDER BY is_demo ASC, created_at ASC LIMIT 1').get());
  if (!first) {
    throw new AppError('WORKSPACE_NOT_FOUND', 404, 'No workspaces found. Run `seed-demo` or create a workspace first.');
  }
  return first;
}

function resolveVendor(db, workspaceId, selector) {
  if (!selector || !String(selector).trim()) return null;
  const val = String(selector).trim();
  const byId = rowToObj(db.prepare('SELECT * FROM vendors WHERE workspace_id = ? AND id = ?').get(workspaceId, val));
  if (byId) return byId;
  const byCode = rowToObj(db.prepare('SELECT * FROM vendors WHERE workspace_id = ? AND UPPER(code) = UPPER(?)').get(workspaceId, val));
  if (byCode) return byCode;
  throw new AppError('NOT_FOUND', 404, `Vendor not found in workspace: ${val}`);
}

function ensureLocalCliOwner(db) {
  const existing = rowToObj(db.prepare('SELECT * FROM users WHERE is_demo_user = 0 ORDER BY created_at ASC LIMIT 1').get());
  if (existing) return existing;
  const ts = nowIso();
  const userId = newId('usr');
  db.prepare(`
    INSERT INTO users (id, email, name, password_hash, role, is_demo_user, created_at, updated_at)
    VALUES (?, 'demo@local.invalid', 'Local Demo User', 'CLI_DEMO_NO_LOGIN', 'demo', 1, ?, ?)
  `).run(userId, ts, ts);
  return rowToObj(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
}

function readInputFile(filePath) {
  if (!filePath) {
    throw new AppError('VALIDATION_ERROR', 400, '--file <path> is required.');
  }
  const resolved = path.resolve(String(filePath));
  if (!fs.existsSync(resolved)) {
    throw new AppError('NOT_FOUND', 404, `Input file not found: ${resolved}`);
  }
  return {
    resolved,
    filename: path.basename(resolved),
    content: fs.readFileSync(resolved, 'utf8'),
  };
}

function readPemOption(inlineOrPath, envValue, label) {
  if (inlineOrPath && String(inlineOrPath).trim()) {
    const val = String(inlineOrPath).trim();
    if (val.includes('BEGIN ')) {
      return val.replace(/\\n/g, '\n');
    }
    const resolved = path.resolve(val);
    if (!fs.existsSync(resolved)) {
      throw new AppError('NOT_FOUND', 404, `${label} file not found: ${resolved}`);
    }
    return fs.readFileSync(resolved, 'utf8');
  }
  if (envValue && String(envValue).trim()) {
    return String(envValue).trim().replace(/\\n/g, '\n');
  }
  return null;
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        json: { type: 'boolean', default: false },
        db: { type: 'string' },
        workspace: { type: 'string', short: 'w' },
        vendor: { type: 'string' },
        'vendor-type': { type: 'string' },
        file: { type: 'string', short: 'f' },
        format: { type: 'string' },
        preset: { type: 'string' },
        'skip-rows': { type: 'string' },
        type: { type: 'string' },
        out: { type: 'string', short: 'o' },
        packet: { type: 'string' },
        'as-of': { type: 'string' },
        tolerance: { type: 'string' },
        'window-alerts': { type: 'boolean', default: false },
        'critical-days': { type: 'string' },
        'include-demo': { type: 'boolean', default: false },
        confirm: { type: 'boolean', default: false },
        host: { type: 'string' },
        port: { type: 'string', short: 'p' },
        tier: { type: 'string' },
        email: { type: 'string' },
        expires: { type: 'string' },
        'max-workspaces': { type: 'string' },
        'private-key': { type: 'string' },
        'public-key': { type: 'string' },
        key: { type: 'string' },
      },
    });
  } catch (err) {
    process.stderr.write(`Argument error: ${err.message}\n\n${HELP_TEXT}`);
    return EXIT_BAD_ARGS;
  }

  const opts = parsed.values;
  const cmd = parsed.positionals[0] || '';
  const jsonMode = Boolean(opts.json);

  if (opts.version) {
    output({ version: APP_VERSION }, jsonMode, (d) => `freightparity ${d.version}`);
    return EXIT_OK;
  }

  if (opts.help || !cmd) {
    process.stdout.write(HELP_TEXT);
    return cmd ? EXIT_OK : EXIT_BAD_ARGS;
  }

  const envOverride = { ...process.env };
  if (opts.db) envOverride.DB_PATH = opts.db;
  if (opts.host) envOverride.HOST = opts.host;
  if (opts.port) envOverride.PORT = opts.port;
  const config = loadConfig(envOverride);

  // ---- Commands that do NOT require SQLite ----

  if (cmd === 'preview') {
    const file = readInputFile(opts.file);
    const result = runPreviewAnalysis({
      content: file.content,
      filename: file.filename,
      format: opts.format || 'auto',
      vendorType: opts['vendor-type'] || 'parcel',
      asOfDate: opts['as-of'] || todayUtc(),
    });
    output(result, jsonMode, (r) => {
      const lines = [
        `Preview complete: ${r.fileFormat || r.format || 'auto'} (${r.linesEvaluated ?? r.rowCount ?? 0} lines)`,
        `Findings: ${r.findingsCount ?? (r.findings ? r.findings.length : 0)}`,
        `Estimated variance (cents): ${r.totalVarianceCents ?? 0}`,
      ];
      return lines.join('\n');
    });
    return EXIT_OK;
  }

  if (cmd === 'license-gen') {
    if (!opts.expires) {
      outputError(new AppError('VALIDATION_ERROR', 400, '--expires <YYYY-MM-DD|ISO> is required for license-gen.'), jsonMode);
      return EXIT_BAD_ARGS;
    }
    if (!opts.tier || !opts.email) {
      outputError(new AppError('VALIDATION_ERROR', 400, '--tier and --email are required for license-gen.'), jsonMode);
      return EXIT_BAD_ARGS;
    }
    const privKey = readPemOption(opts['private-key'], config.licensePrivateKeyPem, 'Private key');
    if (!privKey) {
      outputError(new AppError('VALIDATION_ERROR', 400, 'Private key required via --private-key or LICENSE_PRIVATE_KEY_PEM.'), jsonMode);
      return EXIT_BAD_ARGS;
    }
    const maxWs = opts['max-workspaces'] !== undefined ? Number(opts['max-workspaces']) : undefined;
    const key = generateLicenseKey({
      tierId: opts.tier,
      email: opts.email,
      exp: opts.expires,
      ...(Number.isFinite(maxWs) ? { maxWorkspaces: maxWs } : {}),
    }, privKey);
    const licenseKey = typeof key === 'string' ? key : (key.licenseKey || key.key);
    output(
      typeof key === 'string' ? { licenseKey, tierId: opts.tier, email: opts.email, exp: opts.expires } : key,
      jsonMode,
      () => licenseKey,
    );
    return EXIT_OK;
  }

  if (cmd === 'license-verify') {
    const key = opts.key || parsed.positionals[1];
    if (!key) {
      outputError(new AppError('VALIDATION_ERROR', 400, '--key <FP1.*> is required for license-verify.'), jsonMode);
      return EXIT_BAD_ARGS;
    }
    const pubKey = readPemOption(opts['public-key'], config.licensePublicKeyPem, 'Public key');
    const result = verifyLicenseKey(key, pubKey);
    output(result, jsonMode, (r) => (r.valid ? `VALID tier=${r.payload?.tierId} exp=${r.payload?.exp}` : `INVALID reason=${r.reason}`));
    return result.valid ? EXIT_OK : EXIT_RUNTIME_ERROR;
  }

  if (cmd === 'serve') {
    const logger = createLogger({
      level: config.logLevel,
      format: config.logFormat,
      stream: process.stderr,
    });
    const app = createAppServer({ config, logger });
    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      await app.stop();
      process.exit(0);
    };
    process.on('SIGINT', () => { void shutdown(); });
    process.on('SIGTERM', () => { void shutdown(); });
    const info = await app.start();
    if (jsonMode) {
      process.stdout.write(`${JSON.stringify(info)}\n`);
    } else {
      process.stdout.write(`FreightParity listening on ${info.url}\n`);
    }
    return null; // Keep event loop alive
  }

  // ---- Database-Backed Commands ----

  const db = openDatabase(config.dbPath);
  try {
    if (cmd === 'init') {
      const wsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c);
      output({ ok: true, dbPath: config.dbPath, workspacesCount: wsCount }, jsonMode, (d) => `Initialized database at ${d.dbPath} (${d.workspacesCount} workspaces)`);
      return EXIT_OK;
    }

    if (cmd === 'seed-demo') {
      const owner = ensureLocalCliOwner(db);
      const seeded = seedDemoWorkspace(db, owner.id, {
        asOfDate: opts['as-of'] || todayUtc(),
        reset: Boolean(opts.confirm),
      });
      output(seeded, jsonMode, (d) => `Seeded demo workspace ${d.workspaceId} (${d.summary?.findingsCount ?? 0} findings, ${d.summary?.criticalCount ?? 0} critical)`);
      return EXIT_OK;
    }

    if (cmd === 'status') {
      const workspaces = rowsToArr(db.prepare('SELECT id, slug, name, currency, is_demo, owner_user_id FROM workspaces ORDER BY is_demo DESC, created_at ASC').all());
      const findingsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM audit_findings').get().c);
      const users = rowsToArr(db.prepare('SELECT id, email, role, is_demo_user FROM users ORDER BY is_demo_user ASC, created_at ASC').all());
      const primaryUser = users.find((u) => Number(u.is_demo_user) === 0) || users[0] || null;
      const entitlement = primaryUser ? getEntitlements(db, primaryUser.id, config) : null;
      output({
        ok: true,
        version: APP_VERSION,
        dbPath: config.dbPath,
        workspacesCount: workspaces.length,
        findingsCount,
        tierId: entitlement ? entitlement.tierId : 'free_preview',
        workspaces,
      }, jsonMode, (d) => `FreightParity v${d.version} | DB: ${d.dbPath} | Workspaces: ${d.workspacesCount} | Findings: ${d.findingsCount} | Tier: ${d.tierId}`);
      return EXIT_OK;
    }

    if (cmd === 'backup') {
      if (!opts.out) {
        outputError(new AppError('VALIDATION_ERROR', 400, '--out <path> is required for backup.'), jsonMode);
        return EXIT_BAD_ARGS;
      }
      const res = backupDatabaseVacuumInto(db, path.resolve(opts.out));
      output(res, jsonMode, (d) => `Backup written to ${d.path || opts.out} (${d.bytes ?? 0} bytes)`);
      return EXIT_OK;
    }

    if (cmd === 'purge') {
      if (!opts.workspace) {
        outputError(new AppError('VALIDATION_ERROR', 400, '--workspace <id|slug> is required for purge.'), jsonMode);
        return EXIT_BAD_ARGS;
      }
      if (!opts.confirm) {
        outputError(new AppError('VALIDATION_ERROR', 400, '--confirm is required to purge workspace data.'), jsonMode);
        return EXIT_BAD_ARGS;
      }
      const ws = resolveWorkspace(db, opts.workspace);
      const res = purgeWorkspaceData(db, ws.id, ws.owner_user_id);
      output(res, jsonMode, (d) => `Purged ${d.totalDeleted} rows from workspace ${ws.slug} (${ws.id})`);
      return EXIT_OK;
    }

    if (cmd in IMPORT_DATASET_BY_CMD) {
      const datasetType = IMPORT_DATASET_BY_CMD[cmd];
      const ws = resolveWorkspace(db, opts.workspace);
      const file = readInputFile(opts.file);
      const vendor = opts.vendor ? resolveVendor(db, ws.id, opts.vendor) : null;
      if (datasetType === 'invoices' && !vendor) {
        outputError(new AppError('VALIDATION_ERROR', 400, '--vendor <code|id> is required for import-invoice.'), jsonMode);
        return EXIT_BAD_ARGS;
      }
      if (String(opts.format || '').toLowerCase() === 'edi210' && Number(ws.is_demo) !== 1) {
        assertEntitlement(db, ws.owner_user_id, 'edi210', { workspaceId: ws.id, isDemo: false });
      }
      const result = commitImport(db, {
        workspaceId: ws.id,
        vendorId: vendor ? vendor.id : null,
        datasetType,
        content: file.content,
        filename: file.filename,
        format: opts.format || 'auto',
        presetCode: opts.preset || null,
        skipRows: opts['skip-rows'] !== undefined ? Number(opts['skip-rows']) : undefined,
        maxBytes: config.maxUploadBytes,
      });
      output(result, jsonMode, (r) => `Imported ${r.insertedRows}/${r.totalRows} ${datasetType} rows into ${ws.slug} (batch ${r.batchId}, skipped dupes: ${r.skippedDuplicateRows})`);
      return EXIT_OK;
    }

    if (cmd === 'audit') {
      const ws = resolveWorkspace(db, opts.workspace);
      const asOfDate = opts['as-of'] || todayUtc();
      const toleranceCents = opts.tolerance !== undefined ? Number(opts.tolerance) : undefined;
      const run = runAuditEngine(db, ws.id, { asOfDate, toleranceCents });
      const criticalDays = opts['critical-days'] !== undefined
        ? Number(opts['critical-days'])
        : config.criticalWindowDays;

      let alerts = null;
      let criticalOpenCount = 0;
      if (opts['window-alerts']) {
        alerts = getClaimAlerts(db, ws.id, {
          asOfDate,
          maxDaysRemaining: criticalDays,
        });
        const list = Array.isArray(alerts.alerts) ? alerts.alerts : (Array.isArray(alerts.items) ? alerts.items : []);
        criticalOpenCount = list.filter((a) => String(a.status || 'OPEN') === 'OPEN' && Number(a.daysRemaining ?? 999) <= criticalDays).length;
        if (criticalOpenCount === 0 && Number(alerts.criticalCount || 0) > 0) {
          criticalOpenCount = Number(alerts.criticalCount);
        }
      }

      const payload = { workspaceId: ws.id, workspaceSlug: ws.slug, asOfDate, run, ...(alerts ? { alerts, criticalDays, criticalOpenCount } : {}) };
      output(payload, jsonMode, () => {
        const base = `Audit complete for ${ws.slug}: ${run.findingsCount ?? 0} findings, variance ${run.totalVarianceCents ?? 0} cents`;
        return opts['window-alerts'] ? `${base} | Critical cliffs (<=${criticalDays}d): ${criticalOpenCount}` : base;
      });
      return opts['window-alerts'] && criticalOpenCount > 0 ? EXIT_CRITICAL_ALERT : EXIT_OK;
    }

    if (cmd === 'batch-audit') {
      const sql = opts['include-demo']
        ? 'SELECT * FROM workspaces ORDER BY created_at ASC'
        : 'SELECT * FROM workspaces WHERE is_demo = 0 ORDER BY created_at ASC';
      const workspaces = rowsToArr(db.prepare(sql).all());
      const asOfDate = opts['as-of'] || todayUtc();
      const criticalDays = opts['critical-days'] !== undefined ? Number(opts['critical-days']) : config.criticalWindowDays;
      const results = [];
      let totalCritical = 0;

      for (const ws of workspaces) {
        if (Number(ws.is_demo) !== 1) {
          assertEntitlement(db, ws.owner_user_id, 'cli_cron', { workspaceId: ws.id, isDemo: false });
        }
        const run = runAuditEngine(db, ws.id, { asOfDate });
        const summary = getDashboardSummary(db, ws.id, { asOfDate });
        const crit = Number(run.criticalCount || summary.kpis?.criticalCount || 0);
        totalCritical += crit;
        results.push({
          workspaceId: ws.id,
          slug: ws.slug,
          isDemo: Number(ws.is_demo) === 1,
          findingsCount: run.findingsCount ?? 0,
          totalVarianceCents: run.totalVarianceCents ?? 0,
          criticalCount: crit,
        });
      }

      output({ asOfDate, criticalDays, workspacesAudited: results.length, totalCritical, results }, jsonMode, (d) =>
        `Batch audit complete: ${d.workspacesAudited} workspaces audited, ${d.totalCritical} critical cliff findings`,
      );
      return opts['window-alerts'] && totalCritical > 0 ? EXIT_CRITICAL_ALERT : EXIT_OK;
    }

    if (cmd === 'report') {
      const ws = resolveWorkspace(db, opts.workspace);
      const isDemo = Number(ws.is_demo) === 1;
      assertEntitlement(db, ws.owner_user_id, 'export', { workspaceId: ws.id, isDemo });
      const ent = getEntitlements(db, ws.owner_user_id, config);
      const artifact = exportReport(db, ws.id, {
        type: opts.type || 'executive',
        format: opts.format || 'md',
        vendorId: opts.vendor ? resolveVendor(db, ws.id, opts.vendor).id : undefined,
        asOfDate: opts['as-of'] || undefined,
        whiteLabelAllowed: Boolean(ent.whiteLabel),
      });
      if (opts.out) {
        const outPath = path.resolve(opts.out);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, artifact.content, 'utf8');
        output({ ok: true, path: outPath, filename: artifact.filename, sha256: artifact.sha256, contentType: artifact.contentType }, jsonMode, (d) => `Report saved to ${d.path} (sha256 ${d.sha256.slice(0, 12)})`);
      } else if (jsonMode && (opts.format || 'md') === 'json') {
        process.stdout.write(artifact.content);
      } else if (jsonMode) {
        output({ filename: artifact.filename, contentType: artifact.contentType, sha256: artifact.sha256, content: artifact.content }, true);
      } else {
        process.stdout.write(artifact.content);
      }
      return EXIT_OK;
    }

    if (cmd === 'export-disputes') {
      const ws = resolveWorkspace(db, opts.workspace);
      const isDemo = Number(ws.is_demo) === 1;
      assertEntitlement(db, ws.owner_user_id, 'export', { workspaceId: ws.id, isDemo });
      const ent = getEntitlements(db, ws.owner_user_id, config);
      const format = opts.format || 'html';

      let packetId = opts.packet;
      if (!packetId) {
        const existing = listDisputePackets(db, ws.id);
        if (existing.length > 0) {
          packetId = existing[0].id;
        } else {
          const created = createDisputePacket(db, ws.id, ws.owner_user_id, {
            title: `Dispute Export ${todayUtc()}`,
            groupBy: 'vendor',
          });
          packetId = created.packet?.id || created.id;
        }
      }

      const detail = getDisputePacketDetail(db, ws.id, packetId);
      const artifact = exportDisputePacket(detail, ws, format, { whiteLabelAllowed: Boolean(ent.whiteLabel) });

      if (opts.out) {
        const outPath = path.resolve(opts.out);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, artifact.content, 'utf8');
        output({ ok: true, packetId, path: outPath, filename: artifact.filename, sha256: artifact.sha256 }, jsonMode, (d) => `Dispute packet saved to ${d.path} (sha256 ${d.sha256.slice(0, 12)})`);
      } else if (jsonMode && format === 'json') {
        process.stdout.write(artifact.content);
      } else if (jsonMode) {
        output({ packetId, filename: artifact.filename, contentType: artifact.contentType, sha256: artifact.sha256, content: artifact.content }, true);
      } else {
        process.stdout.write(artifact.content);
      }
      return EXIT_OK;
    }

    outputError(new AppError('VALIDATION_ERROR', 400, `Unknown command: "${cmd}". Run with --help for usage.`), jsonMode);
    return EXIT_BAD_ARGS;
  } finally {
    closeDatabase(db);
  }
}

main()
  .then((code) => {
    if (typeof code === 'number') {
      process.exit(code);
    }
  })
  .catch((err) => {
    const jsonMode = process.argv.includes('--json');
    outputError(err, jsonMode);
    if (err instanceof AppError) {
      if (err.code === 'ENTITLEMENT_REQUIRED' || err.code === 'HISTORY_WINDOW_EXCEEDED' || err.status === 403) {
        process.exit(EXIT_ENTITLEMENT);
      }
      if (err.code === 'VALIDATION_ERROR' || err.status === 400) {
        process.exit(EXIT_BAD_ARGS);
      }
    }
    process.exit(EXIT_RUNTIME_ERROR);
  });
