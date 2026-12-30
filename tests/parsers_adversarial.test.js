/**
 * FreightParity — Adversarial & Multi-Format Parser Tests
 *
 * Covers every file in `samples/adversarial/` plus clean `samples/demo_invoice_ltl.edi`,
 * streaming `parseDelimitedStream`, BOM decoding, EU/INR/USD currency parsing,
 * accounting parentheses, truncated EDI-210 warnings, TAX/VAT/GST classification,
 * and CSV formula-injection neutralization.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  decodeTextBuffer,
  normalizeChargeCode,
  parseCurrencyToCents,
  parseCurrencyWithMeta,
  parseDelimitedStream,
  parseDocument,
  parseEdi210,
} from '../src/engine/core.js';
import { runPreviewAnalysis } from '../src/engine/rules.js';
import { csvEscapeCell } from '../src/exporters/index.js';
import {
  ADVERSARIAL_DIR,
  SAMPLES_DIR,
  createTempDir,
  readSample,
  removeTempDir,
} from './helpers.js';

test('inventory: every adversarial fixture file is present and covered', () => {
  const files = fs.readdirSync(ADVERSARIAL_DIR).sort();
  assert.deepEqual(files, [
    'dirty_eu_decimals_vat.csv',
    'dirty_formula_injection.csv',
    'dirty_inr_gst_invoice.csv',
    'dirty_missing_headers_shifted.csv',
    'dirty_truncated_edi210.edi',
    'dirty_utf16le_bom.csv',
  ]);
});

test('currency parser handles EU comma decimals, $, ₹, €, INR, and accounting parens', () => {
  assert.equal(parseCurrencyToCents('1.240,50'), 124050);
  assert.deepEqual(parseCurrencyWithMeta('€1.240,50'), { cents: 124050, currency: 'EUR' });
  assert.deepEqual(parseCurrencyWithMeta('1.240,50 €'), { cents: 124050, currency: 'EUR' });
  assert.deepEqual(parseCurrencyWithMeta('$145.00'), { cents: 14500, currency: 'USD' });
  assert.deepEqual(parseCurrencyWithMeta('₹1,245.00'), { cents: 124500, currency: 'INR' });
  assert.deepEqual(parseCurrencyWithMeta('INR 2,500.00'), { cents: 250000, currency: 'INR' });
  assert.deepEqual(parseCurrencyWithMeta('₹1,23,456.78'), { cents: 12345678, currency: 'INR' });
  assert.equal(parseCurrencyToCents('(45.20)'), -4520);
  assert.equal(parseCurrencyToCents('$(45.20)'), -4520);
  assert.equal(parseCurrencyToCents('14,50'), 1450);
  assert.equal(parseCurrencyToCents('14.50 CR'), -1450);
  assert.throws(() => parseCurrencyToCents('not-a-money-value'), /Invalid currency/i);
});

test('adversarial: dirty_eu_decimals_vat.csv parses decimals, duplicates, parens & excludes VAT/GST/TAX', () => {
  const csv = readSample('adversarial/dirty_eu_decimals_vat.csv');
  const parsed = parseDocument(csv, { filename: 'dirty_eu_decimals_vat.csv' });

  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.rows.length, 7);
  assert.equal(parseCurrencyToCents(parsed.rows[0].billed_amount), 124050);
  assert.equal(parseCurrencyToCents(parsed.rows[1].billed_amount), 23570);
  assert.equal(parseCurrencyToCents(parsed.rows[6].billed_amount), -4520);

  // Confirm duplicate tracking numbers exist in the fixture
  const trackCounts = parsed.rows.reduce((map, r) => {
    map.set(r.tracking_number, (map.get(r.tracking_number) || 0) + 1);
    return map;
  }, new Map());
  assert.equal(trackCounts.get('1Z999EU0000000001'), 3);

  // Preview analyzer excludes VAT (23570) + GST (1885) + TAX (625) = 26080 cents
  const preview = runPreviewAnalysis({
    content: csv,
    filename: 'dirty_eu_decimals_vat.csv',
    vendorType: 'parcel',
    asOfDate: '2026-12-20',
  });
  assert.equal(preview.rowsAnalyzed, 7);
  assert.equal(preview.totalTaxExcludedCents, 26080);

  const dupRule = preview.byRuleSummary.find((r) => r.ruleCode === 'DUP-001');
  assert.ok(dupRule, 'expected DUP-001 duplicate finding on repeated EU tracking number');
  assert.equal(dupRule.varianceCents, 124050);
  // Ensure total variance does NOT include VAT/GST/TAX amounts
  assert.equal(preview.totalEstimatedVarianceCents, 124050);
});

test('adversarial: dirty_inr_gst_invoice.csv parses INR symbols and classifies CGST/SGST as TAX', () => {
  assert.equal(normalizeChargeCode('CGST').chargeType, 'TAX');
  assert.equal(normalizeChargeCode('SGST').chargeType, 'TAX');
  assert.equal(normalizeChargeCode('IGST').chargeType, 'TAX');
  assert.equal(normalizeChargeCode('VAT').chargeType, 'TAX');
  assert.equal(normalizeChargeCode('GST').chargeType, 'TAX');

  const csv = readSample('adversarial/dirty_inr_gst_invoice.csv');
  const parsed = parseDocument(csv, { filename: 'dirty_inr_gst_invoice.csv' });

  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.rows.length, 6);
  assert.deepEqual(parseCurrencyWithMeta(parsed.rows[0].billed_amount), { cents: 124500, currency: 'INR' });
  assert.deepEqual(parseCurrencyWithMeta(parsed.rows[3].billed_amount), { cents: 250000, currency: 'INR' });

  const preview = runPreviewAnalysis({
    content: csv,
    filename: 'dirty_inr_gst_invoice.csv',
    vendorType: 'parcel',
    asOfDate: '2026-12-20',
  });
  // CGST + SGST: 11205 + 11205 + 22500 + 22500 = 67410
  assert.equal(preview.totalTaxExcludedCents, 67410);
  assert.equal(preview.varianceCount, 0, 'clean INR GST invoice should yield zero overcharge findings');
});

test('adversarial: dirty_utf16le_bom.csv decodes UTF-16LE BOM cleanly via Buffer & stream', async () => {
  const filePath = path.join(ADVERSARIAL_DIR, 'dirty_utf16le_bom.csv');
  const rawBuf = fs.readFileSync(filePath);
  assert.equal(rawBuf[0], 0xff, 'expected UTF-16LE BOM byte 0 = 0xFF');
  assert.equal(rawBuf[1], 0xfe, 'expected UTF-16LE BOM byte 1 = 0xFE');

  const decoded = decodeTextBuffer(rawBuf);
  assert.ok(!decoded.includes('\u0000'), 'decoded text must not contain NUL bytes');
  assert.ok(decoded.includes('invoice_number'), 'decoded text must contain CSV headers');

  const parsed = parseDocument(rawBuf, { filename: 'dirty_utf16le_bom.csv' });
  assert.equal(parsed.format, 'csv');
  assert.ok(parsed.headers.includes('invoice_number'));
  assert.ok(parsed.rows.length >= 1);

  const streamed = await parseDelimitedStream(filePath);
  assert.deepEqual(streamed.headers, parsed.headers);
  assert.equal(streamed.rowCount, parsed.rows.length);
});

test('adversarial: dirty_missing_headers_shifted.csv reports preamble, blank header & shifted column warnings', () => {
  const csv = readSample('adversarial/dirty_missing_headers_shifted.csv');
  const parsed = parseDocument(csv, { filename: 'dirty_missing_headers_shifted.csv' });

  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.rows.length, 3);
  assert.ok(parsed.headers.some((h) => /^col_\d+$/i.test(h)), 'expected placeholder header for blank column');

  const warningText = parsed.warnings.join(' | ');
  assert.match(warningText, /preamble/i);
  assert.match(warningText, /blank|missing/i);
  assert.match(warningText, /shifted column count/i);
});

test('adversarial: dirty_truncated_edi210.edi emits EDI_TRUNCATED warning while clean demo_invoice_ltl.edi succeeds', () => {
  const truncated = readSample('adversarial/dirty_truncated_edi210.edi');
  const truncResult = parseDocument(truncated, { filename: 'dirty_truncated_edi210.edi' });

  assert.equal(truncResult.format, 'edi210');
  assert.ok(truncResult.rows.length >= 1, 'truncated EDI should still recover parsed line(s)');
  assert.ok(
    truncResult.warnings.some((w) => w.includes('EDI_TRUNCATED')),
    `expected EDI_TRUNCATED warning, got: ${JSON.stringify(truncResult.warnings)}`,
  );

  // Clean EDI-210 fixture
  const cleanEdi = readSample('demo_invoice_ltl.edi');
  const cleanDetailed = parseDocument(cleanEdi, { filename: 'demo_invoice_ltl.edi' });
  assert.equal(cleanDetailed.format, 'edi210');
  assert.equal(cleanDetailed.warnings.length, 0, `unexpected EDI warnings: ${JSON.stringify(cleanDetailed.warnings)}`);
  assert.equal(cleanDetailed.rows.length, 2);

  const cleanDirect = parseEdi210(cleanEdi);
  assert.equal(cleanDirect.meta.scac, 'APLT');
  assert.equal(cleanDirect.rows[0].invoice_number, 'INV-LTL-EDI-01');
  assert.equal(cleanDirect.rows[0].tracking_or_pro, 'PRO-990104');
  assert.equal(cleanDirect.rows[0].bol_number, 'BOL-7704');
  assert.equal(cleanDirect.rows[0].billed_cents, '34500');
  assert.equal(cleanDirect.rows[0].billed_nmfc_class, '70');
  assert.equal(cleanDirect.rows[1].billed_cents, '6500');
  assert.equal(cleanDirect.rows[1].charge_type, 'ACCESSORIAL');
});

test('adversarial: dirty_formula_injection.csv payloads are neutralized by csvEscapeCell', () => {
  const csv = readSample('adversarial/dirty_formula_injection.csv');
  const parsed = parseDocument(csv, { filename: 'dirty_formula_injection.csv' });

  assert.equal(parsed.rows.length, 3);

  const orderIdInj = parsed.rows[0].order_id;
  const descPlusInj = parsed.rows[0].description;
  const streetAtInj = parsed.rows[0].dest_street1;
  const descMinusInj = parsed.rows[1].description;
  const descEqInj = parsed.rows[2].description;

  assert.ok(csvEscapeCell(orderIdInj).startsWith('"\'=') || csvEscapeCell(orderIdInj).startsWith("'="));
  assert.ok(csvEscapeCell(descPlusInj).startsWith('"\'+') || csvEscapeCell(descPlusInj).startsWith("'+"));
  assert.ok(csvEscapeCell(streetAtInj).startsWith('"\'@') || csvEscapeCell(streetAtInj).startsWith("'@"));
  assert.ok(csvEscapeCell(descMinusInj).startsWith('"\'-') || csvEscapeCell(descMinusInj).startsWith("'-"));
  assert.ok(csvEscapeCell(descEqInj).startsWith('"\'=') || csvEscapeCell(descEqInj).startsWith("'="));

  // Plain numeric negatives remain untouched for spreadsheet math compatibility
  assert.equal(csvEscapeCell('-45.20'), '-45.20');
  assert.equal(csvEscapeCell(-45.2), '-45.2');
});

test('parseDelimitedStream handles streaming onRow O(1) mode, multi-line quotes, shifted rows & maxBytes', async () => {
  const tmpDir = createTempDir('fp-stream-');
  try {
    const csvContent = [
      'invoice_number,description,billed_amount',
      'INV-1,"Line one\nwith newline",12.50',
      'INV-2,"Comma, value",25.00,EXTRA_SHIFTED',
      'INV-3,Normal,10.00',
    ].join('\n');

    const stream = Readable.from([csvContent]);
    const collected = [];
    const res = await parseDelimitedStream(stream, {
      onRow: (row) => {
        collected.push(row);
      },
    });

    assert.equal(res.rows.length, 0, 'onRow mode must not accumulate rows array');
    assert.equal(res.rowCount, 3);
    assert.equal(collected.length, 3);
    assert.equal(collected[0].description, 'Line one\nwith newline');
    assert.equal(collected[1].description, 'Comma, value');
    assert.ok(res.warnings.some((w) => /shifted column count/i.test(w)));

    // Verify file streaming enforces maxBytes cap
    const demoFile = path.join(SAMPLES_DIR, 'demo_invoice_ups.csv');
    await assert.rejects(
      () => parseDelimitedStream(demoFile, { maxBytes: 16 }),
      (err) => err.code === 'PAYLOAD_TOO_LARGE' && err.status === 413,
    );
  } finally {
    removeTempDir(tmpDir);
  }
});
