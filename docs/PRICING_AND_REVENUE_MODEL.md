# Pricing & Revenue Model — FreightParity

> All prices, conversion rates, churn, and market/TAM figures below are tagged `[Assumption]` until validated by live customer cohorts.

## 1. Authoritative Tier Matrix (`PRICING_TIERS` in `src/config.js`)
Prices are flat-fee (0% contingency) stored in **integer cents** (`USD` baseline; multi-currency display supports `USD`, `EUR`, `GBP`, `INR`, `CAD`).

| Tier ID | Label | Price `[Assumption]` | Workspaces | Vendors / WS | History | Key Entitlements |
|---|---|---|---:|---:|---:|---|
| `free_preview` | Free | `$0` | 1 | 2 | 31 days | Demo data & 1-month preview (`SAMPLE — DEMO DATA` watermark) |
| `audit_pack` | One-Time Audit Pack | `$349` one-time | 1 | Unlimited | 365 days | 12-month catch-up audit, EDI-210, full dispute exports (`csv`, `md`, `html`, `json`) |
| `starter` | Basic | `$20/mo` or `$200/yr` | 1 | 3 | Unlimited | All 14 checks, unlimited invoice history, full exports |
| `growth` | Pro | `$49/mo` or `$490/yr` | 3 | Unlimited | Unlimited | X12 EDI-210 parsing, automated alerts, full exports |
| `agency` | Agency | `$99/mo` or `$990/yr` | Unlimited | Unlimited | Unlimited | White-label exports, EDI-210, automated alerts, multi-client rollup |

## 2. Why Flat-Fee Beats Contingency (Customer ROI Math)
- Suppose a mid-market shipper spends `$50,000/mo` `[Assumption]` on parcel/LTL/3PL and recovers `2%` (`$1,000/mo` / `$12,000/yr`) `[Assumption]`.
- **Contingency auditor at 35%** `[Assumption]`: `$4,200/yr` in fees (`$7,800` net kept).
- **FreightParity `starter` (`$200/yr`)** `[Assumption]`: `$11,800` net kept (**`$4,000/yr` saved**).

## 3. Payment & Merchant of Record (MoR) Strategy (Dodo Payments Only)
Built-in billing routes use **`dodo` exclusively** (`BILLING_PROVIDERS = ['dodo']` in `src/contracts.js`):
1. **Dodo Payments:** Acts as Merchant of Record (MoR), supports **UPI & UPI AutoPay** in India (GPay, PhonePe, Paytm, BHIM) plus global cards, handles global VAT/GST/sales tax compliance, and onboards **unincorporated individuals / students** without requiring a registered corporation.
2. **Webhook Lifecycle:** `POST /api/webhooks/dodo` handles activation, renewal, duplicate deduplication (`processed_webhooks`), `payment.failed` (7-day `past_due` grace period), and cancel/expire/refund downgrades back to `free_preview`.
3. **Offline Ed25519 License Keys:** Optional backup keys (`v`, `tierId`, `email`, `maxWorkspaces`, `issuedAt`, `exp`, `lid`) activated via `POST /api/billing/license/activate`.

## 4. Honest Unit Economics & Cost Structure (`[Assumption]`)
- **Fixed Infra (Student Mode):** `$0/mo` local + Cloudflare Tunnel (`docs/DEPLOYMENT.md`), or `$7–$15/mo` `[Assumption]` on a small VPS/Render paid disk once revenue > `$200/mo`.
- **MoR Fee:** ~`4% + $0.40` per transaction `[Assumption]` (Dodo Payments standard range) -> ~`95%` gross margin `[Assumption]` on software tiers.
- **CAC:** `$0` direct ad spend (organic LinkedIn/Upwork/Reddit/SEO); founder time only.

## 5. 12-Month Solo-Founder Scenarios (`[Assumption]`)
| Scenario | End-of-Year Paying Mix | Gross ARR Run-Rate | Notes |
|---|---|---:|---|
| **Conservative** | 4 `audit_pack`, 3 `starter`, 1 `growth` | ~$2,486/yr `[Assumption]` | Weekend/evening student pace (annualized) |
| **Base** | 8 `audit_pack`, 8 `starter`, 4 `growth`, 1 `agency` | ~$7,342/yr `[Assumption]` | Consistent Upwork + Reddit + SEO |
| **Upside** | 12 `audit_pack`, 15 `starter`, 8 `growth`, 4 `agency` | ~$15,068/yr `[Assumption]` | 2–3 fractional CFO agency retainers |

*Disclaimer: Automated audit estimates require human verification before filing claims. FreightParity is provided "as-is" without uptime SLA and is not legal, tariff, tax, or CPA advice.*
