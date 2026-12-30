# A06 Niche Evaluation: Field-Service Contractor License, COI & OSHA Credential Expiration Vault

**Evaluator ID:** A06  
**Evaluation Date:** December 28, 2026  
**Target Stack Constraint:** Self-contained, zero-runtime-dependency Node.js v24 + SQLite + Web UI + CLI product ready for immediate monetization  
**Overall Score:** **67 / 100** — *Viable with a Sharp Wedge (Commercial Subcontractor & Trade-Shop Pre-Dispatch Vault); Not Recommended as a Generic COI-Chasing SaaS*

---

## 1. Executive Summary & Verdict

Field-service contractors (HVAC, electrical, plumbing, roofing, commercial maintenance, and small general contractors) suffer acute, recurring operational and financial risk from lapsed trade licenses, expired Certificates of Insurance (COIs), missing policy endorsements, and out-of-date OSHA 10/30 or specialty safety cards. However, the pure **"GC chasing subcontractor COIs"** market is already contested by well-funded cloud platforms (`TrustLayer`, `Jones`, `myCOI`, `Billy`, `bcs`) whose primary differentiators are cloud AI OCR parsing of ACORD 25 PDFs, automated broker/vendor email chasing, and ERP integrations (`Procore`, property management suites).

Where a **zero-dependency Node.js v24 + SQLite + Web UI + CLI** product *does* win is an adjacent, underserved wedge: **the Internal "Dispatch-Readiness & Bid-Packet Compliance Vault" for 5–50 person trade contractors and FSM users (e.g., `Jobber` shops)** who need to track *their own* technicians' multi-jurisdiction licenses, CEUs, OSHA/EPA cards, fleet/company COIs, *and* a smaller roster of 1099/subcontractor COIs in one deterministic, auditable ledger—without paying enterprise minimums or fighting bloated vendor portals.

---

## 2. Competitive Landscape & Pricing Analysis

Evidence below is drawn from live search results (December 28, 2026). All three leading COI platforms use custom quote-based pricing rather than fully transparent public rate cards (`coitracker.co`, `forsured.ai`).

| Competitor | Primary Target Segment | Core Positioning & Capabilities | Pricing Model & SMB Friction |
| :--- | :--- | :--- | :--- |
| **TrustLayer** (`trustlayer.io`) | Mid-market to growing SMBs | AI smart requirements, OCR document parsing, collaborative workflows between risk teams, vendors, and brokers; no-login document uploads (`trustlayer.io`, `getbcs.com`). | Custom-quoted `Starter`, `Pro`, `Complete` tiers; search sources note lower tiers / free capacity up to a limited vendor count (e.g., ~50 vendors) (`trustlayer.io`, `coitracker.co`). |
| **Jones / GetJones** (`getjones.com`) | Commercial real estate (CRE) & General Contractors | Software + expert-backed auditing/concierge service (*Jones Operator*) that actively chases insurance agents and fixes bad COIs; bi-directional construction/CRE ERP integrations (`getjones.com`, `billyforinsurance.com`). | Quoted annually per record/vendor or bundled into software-plus-concierge packages; geared toward organizations with steady compliance budgets (`getjones.com`, `coitracker.co`). |
| **myCOI** (+ *illumend* AI) | Mid-market to Enterprise | Legacy industry leader focused on deep compliance auditing backed by insurance professionals and automated workflows (`trustlayer.io`, `busynessprofile.com`). | Custom-quoted enterprise volume; historically enforces higher minimum incoming certificate thresholds, making it cost-prohibitive for smaller SMBs (`trustlayer.io`). |
| **bcs** (`getbcs.com`) & **Billy** (`billyforinsurance.com`) | SMBs & Construction (Procore ecosystem) | SMB-friendly COI tracking; `Billy` specializes in construction/Procore workflows (`billyforinsurance.com`, `coitracker.co`). | Positioned as more transparent/accessible per-vendor alternatives to legacy enterprise tools (`coitracker.co`). |
| **COI File** (`coifile.com`) | Small businesses | Lightweight COI tracking (`coifile.com`). | Lightweight SMB tiering (exact pricing not returned in search output). |
| **ExpiryKeeper** (`expirykeeper.com`) & **SkillSignal** (`skillsignal.com`) | Small contractors & safety managers | Construction document expiry monitoring, employee e-wallets for OSHA cards, automated text/email reminders (`expirykeeper.com`, `skillsignal.com`). | Point-solution SaaS for safety/license expiry; separate from full ACORD COI policy-limit auditing. |
| **Jobber** (`fieldpulse.com`) | Small residential/commercial field service | Scheduling, quoting, invoicing, client comms; **lacks deep native compliance tracking** for multi-state trade licenses, CEUs, or automated OSHA/COI alerts (users rely on custom fields/workarounds). | Add-on gap: SMBs must bolt on external trackers or spreadsheets. |
| **ServiceTitan** (`servicetitan.com`, `fieldpulse.com`) | Scaling/large residential & commercial trades | Robust employee profiles, pricebooks, and dispatch; **overly complex and prohibitively expensive for smaller contractors**, and optimized for service dispatch rather than construction compliance prequalification (`fieldpulse.com`, `youtube.com`). | High enterprise/mid-market seat & implementation cost. |

