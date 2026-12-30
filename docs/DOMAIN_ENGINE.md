# FreightParity — Deterministic Domain Engine Specification (`DOMAIN_ENGINE.md`)

**Document Status:** Authoritative Engineering Specification (v1.0)  
**Product:** **FreightParity** (CLI: `freightparity`, Niche ID: `N1-FREIGHT-3PL-AUDIT`)  
**Date:** December 28, 2026  
**Author:** Agent A14  
**Runtime Target:** Node.js v24.16.0 (pure ESM, `"type": "module"`), **zero external runtime npm dependencies**, built-in `node:sqlite` (`DatabaseSync`), `node:crypto`, `node:fs`, `node:util` (`parseArgs`).  
**Primary Inputs:** [A10_WINNING_BRIEF.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md), [A03_niche_freight_audit.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)

---

## 1. Epistemic Contract, Arithmetic Guarantees & Scope Boundaries

### 1.1 Non-Negotiable Determinism Invariants
1. **Zero LLM, Zero Network, Zero Randomness:** Identical SQLite input rows + identical workspace contract parameters + identical `--as-of YYYY-MM-DD` date **must** produce bit-identical `audit_findings`, `confidence_score` values, `packet_digest` SHA-256 hashes, and summary KPIs across runs, machines, and time zones.
2. **Complete Row-Level Traceability:** Every monetary figure in findings, packets, AP adjustment patches, and reports **must** trace directly to (a) SHA-256-indexed raw input rows (`invoice_lines`, `wms_orders`, `wms_order_lines`, `storage_snapshots`, `wms_work_orders`, `ltl_bols`), (b) effective-dated master/rate tables (`rate_cards`, `sku_master`, `address_book`, `vendors`), and (c) explicit rule parameters. Zero fabricated numbers, zero silent defaults masquerading as carrier rates, and zero imputed benchmarks mixed into actual recovered totals.
3. **Exact Integer Arithmetic (No IEEE-754 Float Drift):** All monetary, rate, percentage, weight, and dimension math executes strictly in scaled integers (`Number` checked with `Number.isSafeInteger`, or `BigInt` for intermediate multiplications/divisions exceeding `2^53 - 1`):

| Quantity | Canonical Stored Type | Unit & Scale | Example |
| :--- | :--- | :--- | :--- |
| Currency amount | `INTEGER` | Minor units (**cents**, `10^-2` of currency unit; `100` = `1.00`) | `14677` = `$146.77` |
| Unit rate (e.g., CWT, per-piece sub-cent) | `INTEGER` | Micro-units (**1/10,000** of major currency unit; `100` micro = `1` cent) | `12500` = `$1.2500/unit` |
| Percentage / discount / fuel / error rate | `INTEGER` | **Basis points** (`bps`, `10^-4`; `100` bps = `1.00%`, `1850` bps = `18.50%`) | `1850` = `18.50%` |
| Weight | `INTEGER` | **milli-lb** (`10^-3` lb; `1000` = `1.000 lb`) | `4500` = `4.500 lb` |
| Linear dimension (L, W, H) | `INTEGER` | **centi-in** (`10^-2` in; `100` = `1.00 in`) | `1250` = `12.50 in` |
| Cubic volume | `INTEGER` (`BigInt` calc) | **cubic-in × 10^-2** (or computed exact from `centi_in³ / 10^6`) | Exact rational numerator/denominator |
| Density (LTL) | `INTEGER` | **milli-PCF** (`10^-3` lb/ft³; `12500` = `12.500 pcf`) | `12500` = `12.500 pcf` |
| Confidence score | `INTEGER` | **0..100** integer percent (rendered as `0.00..1.00`, e.g., `94` → `0.94`) | `94` = `0.94` |

4. **Canonical Rounding Functions (Implemented Using `BigInt` Numerator/Denominator):**
   - `divRoundHalfUp(num, den)`: commercial half-away-from-zero for currency display, discounts, fuel, extended line checks (`sign(num*den) * floor((|num| * 2 + |den|) / (2 * |den|))`).
   - `divCeilPositive(num, den)`: carrier dimensional weight & billable weight increment rounding (`(num + den - 1n) / den` for `num > 0n, den > 0n`).
   - Never apply floating-point `Math.round(x * 100)` or `toFixed()` inside arithmetic pipelines; convert to formatted decimal strings strictly at output serialization.
5. **Exact NIST SP 811 Unit Conversion Constants (Rational):**
   - `1 in = 25.4 mm` (`centi_in = roundHalfUp(mm * 100, 25.4)` = `roundHalfUp(mm * 1000, 254)`)
   - `1 cm = 10 mm` (`centi_in = roundHalfUp(cm * 10000, 254)`)
   - `1 lb = 16 oz` (`milli_lb = roundHalfUp(oz * 1000, 16)`)
   - `1 lb = 0.45359237 kg` (`milli_lb = roundHalfUp(kg * 100_000_000_000, 45359237)`)
   - `1 ft³ = 1728 in³` (`12³`, exact)
   - Note: Metric parcel DIM divisor `5000 cm³/kg` is mathematically equivalent to `~138.41 in³/lb` (carriers commonly publish `139 in³/lb` domestic). Do **not** mix metric and imperial divisors; store `dim_divisor_unit` explicitly as `'CU_IN_PER_LB'` or `'CU_CM_PER_KG'`.

### 1.2 Honest Scope Boundaries (Zero Bluffing)
- **No Native PDF OCR:** Accepts RFC-4180 CSV, TSV, semicolon-delimited CSV, JSON/NDJSON, and ANSI X12 **EDI-210** (v004010 and compatible envelopes). Regional 3PLs/LTL carriers issuing image-only PDFs must export portal/QuickBooks CSVs first.
- **No Portal Auto-Filing / Scrapers:** Outputs itemized dispute CSVs, ready-to-send Markdown/HTML credit-memo letters, and ERP/AP short-pay patch files rather than maintaining brittle carrier-portal bots.
- **No Live Carrier Tracking APIs:** Late-delivery Money-Back Guarantee (MBG) rule `PAR-MBG-001` evaluates only when the user-imported CSV/EDI supplies `committed_delivery_ts` and `actual_delivery_ts` **and** `vendor.mbg_waived = 0`.
- **No Legal or Tariff-Adjudication Guarantee:** Dispute letters and NMFC class checks flag mathematical and documentary discrepancies under user-supplied contracts; final carrier approval depends on signed BOLs, certified scale tickets, and contract terms.
- **Zero-Data-Leakage Local Storage:** All contract tables, address books, SKU costs, and invoices remain inside the workspace `.sqlite` file (`WAL` mode, parameterized SQL only).

---

## 2. Logical Data Model & Engine Configuration Parameters

### 2.1 SQLite Tables Aligned with A10 Winning Brief
Core tables match [A10 Section 4.4.B](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L103-L113). Tables marked `(ext)` are normalized detail tables extending A10's sketch for unambiguous rule execution:

| Table | Purpose & Key Columns |
| :--- | :--- |
| `workspaces` | `id`, `name`, `base_currency`, `locale_date_format` (`MDY`/`DMY`/`ISO`), `unit_system` (`IMPERIAL`/`METRIC`), `is_demo` (`0`/`1`), `brand_name`, `brand_logo_svg_data_uri`, `created_at` |
| `vendors` | `id`, `workspace_id`, `vendor_code`, `vendor_type` (`PARCEL`/`LTL`/`3PL`/`BROKER`), `scac`, `net_terms_days`, `mbg_waived` (`0`/`1`), `must_dispute_before_payment` (`0`/`1`), `window_billing_days`, `window_mbg_days`, `window_damage_days`, `window_prepay_days`, `dim_divisor`, `dim_divisor_unit`, `dim_threshold_cu_in`, `wt_increment_milli_lb`, `pick_basis` (`PER_UNIT`/`PER_LINE`/`FIRST_PLUS_ADDL`), `storage_billing_basis` (`AVERAGE_DAILY`/`PEAK_DAILY`/`END_OF_MONTH`/`PRORATED_BAND`) |
| `rate_cards` | `id`, `workspace_id`, `vendor_id`, `name`, `service_code`, `currency`, `effective_from`, `effective_to` (inclusive ISO dates), `discount_bps`, `min_charge_cents`, `mbg_eligible` (`0`/`1`), `mbg_refund_scope` (`BASE_ONLY`/`BASE_AND_FUEL`), `lwt_or_cwt_mode` (`PER_SHIPMENT`/`PER_CWT`), `fuelable_categories_json` |
| `rate_card_tiers` | `id`, `rate_card_id`, `zone` (nullable for LTL/flat), `freight_class` (nullable for parcel, e.g., `'70'`, `'92.5'`), `wt_min_milli_lb`, `wt_max_milli_lb`, `list_rate_micro`, `tier_discount_bps` (nullable override), `deficit_next_min_milli_lb` (nullable) |
| `rate_card_fuel_schedules` *(ext)* | `id`, `rate_card_id`, `effective_from`, `effective_to`, `fuel_bps`, `applies_to_mode` (`PARCEL`/`LTL`) |
| `rate_card_accessorials` *(ext)* | `id`, `rate_card_id`, `charge_category`, `raw_code_alias`, `status` (`ALLOWED`/`WAIVED`/`EXCLUDED`), `contract_fee_cents`, `contract_rate_micro`, `unit_basis` (`FLAT`/`PER_UNIT`/`PER_HOUR`/`PER_PCT`), `min_bill_units_milli`, `effective_from`, `effective_to` |
| `nmfc_density_tables` *(ext)* | `id`, `workspace_id` (nullable = built-in seed), `name`, `effective_from`, `effective_to`, `min_milli_pcf`, `max_milli_pcf` (nullable = ∞), `freight_class`, `subprovision` |
| `fx_rates` *(ext)* | `id`, `workspace_id`, `from_currency`, `to_currency`, `effective_date`, `rate_micro` (`1.0000` = `10000`) — used **only** if explicitly supplied by user |
| `sku_master` | `id`, `workspace_id`, `sku`, `length_centi_in`, `width_centi_in`, `height_centi_in`, `actual_wt_milli_lb`, `cu_ft_milli` (nullable override), `pallet_slots_milli` (nullable), `is_kit` (`0`/`1`), `kit_billing_mode` (`PRE_KITTED`/`PICK_TO_ORDER`/`CONTRACT_BUNDLE_RATE`), `effective_from`, `effective_to` |
| `sku_bom_components` *(ext)* | `id`, `parent_sku_id`, `child_sku`, `qty_per_kit` |
| `address_book` | `id`, `workspace_id`, `addr_hash`, `site_hash`, `raw_address`, `norm_street_num`, `norm_street_core`, `norm_unit`, `city`, `state`, `zip5`, `zip4`, `country`, `addr_type` (`COMMERCIAL_DOCK`/`RESIDENTIAL`/`LIMITED_ACCESS`/`UNKNOWN`), `has_liftgate_required` (`0`/`1`), `has_inside_del_required` (`0`/`1`), `verification_source`, `verified_at` |
| `wms_orders` | `id`, `workspace_id`, `source_file_sha256`, `order_id_norm`, `tracking_norm`, `order_date`, `ship_date`, `status` (`SHIPPED`/`CANCELLED`/`VOIDED`/`UNSHIPPED`/`RETURNED`), `distinct_sku_count`, `total_unit_count`, `dest_addr_hash`, `dest_site_hash`, `box_code`, `row_idempotency_key` |
| `wms_order_lines` | `id`, `wms_order_id`, `sku`, `qty`, `is_kit_parent` (`0`/`1`), `parent_order_line_id` (nullable) |
| `storage_snapshots` | `id`, `workspace_id`, `vendor_id`, `snapshot_date`, `sku` (nullable for warehouse-total snapshots), `pallet_qty_milli`, `bin_qty_milli`, `cuft_qty_milli`, `storage_tier_code`, `outbound_exit_date` (nullable), `row_idempotency_key` |
| `wms_work_orders` *(ext)* | `id`, `workspace_id`, `vendor_id`, `work_order_id_norm`, `po_number_norm`, `sku`, `service_category` (`RECEIVING_LABOR`/`VAS_LABELING`/`VAS_INSERT`/`KIT_ASSEMBLY`/`VAS_OTHER`), `actual_qty_milli`, `actual_hours_milli`, `completed_date`, `approved_by`, `row_idempotency_key` |
| `ltl_bols` | `id`, `workspace_id`, `vendor_id`, `bol_number_norm`, `pro_number_norm`, `ship_date`, `pallet_count`, `total_wt_milli_lb`, `nmfc_code`, `nmfc_class`, `pallet_dims_json` (`[{l_centi_in,w_centi_in,h_centi_in,qty}]`), `authorized_accessorials_json`, `dest_addr_hash`, `signed_by`, `scale_ticket_verified` (`0`/`1`), `row_idempotency_key` |
| `invoices` | `id`, `workspace_id`, `vendor_id`, `invoice_number`, `invoice_number_norm`, `invoice_date`, `invoice_receipt_date`, `due_date`, `header_total_cents`, `currency`, `source_format` (`CSV`/`TSV`/`JSON`/`EDI_210`), `file_sha256`, `source_filename`, `imported_at` |
| `invoice_lines` | `id`, `invoice_id`, `workspace_id`, `vendor_id`, `line_num`, `ref_id_raw`, `ref_id_norm` (tracking/PRO/order), `bol_number_norm`, `order_id_norm`, `po_number_norm`, `work_order_id_norm`, `sku`, `service_code`, `zone`, `charge_code_raw`, `charge_category`, `charge_super_group`, `ship_date`, `delivery_date`, `committed_delivery_ts`, `actual_delivery_ts`, `exception_code`, `qty_milli`, `unit_price_micro`, `actual_wt_milli_lb`, `billed_wt_milli_lb`, `billed_l_centi_in`, `billed_w_centi_in`, `billed_h_centi_in`, `billed_nmfc_class`, `dest_addr_hash`, `dest_site_hash`, `billed_amount_cents`, `currency`, `date_resolution_note`, `raw_row_json`, `row_idempotency_key` |
| `column_mapping_presets` *(ext)* | `id`, `workspace_id`, `vendor_id` (nullable), `dataset_type`, `preset_name`, `delimiter`, `date_format`, `number_locale`, `unit_system`, `header_row_index`, `mapping_json`, `is_builtin` (`0`/`1`) |
| `audit_runs` *(ext)* | `id`, `workspace_id`, `as_of_date`, `config_snapshot_json`, `started_at`, `finished_at`, `exit_code`, `input_digest_sha256`, `summary_json` |
| `audit_findings` | `id`, `audit_run_id`, `workspace_id`, `vendor_id`, `invoice_id`, `invoice_line_id`, `rule_id`, `subtype`, `root_cause_group`, `severity`, `expected_cents`, `billed_cents`, `gross_variance_cents`, `net_claimable_cents`, `shadowed_by_finding_id`, `confidence_score`, `confidence_tier`, `confidence_factors_json`, `priority_score`, `calc_basis` (`EXACT_CONTRACT`/`EXACT_TARIFF`/`ESTIMATED_PROPORTIONAL`/`DOCUMENTARY_MATCH`/`META_ALERT`), `anchor_date`, `claim_deadline_date`, `days_remaining`, `window_bucket`, `evidence_json`, `disposition` (`OPEN`/`DISPUTED`/`CREDITED`/`PARTIALLY_CREDITED`/`REJECTED`/`WAIVED`), `recovered_cents`, `credit_memo_ref`, `resolved_date`, `finding_fingerprint` |
| `finding_status_events` *(ext)* | `id`, `finding_id`, `from_status`, `to_status`, `actor`, `note`, `delta_recovered_cents`, `credit_memo_ref`, `created_at` |
| `dispute_packets` | `id`, `workspace_id`, `vendor_id`, `currency`, `group_by`, `packet_digest_sha256`, `as_of_date`, `total_claimed_cents`, `line_count`, `csv_path`, `md_path`, `html_path`, `ap_patch_path`, `submitted_date`, `recovered_cents`, `status` |
| `dispute_packet_items` *(ext)* | `packet_id`, `finding_id`, `claimed_cents_snapshot`, `evidence_hash` |
| `skipped_rows` *(ext)* | `id`, `workspace_id`, `source_file_sha256`, `line_number`, `reason_code`, `raw_preview` |

