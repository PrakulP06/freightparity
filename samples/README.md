# FreightParity Sample & Adversarial Fixtures

> **SAMPLE — DEMO DATA**: All entities, tracking numbers, BOLs, rates, and amounts in `samples/` are 100% synthetic. Automated estimates require human verification before filing carrier or 3PL claims; provided "as-is" without uptime SLA; not legal, tax, or CPA advice.

## Clean Synthetic Demo Datasets (`samples/`)

Generated to exercise all 9 FreightParity audit rules across Parcel (`UPS_US`), 3PL (`ACME_3PL`), and LTL (`APEX_LTL`) in USD:

- `demo_vendors.json` — Contract profiles for `UPS_US`, `ACME_3PL`, and `APEX_LTL`
- `demo_rate_card_ups.csv` — `GROUND` & `2DAY` zone/weight tiers and accessorial schedules
- `demo_rate_card_3pl.csv` — `3PL_STD` pick/pack, kit, storage, and VAS fee schedules
- `demo_sku_master.csv` — 6 SKUs including 3-component kit `HP-KIT-CAMP`
- `demo_address_book.csv` — 4 `COMMERCIAL_DOCK` locations + 1 `RESIDENTIAL` address
- `demo_wms_orders.csv` — Shipped, cancelled, single-SKU, kit, and VAS work-order records
- `demo_storage_snapshots.csv` — Historical pallet and bin occupancy snapshots
- `demo_ltl_bols.csv` — Signed LTL BOLs with weight, dimensions, NMFC class, and approvals
- `demo_invoice_ups.csv` — Exercises `DUP-001`, `PAR-RATE`, `PAR-MBG`, `PAR-DIM`, `ACC-RESI`
- `demo_invoice_3pl.csv` — Exercises `DUP-002`, `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`
- `demo_invoice_ltl.csv` — Exercises `LTL-REWT`, `LTL-CLSS`, `ACC-LIFT`, `ACC-AUTH`
- `demo_invoice_ltl.edi` — Valid ANSI X12 EDI-210 (`004010`) with exact `SE` segment count

## Adversarial Dirty Real-World Fixtures (`samples/adversarial/`)

Designed to stress-test ingestion hardening, charset decoding, tax separation, and CSV export safety:

- `dirty_eu_decimals_vat.csv` — EU `1.240,50` comma decimals, `$` signs, `(45.20)` credits, `VAT`/`GST`/`TAX` lines, duplicate tracking row
- `dirty_utf16le_bom.csv` — Raw UTF-16LE bytes with `0xFF 0xFE` BOM
- `dirty_missing_headers_shifted.csv` — Title banners, blank rows, missing headers, shifted extra column, custom header names
- `dirty_formula_injection.csv` — `=CMD|...`, `+SUM(1,1)`, `@HYPERLINK(...)` payloads for CSV export neutralization tests
- `dirty_truncated_edi210.edi` — Truncated X12 EDI-210 missing closing `SE`, `GE`, and `IEA` segments
- `dirty_inr_gst_invoice.csv` — INR (`₹1,245.00`) amounts with `CGST` and `SGST` tax lines