---

## 3. Verified SMB Contractor Pain Points

Search results across contractor compliance and field-service comparisons highlight four primary pain points:

1. **High Cost of Lapsed Credentials:** An expired trade license, missing business permit, or unverified OSHA 10/30 card can trigger immediate job-site shutdowns, regulatory fines, voided insurance policies, or disqualification from commercial bids (`expirykeeper.com`, `skillsignal.com`).
2. **Multi-Jurisdiction Licensing Complexity:** Contractors working across city, county, and state lines must track distinct licensing boards, renewal cycles, bond requirements, and Continuing Education Units (CEUs)—which breaks down quickly in spreadsheets or sticky notes (`expirykeeper.com`).
3. **"Blind Dispatch" Liability:** Dispatching a technician whose specialty certification or state license has quietly lapsed exposes the company to legal liability and non-coverage if an on-site incident occurs (`expirykeeper.com`, `ideagen.com`).
4. **Subcontractor & Broker Friction:** Heavy enterprise portals force local subcontractors to create logins or pay fees, delaying onboarding; conversely, tracking seasonal/1099 subs manually becomes a full-time administrative burden (`getbcs.com`).

---

## 4. Scorecard Breakdown (67 / 100)

| Criterion | Score | Max | Rationale |
| :--- | :---: | :---: | :--- |
| **Pain / Urgency** | **16** | 20 | Lapsed licenses, COIs, or OSHA cards cause concrete business stoppage (site shutdowns, failed commercial bids, insurance audit exposure). Urgency is highest for 5–50 person commercial/mixed trades and lowest for 1–2 truck residential-only operators. |
| **Low Saturation** | **12** | 20 | Moderately crowded in cloud COI-chasing (`TrustLayer`, `Jones`, `myCOI`, `Billy`, `bcs`, `COI File`) and safety e-wallets (`ExpiryKeeper`, `SkillSignal`). Low saturation specifically in **unified, zero-bloat local/single-tenant compliance vaults** combining *trade licenses + CEUs + COIs + OSHA cards + dispatch gating* for `Jobber`-tier shops. |
| **Willingness to Pay (WTP)** | **14** | 20 | Commercial contractors understand the downside of losing a bid or failing a workers' comp audit. However, small shops resist yet another high per-seat cloud SaaS, and `TrustLayer` offers low-end/free capacity up to ~50 vendors (`coitracker.co`). *[Estimate/Assumption]* A flat-rate annual license or self-hosted/local bundle (\$299–\$599/yr or \$49–\$99/mo per company) is far easier to close than per-vendor enterprise contracts. |
| **Deterministic Offline Engine Fit** | **14** | 20 | **Strong fit** for the core compliance engine (Node.js v24 `node:sqlite`, deterministic expiration/CEU/limit-threshold rules, pre-dispatch crew eligibility matrix, SHA-256 document archive, HTML/PDF bid-packet generator, CLI checks). **Weakness:** Key differentiators of `TrustLayer`/`Jones`—automated AI OCR of ACORD 25 PDFs and automated outbound email/SMS chasing—require optional external APIs/SMTP relays rather than working purely offline with zero dependencies. |
| **Fast Organic GTM** | **11** | 20 | High search intent around spreadsheet replacements ("COI tracking template", "contractor license tracker"), but commercial COI keywords are heavily contested by VC-backed incumbents. Additionally, non-technical HVAC/plumbing office managers will not install raw Node.js CLI tools without a one-click installer/packaged executable or hosted deployment. |
| **TOTAL** | **67** | **100** | **Conditional Go — Build only with a sharp commercial sub / FSM-complement wedge.** |

---

## 5. Architecture Fit: Node.js v24 + SQLite + Web UI + CLI

