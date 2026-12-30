# SEO & Content Plan ($0/Month Organic) — FreightParity

> **Rule:** `$0/mo` organic budget. Use free Google Search Console, actual Upwork/Reddit operator questions, and zero-dependency static HTML/JS mini-tools.

## 1. Free Interactive Mini-Tools (Top-of-Funnel Magnets)
Build lightweight pages powered by FreightParity's existing endpoints/logic so operators get instant value without creating an account:
1. **Free DIM Weight & Carrier Surcharge Calculator** (`PAR-DIM`)
   - Inputs: `L x W x H`, actual weight, divisor (`139` vs `166` `[Assumption]`). Shows billable weight jump and estimated variance.
2. **Free X12 EDI-210 Viewer (Browser / Local Preview)**
   - Paste or drop an anonymized EDI-210 snippet to inspect `N1`, `L0`, `L1`, `B3` segments cleanly without uploading to third-party servers.
3. **0%-Contingency vs. 35%-Contingency Audit Calculator** (`POST /api/preview/roi`)
   - Inputs: Monthly freight spend + estimated variance % -> compares annual contingency payout vs. flat-fee `starter` (`$20/mo` `[Assumption]`) or `audit_pack` (`$349` one-time `[Assumption]`).

## 2. Programmatic / Long-Tail Content Clusters
Map one crisp, tactical guide to each real pain point in `RULE_CATALOG`:

| Target Keyword Cluster | Content Angle | Tied Rule Code |
|---|---|---|
| `ups fedex duplicate tracking invoice audit` | How to detect double-billed PROs & tracking IDs across cycles | `DUP-001`, `DUP-002` |
| `3pl pick and pack billing audit spreadsheet` | Reconciling WMS order lines vs. 3PL monthly invoice fees | `3PL-PICK`, `3PL-KIT` |
| `3pl storage pallet bin overcharge audit` | Checking storage snapshots against contracted pallet/cu-ft rates | `3PL-STOR`, `3PL-VAS` |
| `ltl reweigh inspection fee dispute template` | Using signed BOLs & scale tickets to challenge LTL reweights/class | `LTL-REWT`, `LTL-CLSS` |
| `carrier residential liftgate surcharge audit` | Flagging unapproved `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH` charges | `ACC-RESI`, `ACC-LIFT` |
| `parcel mbg late delivery claim window` | Tracking carrier claim deadlines before `EXPIRED` cutoff | `PAR-MBG`, `WIN-ALERT` |

## 3. On-Page & Distribution Checklist ($0 Cost)
- Every article includes: exact formula, CSV columns required, a sanitized example row, and a clear disclaimer (*automated estimates require human verification against BOLs/contracts*).
- Cross-link every article to the matching free mini-tool and the local `Free Preview` quickstart (`README.md`).
- Republish condensed takeaways as native Reddit operator guides (`r/supplychain`, `r/ecommerce`) and LinkedIn carousel/text posts—never copy-paste spam.

## 4. Solo Student Cadence (`[Assumption]`)
- **Weeks 1–2:** Ship the 3 free mini-tools + connect Google Search Console (free).
- **Monthly ongoing:** Publish 2 deep-dive audit guides/month + 1 mini-tool improvement based on real Upwork/Reddit questions.
- **Metrics to track (free):** Search Console impressions/clicks, mini-tool completions, and `free_preview` demo starts (`POST /api/demo/start`).
