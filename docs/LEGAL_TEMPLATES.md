# Legal Templates — FreightParity

> **DRAFT TEMPLATE — NOT LEGAL ADVICE.**
> Written for an **unincorporated individual / student solo founder**. Have a qualified attorney review and customize these templates for your jurisdiction before commercial launch.

---

## 1. Terms of Service (Draft Template)
**Effective Date:** `[YYYY-MM-DD]` · **Operator:** `[Your Full Legal Name / Sole Proprietorship]`, `[Optional Tax / Business Registration ID, if applicable]`, `[Contact Email]`

1. **Scope & As-Is Provision:** FreightParity is self-hosted / local-first software for auditing parcel, LTL, and 3PL invoices. **The software and all outputs are provided "AS-IS" and "AS AVAILABLE" without warranties of any kind, express or implied, and with NO uptime SLA.**
2. **Automated Estimates — Human Verification Required:** All audit findings, variance calculations, claim-window alerts, and exported dispute packets are **automated estimates only**. You must independently verify all figures against signed Bills of Lading (BOLs), carrier contracts, rate cards, and scale tickets before submitting any claim or dispute to a carrier or 3PL.
3. **Not Professional Advice:** FreightParity does **not** provide legal, customs/tariff, tax, accounting, or CPA advice. Tax/VAT/GST lines are separated from freight charges solely as an arithmetic estimate based on your mapped CSV/EDI inputs.
4. **Limitation of Liability:** To the maximum extent permitted by law, `[Your Legal Name]` shall not be liable for any indirect, incidental, consequential, or lost-profit damages, or for denied/expired carrier claims. **Total aggregate liability is strictly capped at the fees you paid for FreightParity in the 12 months preceding the claim (or $0 USD for Free Preview users).**
5. **Acceptable Use:** You represent that you have authority to process the invoices, rate cards, and customer addresses you import.

## 2. Privacy & Local-First Data Summary (Draft Template)
- **Local-First Architecture:** FreightParity runs 100% locally using SQLite (`DB_PATH`). **Zero telemetry, zero analytics beacons, and zero automatic cloud uploads** of your invoices, rate cards, or SKU data.
- **Data Controller:** When running locally or on your own server/container, **you** retain sole custody and control of all SQLite files and backups.
- **Billing & Payment Data:** Paid checkouts and tax collection are processed by our Merchant of Record (**Dodo Payments**). FreightParity stores only your license entitlement metadata (`tierId`, `email`, `maxWorkspaces`, `exp`, `lid`) and webhook verification records.

## 3. Refund & Cancellation Policy (Draft Template)
- **Free Preview (`$0`):** Free for 1 workspace (up to 2 carriers/3PLs, 31-day history, watermarked demo exports).
- **Monthly / Annual Subscriptions (`starter`, `growth`, `agency`):** Basic `$20/mo` (`$200/yr`), Pro `$49/mo` (`$490/yr`), Agency `$99/mo` (`$990/yr`). Cancel anytime before the next billing cycle. Full refund available within **14 days** `[Assumption]` of initial purchase if the software fails to operate as described.
- **One-Time Audit Pack (`$349` `[Assumption]` one-time):** 12-month catch-up audit (unlimited carriers, EDI-210 & exports). Non-refundable once a production Dispute Packet (`csv`, `md`, `html`, `json`) has been generated/exported, except where required by applicable consumer law `[Assumption]`.
- **Merchant of Record Taxes:** VAT, GST, or sales tax is calculated and remitted directly by Dodo Payments.
