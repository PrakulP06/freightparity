# User Guide — FreightParity

> *Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims. Provided "as-is" without warranty or uptime SLA.*

## 1. Quickstart (60 Seconds)
1. **Start server:** `node src/server.js` (requires Node.js `v24.16.0+`; default port `4310`).
2. **Open UI:** Visit `http://127.0.0.1:4310`.
3. **Explore Demo:** Click **Start Demo** (`POST /api/demo/start`) to load a seeded workspace marked `SAMPLE — DEMO DATA` and run your first audit immediately.
4. **Create Production Workspace:** Choose name, ISO currency (`USD`, `EUR`, `GBP`, `INR`, `CAD`), tolerance (cents), and claim-window thresholds (`critical`, `urgent`, `soon` days). All money is stored in **integer cents**.

## 2. Dirty CSV, UTF-16LE & Column Mapper Guide
Real carrier/3PL exports often arrive as UTF-16LE files with BOMs, extra header rows, or mixed currency symbols:
1. **Inspect First (`POST /api/workspaces/:workspaceId/imports/inspect`):** Upload CSV (up to `10 MiB` default `MAX_UPLOAD_BYTES_DEFAULT`) to auto-detect encoding (including `UTF-16LE`/BOM), delimiter, and preview rows.
2. **Map Columns & Charge Types:** Map columns to `FREIGHT`, `ACCESSORIAL`, `FUEL`, `PICK_PACK`, `KIT`, `STORAGE`, `VAS`, `TAX`, or `OTHER`.
   - **Tax Separation:** Always map VAT/GST/sales tax lines to `TAX` so FreightParity excludes them from recoverable freight variance (`totalTaxExcludedCents`).
3. **Save Reusable Presets:** Save the mapping per vendor (`POST /api/workspaces/:workspaceId/presets`) so future weekly/monthly imports auto-map in one click.

## 3. Setting Up Rate-Card & Operational Baselines
Before running `POST /api/workspaces/:workspaceId/audit/run`, load your contract baselines (`DATASET_TYPES`):
- **Vendors (`parcel`, `ltl`, `3pl`) & Rate Cards:** Contracted base rates, DIM divisor, MBG eligibility, and approved accessorials.
- **SKUs & Addresses:** Master item weights/dimensions (`PAR-DIM`) and commercial vs. residential flags (`ACC-RESI`).
- **WMS Orders, Storage Snapshots & LTL BOLs:** Required to audit `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`, `LTL-REWT`, and `LTL-CLSS`.

## 4. Reviewing Findings, Claim Windows & Dispute Packets
- **14 Rules (Modules 1–7):** `DUP-001`, `DUP-002`, `PAR-RATE`, `PAR-MBG`, `PAR-DIM`, `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH`, `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`, `LTL-REWT`, `LTL-CLSS`.
- **Claim Windows (`WIN-ALERT`):** Findings are enriched with `claimDeadlineDate`, `daysRemaining`, and `windowBucket` (`EXPIRED`, `CRITICAL`, `URGENT`, `SOON`, `OPEN`).
- **Recovery Ledger (`REC-TRACK`):** Move findings `OPEN` -> `DISPUTED` -> `CREDITED` / `REJECTED` / `WAIVED`.
- **Export Dispute Packets:** Bundle selected findings (`DRAFT` -> `SUBMITTED` -> `CLOSED`) and export as `csv`, `md`, `html`, or `json`.

## 5. CLI & Test Cheat Sheet
```sh
node src/server.js                                     # Start web UI & HTTP API (:4310)
node bin/cli.js --help                                 # Inspect CLI options
freightparity backup --out ./backups/daily.sqlite      # Atomic WAL-safe backup (VACUUM INTO)
node --test                                            # Run built-in Node test suite
```

## 6. Honest Limitations
- **No OCR:** PDF/scanned image invoices are not parsed; export CSV or X12 EDI-210 (`growth`+) from your vendor portal.
- **No Portal Scrapers:** FreightParity does not log into UPS/FedEx/3PL portals or auto-submit claims on your behalf.
- **Deterministic Only:** Variances reflect your imported baselines; missing rate cards or unmapped SKUs limit rule coverage.
