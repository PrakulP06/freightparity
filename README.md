# FreightParity

**Zero-dependency, cloud-ready parcel, LTL & 3PL invoice audit SaaS.**
Audit carrier and warehouse bills against your own rate cards for **0% contingency**, track carrier claim deadlines before they expire, and export verifiable dispute packets.

> **Disclaimers:**
> - *Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.*
> - *Provided "as-is" without warranty or uptime SLA. Not legal, tariff, tax, or CPA advice.*
> - *Runs 100% locally in SQLite. Zero telemetry, zero cloud uploads.*

## Stack & Architecture
- **Runtime:** Node.js `v24.16.0` pure ESM (`"type": "module"`)
- **Dependencies:** **Zero** external runtime or dev npm dependencies
- **Built-ins:** `node:sqlite` (`DatabaseSync` + WAL), `node:crypto`, `node:http`, `node:readline`, `node:test`
- **Money Model:** Integer cents only (`USD`, `EUR`, `GBP`, `INR`, `CAD`) with `TAX` (VAT/GST) strictly separated from freight charges

## 60-Second Quickstart
```sh
# 1. Verify Node.js v24.16.0+
node --version

# 2. Run the built-in test suite
node --test

# 3. Start the local server (port 4310)
node src/server.js
```
Open `http://127.0.0.1:4310` and click **Start Demo** (`SAMPLE — DEMO DATA`) to test all 14 audit rules without uploading production data.

## Core Capabilities
- **14 Deterministic Audit Rules:**
  - Duplicates: `DUP-001`, `DUP-002`
  - Parcel: `PAR-RATE`, `PAR-MBG`, `PAR-DIM`
  - Accessorials: `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH`
  - 3PL Fulfillment: `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`
  - LTL Freight: `LTL-REWT`, `LTL-CLSS`
- **Claim-Window Alerts (`WIN-ALERT`):** Enriches findings with `EXPIRED`, `CRITICAL`, `URGENT`, `SOON`, `OPEN` buckets.
- **Dirty CSV & UTF-16LE Mapper:** Handles BOMs, messy carrier exports, and saved vendor presets.
- **X12 EDI-210 & CLI Cron (`growth`+):** Automated parsing and scheduled alerting.
- **Dispute Packets & Reports:** Export in `csv`, `md`, `html`, and `json`.

## CLI & Backups
```sh
node bin/cli.js --help
freightparity backup --out ./backups/freightparity-daily.sqlite   # Uses SQLite VACUUM INTO
```

## Honest Limitations
- **No PDF/image OCR** — requires CSV (or X12 EDI-210 on `growth`+).
- **No carrier/3PL portal scrapers** — you export invoices and submit dispute packets manually.

## Documentation
- [User Guide](docs/USER_GUIDE.md) — Quickstart, dirty CSV/UTF-16LE mapping, baselines, CLI
- [Deployment Guide](docs/DEPLOYMENT.md) — **$0/mo student path**, Render paid-disk warning, `VACUUM INTO` backups, Ed25519 keygen
- [Pricing & Revenue Model](docs/PRICING_AND_REVENUE_MODEL.md) — Flat-fee tiers (`$0`–`$99/mo` + `$349` one-time Audit Pack `[Assumption]`), Dodo Payments MoR (UPI & global tax)
- [Brand & Copy](docs/BRAND_AND_COPY.md) — Positioning, messaging, claim guardrails
- [Outbound Playbook](docs/OUTBOUND_PLAYBOOK.md) — `$0/mo` organic LinkedIn, Upwork & Reddit playbooks
- [SEO & Content Plan](docs/SEO_AND_CONTENT_PLAN.md) — `$0/mo` mini-tools & operator content clusters
- [Legal Templates](docs/LEGAL_TEMPLATES.md) — Draft Terms, Privacy & Refund templates (not legal advice)