### 2.2 Engine Configuration Defaults (Overridable per Workspace / CLI Flag)

| Parameter | Default `[Configurable Default]` | Basis / Source |
| :--- | :--- | :--- |
| `default_tolerance_cents` | `5` (`$0.05`) | [A10 §4.4.C.2](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L117) |
| `line_math_tolerance_cents` | `2` (`$0.02`) | Rounding tolerance for `qty × unit_price` |
| `invoice_sum_tolerance_cents` | `2` (`$0.02`) | Rounding tolerance for `sum(lines) vs header_total` |
| `dim_divisor_domestic` | `139` (`in³/lb`) | [A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L55) / [A10 §4.4.C.3](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L118) |
| `dim_divisor_retail` | `166` (`in³/lb`) | [A10 §4.4.C.3](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L118) |
| `dim_divisor_metric` | `5000` (`cm³/kg`) | Standard metric DIM divisor |
| `wt_increment_milli_lb` | `1000` (`1.0 lb`) | Standard domestic parcel 1-lb increment (configurable `100` for 0.1 lb) |
| `dim_threshold_cu_in` | `0` (all parcels subject unless contracted higher, e.g., `1728` in³) | Contract-dependent override |
| `mbg_waived_default` | `1` (`true` — conservative default preventing false positives!) | [A10 §4.4.E](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L145) |
| `mbg_grace_minutes` | `0` (strict past committed timestamp; configurable per SLA) | Configurable default |
| `window_prepay_days` | `14` (7–14d 3PL net review range) | [A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L57) |
| `window_mbg_days` | `15` (calendar days from invoice date) | [A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L55) |
| `window_damage_days` | `60` (domestic loss/damage) | [A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L55) |
| `window_billing_days` | `180` (parcel billing overcharge dispute) | [A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L55) |
| `critical_days` / `urgent_days` / `soon_days` | `3` / `7` / `14` calendar days | [A10 §4.4.C.8](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L123) |
| `fuzzy_dup_date_window_days` | `45` calendar days | Configurable default `[Estimate]` |
| `fuzzy_dup_amount_delta_cents` | `100` (`$1.00`) OR `200` bps (`2.0%`), whichever is greater | Configurable default `[Estimate]` |
| `ltl_reweigh_tolerance_milli_lb` | `5000` (`5.0 lb`) | Configurable default `[Estimate]` |
| `benchmark_contingency_bps` | `3500`–`5000` (default `4000` = `40%`, user-editable) | [A03 §2.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L27-L35) (35%–50% observed incumbents) |
| `as_of_date` | Current UTC ISO date (`YYYY-MM-DD`) unless pinned via `--as-of` | Deterministic test/CI reproducibility |

---

## 3. Multi-Format Ingestion, Parsing Edge Cases & Normalization

### 3.1 Safety Caps & Zero-Silent-Drop Auditing
- File/payload caps (configurable): `max_bytes = 52_428_800` (50 MB), `max_rows = 500_000`, `max_cell_chars = 102_400` (100 KB), `max_json_depth = 16`, `max_edi_segments = 200_000`.
- Exceeding any cap aborts cleanly with exit code `2` and structured error code (`INGEST_FILE_TOO_LARGE`, `INGEST_ROW_LIMIT_EXCEEDED`, etc.).
- Every skipped preamble, footer, blank, or quarantined row is recorded in `skipped_rows` with `{line_number, reason_code, raw_preview}` — **zero silent drops**.

### 3.2 Encoding, Delimiter & Framing Edge Cases (CSV / TSV / JSON)
1. **BOM & Encoding Detection:**
   - UTF-8 BOM (`EF BB BF`) → strip silently.
   - UTF-16LE (`FF FE`) / UTF-16BE (`FE FF`) (common in Excel "Unicode Text" exports) → decode via built-in `TextDecoder('utf-16le' | 'utf-16be')`.
   - Other invalid UTF-8 byte sequences → fail cleanly with `INGEST_ENCODING_UNSUPPORTED` (advise re-saving as UTF-8 CSV).
2. **Line Endings:** Normalize `\r\n` and bare `\r` to `\n` **outside** double-quoted fields only; preserve embedded newlines inside quoted fields before field-level whitespace normalization.
3. **Delimiter Scoring (CSV vs TSV vs Semicolon):**
   - If preset specifies `delimiter`, use it verbatim.
   - Otherwise, score candidate delimiters `[',', '\t', ';', '|']` over the first 25 non-empty lines (respecting quotes):
     `score(d) = median_cols(d) * (1 - variance_penalty(d))` where `variance_penalty = stddev(col_counts) / max(1, mean(col_counts))`. Require `median_cols >= 2`. Tie-break order: `,`, `\t`, `;`, `|`.
4. **Preamble / Title-Banner Header Detection (3PL & QuickBooks Exports):**
   - Scan rows `0..min(14, rows.length - 1)`. Score each row `r`:
     `header_score(r) = (0.40 * non_empty_fraction) + (0.35 * text_token_fraction) + (0.25 * alias_hit_fraction) - (0.30 * numeric_value_fraction)`
   - Pick the first row with `header_score >= 0.55` and `column_count >= 2` whose immediately following non-empty row has `>= 70%` of its column count. Record all earlier rows in `skipped_rows` with `PREAMBLE_ROW`.
5. **RFC-4180 Quoted Field State Machine (Character-by-Character, No Fragile Regex `split(',')`):**
   - States: `FIELD_START`, `IN_UNQUOTED`, `IN_QUOTED`, `AFTER_QUOTE`.
   - Inside `IN_QUOTED`: `""` emits literal `"` and stays in `IN_QUOTED`; `,`/`\t`/`\n`/`\r` are literal data.
   - `AFTER_QUOTE`: next char must be delimiter, newline, EOF, or optional ASCII spaces/tabs before delimiter/newline. Unexpected char → `MALFORMED_QUOTE` (strict mode: abort exit `2` with `{line, col}`; lenient mode: quarantine row in `skipped_rows` with `MALFORMED_QUOTE`).
   - EOF while in `IN_QUOTED` → `UNCLOSED_QUOTE` error with opening line number.
   - Trim leading/trailing spaces **only** outside quotes (or inside quotes for identifier/currency parsers after preserving raw text in `raw_row_json`).
6. **Excel Spreadsheet Artifacts:**
   - Formula-text ID preservation: strip outer `="..."` or leading single-quote escape `'^` (e.g., `="1Z999AA10123456784"` → `1Z999AA10123456784`, `'00412` → `00412`) so leading zeros on ZIP codes, SKUs, PROs, and tracking numbers are preserved.
   - Scientific notation corruption guard on ID columns (`tracking`, `pro`, `bol`, `order_id`, `sku`): match `/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/` → emit `INGEST_SCI_NOTATION_ID` warning (never expand lossy `1.23E+15` into fake digits!).
   - Duplicate header disambiguation: rename collisions deterministically in column order (`Amount`, `Amount__2`, `Amount__3`).
   - Footer / subtotal detection: skip trailing or mid-stream summary rows where col 0..2 matches `/^(grand\s*total|sub\s*-?\s*total|total|page\s+\d+\s+of\s+\d+|end\s+of\s+report)\b/i` AND key ID columns (`tracking`/`pro`/`order_id`/`invoice_date`) are blank → log to `skipped_rows` (`FOOTER_SUMMARY_ROW`).
7. **JSON / NDJSON Handling:**
   - Accept: (a) top-level JSON array `[...]`, (b) envelope object containing a single array under `invoices | lines | rows | data | records | items | orders | shipments | bols | snapshots`, or (c) NDJSON (one JSON object per non-empty line).
   - Flatten nested objects deterministically up to depth 3 using `.` separator (e.g., `destination.postalCode` → `destination.postalCode`), reject prototypes (`__proto__`, `constructor`, `prototype`) to prevent prototype pollution.
   - Reject `NaN`/`Infinity` and non-string/number/boolean/null scalars; enforce `max_json_depth = 16`.
8. **CSV Export Formula-Injection Neutralization (Security Rule):**
   - When *writing* CSV outputs, prefix any **string** cell (excluding explicitly numeric negative monetary literals like `-14.50`) starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with a single quote `'` before RFC-4180 quoting.

### 3.3 X12 EDI-210 (v004010 Motor Carrier Freight Details and Invoice) Parser
1. **Dynamic Envelope Delimiter Extraction (Strict Fixed-Offset `ISA`):**
   - Validate payload starts with `ISA` and length `>= 106` bytes.
   - `element_sep = text[3]` (commonly `*`)
   - `subelement_sep = text[104]` (commonly `:` or `>`)
   - `segment_term = text[105]` (commonly `~`, stripping optional trailing `\r` or `\n` after segment terminators)
   - Split segments cleanly without splitting inside empty trailing whitespace; validate `GS`, `ST` (`ST01 == '210'`), `SE` (segment count `SE01` matches observed `ST..SE` count — warn `EDI_SEGMENT_COUNT_MISMATCH` if off), `GE`, `IEA` control-number pairing.
2. **Segment-to-Canonical Mapping (ANSI ASC X12 004010):**

