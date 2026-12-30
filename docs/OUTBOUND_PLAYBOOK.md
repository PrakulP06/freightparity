# Outbound Playbook ($0/Month Organic Only) — FreightParity

> **Rule:** `$0/mo` outbound spend. **NO** LinkedIn Sales Navigator, **NO** Apollo paid plans, **NO** cold-email warmup tools or secondary domains, **NO** paid ads.

## 1. Ideal Customer Profile (ICP)
- **Shippers:** DTC/e-commerce brands shipping 1,000–25,000 parcels/mo or regular LTL `[Assumption]`.
- **3PL Clients:** Brands billed monthly pick/pack, kitting, storage, and VAS fees by a third-party warehouse.
- **Multi-Client Advisors:** Fractional CFOs and supply chain consultants (`agency` tier targets).

## 2. Channel A: Free LinkedIn Search + Manual DMs
- **Targeting (Free Search):** Filter People by title (`Logistics Manager`, `Supply Chain Operations`, `Head of Fulfillment`, `Fractional CFO`, `3PL Operations`) + Industry (`Retail`, `E-Commerce`, `Consumer Goods`, `Logistics`).
- **Daily Cap:** 10–15 tailored connection notes or DMs/day `[Assumption]` (never automate or spam).
- **DM Script (Value-First, No Pitch Slap):**
  > "Hi [Name] — I built a cloud-hosted freight & 3PL invoice audit tool (0% contingency fee, nothing to install). Happy to run a free 31-day diagnostic on one anonymized CSV to check for duplicate tracking, DIM jumps, or unapproved accessorials — zero obligation. Want to see the sample report?"

## 3. Channel B: Upwork Job Proposals (High Intent, $0 Cost)
- **Saved Searches:** `"freight audit"`, `"parcel invoice"`, `"3PL billing"`, `"EDI 210"`, `"UPS FedEx audit"`, `"WMS reconciliation"`.
- **Offer Structure:** Pitch a fast **One-Time Audit Pack (`$349` `[Assumption]`)** deliverable: clean their messy UTF-16LE/CSV exports, reconcile up to 12 months against their rate card, and deliver an HTML/CSV Dispute Packet with claim-window deadlines.
- **Mandatory Caveat in Proposal:** State upfront that outputs are automated estimates requiring client verification against signed BOLs/contracts before submitting carrier claims.

## 4. Channel C: Reddit Operator Communities (Non-Spammy)
- **Communities:** `r/ecommerce`, `r/supplychain`, `r/logistics`, `r/FulfillmentByAmazon`.
- **Playbook (90% Education / 10% Tool Mention):**
  1. Post concrete operator breakdowns (e.g., *"How 3PL pick/pack & DIM weight rounding silently add 3–6% `[Assumption]` to monthly fulfillment bills — and the exact CSV columns to check"*).
  2. Share the formula or checklist directly in the post. Only link the free mini-tool or local preview when genuinely helpful or asked in comments.
  3. Never drop unsolicited affiliate/promo links or fake testimonials.

## 5. Weekly Solo-Founder Cadence (`[Assumption]`)
- **Mon/Wed/Fri (45 min):** 10 free LinkedIn DMs + 3 tailored Upwork proposals.
- **Tue/Thu (45 min):** Answer 3–5 Reddit operator threads with real spreadsheet/DIM/EDI-210 help.
- **Live Demo Flow:** Boot local server + free Cloudflare Tunnel (`docs/DEPLOYMENT.md`), click Demo Mode (`SAMPLE — DEMO DATA`), and walk through one `PAR-DIM` and one `DUP-001` finding in <10 minutes.

## 6. Common Objections
- **"We use a contingency auditor."** -> *"Great—run FreightParity in parallel on one month of exports. If our flat `$20/mo` `[Assumption]` catches the same variances, you keep the 25%–40% `[Assumption]` fee."*
- **"Our carrier exports are messy UTF-16LE/CSVs."** -> *"Built-in mapper handles UTF-16LE, BOMs, and saves column presets per vendor."*
