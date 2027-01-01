/**
 * FreightParity — Zero-Dependency ZIP & Excel (.xlsx) Archive Tests + DODO_API_BASE Tests
 *
 * Tests real binary ZIP & XLSX parsing, macOS junk filtering, UTF-16LE inside ZIP,
 * zip-bomb / path-traversal / encrypted / symlink rejection, XLSX shared strings,
 * rich text, inline strings, XML entities, date serials, sparse columns (AA2),
 * streaming HTTP upload (/imports/files), member/sheet inspect & commit,
 * cross-tenant 404 isolation, cleanup, and DODO_API_BASE env override.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { loadConfig } from '../src/config.js';
import {
  extractZipEntryBuffer,
  inspectUploadedFile,
  listXlsxSheets,
  readXlsxSheetAsCsv,
  readZipDirectory,
} from '../src/engine/archive.js';
import {
  createHttpClient,
  createTempDir,
  createTestServer,
  removeTempDir,
} from './helpers.js';

/**
 * Build a standard ZIP buffer from an array of entries (zero external dependencies).
 * @param {Array<{
 *   name: string,
 *   data: Buffer | string,
 *   method?: 0 | 8,
 *   flags?: number,
 *   externalAttrs?: number,
 * }>} entries
 * @returns {Buffer}
 */
function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const method = entry.method ?? 8;
    const flags = (entry.flags ?? 0) | 0x0800; // UTF-8 filename flag
    const externalAttrs = entry.externalAttrs ?? 0;
    const crc = zlib.crc32(rawData) >>> 0;
    const compressed = method === 0 ? rawData : zlib.deflateRawSync(rawData);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x0314, 4); // version made by: Unix
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(externalAttrs, 38);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

/**
 * Build a minimal multi-sheet `.xlsx` workbook buffer covering shared strings,
 * rich text, phonetic runs, inline strings, XML entities, booleans, formulas,
 * Excel date serials (`styles.xml`), and sparse columns (`AA2`).
 */
function buildSampleXlsx() {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr date1904="0"/>
  <sheets>
    <sheet name="Invoices" sheetId="1" r:id="rId1"/>
    <sheet name="Summary &amp; Notes" sheetId="2" r:id="rId2"/>
    <sheet name="HiddenInternal" sheetId="3" state="veryHidden" r:id="rId3"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
  </numFmts>
  <cellXfs count="3">
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
    <xf numFmtId="164"/>
  </cellXfs>
</styleSheet>`;

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">
  <si><t>Invoice Number</t></si>
  <si><t>Invoice Date</t></si>
  <si><t>Tracking Number</t></si>
  <si><t>Billed Amount</t></si>
  <si><r><t>INV-</t></r><r><t xml:space="preserve">XLSX &amp; 01</t></r><rPh><t>IGNOREME</t></rPh></si>
  <si><t>1Z999XLSX000001</t></si>
</sst>`;

  // 46006 = 2025-12-15 (wait: verify exact in assertion using Date.UTC!)
  // Date.UTC(1899,11,30) + 46371*86400000 = 2026-12-15
  const serial20261215 = Math.round((Date.UTC(2026, 11, 15) - Date.UTC(1899, 11, 30)) / 86_400_000);

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols><col min="1" max="4" width="16"/></cols>
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="s"><v>2</v></c>
      <c r="D1" t="s"><v>3</v></c>
      <c r="E1" t="inlineStr"><is><t>Charge Description</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>4</v></c>
      <c r="B2" s="2"><v>${serial20261215}</v></c>
      <c r="C2" t="s"><v>5</v></c>
      <c r="D2"><f>100+45.5</f><v>145.50</v></c>
      <c r="E2" t="inlineStr"><is><t>Base &amp; Fuel&#10;Line 2</t></is></c>
    </row>
    <row r="3">
      <c r="A3" t="str"><v>INV-XLSX-02</v></c>
      <c r="B3" s="1"><v>${serial20261215}</v></c>
      <c r="C3" t="inlineStr"><is><t>1Z999XLSX000002</t></is></c>
      <c r="D3"><v>22.00</v></c>
      <c r="E3" t="b"><v>1</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Key</t></is></c><c r="AA1" t="inlineStr"><is><t>FarCol</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Total</t></is></c><c r="AA2"><v>999</v></c></row>
  </sheetData>
</worksheet>`;

  const sheet3Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Secret</t></is></c></row></sheetData>
</worksheet>`;

  return buildZip([
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: relsXml },
    { name: 'xl/styles.xml', data: stylesXml },
    { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2Xml },
    { name: 'xl/worksheets/sheet3.xml', data: sheet3Xml },
  ]);
}