| Segment | Elements Extracted | Canonical Target | Parsing Gotcha |
| :--- | :--- | :--- | :--- |
| `B3` | `B302` (Shipment ID/PRO), `B303` (Invoice #), `B304` (Payment Method `PP`/`COL`/`TP`), `B305` (Wt Unit `G`/`K`/`L`), `B306` (Invoice Date `CCYYMMDD`), `B307` (Net Amount Due), `B309` (Ship Date `CCYYMMDD`), `B311` (SCAC) | `invoices` header + default line keys | **`B307` is X12 `N2` (implied 2 decimal places):** `14677` → `14677` cents (`$146.77`). If trading partner sends explicit `.`, parse exact decimal instead. |
| `B3A` | `B3A01` (Purpose `00` Orig / `01` Cancel / `04` Change), `B3A02` (Type) | Invoice flag (`credit/rebill` detection) | Flag `01`/`04` adjustments cleanly; never confuse cancellation with double-bill. |
| `N9` | `N901` (Qualifier: `BM`=BOL, `PO`=PO, `CN`=Consignee Ref, `IK`=Invoice/Order, `2I`=Tracking), `N902` (Ref Value) | `bol_number_norm`, `po_number_norm`, `order_id_norm`, `ref_id_norm` | Keep first qualified ref per type + preserve extras in `raw_row_json`. |
| `G62` | `G6201` (`11`=Ship, `86`=Actual Pickup, `37`=Sched Del, `17`=Est Del, `X1`/`D1`=Actual Del), `G6202` (`CCYYMMDD`), `G6204` (`HHMM`/`HHMMSS`) | `ship_date`, `committed_delivery_ts`, `actual_delivery_ts` | Date/time qualifier mapping configurable per SCAC IG. |
| `N1` / `N3` / `N4` | `N101` (`SH`=Shipper, `CN`=Consignee, `BT`=Bill-To), `N301..02` (Street), `N401..04` (City, State, Postal, Country) | `dest_addr_hash` / `dest_site_hash` (from `CN` loop) | Handle missing `N404` as `US` only when state is valid 2-letter US state/territory + 5/9-digit ZIP. |
| `LX` / `L5` | `LX01` (Seq), `L502` (Desc), `L503`/`L504` (Commodity Code/Qual) | Line group context | Preserve commodity description for accessorial/VAS classification hints. |
| `L0` | `L002`/`L003` (Billed Qty/Qual), `L004` (Weight), `L005` (Wt Unit `G`/`L`/`K`), `L007` (Pkg Code `PLT`/`CTN`), `L009`/`L010` (Volume/Qual) | `billed_wt_milli_lb`, `qty_milli`, volume | Convert `K` (kg) → `milli_lb` using exact NIST constant; treat `G`/`L` as lb. |
| `L1` | `L102` (Freight Rate, type `R`), `L103` (Rate Qual `FL`/`WM`/`CW`), `L104` (Charge Amt), `L105` (Special Charge Code, 3-char), `L106` (Rate Class / NMFC class if carrier puts it here), `L108` (Charge Desc), `L111` (Percentage) | `invoice_lines` monetary rows | **`L104` is typically `N2` (implied cents)**; if `.` is present parse as explicit decimal; negative `-1500` → credit (`-1500` cents). `L111` parses percentage/discount where applicable. |
| `L7` | `L703` (Tariff #), `L705` (Tariff Item), `L708` (Tariff Effective Date) | Evidence JSON / tariff metadata | Attached to enclosing `LX` line for rate-card lookup traceability. |
| `L3` | `L301` (Total Wt), `L302` (Wt Qual), `L305` (Total Charge) | Header cross-check in `INV-SUM-001` | **`L305` treated as `N2` when integer without `.`, else explicit decimal.** Reconcile against `B307` and `sum(L104)`. |

3. **EDI-210 Charge-Code Normalization Map (`L105` + fallback keyword match on `L108`):**

| Raw `L105` / Common Carrier Code | Canonical `charge_category` |
| :--- | :--- |
| `405`, `FUE`, `FSC`, `FS1`, `FSP` | `FUEL_SURCHARGE` |
| `RES`, `RSD`, `RD`, `RDL` | `ACCESSORIAL_RESIDENTIAL` |
| `LGT`, `LFT`, `LGD`, `LGP`, `LG` | `ACCESSORIAL_LIFTGATE` |
| `LMD`, `LTD`, `LAD`, `LAP`, `LA` | `ACCESSORIAL_LIMITED_ACCESS` |
| `IND`, `INP`, `INS`, `ID` | `ACCESSORIAL_INSIDE_DELIVERY` |
| `ADC`, `ADR`, `ADD`, `COR` | `ACCESSORIAL_ADDR_CORRECTION` |
| `AHS`, `OVR`, `OVL`, `DIM` | `ACCESSORIAL_OVERSIZE_AHS` |
| `RWT`, `WGT`, `WC`, `RWG` | `REWEIGH_ADJ` |
| `RCL`, `CLS`, `W&I`, `WAI` | `RECLASS_ADJ` |
| `DSC`, `ALL`, `400`, `500` (if `<0`) | `DISCOUNT_CREDIT` |
| `MIN` (floor charge) / `LHC` / `FRT` / blank on primary line | `BASE_FREIGHT` |
| `TAX`, `GST`, `HST`, `VAT`, `DUT` | `TAX_DUTY` |
| Unrecognized code | `UNCLASSIFIED` (kept in audit totals, warned in data-coverage metrics!) |

### 3.4 Currency, Numeric & Percentage Parsing Grammar
1. **Null Placeholders:** `""`, `"-"`, `"--"`, `"N/A"`, `"NA"`, `"NULL"`, `"#N/A"`, `"#VALUE!"`, `"#REF!"` → `null` (distinct from `"0"` / `"$0.00"` → `0`). Note `#REF!`/`#VALUE!` emit `INGEST_SPREADSHEET_ERROR` warning!
2. **Currency Detection & Cross-Currency Guard:**
   - Extract ISO code or symbol prefix/suffix: `$` (default `workspace.base_currency` or `USD` if unambiguous), `US$`/`USD` → `USD`, `C$`/`CA$`/`CAD` → `CAD`, `€`/`EUR` → `EUR`, `£`/`GBP` → `GBP`, `MX$`/`MXN` → `MXN`.
   - **Cross-Currency Safety Rule:** Never add `USD` cents to `CAD`/`EUR`/`GBP` cents. If an invoice line's currency differs from the matched rate card or workspace currency and no effective-dated row exists in `fx_rates`, emit `DATA_CURRENCY_MISMATCH` and exclude the line from automated rate-card variance math (keeping spend segregated by currency).
3. **Accounting Sign Parsing:**
   - Parentheses `(14.50)` / `($14.50)` → negative (`-1450`).
   - Leading minus `-$14.50` / `-14.50`, trailing minus `14.50-`, trailing credit tag `14.50 CR` / `14.50CR` → negative.
   - Trailing debit tag `14.50 DR` → positive.
   - Conflicting double sign `(-14.50)` → error `INGEST_AMBIGUOUS_SIGN`.
4. **Thousands vs. Decimal Disambiguation (Exact Deterministic Rule):**
   - Strip spaces, non-breaking spaces (`\u00A0`), thin spaces (`\u202F`), apostrophe thousands (`1'234.56`).
   - **Case 1 (both `,` and `.` present):** Last separator determines decimal mark if followed by 1–4 digits and earlier separator groups are valid 3-digit runs (`1,234.56` → `1234.56`; `1.234,56` → `1234.56`). Otherwise reject `INGEST_INVALID_NUMBER`.
   - **Case 2 (only `,` present):**
     - Multiple `,` with 3-digit groups (`1,234,567`) → thousands.
     - Single `,` with 1–2 trailing digits (`14,50`) → decimal if `number_locale == 'EU'` or ambiguous-warn; `1,234` (3 trailing digits): thousands if `number_locale == 'US'` (default), decimal if `number_locale == 'EU'`.
   - **Case 3 (only `.` present):** Standard decimal unless `number_locale == 'EU'` and matches `/^\d{1,3}(\.\d{3})+$/`.
   - Convert parsed decimal string to exact cents via string digit shifting (never `parseFloat(s) * 100`!). Round half-up if >2 fractional digits for cents, preserve up to 4 fractional digits for `unit_price_micro`.
5. **Percentage Parsing (`bps`):**
   - `"18.5%"` or `"18.5 %"` → `1850` bps.
   - Bare number in percentage column: governed strictly by explicit preset/header flag `pct_mode`: `'PERCENT'` (`18.5` → `1850` bps), `'RATIO'` (`0.185` → `1850` bps). If `pct_mode` is unset, `0 < |v| < 1` with header containing `rate`/`pct`/`%`/`discount`/`fuel` emits warning `INGEST_AMBIGUOUS_PCT_UNIT` rather than silently mis-scaling by 100×.
6. **Compound Dimension & Weight Parsing:**
   - Dimensions: `"12x10x8"`, `"12 × 10 × 8 in"`, `"12.5\" x 8\" x 4\""`, `"30*20*15 cm"`, `"100x80x120 mm"` → extract 3 positive decimals + unit (`in`, `cm`, `mm`, fallback header hint or `workspace.unit_system`), convert to `centi_in`. Reject `<= 0`.
   - Weights: `"4.2 lb"`, `"4.2 lbs"`, `"4 lb 8 oz"` (`4000 + 500 = 4500 milli_lb`), `"24 oz"` (`1500 milli_lb`), `"1.5 kg"` (`3307 milli_lb`), `"750 g"` (`1653 milli_lb`). Reject negative weights except explicit adjustment columns.

### 3.5 Date Parsing, Ambiguity Resolution & DST-Immune Math
1. **Supported Formats (Tried in Order):**
   - ISO-8601 date/datetime: `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm(:ss)?(Z|[+-]HH:mm)?`.
   - Compact EDI: `CCYYMMDD` (8 digits), `YYMMDD` (6 digits; pivot: `YY < 70` → `2000 + YY`, else `1900 + YY`).
   - Named month: `DD-MMM-YYYY` (`15-Nov-2026`), `MMM DD, YYYY` (`Nov 15, 2026`).
   - Slash/dash/dot numeric: `A/B/YYYY` or `A-B-YYYY` or `A.B.YYYY` (4-digit year, or 2-digit year with `YY < 70` pivot).
   - Excel serial number (only when column is numeric serial and `20000 <= n <= 80000`): Lotus 1-2-3 bug correction — epoch `1899-12-30` UTC for `n >= 60` (e.g., `46341` → `2026-11-15`), `1899-12-31` for `n < 60`.
2. **Strict Calendar Validity:** Verify `(y, m, d)` round-trips identically through `new Date(Date.UTC(y, m - 1, d))`. Reject `2026-02-30` or `2026-13-01` (never auto-rollover!).
3. **Ambiguous Slash-Date Resolution (`03/07/2026`):**
   - Priority 1: Preset/vendor explicit `date_format` (`MDY` | `DMY`).
   - Priority 2: Batch-level proof across the imported file — if **any** row has token `A > 12`, entire column = `DMY`; else if **any** row has token `B > 12`, entire column = `MDY`. (If a single file mixes both `A > 12` and `B > 12`, abort `INGEST_MIXED_DATE_ORDER`!)
   - Priority 3: Workspace `locale_date_format` default (`MDY` for US). Record `date_resolution_note = 'AMBIGUOUS_DEFAULT_MDY'` on ambiguous rows (`A <= 12 && B <= 12 && A != B`) so confidence scoring applies the explicit ambiguity penalty.
4. **DST-Immune Calendar Day Difference:**
   - `daysBetween(startISO, endISO) = Math.trunc((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000)`
   - `addUtcDays(iso, n)` adds `n * 86_400_000` to `Date.UTC(y, m - 1, d)` and formats `YYYY-MM-DD`. Completely immune to Daylight Saving Time transitions and host OS timezone.

### 3.6 Fuzzy Header Normalization & Deterministic Column Mapping
1. **`normalizeHeader(raw)` Pipeline:**
   - Strip BOM / zero-width chars (`\u200B-\u200D\uFEFF`), NFKD normalize and strip combining diacritics.
   - Extract parenthetical/bracketed unit hints into sidecar `unit_hint` (`(lbs)`/`[lb]` → `lb`, `(kg)` → `kg`, `(in)` → `in`, `(cm)` → `cm`, `(usd)` → `USD`, `(%)` → `PCT`), then strip the parenthetical from matching stem.
   - Split camelCase/PascalCase (`trackingNumber` → `tracking number`), lowercase, replace `[^a-z0-9]+` with single space, trim.
2. **Domain Synonym Canonicalization Map:**
   `wt`/`wgt` → `weight`, `qty`/`qnty` → `quantity`, `inv`/`invc` → `invoice`, `dt` → `date`, `chg`/`chrg` → `charge`, `amt` → `amount`, `trk`/`trkg`/`awb`/`waybill` → `tracking`, `pro#` → `pro`, `resi`/`resid` → `residential`, `comm` → `commercial`, `acc`/`access` → `accessorial`, `dim`/`dims` → `dimension`, `cust` → `customer`, `addr` → `address`, `svc`/`serv` → `service`, `orig` → `origin`, `dest`/`rcpt` → `destination`, `uom` → `unit of measure`, `num`/`no`/`#` → `number`, `desc` → `description`, `ref` → `reference`, `plt`/`plts` → `pallet`, `clss`/`cls` → `class`, `pkg` → `package`, `ord` → `order`, `del`/`deliv` → `delivery`, `bldg` → `building`, `zip`/`postal` → `postal`, `fsc` → `fuel`, `disc` → `discount`, `tot` → `total`.
3. **4-Tier Deterministic Matching Score (`0.00` to `1.00`):**
   - **Tier 1 (`1.00`, `AUTO_LOCKED`):** Saved vendor preset exact `(col_index, raw_header)` or exact `norm_header` match.
   - **Tier 2 (`0.98`, `AUTO_LOCKED`):** Exact match against built-in canonical alias table for `dataset_type`.
   - **Tier 3 (`0.80–0.94`):** Token Jaccard similarity after synonym replacement:
     `score = 0.80 + 0.14 * (|A ∩ B| / |A ∪ B|)` (eligible if Jaccard `>= 0.50`).
   - **Tier 4 (`0.65–0.89`):** Bounded Damerau-Levenshtein similarity (optimal string alignment, transposition cost = 1):
     `sim = 1 - dl(normA, normB) / max(|normA|, |normB|)` → scaled `0.89 * sim` (capped below Tier 2/3 exactness).
4. **Conflict Resolution & Acceptance Thresholds:**
   - Sort candidate `(col_index, canonical_field, score, alias_priority)` pairs by `(score DESC, alias_priority ASC, col_index ASC)`.
   - Greedy 1-to-1 assignment (each canonical field mapped once; each column mapped once except explicit composite fields such as `dest_street` + `dest_city` + `dest_state` + `dest_zip`).
   - `score >= 0.90` → auto-accepted in CLI/UI. `0.65 <= score < 0.90` → proposed in UI mapper for user confirmation; aborts `--strict` CLI mode with exit code `2` listing unconfirmed columns. `< 0.65` → unmapped (retained inside `raw_row_json`).

### 3.7 Built-In Vendor Mapping Presets (6 Presets Aligned with A10)

| Preset ID | Dataset Type | Representative Key Header Aliases | Special Rules |
| :--- | :--- | :--- | :--- |
| `ups_billing_center` | `INVOICE` | `Invoice Number`, `Invoice Date`, `Tracking Number`, `Charge Description`, `Zone`, `Billed Weight`, `Original Weight`, `Entered Weight`, `Net Amount`, `Incentive Amount`, `Receiver Address Line 1`, `Receiver Postal Code` | UPS CSV often puts negative `Incentive Amount` alongside positive `Published Charge`; preset maps `Net Amount` as `billed_amount_cents` (`net = published + incentive`), default `dim_divisor = 139`, `window_billing_days = 180`, `window_mbg_days = 15`. |
| `fedex_billing_online` | `INVOICE` | `Invoice Number`, `Invoice Date`, `Express or Ground Tracking ID`, `Service Type`, `Zone Code`, `Rated Weight Amount`, `Original Weight Amount`, `Transportation Charge Amount`, `Net Charge Amount`, `Tracking ID Charge Description`, `Recipient Address Line 1`, `Recipient Zip Code`, `Dim Divisor` | FedEx exports repeat base row with separate `Tracking ID Charge Description` / `Tracking ID Charge Amount` paired columns — preset supports **wide-row unpivoting** into normalized `invoice_lines`! |
| `shopify_orders` | `WMS_ORDERS` | `Name` (`order_id`), `Created at`, `Fulfilled at`, `Fulfillment Status`, `Cancelled at`, `Financial Status`, `Lineitem sku`, `Lineitem quantity`, `Shipping Street`, `Shipping City`, `Shipping Province`, `Shipping Zip`, `Shipping Country` | Aggregates multi-row order exports by `Name` (`distinct_sku_count`, `total_unit_count`); sets `status = 'CANCELLED'` if `Cancelled at` non-empty! |
| `shipstation_shipments` | `WMS_ORDERS` | `Order #`, `Ship Date`, `Tracking Number`, `Service`, `Weight`, `Dimensions`, `Order Status`, `Item SKU`, `Item Qty`, `Ship To Address 1`, `Ship To City`, `Ship To State`, `Ship To Postal Code` | Parses compound `"12 x 10 x 8 in"` dimensions and `"4 lb 8 oz"` weights; detects voided labels (`Order Status = 'voided'`). |
| `generic_3pl_bundle` | `INVOICE` / `STORAGE` / `WORK_ORDERS` | `Invoice #`, `Invoice Date`, `Due Date`, `Order ID`, `Fee Type`, `SKU`, `Qty`, `Unit Rate`, `Extended Amount`, `Work Order #`, `PO #`, `Snapshot Date`, `Pallets`, `Bins`, `Cubic Feet` | Default `window_prepay_days = 14`, `must_dispute_before_payment = 1`, `storage_billing_basis = 'AVERAGE_DAILY'`. |
| `generic_ltl_bol_invoice` | `LTL_BOL` / `INVOICE` | `PRO Number`, `BOL Number`, `Invoice Number`, `Invoice Date`, `Ship Date`, `Total Weight`, `Billed Weight`, `Original Weight`, `NMFC Code`, `Freight Class`, `Billed Class`, `Pallet Count`, `Pallet Dimensions`, `Charge Code`, `Charge Amount`, `Authorized Accessorials` | Strips non-alphanumeric separators & leading zeros on `PRO`/`BOL` joins; preserves `authorized_accessorials` list (`LIFTGATE;LIMITED_ACCESS`). |

### 3.8 Address Normalization & Hashing (USPS Pub 28-Inspired)
1. Uppercase, strip diacritics, remove periods/commas/hashes (retain unit separator marker before stripping).
2. Expand/standardize US state names → 2-letter USPS codes; extract `ZIP5` (first 5 digits, preserving leading zeros!) and optional `ZIP4`.
3. Standardize directionals (`NORTH→N`, `SOUTH→S`, `EAST→E`, `WEST→W`, `NORTHEAST→NE`, etc.) and street suffixes (`STREET→ST`, `AVENUE→AVE`, `BOULEVARD→BLVD`, `DRIVE→DR`, `ROAD→RD`, `LANE→LN`, `COURT→CT`, `CIRCLE→CIR`, `PARKWAY→PKWY`, `HIGHWAY→HWY`, `EXPRESSWAY→EXPY`, `SQUARE→SQ`, `PLACE→PL`, `TERRACE→TER`).
4. Separate trailing secondary unit designator (`SUITE`/`STE`/`UNIT`/`APT`/`FL`/`FLOOR`/`BLDG`/`RM`/`#` + token) into `norm_unit`. Strip trailing unit from `norm_street_core`.
5. Compute two SHA-256 hashes (UTF-8, lowercase hex):
   - `addr_hash = sha256(country + '|' + zip5 + '|' + norm_street_num + '|' + norm_street_core + '|' + norm_unit)` *(exact unit match)*
   - `site_hash = sha256(country + '|' + zip5 + '|' + norm_street_num + '|' + norm_street_core)` *(building-level fallback — lower confidence!)*
6. Reference ID normalization (`normalizeRefId(raw)`): trim, strip Excel `="..."`, uppercase, remove internal spaces and hyphens (`-`), preserve alphanumeric body (`1Z 999-AA1` → `1Z999AA1`). For numeric-only PRO/BOL comparison, also expose `bol_key_stripped = ref.replace(/^0+/, '') || '0'` for secondary matching only when exact normalized match fails (penalized `-0.05` confidence).

---

## 4. Three-Layer Idempotent Deduplication & Non-Double-Counting Architecture

### 4.1 Layer A — Ingest-Time Idempotency (Prevent Double-Importing Same File/Line)
- **File Guard:** `UNIQUE (workspace_id, file_sha256)` on `invoices`. Re-uploading an identical file returns `ALREADY_IMPORTED` (no-op, exit code `0`, zero duplicate rows).
- **Row Guard (With Same-File Duplicate Preservation!):**
  Before hashing rows of an imported file, count occurrences `k = 1, 2, ...` of the identical base tuple **within that single source file**:
  ```text
  base_tuple = vendor_id | invoice_number_norm | invoice_date | ref_id_norm |
               charge_code_norm | billed_amount_cents | sku | line_qty_milli
  row_idempotency_key = sha256(base_tuple + '|' + line_ordinal_within_file)
  ```
  - **Why `line_ordinal_within_file` is mandatory:** Re-importing the same invoice in an overlapping export produces `ordinal = 1` again and is safely skipped by `UNIQUE (workspace_id, row_idempotency_key)`. By contrast, if a carrier **genuinely double-billed** two identical lines on the **same** invoice, they receive `ordinal = 1` and `ordinal = 2`, so **both rows ingest cleanly** and rule **`DUP-001`** catches the real double-bill!

### 4.2 Layer B — Audit-Time Credit-Memo Netting (Before Duplicate/Rate Rules)
Pair positive charges with matching negative reversal/credit lines (`DISCOUNT_CREDIT` or `billed_amount_cents < 0`) sharing `(vendor_id, ref_id_norm, charge_category)` (or matching `charge_category = 'DISCOUNT_CREDIT'` explicitly referencing the same `ref_id_norm` and `|credit| == charge`). Matched reversal pairs are flagged `NETTED_BY_CREDIT` (`net_remaining_cents = 0`) and **excluded** from `DUP-001`, `PAR-RATE-001`, and `ACC-*` false positives. Partial credits reduce the eligible `max_claimable_cents` ceiling on the paired line.

### 4.3 Layer C — Finding Deduplication & Counterfactual Waterfall De-Overlap (Zero Over-Claiming!)
A single `invoice_line` can legitimately trigger multiple rules (e.g., inflated DIM weight *and* wrong discount tier on the same base-freight line, or a duplicate line that also has a wrong rate). Summing raw rule deltas naively inflates claims carriers will reject.

Every non-meta finding executes through this strict **3-step attribution pass** per audit run:

1. **Duplicate Supersession (`DUP-001` / `DUP-002`):**
   - When line `L` is confirmed as an extraneous duplicate copy (`is_duplicate_copy = true`, ordered by earliest `invoice_date`, lowest `invoice_id`, lowest `line_num` kept as the **original**), the `DUP-001`/`DUP-002` finding owns `net_claimable_cents = max(0, L.billed_amount_cents - credit_offset_cents)`.
   - All other rule findings on that **same duplicate copy line `L`** are retained for diagnostic visibility with `shadowed_by_finding_id = dup_finding.id` and **`net_claimable_cents = 0`**. (Note: the *original* kept line is still audited normally for rate/DIM/accessorial errors!)
2. **Exact Counterfactual Decomposition (Sum-Invariance Proof):**
   - **`PAR-DIM-001` + `PAR-RATE-001` (same `BASE_FREIGHT` line):**
     Let:
     - `B` = `billed_amount_cents` (carrier billed)
     - `E_billed` = contracted rate-card expected price at **carrier's billed weight**
     - `E_true` = contracted rate-card expected price at **true SKU/scale billable weight**
     - `PAR-DIM-001` variance = `max(0, E_billed - E_true)` *(pure dimension/weight inflation)*
     - `PAR-RATE-001` variance = `max(0, B - E_billed)` *(pure rate-card/discount/min-charge drift)*
     - *(Edge case if carrier billed `< E_billed` yet `> E_true`)*: cap sum at `max(0, B - E_true)` allocating `PAR-DIM-001 = max(0, B - E_true)` and `PAR-RATE-001 = 0`.
     - **Proof:** `net(PAR-DIM) + net(PAR-RATE) == max(0, B - E_true)` **always** — zero double-counting!
   - **`LTL-REWT-001` + `LTL-CLSS-001` (same PRO/BOL shipment):**
     When full LTL tariff table exists (`EXACT_TARIFF`):
     - `E_bol` = tariff at `(bol_wt, bol_class)`
     - `E_wt_only` = tariff at `(billed_wt, bol_class)`
     - `E_both` = tariff at `(billed_wt, billed_class)`
     - `LTL-REWT-001` = `max(0, E_wt_only - E_bol)`
     - `LTL-CLSS-001` = `max(0, E_both - E_wt_only)`
     - Remaining `max(0, B_total - E_both)` routed to `PAR-RATE-001` if tariff discrepancy exceeds tolerance.
     - Fallback when no full LTL CWT table exists: attribute directly to distinct `REWEIGH_ADJ` vs `RECLASS_ADJ` line amounts (tagged `ESTIMATED_PROPORTIONAL` if combined on one line, never duplicated across both rules!).
   - **`PAR-FUEL-001` interaction with DIM/Rate:**
     Calculate `expected_fuel_at_true_base = roundHalfUp(eligible_true_base_cents * contract_fuel_bps / 10000)`. `PAR-FUEL-001` claims `max(0, billed_fuel_cents - expected_fuel_at_true_base)` on the `FUEL_SURCHARGE` line itself (separate line from `BASE_FREIGHT`, so zero line-level overlap).
3. **Hard Line Cap & Meta-Rule Exclusion:**
   - For every invoice line `L`: `sum(net_claimable_cents of findings on L) <= max(0, L.billed_amount_cents - L.paired_credit_cents)`.
   - `WIN-ALERT-001` is strictly a **meta/risk-annotation rule** (`net_claimable_cents = 0`).
   - `INV-SUM-001` is an **invoice-header integrity rule**: if header exceeds line sum (`header_total > sum(lines)`), `net_claimable_cents = header_total - sum(lines)`; otherwise if `line_qty * unit_price != extended` and already covered by a line-level rule, shadow cleanly (`shadowed_by_finding_id`).
   - Cross-run finding stability: `finding_fingerprint = sha256(workspace_id | rule_id | subtype | invoice_id | invoice_line_id | ref_id_norm | key_discriminator)`. Re-running `audit` preserves existing `disposition`, `recovered_cents`, `credit_memo_ref`, and `resolved_date` for matching `finding_fingerprint` rows!

---

## 5. Complete Deterministic Audit Rule Catalog (17 Distinct Rules)

Mapped across all 9 modules defined in [A10 §4.4.C](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L115-L124). All monetary comparisons apply `tolerance_cents` (default `5` cents = `$0.05`) unless noted.

| # | Rule ID | A10 Module | Severity (Default) | Base Weight | Claimable? |
|---:|:---|:---|:---|---:|:---|
| 1 | `DUP-001` | M1 Duplicate Detection | `CRITICAL` | `90` | Yes |
| 2 | `DUP-002` | M1 Duplicate Detection | `HIGH` | `70` | Yes |
| 3 | `PAR-RATE-001` | M2 Parcel Rate/Fuel | `HIGH` | `75` | Yes |
| 4 | `PAR-FUEL-001` | M2 Parcel Rate/Fuel | `MEDIUM` | `50` | Yes |
| 5 | `PAR-DIM-001` | M3 DIM & SKU Box | `HIGH` | `80` | Yes |
| 6 | `ACC-RESI-001` | M4 Address & Accessorial | `HIGH` | `75` | Yes |
| 7 | `ACC-LIFT-001` | M4 Address & Accessorial | `HIGH` | `78` | Yes |
| 8 | `ACC-AUTH-001` | M4 Address & Accessorial | `MEDIUM` | `60` | Yes |
| 9 | `3PL-PICK-001` | M5 3PL Pick-Pack & Kit | `HIGH` | `82` | Yes |
| 10 | `3PL-KIT-001` | M5 3PL Pick-Pack & Kit | `HIGH` | `80` | Yes |
| 11 | `3PL-STOR-001` | M6 3PL Storage & VAS | `HIGH` | `78` | Yes |
| 12 | `3PL-VAS-001` | M6 3PL Storage & VAS | `MEDIUM` | `65` | Yes |
| 13 | `LTL-REWT-001` | M7 LTL BOL/Class | `HIGH` / `CRITICAL` (`>=$150`) | `84` | Yes |
| 14 | `LTL-CLSS-001` | M7 LTL BOL/Class | `HIGH` | `85` | Yes |
| 15 | `PAR-MBG-001` | M8 Window & MBG | `MEDIUM` | `55` | Yes (gated) |
| 16 | `WIN-ALERT-001` | M8 Window & MBG | Dynamic (`CRIT`/`HIGH`/`MED`/`INFO`) | `95` (bucket-scaled) | **Meta (`$0`)** |
| 17 | `INV-SUM-001` | M9 Ledger Integrity | `MEDIUM` | `62` | Yes (header/math) |

---

### Module 1 — Duplicate & Double-Bill Detection

#### Rule 1: `DUP-001` — Exact Duplicate Invoice Line / Double-Bill
- **Severity:** `CRITICAL` | **Base Weight:** `90` | **Root Cause Group:** `DUPLICATE`
- **Eligible Lines:** `billed_amount_cents > 0`, `ref_id_norm IS NOT NULL`, not `NETTED_BY_CREDIT`.
- **Subtypes:**
  - `SAME_INVOICE_DOUBLE_BILL`: >=2 lines share `(vendor_id, invoice_id, ref_id_norm, charge_category, sku_or_empty, qty_milli, billed_amount_cents)`.
  - `CROSS_INVOICE_DOUBLE_BILL`: >=2 lines share `(vendor_id, ref_id_norm, charge_category, sku_or_empty, billed_amount_cents)` on **distinct** `invoice_id` values. (For 3PL fees lacking tracking, `ref_id_norm = order_id_norm`.)
- **Exclusion Guard:** Skip lines whose `charge_category IN ('STORAGE_PALLET','STORAGE_BIN','STORAGE_CUFT')` when `invoice_period` differs (legitimate recurring monthly storage!). Require same `service_period_key` for storage duplicates.
- **Exact Formula:**
  Sort group by `(invoice_date ASC, invoice_id ASC, line_num ASC)`. Index `0` = original (`kept`); each index `i >= 1` produces a finding:
  - `expected_cents = 0`
  - `gross_variance_cents = line[i].billed_amount_cents`
  - `net_claimable_cents = max(0, line[i].billed_amount_cents - credit_offset[i])`
- **Required Evidence:** Original `(invoice_number, invoice_date, line_num, billed_amount)` + duplicate `(invoice_number, invoice_date, line_num, billed_amount)` + `row_idempotency_key` pair.
- **Window:** Vendor billing window (`window_billing_days` = `180` parcel/LTL; `window_prepay_days` = `14` 3PL).

#### Rule 2: `DUP-002` — Cross-Period Fuzzy / Cross-Vendor Re-Bill
- **Severity:** `HIGH` | **Base Weight:** `70` | **Root Cause Group:** `DUPLICATE`
- **Eligible Lines:** `billed_amount_cents > 0`, not already caught by `DUP-001`, not `NETTED_BY_CREDIT`, not recurring storage across distinct periods.
- **Matching Criteria (Two Subtypes):**
  - `NEAR_DUPLICATE_AMOUNT`: Same `(vendor_id, ref_id_norm, charge_super_group)` on distinct invoices where `|daysBetween(orig.invoice_date, curr.invoice_date)| <= fuzzy_dup_date_window_days` (`45`) AND `|curr.billed - orig.billed| <= max(100, divRoundHalfUp(min(orig.billed, curr.billed) * 200, 10000))` (`$1.00` or `2%`).
  - `CROSS_VENDOR_DOUBLE_BILL`: Same `(workspace_id, ref_id_norm, charge_super_group)` (with `ref_id_norm` length `>= 8`, avoiding short generic IDs like `"1"`) billed by **two distinct `vendor_id`s** (e.g., UPS direct **and** 3PL freight pass-through!) within `fuzzy_dup_date_window_days` with amount delta `<= max(100, 2%)`.
- **Exact Formula:** `expected_cents = 0`, `net_claimable_cents = max(0, curr.billed_amount_cents - credit_offset)` (flagged as `DOCUMENTARY_MATCH` requiring human verification of carrier vs. 3PL pass-through contract terms).

---

### Module 2 — Parcel Base Rate-Card, Discount-Tier, Minimum Charge & Fuel

#### Rule 3: `PAR-RATE-001` — Base Rate-Card, Discount-Tier, Zone & Minimum-Charge Drift
- **Severity:** `HIGH` | **Base Weight:** `75` | **Root Cause Group:** `RATE_AND_DIM`
- **Eligible Lines:** `charge_category == 'BASE_FREIGHT'`, currency matches `rate_card.currency` (else emit `DATA_CURRENCY_MISMATCH`), matching `rate_card` active on `ship_date ?? invoice_date` (`effective_from <= d <= effective_to`).
  - *Fallback:* If no active date match, try nearest prior `rate_card` within 365 days and apply `-15` confidence penalty (`STALE_RATE_CARD`). If zero rate card exists, emit no finding and increment `unmatched_rate_card_lines`.
- **Exact Lookup & Formula:**
  1. Resolve `tier` matching `(service_code, zone, wt_min_milli_lb <= billable_wt <= wt_max_milli_lb)`.
     - Use `effective_billable_wt` at carrier-billed weight (`E_billed`) and true SKU/scale weight (`E_true`) per §4.3 waterfall.
  2. `discount = tier.tier_discount_bps ?? rate_card.discount_bps`.
  3. `discounted_cents = divRoundHalfUp(tier.list_rate_micro * (10000 - discount), 10000 * 100)`.
  4. `expected_cents = max(rate_card.min_charge_cents, discounted_cents)`.
  5. **Subtypes:**
     - `MIN_CHARGE_OVERBILL`: `discounted_cents <= rate_card.min_charge_cents` and `billed > rate_card.min_charge_cents + tolerance_cents`.
     - `DISCOUNT_TIER_DRIFT`: `discounted_cents > rate_card.min_charge_cents` and `billed - expected_cents > tolerance_cents`.
     - `ZONE_BUMP`: if optional ZIP3-to-zone table exists and `billed_zone != expected_zone` resulting in higher rate (`expected_cents` computed using `expected_zone`).
  6. `gross_variance_cents = billed_amount_cents - E_billed`.
  7. Trigger iff `gross_variance_cents > tolerance_cents` (`5` cents default).
  - Note: Underbilling (`billed < expected - tolerance`) is logged optionally as an informational `UNDERBILL_FAVORABLE` stat, **never** added to `net_claimable_cents`!

#### Rule 4: `PAR-FUEL-001` — Fuel Surcharge Index & Base Eligibility Error
- **Severity:** `MEDIUM` | **Base Weight:** `50` | **Root Cause Group:** `FUEL`
- **Eligible Lines:** `charge_category == 'FUEL_SURCHARGE'` with effective-dated `rate_card_fuel_schedules` match on `ship_date ?? invoice_date`.
- **Exact Formula:**
  1. Compute `fuelable_base_cents` for the same `(invoice_id, ref_id_norm)`: sum **expected true amounts** (not inflated billed amounts!) of sibling lines whose `charge_category` is listed in `rate_card.fuelable_categories_json` (default: `['BASE_FREIGHT','ACCESSORIAL_RESIDENTIAL','ACCESSORIAL_LIFTGATE','ACCESSORIAL_LIMITED_ACCESS','ACCESSORIAL_INSIDE_DELIVERY']`; excludes `TAX_DUTY`, `DISCOUNT_CREDIT`, `FUEL_SURCHARGE`).
  2. `expected_fuel_cents = divRoundHalfUp(fuelable_base_cents * fuel_bps, 10000)`.
  3. **Subtypes:**
     - `FUEL_RATE_MISMATCH`: Billed fuel `%` exceeds scheduled `fuel_bps`.
     - `FUEL_ON_INFLATED_BASE`: Scheduled `fuel_bps` matches, but carrier charged fuel on inflated base/DIM/invalid residential surcharge (`expected_fuel_at_true_base < billed_fuel_cents`).
  4. Trigger iff `billed_fuel_cents - expected_fuel_cents > tolerance_cents`.

---

### Module 3 — DIM Weight & SKU Box-Master Reconciliation

#### Rule 5: `PAR-DIM-001` — DIM Weight Divisor & Laser-Scan Dimension Inflation
- **Severity:** `HIGH` | **Base Weight:** `80` | **Root Cause Group:** `RATE_AND_DIM`
- **Eligible Lines:** `charge_category == 'BASE_FREIGHT'`, vendor is `PARCEL`, with either (a) `billed_l/w/h` present OR (b) linked `wms_orders` → single-SKU `wms_order_lines` → `sku_master` (exact 1 SKU × qty = 1 carton; multi-SKU parcels without explicit carton `box_code` dims are **skipped** from `SKU_DIM_INFLATION` to avoid false positives, while still checked for `DIVISOR_MISMATCH`!).
- **Exact Integer Formula (`BigInt`):**
  ```text
  vol_centi_in3 = BigInt(L_centi_in) * BigInt(W_centi_in) * BigInt(H_centi_in)
  // 1 in³ = 100³ centi_in³ = 1_000_000 centi_in³
  if (vol_centi_in3 <= BigInt(dim_threshold_cu_in) * 1_000_000n) {
      dim_wt_milli_lb = 0n   // Below contract DIM threshold
  } else if (dim_divisor_unit === 'CU_IN_PER_LB') {
      // Exact ceil(vol_in3 / divisor) to whole lb, then to milli_lb:
      dim_wt_lb = divCeilPositive(vol_centi_in3, BigInt(divisor) * 1_000_000n)
      dim_wt_milli_lb = dim_wt_lb * 1000n
  } else { // 'CU_CM_PER_KG', 1 in³ = 16.387064 cm³, 1 kg = 2.20462262 lb
      vol_cm3_x1000 = divRoundHalfUp(vol_centi_in3 * 16387064n, 1_000_000_000n)
      dim_wt_kg_ceil = divCeilPositive(vol_cm3_x1000, BigInt(divisor) * 1000n)
      dim_wt_milli_lb = divRoundHalfUp(dim_wt_kg_ceil * 220462262n, 100_000n)
  }
  raw_billable = max(actual_wt_milli_lb, dim_wt_milli_lb)
  billable_wt_milli_lb = divCeilPositive(raw_billable, BigInt(wt_increment_milli_lb)) * BigInt(wt_increment_milli_lb)
  ```
- **Two Subtypes:**
  - `DIVISOR_MISMATCH`: Carrier's own `billed_L × billed_W × billed_H` divided by contract `dim_divisor` (e.g., `139` vs erroneously applied `166` or vice versa — note `139` yields *higher* weight than `166`!) gives a lower billable weight than `billed_wt_milli_lb`.
  - `SKU_DIM_INFLATION`: Carrier laser-scan `billed_L/W/H` (or billed weight) exceeds `sku_master` box `L/W/H` (or `actual_wt_milli_lb`), yielding `true_billable_wt < billed_billable_wt` (tolerance: `>= 1000 milli_lb` / 1 lb step).
- **Dollar Quantification:** Per §4.3 waterfall: `variance = max(0, E_billed - E_true)`. If no rate card exists, emit finding with `net_claimable_cents = 0`, `calc_basis = 'DOCUMENTARY_MATCH'`, and weight-delta evidence (`weight_overcharge_lb`) so zero dollars are ever fabricated!

---

### Module 4 — Address Book & Accessorial Guard

#### Rule 6: `ACC-RESI-001` — Invalid Residential Delivery Surcharge on Commercial Address
- **Severity:** `HIGH` | **Base Weight:** `75` | **Root Cause Group:** `ACCESSORIAL`
- **Eligible Lines:** `charge_category == 'ACCESSORIAL_RESIDENTIAL'`, `billed_amount_cents > 0`, not `NETTED_BY_CREDIT`.
- **Join Priority:**
  1. Exact `dest_addr_hash` match in `address_book` (`match_quality = 1.00`, `EXACT_UNIT`).
  2. Fallback `dest_site_hash` match (`match_quality = 0.80`, `BUILDING_ONLY`, only if all units under that `site_hash` share `addr_type = 'COMMERCIAL_DOCK'` — never assume dock if mixed-use!).
  3. Secondary fallback via linked `wms_orders.dest_addr_hash` or `ltl_bols.dest_addr_hash` if invoice line omitted address.
- **Exact Formula:**
  - If matched `addr_type == 'COMMERCIAL_DOCK'`: `expected_cents = 0`, `gross_variance_cents = billed_amount_cents` (`SUBTYPE: RESI_ON_COMMERCIAL_DOCK`).
  - Else if `addr_type == 'RESIDENTIAL'` and `rate_card_accessorials` defines a discounted cap `contract_fee_cents < billed_amount_cents - tolerance_cents`: emit `ACC-AUTH-001` (`SUBTYPE: ACCESSORIAL_OVER_CAP`) instead of `ACC-RESI-001` (zero overlap!).
  - If `addr_type IN ('UNKNOWN', NULL)` → no finding (zero speculation!).

#### Rule 7: `ACC-LIFT-001` — Unauthorized Liftgate, Limited Access or Inside Delivery
- **Severity:** `HIGH` | **Base Weight:** `78` | **Root Cause Group:** `ACCESSORIAL`
- **Eligible Lines:** `charge_category IN ('ACCESSORIAL_LIFTGATE', 'ACCESSORIAL_LIMITED_ACCESS', 'ACCESSORIAL_INSIDE_DELIVERY')`, `billed_amount_cents > 0`.
- **Authorization Gate (AND Logic — Conservative Against False Positives):**
  - Check `ltl_bols` (if LTL): Is the accessorial code listed in `authorized_accessorials_json`? If **yes** → valid, no finding.
  - Check `address_book` (matched via `addr_hash` or `site_hash`):
    - For `ACCESSORIAL_LIFTGATE`: flag iff `addr_type == 'COMMERCIAL_DOCK'` AND `has_liftgate_required == 0` AND not authorized on BOL.
    - For `ACCESSORIAL_LIMITED_ACCESS`: flag iff `addr_type == 'COMMERCIAL_DOCK'` AND not authorized on BOL.
    - For `ACCESSORIAL_INSIDE_DELIVERY`: flag iff `has_inside_del_required == 0` AND `addr_type == 'COMMERCIAL_DOCK'` AND not authorized on BOL.
- **Exact Formula:** `expected_cents = 0`, `gross_variance_cents = billed_amount_cents`.
- **Note:** Demand carrier geo-stamped delivery receipt / signed proof of service in the generated dispute letter ([A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L56)).

#### Rule 8: `ACC-AUTH-001` — Unapproved, Waived, Over-Cap Accessorial & Invalid Address Correction
- **Severity:** `MEDIUM` | **Base Weight:** `60` | **Root Cause Group:** `ACCESSORIAL`
- **Eligible Lines:** Any `ACCESSORIAL_*` charge not already flagged with `expected = 0` by `ACC-RESI-001` or `ACC-LIFT-001`.
- **Subtypes:**
  - `WAIVED_OR_EXCLUDED_FEE`: `rate_card_accessorials.status IN ('WAIVED', 'EXCLUDED')` on effective date → `expected_cents = 0`.
  - `ACCESSORIAL_OVER_CAP`: `status == 'ALLOWED'` and `billed_amount_cents - expected_fee_cents > tolerance_cents` where `expected_fee_cents = contract_fee_cents` (or `divRoundHalfUp(contract_rate_micro * qty_milli, 1000 * 100)`).
  - `INVALID_ADDRESS_CORRECTION`: `charge_category == 'ACCESSORIAL_ADDR_CORRECTION'` and invoice's destination `addr_hash` **verbatim matches** a pre-verified `address_book` record (`verified_at <= ship_date`) or matches `wms_orders.dest_addr_hash` → `expected_cents = 0` (demands carrier show exact original vs. corrected address delta).

---

### Module 5 — 3PL WMS Order-to-Invoice Fulfillment & Kit Reconciliation

#### Rule 9: `3PL-PICK-001` — Pick-Pack Count, Single-vs-Multi Tier & Cancelled Order Mismatch
- **Severity:** `HIGH` | **Base Weight:** `82` | **Root Cause Group:** `3PL_FULFILLMENT`
- **Eligible Lines:** `vendor_type == '3PL'`, `charge_category IN ('PICK_FEE', 'PACK_FEE')`, `order_id_norm IS NOT NULL`.
- **Aggregate Per Order:** Join all `PICK_FEE`/`PACK_FEE` lines for `(vendor_id, invoice_id, order_id_norm)` against `wms_orders` + `wms_order_lines` (plus active `rate_card_accessorials` rates: `first_pick_cents`, `addl_unit_cents`, `addl_line_cents`, `pack_base_cents`).
- **Subtypes & Exact Formulas:**
  - `CANCELLED_ORDER_BILLED`: `wms_order.status IN ('CANCELLED', 'VOIDED', 'UNSHIPPED')` and no approved cancel fee in `rate_card_accessorials` → `expected_cents = 0`, `variance = total_billed_pick_pack`.
  - `SINGLE_AS_MULTI`: `wms_order.distinct_sku_count == 1 AND wms_order.total_unit_count == 1` yet billed `addl_pick_qty > 0` or billed multi-pick SKU tier rate → `expected_cents = first_pick_cents`, `variance = billed - expected_cents`.
  - `UNIT_COUNT_OVERBILL`:
    - `pick_basis == 'PER_UNIT'`: `expected_qty = wms_order.total_unit_count`
    - `pick_basis == 'PER_LINE'`: `expected_qty = wms_order.distinct_sku_count`
    - `pick_basis == 'FIRST_PLUS_ADDL'`: `expected_cents = first_pick_cents + max(0, total_unit_count - 1) * addl_unit_cents`
    - Flag iff `billed_cents - expected_cents > tolerance_cents`.
  - `PICK_RATE_MISMATCH`: Quantities match WMS, but `unit_price_micro > contracted_rate_micro`.
  - `ORDER_NOT_IN_WMS`: Order absent from `wms_orders` **only when** WMS import covers `[min_invoice_ship_date .. max_invoice_ship_date]`. Compute `wms_date_coverage_pct = covered_days / invoice_span_days`; if `< 0.90`, emit finding with `-20` confidence penalty (or downgrade to review warning if `< 0.50`)!

#### Rule 10: `3PL-KIT-001` — Kit / Bundle BOM Double-Count
- **Severity:** `HIGH` | **Base Weight:** `80` | **Root Cause Group:** `3PL_FULFILLMENT`
- **Eligible Lines:** `vendor_type == '3PL'`, `order_id_norm` matches a `wms_orders` record containing at least one SKU where `sku_master.is_kit == 1` and `sku_bom_components` rows exist.
- **Expected Billing by `sku_master.kit_billing_mode`:**
  - `PRE_KITTED`: Kit was assembled upstream; billed strictly as **1 parent SKU pick** (`expected_picks = parent_order_qty`), **never** parent + children (`double_count = child_billed_picks`).
  - `PICK_TO_ORDER`: Billed strictly as `sum(component.qty_per_kit * parent_order_qty)` component picks (**or** per distinct child line per `pick_basis`), **never** child picks + an additional parent pick fee.
  - `CONTRACT_BUNDLE_RATE`: Billed strictly at `rate_card_accessorials` bundle fee × `parent_order_qty` (zero extra component/assembly fees unless separate `wms_work_orders` record authorizes `KIT_ASSEMBLY`).
- **Exact Formula:** `variance = total_billed_order_kit_lines_cents - expected_kit_total_cents`. Trigger iff `> tolerance_cents`. Avoid double-counting with `3PL-PICK-001` by assigning kit orders exclusively to `3PL-KIT-001` (`root_cause_group = '3PL_FULFILLMENT'`).

---

### Module 6 — 3PL Storage & Ghost VAS Auditor

#### Rule 11: `3PL-STOR-001` — Pallet / Bin / Cubic-Foot Storage Snapshot Overreach
- **Severity:** `HIGH` | **Base Weight:** `78` | **Root Cause Group:** `3PL_STORAGE_VAS`
- **Eligible Lines:** `charge_category IN ('STORAGE_PALLET', 'STORAGE_BIN', 'STORAGE_CUFT')` with `service_period_start..service_period_end` (defaults to calendar month of `invoice_date` minus 1 month if billed in arrears, or `invoice_date` month if billed in advance — configured per vendor `storage_billing_timing`).
- **Exact Snapshot Aggregation (Strictly Requiring Snapshots):**
  Let `S = {snapshot_date ∈ [start, end]}` with `N = daysBetween(start, end) + 1`. Require `snapshot_coverage = |S| / N`:
  - `AVERAGE_DAILY`: `expected_qty_milli = divRoundHalfUp(sum(daily_qty_milli), |S|)` *(if `|S| == N`, confidence factor `1.00`; if `|S| < N`, note gap & apply penalty!)*
  - `PEAK_DAILY`: `expected_qty_milli = max(daily_qty_milli)`
  - `END_OF_MONTH`: `expected_qty_milli = qty_milli on period_end_date`
  - `PRORATED_BAND`: half-month / anniversary tier proration per `rate_card_accessorials` config.
- **Subtypes:**
  - `POST_EXIT_GHOST_STORAGE`: SKU/pallet billed where `outbound_exit_date < service_period_start` and snapshot qty = `0`.
  - `STORAGE_QTY_OVERBILL`: `billed_qty_milli > expected_qty_milli + tolerance_qty_milli` (default `100` = `0.1` pallet/bin or `1000` = `1.0` ft³).
  - `STORAGE_RATE_TIER_MISMATCH`: `billed_unit_rate_micro > contracted_tier_rate_micro` (e.g., pallet rack rate billed instead of bulk floor-stack rate).
- **Exact Formula:**
  `expected_cents = divRoundHalfUp(expected_qty_milli * contracted_rate_micro, 1000 * 100)`
  `variance = billed_amount_cents - expected_cents` (trigger iff `> tolerance_cents`).

#### Rule 12: `3PL-VAS-001` — Ghost VAS & Unapproved Receiving Labor
- **Severity:** `MEDIUM` | **Base Weight:** `65` | **Root Cause Group:** `3PL_STORAGE_VAS`
- **Eligible Lines:** `charge_category IN ('VAS_LABELING', 'VAS_INSERT', 'VAS_OTHER', 'KIT_ASSEMBLY', 'RECEIVING_LABOR')`.
- **Work-Order Matching:** Match via (1) exact `work_order_id_norm`, else (2) exact `(po_number_norm, service_category)`, else (3) exact `(sku, service_category, completed_date ∈ billing_period)`.
- **Subtypes & Formulas:**
  - `GHOST_VAS_NO_WORK_ORDER`: Zero matching `wms_work_orders` row (and `wms_work_orders` dataset has been imported covering that period!) → `expected_cents = 0`, `variance = billed_amount_cents`.
  - `LABOR_HOURS_OVERBILL`: `billed_hours_milli > max(wo.actual_hours_milli, contract.min_bill_units_milli)` → `expected_cents = divRoundHalfUp(expected_hours_milli * contract_rate_micro, 1000 * 100)`.
  - `VAS_QTY_OVERBILL`: `billed_qty_milli > wo.actual_qty_milli`.
  - `VAS_RATE_MISMATCH`: `unit_price_micro > contract_rate_micro` (unapproved ad-hoc hourly rate).
- **Safety Gate:** Never emit `GHOST_VAS_NO_WORK_ORDER` when **zero** `wms_work_orders` rows exist in the workspace for that vendor/period (prevents 100% false-positive flood before the user uploads work-order logs!).

---

### Module 7 — LTL BOL-vs-Invoice Re-Weigh, NMFC Class & Cubic Density

#### Rule 13: `LTL-REWT-001` — LTL Post-Invoice Re-Weigh & Deficit-Weight Break Check
- **Severity:** `CRITICAL` if `net_claimable_cents >= 15000` (`$150.00`), else `HIGH` | **Base Weight:** `84` | **Root Cause Group:** `LTL_ADJUSTMENT`
- **Eligible Lines:** `vendor_type == 'LTL'` (or `charge_category == 'REWEIGH_ADJ'`), matched to `ltl_bols` by `pro_number_norm` (preferred) or `bol_number_norm` (exact normalized, fallback leading-zero stripped `-5` confidence).
- **Gate:** Trigger iff `(billed_wt_milli_lb - bol.total_wt_milli_lb) > ltl_reweigh_tolerance_milli_lb` (`5000` = `5.0 lb`) AND `bol.scale_ticket_verified == 0`.
- **Exact LTL CWT Rating With Deficit-Weight Break Optimization (`BigInt`):**
  LTL tariffs rate per **hundredweight** (`CWT = 100 lb`) and legally bill the **cheaper** of actual weight at its tier or the next higher weight break minimum (*deficit weight*):
  ```text
  charge_at_wt(wt_milli_lb, class):
    tier = rate_card_tiers matching (class, wt_min <= wt <= wt_max)
    cwt_x1000 = wt_milli_lb / 100   // 1000 milli-lb = 1 lb = 0.01 CWT
    raw_cents = divRoundHalfUp(BigInt(wt_milli_lb) * BigInt(tier.list_rate_micro) * (10000n - BigInt(discount_bps)), 100_000n * 10000n * 100n)
    if (tier.deficit_next_min_milli_lb exists):
      next_tier = tier starting at deficit_next_min_milli_lb
      deficit_cents = divRoundHalfUp(BigInt(next_tier.wt_min_milli_lb) * BigInt(next_tier.list_rate_micro) * (10000n - BigInt(next_discount_bps)), 100_000n * 10000n * 100n)
      raw_cents = min(raw_cents, deficit_cents)
    return max(BigInt(rate_card.min_charge_cents), raw_cents)
  ```
- **Quantification (`calc_basis` explicitly tagged):**
  - If tariff table present: `expected_cents = charge_at_wt(bol.total_wt_milli_lb, bol.nmfc_class)`, `variance = charge_at_wt(billed_wt, bol.nmfc_class) - expected_cents` (`EXACT_TARIFF`).
  - Else if discrete `REWEIGH_ADJ` invoice line exists: `expected_cents = 0`, `variance = reweigh_line.billed_amount_cents` (`EXACT_CONTRACT` / carrier's own adjustment charge).
  - Else proportional fallback (only when single base line & zero tariff): `variance = divRoundHalfUp(base_line_cents * (billed_wt - bol_wt), billed_wt)` tagged **`ESTIMATED_PROPORTIONAL`** (`-10` confidence penalty, UI badge `"Est. — upload CWT tariff for exact"`).

#### Rule 14: `LTL-CLSS-001` — LTL NMFC Class Bump & Cubic-Density Verification
- **Severity:** `HIGH` | **Base Weight:** `85` | **Root Cause Group:** `LTL_ADJUSTMENT`
- **Eligible Lines:** `vendor_type == 'LTL'` (or `charge_category == 'RECLASS_ADJ'`), matched to `ltl_bols` with `billed_nmfc_class != null` (or explicit `RECLASS_ADJ` line).
- **Cubic-Density Calculation (`BigInt`, Exact):**
  ```text
  total_cu_in_x1e6 = sum(BigInt(p.l_centi_in) * BigInt(p.w_centi_in) * BigInt(p.h_centi_in) * BigInt(p.qty))
  // density (milli_pcf) = (total_wt_lb / (total_cu_in / 1728)) * 1000
  //                     = total_wt_milli_lb * 1728 * 1_000_000 / total_cu_in_x1e6
  density_milli_pcf = divRoundHalfUp(BigInt(bol.total_wt_milli_lb) * 1_728_000_000n, total_cu_in_x1e6)
  ```
- **Built-In Effective-Dated NMFC Density Reference Tables (`nmfc_density_tables`):**
  > **Source Note (Verified Dec 28, 2026 via NMFTA Docket 2025-1):** Effective **July 19, 2025**, NMFTA replaced the legacy **11-tier** density scale with the **13-subprovision** density scale (adding Classes **55** and **50**). Both scales ship as effective-dated seed rows (`effective_from`/`effective_to`), and users may override per commodity-specific NMFC items (non-density-only items governed by handling/stowability/liability):

  | Subprovision | Density (PCF) | Legacy 11-Tier (`<= 2025-07-18`) | Docket 2025-1 13-Tier (`>= 2025-07-19`) |
  | :--- | :--- | :---: | :---: |
  | Sub 1 | `< 1` (`0 .. 999` milli-pcf) | `400` | `400` |
  | Sub 2 | `1` to `< 2` | `300` | `300` |
  | Sub 3 | `2` to `< 4` | `250` | `250` |
  | Sub 4 | `4` to `< 6` | `175` | `175` |
  | Sub 5 | `6` to `< 8` | `125` | `125` |
  | Sub 6 | `8` to `< 10` | `100` | `100` |
  | Sub 7 | `10` to `< 12` | `92.5` | `92.5` |
  | Sub 8 | `12` to `< 15` | `85` | `85` |
  | Sub 9 | `15` to `< 22.5` | `70` | `70` |
  | Sub 10 | `22.5` to `< 30` | `65` | `65` |
  | Sub 11 | `30` to `< 35` (or `>= 30` legacy) | `60` | `60` |
  | Sub 12 | `35` to `< 50` | *(n/a)* | `55` |
  | Sub 13 | `>= 50` | *(n/a)* | `50` |

- **Subtypes:**
  - `RECLASS_ABOVE_BOL`: `numericClass(billed_nmfc_class) > numericClass(bol.nmfc_class)` (class bump increases freight cost).
  - `RECLASS_ABOVE_DENSITY`: BOL pallet dims exist and `numericClass(billed_nmfc_class) > numericClass(density_class)` (density supports lower class!).
- **Quantification:** Exact tariff difference `charge_at_wt(billed_wt, billed_class) - charge_at_wt(billed_wt, bol_class)` per §4.3 waterfall (`EXACT_TARIFF`), or discrete `RECLASS_ADJ` line charge (`EXACT_CONTRACT`). If neither tariff nor adjustment line exists, `net_claimable_cents = 0` (`DOCUMENTARY_MATCH` — cites class bump & exact PCF calculation).

---

### Module 8 — Service Guarantees & Claim-Window Cliff Engine

#### Rule 15: `PAR-MBG-001` — Eligible Late-Delivery Money-Back Guarantee (MBG) Candidate
- **Severity:** `MEDIUM` | **Base Weight:** `55` | **Root Cause Group:** `SERVICE_GUARANTEE`
- **Strict False-Positive Gates (ALL must be true):**
  1. `vendor.mbg_waived == 0` (contract does **not** waive MBG refunds!).
  2. `rate_card.mbg_eligible == 1` (e.g., guaranteed air/express service, not economy/waived ground).
  3. Both `committed_delivery_ts` and `actual_delivery_ts` are non-null ISO timestamps with timezone (or same TZ confirmed).
  4. `exception_code IS NULL` (no weather/force-majeure/consignee-closed/address-correction delay code).
  5. `(actual_ms - committed_ms) > mbg_grace_minutes * 60_000`.
  6. `daysBetween(as_of_date, addUtcDays(invoice_date, vendor.window_mbg_days)) >= 0` (still within ~15-day window; if expired, mark `EXPIRED_FORFEITED` for historical tracking, not active queue!).
- **Exact Formula:**
  - `mbg_refund_scope == 'BASE_ONLY'`: `expected_cents = 0`, `net_claimable_cents = base_freight_line_cents`.
  - `mbg_refund_scope == 'BASE_AND_FUEL'`: `base_freight_line_cents + fuel_line_cents`.
  - *Anti-double-count:* If `PAR-RATE-001` or `PAR-DIM-001` also flagged the same shipment, **shadow** the rate/DIM child under `PAR-MBG-001` if `PAR-MBG-001` claims 100% of freight (you cannot recover 100% MBG refund *plus* a 20% rate discount on the same charge!).

#### Rule 16: `WIN-ALERT-001` — Hard Claim-Window Cliff & Forfeiture Risk Annotation
- **Severity:** Dynamic by bucket (`CRITICAL` `0–3d`, `HIGH` `4–7d`, `MEDIUM` `8–14d`, `INFO` `>14d`, `HIGH` `EXPIRED_FORFEITED`) | **Base Weight:** `95` when `CRITICAL` | **Root Cause Group:** `CLAIM_WINDOW` | **`net_claimable_cents = 0` (strictly non-additive meta-annotation!)**
- **Window Selection (`window_days` & `anchor_date`):**

| Rule / Category | Default `window_days` | Default `anchor_date` | Pre-Pay Override |
| :--- | :---: | :--- | :--- |
| All 3PL rules (`3PL-*`, 3PL `DUP-*`, 3PL `ACC-*`) | `14` *(editable `7–14`)* | `invoice_receipt_date ?? invoice_date` | If `must_dispute_before_payment == 1` and `due_date < anchor + window_days`, use `due_date`! |
| `PAR-MBG-001` | `15` | `invoice_date` | — |
| Domestic loss/damage *(manual/tagged lines)* | `60` | `ship_date ?? delivery_date ?? invoice_date` | — |
| Parcel & LTL billing (`PAR-RATE`, `PAR-DIM`, `PAR-FUEL`, `ACC-*`, `DUP-*`, `LTL-*`, `INV-SUM`) | `180` *(editable per carrier contract)* | `invoice_date` | — |

- **Exact Formula:**
  - `deadline_date = addUtcDays(anchor_date, window_days)` (capped by `due_date` when `must_dispute_before_payment == 1`).
  - `days_remaining = daysBetween(as_of_date, deadline_date)` (DST-immune UTC).
  - **Bucket Classification:**
    - `days_remaining < 0` → **`EXPIRED_FORFEITED`**
    - `0 <= days_remaining <= 3` → **`CRITICAL`** *(triggers CLI exit code `1` when parent finding is `OPEN` and `net_claimable_cents >= critical_min_cents`!)*
    - `4 <= days_remaining <= 7` → **`URGENT`**
    - `8 <= days_remaining <= 14` → **`SOON`**
    - `days_remaining > 14` → **`OPEN`**
  - Emits one `WIN-ALERT-001` meta-record per `OPEN` claimable finding entering `CRITICAL`, `URGENT`, `SOON`, or `EXPIRED_FORFEITED`, populating `evidence_json.at_risk_cents = parent.net_claimable_cents` while keeping its own `net_claimable_cents = 0`.

---

### Module 9 — Invoice Header & Arithmetic Integrity

#### Rule 17: `INV-SUM-001` — Invoice Header-to-Line Total & Extended Math Integrity
- **Severity:** `MEDIUM` | **Base Weight:** `62` | **Root Cause Group:** `LEDGER_INTEGRITY`
- **Two Subtypes (Executed Per Invoice):**
  - `HEADER_LINE_SUM_MISMATCH`: `invoices.header_total_cents IS NOT NULL` AND `|header_total_cents - sum(all invoice_lines.billed_amount_cents)| > invoice_sum_tolerance_cents` (`2` cents). Note: uses **all ingested lines** (including `TAX_DUTY`, `DISCOUNT_CREDIT`, and `UNCLASSIFIED` lines — excluding only `skipped_rows` footers!). Also cross-checks EDI-210 `B307` vs `L305` when both exist.
    - If `header_total_cents > sum(lines)`: `net_claimable_cents = header_total_cents - sum(lines)` (phantom header overcharge).
    - If `header_total_cents < sum(lines)`: `net_claimable_cents = 0` (`SUBTYPE: HEADER_UNDER_LINES`, diagnostic alert for missing credit row).
  - `LINE_MULTIPLY_MISMATCH`: Line supplies both `qty_milli > 0` and `unit_price_micro > 0` (excluding flat-minimum lines flagged `is_min_charge = 1`), and `billed_amount_cents - divRoundHalfUp(qty_milli * unit_price_micro, 1000 * 100) > line_math_tolerance_cents` (`2` cents).
    - If line is already flagged by a specific rate/pick/storage rule covering the same excess, mark `shadowed_by_finding_id` cleanly.

---

## 6. Deterministic Confidence Scoring & Priority Ranking

### 6.1 Confidence Score Formula (`0..100` integer, displayed `0.00..1.00`)
Every finding stores both `confidence_score` and its exact factor breakdown in `confidence_factors_json`:

```text
raw = base_strength * completeness_factor * match_quality_factor - penalty_sum
confidence_score = clamp(10, 99, roundHalfUp(raw * 100, 1))
```

*(Never outputs `100` / `1.00` — carrier invoices always carry residual contract-interpretation nuance such as unmodeled amendments or inspector proof.)*

**Factor Lookup Tables:**

| Component | Case | Value |
| :--- | :--- | :---: |
| `base_strength` | `DUP-001` exact duplicate (same vendor, exact hash fields) | `0.98` |
| | `INV-SUM-001` header/line arithmetic mismatch | `0.96` |
| | `LTL-REWT-001` / `LTL-CLSS-001` w/ signed BOL + exact tariff | `0.95` |
| | `ACC-RESI-001` / `ACC-LIFT-001` / `ACC-AUTH-001` w/ verified `address_book` | `0.95` |
| | `PAR-RATE-001` / `PAR-FUEL-001` w/ active effective-dated rate card | `0.94` |
| | `3PL-PICK-001` / `3PL-KIT-001` w/ exact `wms_orders` + BOM | `0.93` |
| | `PAR-DIM-001` w/ exact `sku_master` single-SKU WMS link or divisor mismatch | `0.92` |
| | `3PL-STOR-001` w/ daily snapshot coverage `100%` | `0.92` |
| | `PAR-MBG-001` w/ both timestamps, `mbg_waived=0`, no exception code | `0.88` |
| | `3PL-VAS-001` w/ work-order sheet present for period | `0.84` |
| | `DUP-002` fuzzy / cross-vendor duplicate | `0.78` |
| `completeness_factor` | `count(present required evidence fields) / count(total required fields)` | `0.50 .. 1.00` |
| `match_quality_factor` | Exact ID / exact `addr_hash` / exact date-bounded rate card | `1.00` |
| | Normalized ID (case/hyphen/space stripped) | `0.97` |
| | Leading-zero-stripped BOL/PRO match | `0.92` |
| | `site_hash` building-only match (no unit match) | `0.82` |
| | Fuzzy amount (`DUP-002`) | `0.85` |
| `penalty_sum` | Ambiguous slash date resolved by locale default (`AMBIGUOUS_DEFAULT_*`) | `+0.10` |
| | Stale rate card fallback (nearest prior card within 365d) | `+0.15` |
| | Partial WMS date coverage (`0.50 <= cov < 0.90`) | `+0.20` |
| | Partial storage snapshot coverage (`|S| / N < 1.0`) | `+ roundHalfUp(0.25 * (1 - cov), 2)` |
| | `ESTIMATED_PROPORTIONAL` LTL fallback (no CWT tariff table) | `+0.10` |
| | Unit inferred without explicit header/cell unit (`INGEST_UNIT_INFERRED`) | `+0.12` |
| | Borderline LTL re-weigh (`5 lb < Δwt <= 15 lb`) | `+0.08` |
| | `date_format` missing `invoice_receipt_date` on 3PL pre-pay window | `+0.05` |

- **Confidence Tiers:** `VERIFIED` (`>= 90`), `HIGH` (`75–89`), `MEDIUM` (`55–74`), `LOW` (`< 55`).

### 6.2 Dispute Priority Score (`0..100` integer for Queue Sorting)
Used exclusively to order the Discrepancy Workbench and packet triage list:

```text
if (window_bucket === 'EXPIRED_FORFEITED' || disposition !== 'OPEN') {
    priority_score = 0
} else {
    dollar_norm   = min(1.0, net_claimable_cents / 50000)       // $500+ caps dollar factor
    severity_norm = rule_base_weight / 100                      // 0.50 .. 0.90
    conf_norm     = confidence_score / 100                      // 0.10 .. 0.99
    urgency_mult  = { CRITICAL: 1.50, URGENT: 1.30, SOON: 1.15, OPEN: 1.00 }[window_bucket]
    base_score    = (0.40 * dollar_norm + 0.30 * severity_norm + 0.30 * conf_norm) * 100
    priority_score = clamp(1, 100, roundHalfUp(base_score * urgency_mult, 1))
}
```

---

## 7. Remediation, Credit-Memo Action Letters, AP Patches & State Machine

### 7.1 Dispute Lifecycle State Machine
Allowed transitions (every mutation writes an append-only `finding_status_events` row):

```text
OPEN ──► DISPUTED ──► CREDITED           (requires recovered_cents == net_claimable_cents, credit_memo_ref, resolved_date)
  │         │     ──► PARTIALLY_CREDITED (requires 0 < recovered_cents < net_claimable_cents, credit_memo_ref, resolved_date)
  │         │     ──► REJECTED           (requires note/reason, resolved_date)
  │         └──────► WAIVED              (user manually waived; requires note)
  ├──► CREDITED / PARTIALLY_CREDITED     (direct resolution without packet round-trip, e.g., quick email credit)
  ├──► WAIVED
  └──► EXPIRED                           (auto-flagged if days_remaining < 0 at run time while OPEN; reversible only with manual override note)
```

- **Zero Ghost Credits:** `actual_recovered_cents` strictly sums `recovered_cents` from `CREDITED` and `PARTIALLY_CREDITED` rows only. `OPEN` and `DISPUTED` never count toward realized ROI.

### 7.2 Frozen Dispute Packets & SHA-256 Digest
Grouping modes: `--group-by vendor` (default, split by `(vendor_id, currency)`), `--group-by invoice`, or `--group-by rule`.
```text
packet_digest_sha256 = sha256(canonicalSortedJSON({
  workspace_id, vendor_id, currency, as_of_date,
  items: sortedBy(finding_id)[{ finding_id, invoice_line_id, rule_id, claimed_cents, evidence_hash }]
}))
```
Freezing the packet guarantees the CSV annex, Markdown letter, HTML print-to-PDF dossier, and AP patch reflect the **exact same cents and evidence** even if later imports arrive.

### 7.3 Generated Offline Artifacts (Zero External Dependencies)
1. **Itemized Dispute CSV Annex (`dispute_<packet_id>.csv`):**
   Formula-injection-neutralized RFC-4180 CSV with exact columns:
   `packet_id, finding_id, rule_id, subtype, invoice_number, invoice_date, tracking_or_pro_or_order, charge_code_raw, charge_category, billed_amount, expected_amount, claimed_amount, currency, confidence_score, confidence_tier, claim_deadline_date, days_remaining, calc_basis, rationale_text, required_evidence_checklist`.
2. **Deterministic Credit-Memo / Dispute Letter (Markdown + Print-to-PDF HTML):**
   Zero LLM prose — strictly parameterized templates per `root_cause_group` containing exact invoice/PRO/BOL/order tables, arithmetic formula lines, contract clause placeholder `[Insert Contract Section / Rate-Card Ref]`, and rule-specific carrier proof demands:
   - `DUPLICATE`: Cites both invoice numbers, dates, line numbers, amounts; demands immediate reversal of extraneous line.
   - `RATE_AND_DIM` / `FUEL`: Lists zone, service, contract discount `%`, SKU box dims `L×W×H`, actual vs. billed weight, divisor used (`139`/`166`), and effective fuel schedule date.
   - `ACCESSORIAL`: Lists normalized verified destination address + `COMMERCIAL_DOCK` attestation; demands geo-stamped POD / liftgate service confirmation or original vs. corrected address delta.
   - `LTL_ADJUSTMENT`: Lists signed BOL #, PRO #, original weight & pallet dims, computed cubic density (`pcf`), NMFC reference scale (`Legacy 11-tier` vs `Docket 2025-1 13-tier`), and demands **certified scale ticket, inspector photos, and written re-class justification**.
   - `3PL_FULFILLMENT` / `3PL_STORAGE_VAS`: Joins WMS order IDs, SKU counts, kit BOM modes, daily storage snapshot averages, missing work-order IDs; automatically inserts a **Pre-Payment Short-Pay Hold Notice** when `vendor.must_dispute_before_payment == 1` and `due_date >= as_of_date`.
   - `SERVICE_GUARANTEE`: Lists committed vs. actual delivery timestamps, service code, MBG non-waived attestation, and 15-day window date.
3. **ERP / AP Adjustment Patch File (`ap_patch_<packet_id>.csv` & `.json`):**
   Actionable accounting schedule for QuickBooks/NetSuite/Xero import or controller approval:
   - Columns: `vendor_code, invoice_number, invoice_date, due_date, currency, ap_action, original_invoice_total, held_dispute_amount, approved_pay_amount, finding_ids, packet_digest_sha256`
   - `ap_action` enum:
     - `SHORT_PAY_HOLD` (when `vendor.must_dispute_before_payment == 1` and `due_date >= as_of_date`; `approved_pay_amount = max(0, original_invoice_total - held_dispute_amount)`)
     - `CREDIT_MEMO_REQUEST` (when already paid or `due_date < as_of_date`; `approved_pay_amount = original_invoice_total`)
     - `MANUAL_REVIEW_REQUIRED` (if any grouped finding has `confidence_tier == 'LOW'` or `calc_basis == 'ESTIMATED_PROPORTIONAL'`).
4. **White-Label Executive Audit Dossier (Agency Tier, Print-to-PDF HTML):**
   Self-contained HTML + inline CSS (`@media print` pagination, page breaks, zero external fonts/CDNs) + inline native SVG charts (error waterfall bar chart, claim-window cliff stacked bar, vendor error-rate comparison) + sanitized local SVG/PNG data-URI workspace logo (reject any `http://`/`https://` logo URL or `<script>`/`on*` attributes inside uploaded SVG!).

---

## 8. Summary Aggregation Metrics, KPIs, Contingency Comparison & CLI Exit Codes

### 8.1 Exact KPI Formulas (Zero Divide-by-Zero, Zero Mixing Realized vs. Open)

| Metric Key | Exact Deterministic Formula | Edge Case (`den <= 0`) |
| :--- | :--- | :--- |
| `total_audited_spend_cents` | `sum(billed_amount_cents)` across all ingested `invoice_lines` in scope (by single `currency`; excludes `skipped_rows`, includes credits as negative values) | `0` |
| `gross_finding_variance_cents` | `sum(gross_variance_cents)` across non-meta findings (`rule_id != 'WIN-ALERT-001'`), **including** shadowed children (diagnostic only) | `0` |
| `net_claimable_cents` | `sum(net_claimable_cents)` across non-meta, un-shadowed findings (`shadowed_by_finding_id IS NULL`). **Invariant:** `0 <= net_claimable_cents <= total_positive_billed_cents` | `0` |
| `effective_error_rate_bps` | `divRoundHalfUp(net_claimable_cents * 10000, total_audited_spend_cents)` | `null` (also `null` on net-credit months) |
| `affected_shipment_count` | `COUNT(DISTINCT ref_id_norm)` with `net_claimable_cents > 0` | `0` |
| `affected_shipment_rate_bps` | `divRoundHalfUp(affected_shipment_count * 10000, total_distinct_ref_ids)` | `null` |
| `open_actionable_cents` | `sum(net_claimable_cents)` where `disposition == 'OPEN'` AND `days_remaining >= 0` | `0` |
| `bucket_totals[B]` | `sum(net_claimable_cents)` where `disposition == 'OPEN'` AND `window_bucket == B` (`CRITICAL`, `URGENT`, `SOON`, `OPEN`, `EXPIRED_FORFEITED`) | `0` |
| `pending_disputed_cents` | `sum(net_claimable_cents)` where `disposition == 'DISPUTED'` | `0` |
| `actual_recovered_cents` | `sum(recovered_cents)` where `disposition IN ('CREDITED', 'PARTIALLY_CREDITED')` | `0` |
| `realized_recovery_rate_bps` | `divRoundHalfUp(actual_recovered_cents * 10000, sum(net_claimable_cents where disposition IN ('CREDITED','PARTIALLY_CREDITED','REJECTED')))` | `null` |
| `forfeited_unclaimed_cents` | `sum(net_claimable_cents)` where `disposition IN ('OPEN','EXPIRED')` AND `days_remaining < 0` | `0` |
| `avoided_contingency_fee_cents` *(Benchmark — User Editable)* | `divRoundHalfUp(actual_recovered_cents * benchmark_contingency_bps, 10000)` *(default `benchmark_contingency_bps = 4000` [40%]; configurable `3500–5000` matching [A03 §2.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L27-L35) Share A Refund ~50%, LateShipment ~35%, 71lbs 35%–50%)* | `0` |
| `net_subscription_roi_cents` | `actual_recovered_cents - subscription_cost_paid_cents` *(user-entered paid spend; optional)* | `null` if cost unset |
| `net_roi_multiple_x100` | `divRoundHalfUp(actual_recovered_cents * 100, subscription_cost_paid_cents)` *(e.g., `425` = `4.25x`)* | `null` if cost `<= 0` |

### 8.2 Data-Coverage & Completeness Transparency Metrics (Always Reported)
Every audit summary JSON, Web UI overview, and HTML report prints these coverage counts so users immediately distinguish *"zero errors found"* from *"no rate card uploaded yet"*:
- `rate_card_match_pct` (`matched parcel/LTL BASE_FREIGHT lines / total BASE_FREIGHT lines`)
- `sku_wms_match_pct` (`parcel lines linked to single-SKU box dims / total parcel BASE_FREIGHT lines`)
- `address_verified_pct` (`lines matched to address_book / lines with destination address`)
- `wms_3pl_match_pct` (`3PL pick/pack lines matched to wms_orders / total 3PL pick/pack lines`)
- `storage_snapshot_coverage_pct` (average `|S| / N` across billed storage periods)
- `ltl_bol_match_pct` (`LTL lines matched to signed ltl_bols / total LTL shipments`)
- `work_order_sheet_present` (`true`/`false` per vendor/period)
- `unclassified_charge_lines_count` & `skipped_rows_count` & `currency_mismatch_lines_count`.

### 8.3 CLI Exit-Code Contract (`freightparity audit --window-alerts`)
| Exit Code | Meaning | CI / Cron Behavior |
| :---: | :--- | :--- |
| `0` | Audit completed cleanly; zero `OPEN` findings in `CRITICAL` (`0..3d`) bucket meeting `--critical-min-cents` (default `1` cent). | Pass |
| `1` | Audit completed cleanly; **>= 1 `OPEN` finding in `CRITICAL` bucket** (`0 <= days_remaining <= critical_days`, `net_claimable_cents >= critical_min_cents`) — or `URGENT` if `--fail-on-urgent` passed. | Alert / Trigger Slack or email wrapper |
| `2` | Input validation, parsing, schema, strict-mapping, or cross-currency error. | Fix CSV/mapping input |
| `3` | Runtime/IO/SQLite lock or entitlement error. | Operational failure |

---

## 9. Verification Invariants & Synthetic Demo Fixture Contract

### 9.1 Mandatory Automated Test Matrix (`node:test` + `node:assert/strict`)
1. **Integer Precision Law:** `0.10 + 0.20 === 30` cents; `divRoundHalfUp` matches commercial rounding on `.005` boundaries (e.g., `$1.005` → `$1.01`, `-$1.005` → `-$1.01`).
2. **Idempotency + Same-File Duplicate Law:** Importing the same file twice inserts `0` new rows on run 2; a single file containing **2 identical double-billed lines** ingests both (`ordinal 1, 2`) and flags `DUP-001` exactly once for `1 × billed_amount`.
3. **Counterfactual Waterfall Conservation Law:** For any shipment triggering both `PAR-DIM-001` + `PAR-RATE-001` (or `LTL-REWT-001` + `LTL-CLSS-001`), `sum(net_claimable_cents) === max(0, B - E_true)` exactly.
4. **Hard Non-Overlap Cap Law:** For every invoice line `L`, `sum(net_claimable_cents of findings on L) <= max(0, L.billed_amount_cents - L.paired_credit_cents)`. `WIN-ALERT-001` adds `0` cents.
5. **Credit-Memo Netting Law:** Equal positive charge + negative reversal credit yields `0` findings from `DUP-001`, `PAR-RATE-001`, `ACC-*`.
6. **MBG Waiver Gate Law:** Setting `mbg_waived = 1` on a vendor with 100 late deliveries yields **0** `PAR-MBG-001` findings.
7. **DST-Immune Calendar Math Law:** `daysBetween('2026-03-07', '2026-03-10') === 3` and `daysBetween('2026-10-31', '2026-11-03') === 3` regardless of `TZ` env var (`America/New_York`, `UTC`, `Asia/Kolkata`).
8. **EDI-210 Parser Law:** Parses dynamic custom delimiters (`|`, `^`, `\n`), `B307`/`L104`/`L305` `N2` implied decimals vs. explicit decimal dots, negative credits, `SE01` segment count verification, and `L105` code mapping.
9. **CSV Edge-Case Law:** UTF-8 BOM, UTF-16LE Excel TSV, embedded commas/CRLF/escaped quotes inside quotes, preamble skipping, subtotal footer skipping (`skipped_rows` logged), accounting negatives `($14.50)` / `14.50 CR`, Excel `="1Z..."` leading-zero preservation, scientific-notation ID warning, unclosed quote error, CSV formula-injection `'` escaping on export.
10. **NMFC Date-Version Law:** Shipment dated `2025-07-18` with `42 pcf` resolves to legacy Class **`60`**; identical shipment dated `2025-07-19` resolves to Docket 2025-1 Class **`55`**.
11. **Zero-Spend & Cross-Currency Safety Law:** Empty DB returns `null` rates (no `NaN`/`Infinity`). Mixing `USD` + `CAD` without `fx_rates` emits `DATA_CURRENCY_MISMATCH` and never sums raw cents across currencies.
12. **Finding Persistence Across Re-Audit Law:** Marking a finding `DISPUTED` or `CREDITED` and re-running `audit` preserves its `disposition`, `recovered_cents`, and `credit_memo_ref` via `finding_fingerprint`.
13. **CLI Exit-Code Law:** `audit --window-alerts --as-of <date>` returns exit `1` when a `CRITICAL` (`<=3d`) finding exists and `0` once it is marked `DISPUTED` or `CREDITED`.
14. **Replay Determinism Law:** Two fresh workspaces ingesting identical files with identical `--as-of` produce identical `packet_digest_sha256` and `summary_json`.

### 9.2 Synthetic Demo Dataset Contract (`is_demo = 1`)
Per [A10 §7.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L180), the built-in sample dataset (`is_demo = 1`, visibly badged **`DEMO / SAMPLE DATA`** across UI and exports) plants realistic UPS parcel, LTL, and 3PL invoices with rate cards, SKU master/BOM, WMS orders, storage snapshots, work orders, and signed BOLs whose **actual deterministic rule execution** sums to the exact showcased variance (e.g., `$2,840.00` — computed live from the planted rows, **never** hardcoded in the UI or summary engine!).

---

## 10. Source & Assumption Traceability Index

| Element | Classification | Citation / Basis |
| :--- | :--- | :--- |
| 5%–11% parcel error rate context (informational only; never used in engine math!) | Industry claim cited in dossier | [A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L55) |
| Incumbent 35%–50% contingency benchmark (`benchmark_contingency_bps`) | Search-verified incumbent range, user-editable | [A03 §2.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L27-L35) |
| 7–14d 3PL, ~15d MBG, ~60d loss/damage, 180d parcel billing windows | Contract/carrier-standard defaults | [A03 §3.1](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md#L55-L57) |
| 9 core modules, 6 mapping presets, CLI flags, port `4310`, SQLite table names | Locked product brief | [A10 §4.4](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md#L95-L146) |
| NMFC 11-tier legacy vs. 13-tier Docket 2025-1 (effective July 19, 2025) | Public standard verified Dec 28, 2026 | NMFTA / FCDC Docket 2025-1 (`nmfta.org`) |
| ANSI ASC X12 004010 EDI-210 segment positions (`B3`/`B3A`/`N9`/`G62`/`N1`/`L5`/`L0`/`L1`/`L7`/`L3`) & `N2` implied decimals | Public EDI standard | ANSI ASC X12 v004010 Implementation Guidelines |
| Unit conversions (`1 in = 25.4 mm`, `1 lb = 0.45359237 kg`, `1 ft³ = 1728 in³`) | Exact international standard | NIST SP 811 |
| Address suffix standardization | Public postal standard | USPS Publication 28 (subset) |
| Tolerances (`$0.05`, `5 lb`, `45d` fuzzy window, `$1.00`/`2%`), confidence weights & priority multipliers | `[Configurable Default / Engine Assumption]` | Exposed in workspace config; editable by user; zero hidden constants |
