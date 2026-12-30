# Brand & Copy Guidelines — FreightParity

## 1. Positioning & Core Promise
- **Product Name:** FreightParity
- **Category:** Cloud-hosted freight, parcel, LTL & 3PL invoice audit SaaS.
- **Target Buyer:** E-commerce ops leads, 3PL warehouse managers, supply chain analysts, fractional CFOs `[Assumption]`.
- **Core Hook:** **Audit freight & 3PL bills for 0% contingency.** Traditional contingency auditors take 25%–50% `[Assumption]` of every dollar you recover; FreightParity charges a transparent flat fee (`$0`–`$99/mo` `[Assumption]`, starting at **`$20/mo`**, or **`$349` one-time** 12-month catch-up pack).

## 2. Voice & Tone
- **Operator-grade, not hype:** Speak in tracking numbers, BOLs, DIM divisors, integer cents, and claim deadlines (`EXPIRED` / `CRITICAL` / `URGENT` / `SOON` / `OPEN`).
- **Financially conservative:** Always separate `TAX` (VAT/GST/sales tax) from `FREIGHT` and `ACCESSORIAL` lines. Never inflate recoverable totals with tax lines.
- **Honest about scope:** Deterministic rule matching (`DUP-001` through `LTL-CLSS`) against user-supplied rate cards, SKUs, and WMS/BOL baselines — never promise magic AI savings.

## 3. Approved Headlines & Subheads
- **Hero Headline:** *Stop giving 35% of your freight refunds to contingency auditors.* `[Assumption]`
- **Hero Subhead:** Upload parcel, LTL, and 3PL invoices in your browser, compare them to your agreed rates, and download ready-to-send claim packets—for one simple monthly plan.
- **Trust Bar:** `Zero external npm dependencies` · `Org-isolated cloud workspaces` · `Multi-currency integer cents (USD, EUR, GBP, INR, CAD)` · `Tax lines excluded automatically`

## 4. Value Pillars (Copy Blocks)
1. **14 Deterministic Audit Rules:** Catch exact/fuzzy duplicates (`DUP-001`, `DUP-002`), parcel rate/MBG/DIM variances (`PAR-RATE`, `PAR-MBG`, `PAR-DIM`), unapproved residential/liftgate/accessorial fees (`ACC-RESI`, `ACC-LIFT`, `ACC-AUTH`), 3PL pick/kit/storage/VAS overages (`3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS`), and LTL reweigh/class jumps (`LTL-REWT`, `LTL-CLSS`).
2. **Beat Carrier Claim Windows (`WIN-ALERT`):** Track short 7–15 day `[Assumption]` parcel MBG and carrier dispute windows before credits expire.
3. **Dirty Export Ready:** Built-in column mapper handles UTF-16LE carrier CSVs, BOMs, messy headers, and reusable vendor presets.
4. **Org-Isolated Cloud Workspaces:** Zero setup required, encrypted in transit over HTTPS, optional 2FA & Google Sign-In, zero ad trackers, full data export & deletion anytime.

## 5. Mandatory Disclaimers & Claim Boundaries
Always surface these exact guardrails in UI footers, dispute packet exports, and marketing pages:
- **Automated Estimates:** *Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.*
- **As-Is / No SLA:** *Provided "as-is" without warranty or uptime SLA. Not legal, tariff, tax, or CPA advice.*
- **Demo Watermark:** `SAMPLE — DEMO DATA` on all Free Preview demo exports.
- **Explicit Non-Claims:** Never claim PDF/image OCR, automated carrier/3PL portal scraping, automatic claim filing, or guaranteed carrier payouts.