test('config: DODO_API_BASE allows test/live override and rejects insecure production http', () => {
  const def = loadConfig({ NODE_ENV: 'production' });
  assert.equal(def.dodoApiBase, 'https://live.dodopayments.com');

  const testMode = loadConfig({ NODE_ENV: 'production', DODO_API_BASE: 'https://test.dodopayments.com/' });
  assert.equal(testMode.dodoApiBase, 'https://test.dodopayments.com');

  const badProd = loadConfig({ NODE_ENV: 'production', DODO_API_BASE: 'http://evil.example.com' });
  assert.equal(badProd.dodoApiBase, 'https://live.dodopayments.com');
});

test('archive: inspects multi-file ZIP, ignores __MACOSX and non-data files, extracts UTF-16LE', () => {
  const dir = createTempDir('fp-zip-');
  try {
    const utf16Bom = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('Invoice Number,Billed Amount\nINV-16,12.34\n', 'utf16le'),
    ]);
    const zipBuf = buildZip([
      { name: 'orders.csv', data: 'Invoice Number,Tracking Number,Billed Amount\nINV-1,1Z1,10.00\n' },
      { name: 'nested/rates.tsv', data: 'zone\trate\n2\t9.50\n' },
      { name: 'utf16.csv', data: utf16Bom, method: 0 },
      { name: '__MACOSX/._orders.csv', data: 'junk' },
      { name: 'readme.pdf', data: '%PDF-1.4 fake' },
    ]);
    const zipPath = path.join(dir, 'olist_sample.zip');
    fs.writeFileSync(zipPath, zipBuf);

    const inspected = inspectUploadedFile(zipPath, 'olist_sample.zip');
    assert.equal(inspected.kind, 'zip');
    assert.deepEqual(
      inspected.members.map((m) => m.name),
      ['orders.csv', 'nested/rates.tsv', 'utf16.csv'],
    );
    assert.deepEqual(inspected.skippedEntries, ['readme.pdf']);
    assert.ok(inspected.warnings.length >= 1);

    const extractedUtf16 = extractZipEntryBuffer(zipPath, 'utf16.csv');
    assert.equal(Buffer.compare(extractedUtf16, utf16Bom), 0);
  } finally {
    removeTempDir(dir);
  }
});

