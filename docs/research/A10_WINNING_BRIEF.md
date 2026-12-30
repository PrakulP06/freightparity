# A10 — Niche Selection Board Winning Brief

**Date:** December 28, 2026  
**Author:** Agent A10, Chair of the Niche Selection Board  
**Inputs Reviewed:** Full research dossiers [A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md) through [A09](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md) + targeted product-name collision web searches (Dec 28, 2026)  
**Target Stack:** Self-contained, zero-runtime-dependency **Node.js v24** (`node:sqlite`, `node:http`, `node:crypto`, `node:fs`, `node:util` `parseArgs`) + Local Web UI + CLI  
**Mandatory Exclusions:** Zero overlap with `website-privacy-auditor` and `opportunity-radar`  
**Epistemic Standard:** Cited figures reflect exact benchmarks recorded in A01–A09 (with original source domains noted where present in those files). All board scores, projections, pricing tiers, ACV/churn figures, and ROI scenarios are explicitly tagged **`[Estimate]`**, **`[Assumption]`**, or **`[Illustrative Estimate]`**. Informal web-search brand checks are **not** formal USPTO/EUIPO legal trademark clearance.

---

## 1. Board Decision (No Hedging)

- **Winning Niche ID:** `N1-FREIGHT-3PL-AUDIT`
- **Winning Niche:** **Flat-Fee, Local-First 3PL Fulfillment + LTL Freight + Small-Parcel Rate-Card Reconciliation & Claim-Window Audit** (synthesizing [A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md) with [A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md) Finance-Ops Reconciliation demand, [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md) ACV/packaging findings, and [A09](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md) fractional-CFO/audit-pack GTM).
- **Product Name:** **FreightParity** *(CLI binary: `freightparity`)*
- **Tagline:** *"Stop paying 35%–50% contingency to audit your own freight. Reconcile 3PL, LTL, and parcel invoices locally—and keep 100% of every recovered dollar."*
- **Decision Score:** **78 / 100** (**+6 points** over #2 EU AI Act Art. 50 at 72/100; **+9 points** over #3 Nonprofit Grants at 69/100; **+10 points** over #4 Contractor COI at 68/100; **+27 points** over disqualified EAA/WCAG at 51/100).

> **Why ONE Clear Winner Beats Runner-Ups:** FreightParity is the only candidate where (1) buyers lose **real cash every billing cycle** rather than gambling on regulatory enforcement lag, (2) incumbents anchor pricing at a hated **35%–50% ongoing contingency tax**, creating massive flat-fee WTP headroom (`$2,400–$6,000+` target ACV `[Estimate]`, highest across all 5 niches per A08/A09), (3) **data sovereignty** (confidential carrier rate cards, SKU landed dims, WMS logs, customer address books) turns zero-dependency local SQLite execution into a *sales advantage*, (4) there is **zero unauthorized-practice-of-law / RDG liability**, and (5) core reconciliation is **100% deterministic math** with **0% overlap** against `website-privacy-auditor` and `opportunity-radar`.

---

## 2. Hard Disqualifier Audit (All 5 Candidate Niches)

Each candidate must pass all three mandatory board gates to remain eligible:
1. **Zero Overlap:** Distinct domain & architecture from `website-privacy-auditor` (public URL cookie/privacy scanner) and `opportunity-radar` (job/grant/RFP discovery).
2. **Zero-LLM / Zero-External-SaaS Core:** Core workflow runs deterministically offline in Node.js v24 + `node:sqlite` with no LLM API key, no headless browser, and no required third-party SaaS API.
3. **Immediately Monetizable Tangible Deliverable:** Produces a concrete, exportable artifact buyers will pay for on day one.

| Candidate Niche | Zero Overlap vs. `website-privacy-auditor` & `opportunity-radar` | Standalone Deterministic Value (No LLM / No External SaaS) | Tangible Monetizable Deliverable | Gate Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **N1: Freight, LTL & 3PL Invoice Audit** ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)) | **PASS (0% overlap)** — Internal financial & logistics CSV/EDI reconciliation. | **PASS** — Rate-card matrix math, DIM weight, duplicate detection, address-book commercial/residential lookup, WMS-vs-3PL SQL joins, LTL BOL diffs, claim-window math. *(Caveat: scanned PDF-only invoices require CSV export.)* | **PASS (Strongest)** — Quantified overcharge ledger, itemized dispute CSVs, ready-to-send Markdown/HTML carrier & 3PL credit-memo packets, expiring 7–14 / 15 / 60 / 180-day claim alerts. | **PASS** |
| **N2: EAA / WCAG 2.2 AA Accessibility** ([A04](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A04_niche_eaa_wcag.md)) | **FAIL as URL scanner** (same crawl → rule → SQLite → report loop as `website-privacy-auditor`). *Conditional only if rebuilt as repo linter + manual workbench.* | **FAIL for live WCAG 2.2 AA** — Pure Node.js without Chromium/Playwright/`axe-core` cannot evaluate computed CSS contrast, `24×24px` target sizes (SC 2.5.8), focus obscuration (SC 2.4.11), or JS-hydrated checkouts. Automated checks already miss 60%–70% of issues (A04). | **PASS (Weak on Pivot)** — Manual audit log + localized EN 301 549 / BFSG accessibility statement. | **DISQUALIFIED** *(as URL scanner)* |
| **N3: EU AI Act Art. 50 Transparency** ([A05](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A05_niche_ai_act_art50.md)) | **PASS with strict scope guard** — Repo manifest scan + local ledger are distinct, *but* live endpoint scanning (`/.well-known/ai-transparency.json` + chatbot banners via `fetch`) borders `website-privacy-auditor` patterns. | **PASS (with C2PA caveat)** — Repo AI-SDK scan, template generator, SQLite log, and non-cryptographic binary header *presence* checks (A02). Cryptographic C2PA signature verification requires external binaries (`c2patool`, A05). | **PASS** — Exportable Article 50 Readiness Dossier, disclosure snippets, vendor attestation log *(must carry RDG / non-legal-advice disclaimers)*. | **PASS** *(conditional guard)* |
| **N4: Contractor License, COI & OSHA Vault** ([A06](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A06_niche_contractor_compliance.md)) | **PASS (0% overlap)** — Internal workforce/vendor credential & insurance ledger. | **PASS (with OCR/SMTP caveat)** — Deterministic pre-dispatch crew eligibility gate, CEU tracking, policy limit checks, SHA-256 vault. *Missing offline:* ACORD-25 PDF OCR parsing & outbound broker SMS/email chasing (core incumbent features). | **PASS** — `COMPLIANT`/`BLOCKED_*` crew matrix, printable GC Prequalification & Insurance Audit Bid Packet, `.ics` expiry calendar export. | **PASS** |
| **N5: Nonprofit Post-Award Grant Ledger** ([A07](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A07_niche_nonprofit_grants.md)) | **PASS (0% overlap)** — Strictly **post-award** accounting; zero grant discovery/prospecting (zero overlap with `opportunity-radar`). | **PASS** — Idempotent QuickBooks/Xero & payroll CSV import, row-hash reclassification diffs, COA-to-grant mapping, effective-dated split-payroll rules summing to 100%, burn-rate math. | **PASS** — Grantor Budget-to-Actual report packets, GL Reclassification Diff audit schedule, Split-Payroll journal, burn-rate alert matrix. | **PASS** |