### What Works Deterministically & Offline (Zero Dependencies)
Using Node.js v24's built-in `node:sqlite`, `node:http`, `node:crypto`, and `node:fs`:
1. **Unified Credential & Policy Schema (SQLite):**
   - Entities: `workers` (employees/techs), `subcontractors`, `company_entities`, `jurisdictions` (city/county/state), `sites_projects`.
   - Credentials: Trade licenses (with CEU hour ledgers & renewal windows), OSHA 10/30, EPA 608, DOT medical cards, and ACORD-25 COI line items (GL occurrence/aggregate, Auto, Umbrella, Workers' Comp, Additional Insured, Waiver of Subrogation).
2. **Deterministic Compliance & "Pre-Dispatch Gate" Engine:**
   - Evaluates any proposed crew + subcontractor roster against a target jurisdiction and project/GC contract requirement profile (e.g., `GL >= $1,000,000`, `Workers Comp Active`, `State Master Electrical License Active`, `OSHA 30 for Site Lead`).
   - Outputs deterministic status codes (`COMPLIANT`, `EXPIRING_30D`, `EXPIRING_7D`, `BLOCKED_EXPIRED`, `BLOCKED_UNDERINSURED`, `MISSING_ENDORSEMENT`)—eliminating "blind dispatch" risk.
3. **Immutable Local Document Vault & Audit/Bid Packet Generator:**
   - Stores attached PDFs/images locally with SHA-256 checksums, audit trails, and generates single-file printable HTML "GC Prequalification & Insurance Audit Packets" containing all active crew cards, licenses, and COIs.
4. **CLI Automation:**
   - `vault check-crew --project <id> --date <YYYY-MM-DD>` (exit code `0`/`1` for dispatch or CI/scripted cron checks).
   - `vault expiring --days 30 --format json|csv` (feeds office manager morning digest or external Jobber/QuickBooks CSV workflows).
   - `vault export-packet --project <id>` (compiles bid/audit packet).

### Honest Gaps / Constraints to Disclose
- **No Native Zero-Dependency ACORD 25 OCR:** Without external OCR/LLM APIs or native binaries, users must enter policy limits/dates via structured Web UI forms or CSV import (optional BYOK webhook/API hook can be offered, not bundled).
- **Outbound Alerts Require Credentials:** Automated email/SMS reminders require user-supplied SMTP/webhook settings or an optional lightweight SaaS relay; purely offline mode relies on Web UI dashboards, desktop/CLI digests, and `.ics` calendar exports.
- **Packaging Requirement for GTM:** To monetize non-technical field-service office admins immediately, distribute as a packaged single-command / desktop-wrapped local app (or self-hosted Docker/single-tenant SaaS) rather than asking buyers to manage `node` from a terminal.

---

## 6. Recommended Wedge & Monetization Strategy

*Note: Pricing and conversion figures in this section are `[Estimate / Assumption]` based on SMB software positioning rather than observed vendor metrics.*

1. **Positioning Wedge:** Do **not** market as "another enterprise COI tracker like myCOI/Jones." Position as **"The Zero-Bloat Pre-Dispatch & Bid-Packet Compliance Vault for 5–50 Person Trade Contractors"**—explicitly complementing `Jobber` / `Housecall Pro` / `QuickBooks` users who outgrew spreadsheets but refuse `$500+/mo` enterprise compliance suites.
2. **Pricing Structure (`[Estimate / Assumption]`):**
   - **Pro Vault (Single-Company Local/Self-Hosted License):** `$299/year` or `$39/month` flat fee (unlimited technicians, licenses, OSHA cards, and up to 50 subs—under-cutting per-seat FSM add-ons and enterprise minimums).
   - **GC / Multi-Branch Tier:** `$79/month` (unlimited subcontractor rosters, project requirement templates, CSV/webhook sync).
3. **Fastest Organic Acquisition Channels:**
   - Free downloadable **ACORD-25 & Multi-State Trade License Expiry Checklist + `.ics` Generator** targeting `Jobber` community groups, trade subreddits (`r/HVAC`, `r/electricians`, `r/Plumbing`), and commercial insurance brokers (who can gift or refer the vault to contractor clients to reduce last-minute COI emergency requests).

---

## 7. Sources Cited
- `trustlayer.io` — TrustLayer platform overview, AI smart requirements, OCR, Starter/Pro/Complete tiers.
- `getjones.com` — Jones (GetJones) CRE & GC focus, ERP integrations, Jones Operator concierge service.
- `busynessprofile.com` — myCOI & illumend AI mid-market/enterprise positioning.
- `coitracker.co` — Comparison of TrustLayer, Jones, myCOI, bcs, and Billy pricing models (custom quotes, volume minimums, ~50-vendor low/free tier reference).
- `forsured.ai` — Enterprise COI endorsement auditing and custom quote structure.
- `getbcs.com` & `billyforinsurance.com` & `coifile.com` — SMB-focused COI tracking alternatives and no-login upload workflows.
- `expirykeeper.com`, `skillsignal.com`, `ideagen.com` — Contractor pain points (lapsed licenses, OSHA 10/30 tracking, multi-jurisdiction renewal cycles, blind dispatch risk).
- `fieldpulse.com`, `servicetitan.com`, `youtube.com` — Jobber vs. ServiceTitan compliance gaps and SMB cost/complexity trade-offs.