test('archive: rejects path traversal, encrypted entries, symlinks, zip bombs, and legacy .xls', () => {
  const dir = createTempDir('fp-zip-adv-');
  try {
    // 1. Path traversal
    const travPath = path.join(dir, 'trav.zip');
    fs.writeFileSync(travPath, buildZip([{ name: '../../etc/passwd.csv', data: 'a,b\n1,2\n' }]));
    assert.throws(() => readZipDirectory(travPath), /traversal/i);

    // 2. Encrypted entry
    const encPath = path.join(dir, 'enc.zip');
    fs.writeFileSync(encPath, buildZip([{ name: 'secret.csv', data: 'a,b\n1,2\n', flags: 0x0001 }]));
    assert.throws(() => readZipDirectory(encPath), /Password-protected/i);

    // 3. POSIX symlink entry (S_IFLNK = 0o120000)
    const symPath = path.join(dir, 'sym.zip');
    fs.writeFileSync(symPath, buildZip([{ name: 'link.csv', data: '/etc/hosts', externalAttrs: (0o120777 << 16) >>> 0 }]));
    assert.throws(() => readZipDirectory(symPath), /symlink/i);

    // 4. Zip bomb (high compression ratio)
    const bombPayload = Buffer.alloc(1024 * 1024, 'A'); // 1 MiB compresses ~1000:1
    const bombPath = path.join(dir, 'bomb.zip');
    fs.writeFileSync(bombPath, buildZip([{ name: 'bomb.csv', data: bombPayload }]));
    assert.throws(() => readZipDirectory(bombPath, { maxRatio: 100 }), /compression ratio|zip bomb/i);

    // 5. Legacy binary .xls
    const xlsPath = path.join(dir, 'old.xls');
    fs.writeFileSync(xlsPath, Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    assert.throws(() => inspectUploadedFile(xlsPath, 'old.xls'), /Legacy Excel/i);
  } finally {
    removeTempDir(dir);
  }
});

test('xlsx: reads multi-sheet workbook, shared/rich/inline strings, dates, formulas & sparse cols', () => {
  const dir = createTempDir('fp-xlsx-');
  try {
    const xlsxPath = path.join(dir, 'invoices.xlsx');
    fs.writeFileSync(xlsxPath, buildSampleXlsx());

    const wb = listXlsxSheets(xlsxPath);
    assert.deepEqual(
      wb.sheets.map((s) => s.name),
      ['Invoices', 'Summary & Notes'],
    );
    assert.ok(wb.warnings.some((w) => w.includes('HiddenInternal')));

    const s1 = readXlsxSheetAsCsv(xlsxPath, 'Invoices');
    assert.equal(s1.rowCount, 3);
    assert.equal(s1.colCount, 5);
    assert.match(s1.csv, /INV-XLSX & 01/);
    assert.doesNotMatch(s1.csv, /IGNOREME/);
    assert.match(s1.csv, /2026-12-15/);
    assert.match(s1.csv, /145\.50/);
    assert.match(s1.csv, /"Base & Fuel\nLine 2"/);
    assert.match(s1.csv, /INV-XLSX-02/);
    assert.match(s1.csv, /TRUE/);

    const s2 = readXlsxSheetAsCsv(xlsxPath, 'Summary & Notes');
    assert.equal(s2.colCount, 27); // column AA = index 26 -> colCount 27
    assert.ok(s2.csv.endsWith('999'));
  } finally {
    removeTempDir(dir);
  }
});

test('e2e HTTP: stream .zip and .xlsx via /imports/files -> inspect -> commit -> tenant isolation -> delete', async () => {
  const srv = await createTestServer();
  try {
    // Owner A signup (use default workspace created on register)
    const regA = await srv.client.request('POST', '/api/auth/register', {
      body: { email: 'alice-arch@example.com', password: 'StrongPassword123!', name: 'Alice Archive' },
    });
    assert.equal(regA.status, 201);
    const wsARes = await srv.client.request('GET', '/api/workspaces');
    assert.equal(wsARes.status, 200);
    const wsA = wsARes.json.workspaces[0].id;
    const vendorARes = await srv.client.request('POST', `/api/workspaces/${wsA}/vendors`, {
      body: { name: 'UPS Test', vendorType: 'parcel' },
    });
    assert.equal(vendorARes.status, 201, vendorARes.rawBody);
    const vendorAId = vendorARes.json.vendor.id;

    // Owner B signup (separate tenant, default workspace)
    const clientB = createHttpClient(srv.url);
    const regB = await clientB.request('POST', '/api/auth/register', {
      body: { email: 'bob-arch@example.com', password: 'StrongPassword123!', name: 'Bob Archive' },
    });
    assert.equal(regB.status, 201);
    const wsBRes = await clientB.request('GET', '/api/workspaces');
    assert.equal(wsBRes.status, 200);
    const wsB = wsBRes.json.workspaces[0].id;

    // Check /api/meta exposes archive limits & supported extensions
    const meta = await srv.client.request('GET', '/api/meta');
    assert.equal(meta.status, 200);
    assert.equal(meta.json.maxArchiveBytes, 100 * 1024 * 1024);
    assert.ok(meta.json.supportedUploadExtensions.includes('.zip'));
    assert.ok(meta.json.supportedUploadExtensions.includes('.xlsx'));

    // 1. Stream multi-CSV .zip
    const zipBuf = buildZip([
      {
        name: 'batch/invoices.csv',
        data: [
          'Invoice Number,Invoice Date,Tracking Number,Charge Description,Billed Amount',
          'INV-ZIP-01,2026-12-10,1Z999ZIP0001,Ground Freight,45.00',
          'INV-ZIP-01,2026-12-10,1Z999ZIP0001,Ground Freight,45.00',
        ].join('\n'),
      },
      {
        name: 'batch/extra.csv',
        data: 'colA,colB\n1,2\n',
      },
    ]);

    const upZip = await srv.client.request('POST', `/api/workspaces/${wsA}/imports/files`, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent('carrier_bundle.zip'),
      },
      body: zipBuf,
    });
    assert.equal(upZip.status, 201, upZip.rawBody);
    assert.equal(upZip.json.kind, 'zip');
    assert.equal(upZip.json.members.length, 2);
    const zipUploadId = upZip.json.uploadId;

    // Cross-tenant isolation: Bob cannot inspect or delete Alice's uploadId
    const bobPeek = await clientB.request('POST', `/api/workspaces/${wsB}/imports/inspect`, {
      body: { uploadId: zipUploadId, memberName: 'batch/invoices.csv', datasetType: 'invoices' },
    });
    assert.equal(bobPeek.status, 404);
    const bobDel = await clientB.request('DELETE', `/api/workspaces/${wsB}/imports/files/${zipUploadId}`);
    assert.equal(bobDel.status, 404);

    // Alice inspects & commits ZIP member
    const insZip = await srv.client.request('POST', `/api/workspaces/${wsA}/imports/inspect`, {
      body: { uploadId: zipUploadId, memberName: 'batch/invoices.csv', datasetType: 'invoices' },
    });
    assert.equal(insZip.status, 200, insZip.rawBody);
    assert.equal(insZip.json.headers.length, 5);

    const comZip = await srv.client.request('POST', `/api/workspaces/${wsA}/imports`, {
      body: { uploadId: zipUploadId, memberName: 'batch/invoices.csv', datasetType: 'invoices', vendorId: vendorAId },
    });
    assert.equal(comZip.status, 201, comZip.rawBody);
    assert.equal(comZip.json.insertedRows, 2);

    // Delete staged ZIP cleanly
    const delZip = await srv.client.request('DELETE', `/api/workspaces/${wsA}/imports/files/${zipUploadId}`);
    assert.equal(delZip.status, 200);

    // 2. Stream multi-sheet .xlsx
    const xlsxBuf = buildSampleXlsx();
    const upXlsx = await srv.client.request('POST', `/api/workspaces/${wsA}/imports/files`, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent('monthly_invoices.xlsx'),
      },
      body: xlsxBuf,
    });
    assert.equal(upXlsx.status, 201, upXlsx.rawBody);
    assert.equal(upXlsx.json.kind, 'xlsx');
    assert.deepEqual(upXlsx.json.sheets.map((s) => s.name), ['Invoices', 'Summary & Notes']);

    const insXlsx = await srv.client.request('POST', `/api/workspaces/${wsA}/imports/inspect`, {
      body: { uploadId: upXlsx.json.uploadId, sheetName: 'Invoices', datasetType: 'invoices' },
    });
    assert.equal(insXlsx.status, 200, insXlsx.rawBody);
    assert.equal(insXlsx.json.headers.length, 5);

    const comXlsx = await srv.client.request('POST', `/api/workspaces/${wsA}/imports`, {
      body: { uploadId: upXlsx.json.uploadId, sheetName: 'Invoices', datasetType: 'invoices', vendorId: vendorAId },
    });
    assert.equal(comXlsx.status, 201, comXlsx.rawBody);
    assert.equal(comXlsx.json.insertedRows, 2);
  } finally {
    await srv.cleanup();
  }
});