---

## 3. Weighted 100-Point Board Decision Matrix

Weights: **20 points each × 5 criteria = 100 points total.** Scores below reconcile conflicts across A03–A09 honestly rather than averaging blindly.

| Candidate Niche | Pain / Urgency (/20) | Low Saturation (/20) | WTP & Direct ROI (/20) | Self-Contained Deterministic Fit (/20) | Fast Organic GTM (/20) | **Board Total (/100)** | Gate & Rank |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **N1: Freight, LTL & 3PL Invoice Audit** ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md), [A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md)) | **17** | **13** | **18** | **16** | **14** | **78** | **#1 WINNER** |
| **N3: EU AI Act Art. 50 Workbench** ([A05](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A05_niche_ai_act_art50.md), [A02](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A02_regulatory_drivers_2026.md)) | **16** | **10** | **12** | **17** | **17** | **72** | #2 Runner-Up |
| **N5: Nonprofit Post-Award Grant Ledger** ([A07](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A07_niche_nonprofit_grants.md)) | **15** | **14** | **12** | **17** | **11** | **69** | #3 |
| **N4: Contractor COI & License Vault** ([A06](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A06_niche_contractor_compliance.md)) | **16** | **11** | **14** | **14** | **13** | **68** | #4 |
| **N2: EAA / WCAG 2.2 AA Accessibility** ([A04](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A04_niche_eaa_wcag.md)) | **16** | **7** | **11** | **8** | **9** | **51** | #5 **DISQUALIFIED** *(URL scanner)* |

### Cross-Agent Conflict Reconciliation (Board Chair Notes)

