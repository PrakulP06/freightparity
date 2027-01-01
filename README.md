# FreightParity

**Catch shipping and 3PL overcharges in minutes. Keep 100% of every refund.**

FreightParity is a cloud-hosted invoice audit app for parcel, LTL freight, and 3PL fulfillment bills. Upload your carrier invoices in your browser, compare them to your agreed rates, catch errors before claim windows close, and download ready-to-send dispute packets — for a simple flat fee (**0% contingency**).

## What FreightParity Checks
14 automated checks across every major shipping & warehouse billing error:
- **Duplicate Charges:** `DUP-001`, `DUP-002` — double-billed tracking, PRO numbers, and split-invoice fees
- **Parcel Rates & Late Deliveries:** `PAR-RATE`, `PAR-MBG`, `PAR-DIM` — rate-card drift, late guaranteed deliveries, and dimensional weight over-cubes
- **Surcharges & Accessorials:** `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH` — residential fees on commercial docks, liftgate charges, and unapproved add-ons
- **3PL Warehouse Billing:** `3PL-PICK`, `3PL-KIT`, `3PL-STOR`, `3PL-VAS` — pick/pack, kitting, storage pallet, and value-added service overages
- **LTL Freight:** `LTL-REWT`, `LTL-CLSS` — re-weigh and freight-class jumps above signed BOLs
- **Claim Deadline Tracking:** Surfaces `EXPIRED`, `CRITICAL`, `URGENT`, `SOON`, and `OPEN` windows so recoverable credits don't expire

## Pricing
| Plan | Monthly | Annual *(2 months free)* | Included |
| :--- | ---: | ---: | :--- |
| **Free Preview** | `$0` | — | Sample demo workspace + 1-month preview (up to 2 carriers, 31-day slice) |
| **Basic** | **`$20/mo`** | **`$200/yr`** | 1 workspace, up to 3 carriers/3PLs, all 14 checks, unlimited history & exports |
| **Pro** | **`$49/mo`** | **`$490/yr`** | Up to 3 workspaces, unlimited carriers, EDI-210 import & automated alerts |
| **Agency** | **`$99/mo`** | **`$990/yr`** | Unlimited client workspaces, custom branded reports & multi-client overview |
| **One-Time Audit Pack** | **`$349` once** | — | 12-month catch-up audit with unlimited carriers, EDI-210 & exports — no subscription |

Payments are processed securely via **Dodo Payments** (supports **UPI & UPI AutoPay** in India, cards worldwide, and automatic VAT/GST/sales tax receipts).

## Supported Formats & Export Options
- **Import:** `CSV`, `TSV`, `JSON`, `X12 EDI-210`, Excel `.xlsx` workbooks (with sheet picker), and `.zip` archives (with file picker, up to 100 MiB). Handles UTF-16LE Excel exports, BOMs, EU comma decimals, multi-currency `USD`/`EUR`/`GBP`/`INR`/`CAD`, and separates `TAX`/`VAT`/`GST` lines automatically.
- **Export:** Dispute packets & executive reports in `CSV`, `Markdown`, `HTML`, and `JSON`.

## Privacy & Security
- Strictly isolated workspaces per account — no customer can view another's invoices or rate cards
- One-click **Continue with Google** or email/password login, email verification, and built-in **2FA** (authenticator app)
- Full data backup, one-click clear, and workspace deletion anytime inside Settings
- See [Security Summary](docs/SECURITY.md) for details

## Scope & Disclaimers
- Automated audit estimates only — verify all figures against signed BOLs, contracts, and scale tickets before filing carrier or 3PL claims.
- Provided "as-is" without warranty or uptime SLA. Not legal, tariff, tax, or CPA advice.
- Legacy `.xls` binary spreadsheets should be saved as `.xlsx` or CSV before upload; scanned PDFs and OCR are not supported yet.
- FreightParity does not scrape carrier portals or file claims automatically.