1. **Why A08 picked Contractor COI (#1) while the Board ranks it #4 (68/100):**  
   A08 favored Contractor COI for speed (`1–3 wks` `[Estimate]`), low churn (`1.5%–3.0%/mo` `[Estimate]`), and US Stripe economics, assuming `$99–$249/mo` tiers (`$1,200–$3,600` ACV `[Estimate]`). However, A08's own `[S2]` benchmark table records **BCS free up to 25 vendors** and `~$1–$2/vendor/mo` pricing, and A06 documented **TrustLayer low/free capacity (~50 vendors)**, non-technical HVAC/plumbing office admins refusing raw CLI tools, a `$299–$599/yr` realistic small-shop ceiling, and the absence of ACORD-25 OCR & outbound SMS/email chasing in pure zero-dep Node.js. Reconciling A06 + A08 honestly trims Saturation (`11/20`), WTP (`14/20`), and Deterministic Fit (`14/20`).
2. **Why A09 picked EU AI Act Art. 50 (#1 for first 5 customers in 2–3 wks) while the Board ranks it #2 (72/100):**  
   A09 is right that Art. 50(2)'s expired Dec 2, 2026 grace period plus externally observable chatbot/`ai-transparency.json`/repo hooks makes it the **fastest cold-outreach sprint** (`17/20` GTM). *But* A05 verified heavy low-end price compression (**ActScope** free risk classifier + `€39/mo` Starter; **SetAIComply** free snapshot + `€39/mo` Starter; **ComplianceHive** free-to-start pay-per-tool), **A08 flagged `4.0%–7.0%/mo` "check-the-box and churn" risk `[Estimate]`**, A05 flagged **German RDG / unauthorized-practice-of-law exposure**, and pure Node.js cannot cryptographically verify C2PA signatures. Fast initial sprint ≠ best durable, high-ACV business.
3. **Why FreightParity climbs from A03's 75/100 to Board 78/100:**  
   Evaluating A03 in isolation missed two reinforcing findings surfaced later: (a) **A01** confirmed fractional CFOs/finance-ops command **`$150–$300+/hr`** and actively seek local-first **Finance-Ops Reconciliation & Leakage Appliances** (boosting WTP from `17 → 18/20`), (b) **A08** confirmed Freight/3PL Audit yields the **highest target ACV (`$2,400–$6,000+` `[Estimate]`)** and **one-time Paid Historical Audit Pack (`$299–$499` `[Estimate]`) + flat monthly tier** outperforms slow `15%–50%` contingency billing, and (c) **A09** highlighted that **selling Consultant Licenses directly to fractional e-com CFOs** bypasses the 3–9 month formal partner ramp (lifting GTM from `13 → 14/20`), while keeping **Low Saturation strictly honest at `13/20`** because generic "parcel audit software" remains crowded.
4. **Why A02 vs. A05 differed on C2PA:**  
   A02 correctly noted pure Node.js can parse PNG/JPEG/MP4 binary header *presence* (unverified tags like `caBX`/`APP11`/XMP), whereas A05 correctly noted *cryptographic signature validation* requires external binaries (`c2patool`). That distinction is preserved in our Disqualifier Audit above.
5. **Out-of-Scope Addendum — DORA RoI & NIS2 Vendor-Side Workbench ([A02](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A02_regulatory_drivers_2026.md) #1):**  
   A02 flagged **DORA Register-of-Information & NIS2 Art. 21(2)(d) Vendor-Side Readiness** (estimated WTP `€99–€299/mo` `[Estimate]`) as a sharp late-2026 EU procurement gatekeeper (driven by enterprise buyers' `≥€10M/2%` or `≥€7M/1.4%` NIS2 fines + executive personal bans, and DORA's `1%` daily global turnover CTTP penalty). Because it was **not** among the 5 deeply researched competitor niches (A03–A07), it is excluded from the 5-row decision matrix above and recommended as a **separate Phase-2 Venture Studio research candidate** once FreightParity ships.

---

## 4. Winning Product Specification: **FreightParity**

### 4.1 Brand & Trademark Check (Informal Search — Dec 28, 2026)
- **Selected Name:** **FreightParity** (repo/package: `freightparity`)
- **Informal Web-Search Check:** Queries on `"FreightParity"` and `"freightparity.com"` returned **no widely recognized or major commercial logistics/audit software platform** (nor an active indexed site on `freightparity.com`). Rejected alternatives after search collisions:
  - *DockLedger* — active iOS app + `dockledgerfreight.com` collision.
  - *DockRecon* — existing enterprise 3-way PO/GRN/Invoice architecture concept.
  - *TallyDock* — active AI workflow company (`tallydock.co`).
  - *FreightClaw* — active freight brokerage AI OS (`freightclaw.io`).
  - *TariffTally* — active energy-market analytics app.
  - *TareGuard* — registered domain + Panasonic Arauno toilet-rim feature collision.
- **Legal Caveat:** Because `"freight parity"` is an established commodity-pricing term, consult trademark counsel for formal USPTO/EUIPO Class 9/42 clearance before filing. If a more coined/fanciful mark is desired during trademark registration, fallback uncollided candidates from our search are **`WaybillParity`** or **`PalletParity`**.

### 4.2 Target ICP (Ideal Customer Profile)

| Tier | Segment | Firmographics / Role | Why They Buy Immediately |
| :--- | :--- | :--- | :--- |
| **Primary ICP (Direct Ops)** | **Mid-size DTC e-commerce brands & wholesale distributors** | **\$2M–\$30M annual revenue**, **\$15k–\$150k+/mo** combined parcel + LTL + 3PL spend, using 1–3 third-party warehouses/3PLs and Shopify/ShipStation/WMS + UPS/FedEx/LTL carriers; COO, VP Ops, Supply-Chain Manager, or Controller. | Bleeding margin from 3PL pick/pack/storage errors, LTL re-weighs/accessorials, and parcel rate drift; hate paying 35%–50% ongoing contingency to parcel-only auditors; refuse to upload contracted rate cards to unknown cloud startups. |
| **High-Leverage ICP (Multi-Workspace Buyer)** | **Fractional e-commerce CFOs & independent supply-chain/freight consultants** | Earning **\$150–\$300+/hr** or **\$3k–\$8k+/mo** retainers ([A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md)); auditing 5–20 client brands on Excel today. *(Never target 3PLs to audit their own billing!)* | One purchase pays for itself in the **first 2 hours of a single client engagement**—replaces brittle spreadsheets, protects client CSV confidentiality on local laptop, and generates branded client-ready dispute dossiers. |

### 4.3 Core Problem (Grounded in Search-Verified Benchmarks)
- **Parcel Billing & Service Errors:** Industry sources cited by audit platforms in [A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md) report **~5%–11% of commercial parcels** contain a billable error or service failure (DIM miscalculations such as 139 divisor applied to wrong box dims, incorrect residential vs. commercial surcharges, unauthorized accessorials, duplicate invoices, contracted discount-tier drift).
- **LTL Freight Margin Bleed:** Post-invoice **re-weighs and NMFC re-classifications** weeks after delivery, plus unverified **accessorials** (liftgate, residential delivery on commercial dock, limited access, inside delivery, address correction).
- **3PL Warehousing & Fulfillment Mismatches:** Storage overreaches (billing pallet/cubic slots after stock exited or wrong tier), double-picked kits/bundles, multi-item pick fees on single-item orders, unapproved ad-hoc receiving labor, and ghost VAS fees (labeling/inserts never performed).
- **Hard Forfeiture Cliffs:** Missed review windows forfeit recovery permanently—**7–14 days** before paying 3PL net invoices; **~15 calendar days** from invoice date for eligible UPS/FedEx Money-Back Guarantee late-delivery refunds (where not waived by contract); **~60 days** for domestic loss/damage; up to **180 days** for parcel billing overcharge disputes (subject to carrier terms, [A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)).
- **The Contingency Tax:** Incumbents (**Share A Refund** ~50%, **LateShipment.com** ~35%, **71lbs** ~35%–50%) tax shippers indefinitely on recovered overcharges while ignoring 3PL WMS-to-invoice reconciliation and LTL BOL diffs ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)).

### 4.4 Exact Core Engine (100% Zero-Dependency Node.js v24 + `node:sqlite`)

**No LLM API key, no external SaaS, no Chromium, no runtime npm packages.** Uses native Node.js v24 modules (`node:sqlite` `DatabaseSync`, `node:http`, `node:crypto`, `node:fs`, `node:util` `parseArgs`, `node:path`).

#### A. Supported User-Uploaded Input Formats (with Saved Column-Mapping Presets)
1. **CSV / TSV / JSON** exports (RFC-4180 parser handling quoted commas, BOMs, CRLF, currency strings, and multi-header skipping), plus **EDI-210** (X12 Freight Details and Invoice) segment parser (`ISA`/`ST`/`B3`/`N1`/`LX`/`L0`/`L1`/`L7`/`SE`) for carrier/LTL invoices.
2. **Pre-Shipped Mapping Templates:** UPS Billing Center CSV, FedEx Billing Online CSV, Shopify Order/Fulfillment Export CSV, ShipStation Shipment Export CSV, Generic 3PL Invoice + WMS Pick/Storage Snapshot CSV, and Standard LTL BOL / Carrier Invoice CSV. Custom column maps save in SQLite per vendor so month 2 takes `<60 seconds`.

#### B. SQLite Schema (`node:sqlite`, single portable `.sqlite` file per workspace)
- `workspaces` (multi-client isolation for consultants/fractional CFOs; optional white-label brand header/logo)
- `vendors` (3PLs, parcel carriers, LTL carriers + dispute window rules: `7/14/15/60/180` days + net payment terms)
- `rate_cards` & `rate_card_tiers` (base rate by carrier/service/zone/weight, contracted discount %, minimum charge, fuel surcharge table by effective date, approved accessorial fee schedule)
- `sku_master` (SKU, carton L×W×H in/cm, actual weight lb/kg, kit/bundle BOM child count, cubic-ft/pallet-slot factor, effective dates)
- `address_book` (normalized postal/street hash → `COMMERCIAL_DOCK` | `RESIDENTIAL` | `LIMITED_ACCESS` | `UNKNOWN`, `has_liftgate_required`, verification source)
- `wms_orders` & `wms_order_lines` & `storage_snapshots` (ground-truth order IDs, timestamps, scan counts, shipped dims/weights, daily/monthly pallet/bin counts)
- `ltl_bols` (original BOL #, PRO #, signed weight, NMFC code/class, pallet count, authorized accessorial flags)
- `invoices` & `invoice_lines` (SHA-256 idempotency hash per line to prevent double-import; invoice date, due date, tracking/PRO/order ref, billed service, zone, billed weight/dims, accessorial code, billed amount, credit status)
- `audit_findings` (rule code, severity, `expected_amount`, `billed_amount`, `variance_amount`, evidence JSON, `claim_deadline_date`, `days_remaining`, disposition: `OPEN` | `DISPUTED` | `CREDITED` | `REJECTED` | `WAIVED`)
- `dispute_packets` (frozen SHA-256 snapshot of grouped findings, generated CSV/MD/HTML packet path, submitted date, recovered credit amount)

#### C. Deterministic Math & Audit Rules Engine (9 Core Rule Modules)
1. **Idempotent Duplicate & Double-Bill Check (`DUP-001/002`):** Exact and fuzzy composite-key checks across invoice imports (`carrier + tracking_or_pro + charge_code + billed_amount`, and 3PL `order_id + fee_type + sku + qty`) across overlapping billing periods.
2. **Parcel Base Rate-Card & Discount-Tier Verification (`PAR-RATE`):** Zone/service/billable-weight matrix lookup against effective-dated contracted discounts, minimum-charge floors, and fuel-surcharge `%` schedules; flags any line where `billed - expected > $0.05` (configurable tolerance).
3. **DIM Weight & SKU Box-Master Reconciliation (`PAR-DIM`):** Computes `Math.ceil((L * W * H) / divisor)` (configurable per carrier/contract, e.g., `139` domestic or `166` retail) against `sku_master` box dims + actual scale weight (`billable_wt = max(actual_wt, dim_wt)`), catching carrier dimension laser-scan inflation or wrong divisor application.
4. **Address-Master & Accessorial Guard (`ACC-RESI`, `ACC-LIFT`, `ACC-AUTH`):** Normalizes shipping/receiving addresses and joins against `address_book` to flag Residential surcharges billed on `COMMERCIAL_DOCK` addresses, Liftgate/Limited Access/Inside Delivery charges lacking BOL authorization, and unapproved/contract-excluded accessorial codes.
5. **3PL Pick-Pack & Kit Double-Count Reconciliation (`3PL-PICK`, `3PL-KIT`):** SQL joins `wms_orders` (true line count, unit count, single-SKU vs. multi-SKU order flags, bundle/kit BOM rules) against `invoice_lines` to flag single-item orders billed as multi-pick, kits double-counted as parent + components, cancelled orders billed as shipped, and rate-schedule mismatches.
6. **3PL Storage & Ghost VAS Auditor (`3PL-STOR`, `3PL-VAS`):** Reconciles billed pallet/bin/cubic-foot slots against `storage_snapshots` effective dates (catching stock billed post-exit or above contracted tier) and flags receiving labor / labeling / insert / kitting VAS charges missing matching WMS work-order IDs.
7. **LTL BOL-vs-Invoice Re-Weigh & NMFC Class Diff (`LTL-REWT`, `LTL-CLSS`):** Calculates cubic density (`weight_lb / ((L_in * W_in * H_in) / 1728)`) and compares billed PRO weight/NMFC class against original signed `ltl_bols`, quantifying exact dollar delta from re-weighs and re-classifications.
8. **Claim-Window Cliff & Forfeiture Engine (`WIN-ALERT`):** Computes `deadline = invoice_date + vendor_window_days` (`7–14` 3PL pre-pay, `15` MBG, `60` loss/damage, `180` parcel overcharge — editable per contract), ranks open recoverable dollars by `days_remaining` urgency buckets (`<=3d CRITICAL`, `<=7d URGENT`, `<=14d SOON`, `>14d OPEN`), and totals forfeited dollars avoided.
9. **Recovery & ROI Ledger (`REC-TRACK`):** Tracks dispute lifecycle (`OPEN → DISPUTED → CREDITED`) so buyers see **actual dollars recovered vs. flat subscription cost** and vendor error rate trendlines by month.

#### D. CLI + Local Web UI + Tangible Deliverables
- **CLI (`freightparity`):**
  - `init <workspace>` — create isolated local SQLite DB
  - `import-rates|import-skus|import-addresses|import-wms|import-bols|import-invoice --preset <name> <file>`
  - `audit --tolerance 0.05 --window-alerts` (exits `1` if `CRITICAL` disputes expire within configurable threshold—scriptable for weekly cron!)
  - `report --format html|md|csv|json --out ./exports/`
  - `export-disputes --vendor <id> --group-by invoice|rule --format csv|html|md`
  - `serve --port 4310` (launches local drag-and-drop Web UI in browser)
- **Local Web UI (`node:http` + vanilla HTML/CSS/JS, zero build step):**
  - Drag-and-drop CSV/TSV/EDI-210 importer with interactive column mapper & saved templates
  - Discrepancy Workbench (filter by rule, vendor, SKU, min dollar delta, dispute status)
  - Expiring Claim-Window Countdown Dashboard (preventing 7–14 / 15 / 180-day forfeiture)
  - One-click Printable **Credit-Memo / Carrier Dispute Packet** (HTML print-to-PDF, CSV line-item annex, ready-to-paste dispute email draft)
  - Recovery ROI Tracker & Consultant Workspace Switcher (with custom white-label header/logo on Pro/Agency tier)
- **Packaging Note (Heeding A03 & A09):** Ship both `npx freightparity` / CLI **and** a double-clickable single-command local launcher script/binary wrapper that opens `http://localhost:4310` automatically so non-technical ops managers never have to memorize CLI flags.

#### E. Honest Technical Scope Boundaries (Zero Bluffing)
- **Structured exports only (no built-in OCR):** Small regional 3PLs/LTL carriers that only send scanned image PDFs require downloading CSV/XLS from the carrier/accounting portal (or pre-converting externally). Never claim native zero-dependency PDF OCR.
- **Dispute packets, not portal auto-filing:** Generates itemized dispute packets and credit-memo evidence lists rather than maintaining brittle OAuth/scraper bots for 50+ carrier portals.
- **MBG waiver awareness:** Users toggle whether their UPS/FedEx contract waives late-delivery Money-Back Guarantees during onboarding so FreightParity never exaggerates unclaimable refunds.

---

## 5. Monetization, 3 Pricing Tiers & Payment Infrastructure `[Estimate / Assumption]`

*(Pricing anchored against A03's observed `35%–50%` contingency incumbents and A08's ACV/payment-rail findings. Illustrative unit economics: a shipper spending `$40,000/mo` with a conservative `2%–4%` catchable billing error rate `[Illustrative Estimate]` leaks **`$800–$1,600/mo`**, paying `$280–$800/mo` indefinitely to contingency auditors—versus keeping 100% below.)*

**Payment Rail:** **Stripe** (`2.9% + $0.30` base + `~0.7%` Billing per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)) for US-centric SMB/DTC/3PL sales; add **Paddle MoR** (`5% + $0.50`) only when EU/global sales scale. *(Do **not** use Lemon Squeezy for new greenfield stores in late 2026 per A08.)*

| Tier / Offer | Price `[Estimate]` | Included Scope | Target Buyer & Conversion Role |
| :--- | :--- | :--- | :--- |
| **Tier 1: Ops Starter** *(Flat Monthly)* | **\$199/month** *(or **\$1,790/yr** — save 25%)* | 1 company workspace; unlimited local audits; up to 3 active vendors/3PLs/carriers; all 9 deterministic audit rules; claim-window alerts; CSV/MD/HTML dispute packet export. | **Core SMB tier** (`$2M–$15M` DTC/distributor); pays for itself by catching 1–2 LTL re-classes or 3PL billing bugs per month. |
| **Tier 2: Growth Multi-Site** *(Flat Monthly)* | **\$349/month** *(or **\$3,190/yr**)* | 1 company (up to 3 entities/warehouses); unlimited 3PLs/carriers; EDI-210 parser; automated CLI cron exit-code alerts; SKU/BOM kit reconciliation; historical trend & recovery ROI ledger. | High-volume shippers (`$15M–$30M+`) running multi-3PL networks + parcel + LTL freight. |
| **Tier 3: Consultant / Fractional CFO Agency** *(White-Label)* | **\$599/month** *(or **\$5,490/yr**)* | **Unlimited isolated client SQLite workspaces**; white-label branded HTML/PDF-print dispute & executive audit dossiers; client preset library; batch CLI runner across all client folders; multi-client expiry rollup. | Fractional e-com CFOs (`$150–$300+/hr` per A01) & independent freight consultants auditing 5–20 clients—**highest ACV, fastest trust multiplier**. |
| **Optional Entry Wedge: One-Time Historical Audit Pack** | **\$349 one-time** *(credited 100% toward first annual plan within 30 days)* | Full local license for **90 days of historical invoices** (1 workspace, up to 3 vendors) + unlocked dispute packet exports + claim-window triage list. *(Optional Founder-Assisted Done-For-You CSV Mapping Add-On: **\$750 flat** for custom rate-card/3PL template setup.)* | Kills "subscription fatigue" (A08 #1 fastest-converting model); captures day-one cash & anchors upgrades to Tier 1/2/3. |

*Free Top-of-Funnel Lead Magnet (Zero Signup):* Local **"1-Month Leakage & Cliff Check"** mode (free binary/CLI run on 1 month of CSVs) prints **total dollar variance count + expiring 15/180-day count**, unlocking full line-item dispute packets on the `$349` pack or subscription.

---

## 6. Exact Differentiator vs. Incumbents

| Incumbent / Alternative | Incumbent Pricing / Model | What They Miss | **FreightParity's Edge** |
| :--- | :--- | :--- | :--- |
| **Share A Refund** (~50%), **LateShipment.com** (~35%), **71lbs** (35%–50%) | Ongoing **35%–50% contingency** of every dollar recovered forever; cloud portal access required ([A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)). | Mostly UPS/FedEx small-parcel API claims; **do not** reconcile 3PL WMS-vs-invoice storage/pick/pack/kit/VAS bills or LTL BOL re-weigh/NMFC diffs. | **Flat-fee (keep 100% of refunds)** + unified **3PL + LTL + Parcel** reconciliation engine on one ledger. |
| **ShipSigma / Sifted / Intelligent Audit** | Tiered SaaS / enterprise multi-modal FAP contracts geared toward large shippers (`>$1M+` freight spend per A08). | Heavy onboarding, multi-month implementation, opaque enterprise pricing, cloud data sharing. | **Zero-onboarding local app** running in `<5 minutes` on CSV/EDI-210 exports—built for `$2M–$30M` SMBs & fractional CFOs. |
| **Excel / Google Sheets** | "Free" (plus 5–10 hrs/mo of `$150–$300/hr` CFO/ops time per A01). | Silent formula breakage, no SHA-256 idempotent deduplication, fragile multi-tab BOM/kit joins, no claim-window alerts, manual dispute writing. | **Deterministic SQLite engine** with saved templates, audit trails, exact math, and one-click credit-memo dispute packets. |

---

## 7. Zero-Budget 6-Week Launch & First-5-Customers Plan `[Estimate / Assumption]`

Synthesizing [A09](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md) cold-outreach baselines (`30–50 emails/domain/day`, `3%–5%` hyper-targeted reply rate, `0.8%–1.5%` positive reply, `30%–45%` positive-to-meeting):

1. **Week 1–2 (Build MVP + Self-Serve Checkout):** Ship Node.js v24 + `node:sqlite` core with the 9 deterministic rule modules, 6 pre-built CSV presets (UPS, FedEx, Shopify, ShipStation, generic 3PL, generic LTL), localhost drag-and-drop Web UI, and Stripe Checkout (`$349` Audit Pack + `$199/$349/$599` tiers). Include a **realistic synthetic demo dataset** (30 days of fake 3PL + LTL + UPS invoices with planted `$2,840` in errors!) so prospects can click and see real output in 10 seconds before importing their own CSVs.
2. **Week 2–3 (Outbound Sprint — Intermediaries as Direct Buyers):** Send `30–40/day` hyper-targeted founder emails to **fractional e-commerce CFOs & independent supply-chain consultants** (*never* 3PL account reps!) pitching the **\$599/mo white-label workspace** or free first-client test run (*"Keep your client's rate cards on your own laptop; run 1 client month in 10 minutes"*).
3. **Week 3–6 (Direct Shipper Sprint + Communities):** Send `30–40/day` to `$2M–$30M` DTC/wholesale Ops leads with the **anti-35%–50%-contingency** pitch + **\$349 Historical Audit Pack** (*"Run our offline checker on 1 month of UPS/FedEx/3PL CSVs—pay nothing if it finds `<$500` in variance or expiring claims"*). Share sanitized teardown checklists (not spam links!) in DTC logistics Slacks, Shopify Plus ops groups, and e-commerce CFO LinkedIn threads.
4. **Month 2+ (Long-Tail Compounding):** Publish 1 BOFU guide/week targeting uncontested long-tail queries (*"3PL pick and pack invoice reconciliation template"*, *"LTL re-weigh NMFC class dispute letter"*, *"UPS 139 DIM weight audit CSV"*). Target **5 paying customers within 3–6 weeks `[Estimate]`** = **`$1,745–$2,995` upfront / `$1,000–$2,500+/mo` recurring** (highest first-5 revenue of all 5 niches per A09).

---

## 8. Key Risks & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| **Non-technical ops buyers reject terminal/CLI setup** | Ship a 1-click localhost Web UI launcher + visual drag-and-drop CSV column mapper + synthetic demo mode as the primary front door; keep CLI for power users, cron, and consultants. |
| **Messy regional 3PL PDF-only invoices** | Clearly scope v1 to CSV/TSV/JSON/EDI-210 portal exports; offer the optional **\$750 DFY CSV-mapping setup** (or guide users to download itemized portal/QuickBooks CSVs) rather than faking unreliable zero-dep PDF OCR. |
| **Trust barrier on private rate cards & CSVs** | Lean *into* the local-first architecture: *"Zero cloud uploads, zero network calls during audit, inspectable SQLite `.db` file on your machine."* Offer an offline-verified SHA-256 build checksum. |
| **Generic "parcel audit" SEO dominated by incumbents** | Never bid/compete head-on for "parcel audit software" early; own **"3PL invoice reconciliation"**, **"LTL re-weigh dispute"**, and **"keep 100% of freight refunds — no 35%–50% contingency"** messaging. |
| **Contracted rate-card nuances & waived MBGs** | Include configurable MBG waiver toggles, minimum-charge floors, fuel-surcharge effective-date tables, and dollar tolerances (`$0.05` default) so disputed findings hold up under carrier scrutiny. |

---

## 9. Source Index (From Verified Board Dossiers)

- [A01_job_market_2026.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md) — Late-2026 specialist rates (`$150–$300+/hr` fractional CFOs; `$125–$250+/hr` compliance ops; Finance-Ops Reconciliation #1 pick).
- [A02_regulatory_drivers_2026.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A02_regulatory_drivers_2026.md) — EU AI Act Art. 50 Aug 2 & Dec 2, 2026; DORA/NIS2 penalties & Phase-2 addendum; EAA & CSRD Omnibus I.
- [A03_niche_freight_audit.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md) — `75/100` raw score; 35%–50% contingency competitors (Share A Refund, LateShipment.com, 71lbs, Refund Retriever, ShipSigma, Sifted, Intelligent Audit); 5%–11% error rate; 7–14 / 15 / 60 / 180-day windows.
- [A04_niche_eaa_wcag.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A04_niche_eaa_wcag.md) — `55/100` raw score; FTC `$1M` accessiBe consent order; 30%–40% automation ceiling; zero-dep DOM/CSS mismatch & `website-privacy-auditor` overlap.
- [A05_niche_ai_act_art50.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A05_niche_ai_act_art50.md) — `71/100` raw score; ActScope/SetAIComply (`€39/mo`) & ComplianceHive (free-to-start); RDG legal disclaimers; cryptographic C2PA boundary.
- [A06_niche_contractor_compliance.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A06_niche_contractor_compliance.md) — `67/100` raw score; TrustLayer, Jones, myCOI, Billy, bcs, COI File, Jobber/ServiceTitan gaps; ACORD-25 OCR & outbound chasing caveats.
- [A07_niche_nonprofit_grants.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A07_niche_nonprofit_grants.md) — `71/100` raw score; Instrumentl (`$899–$999+/mo`), Submittable (`$10k+/yr`), Fluxx, GrantVantage; `$49–$99/mo` single-NPO cap vs. bookkeeper wedge.
- [A08_pricing_wtp_matrix.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md) — Stripe (`2.9% + $0.30` + `~0.7%` Billing) vs. Paddle MoR (`5% + $0.50`) vs. Lemon Squeezy wind-down; BCS free ≤25 vendors; ACV/churn/TTFD matrix.
- [A09_organic_gtm_channels.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A09_organic_gtm_channels.md) — Cold outreach (`30–50/day`, `3%–5%` hyper-targeted reply), SEO (`6–12 mo`), partner ramp (`3–9 mo`), and first-5-customers revenue ranking.
- **Name Collision Searches (Dec 28, 2026):** `search_web` checks confirming no major commercial freight/audit platform on `FreightParity` / `freightparity.com` (and surfacing collisions on `DockLedger`, `DockRecon`, `TallyDock`, `FreightClaw`, `TariffTally`, `TareGuard`).
