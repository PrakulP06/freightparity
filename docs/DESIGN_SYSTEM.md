# FreightParity — UI/UX Design System (`DESIGN_SYSTEM.md`)

> **Version:** 1.0.0 — Locked Authoritative Specification  
> **Date:** December 28, 2026  
> **Product:** **FreightParity** (`freightparity` CLI + local Web UI on `http://localhost:4310`)  
> **Niche:** `N1-FREIGHT-3PL-AUDIT` — Flat-Fee, Local-First 3PL Fulfillment, LTL Freight & Small-Parcel Invoice Reconciliation  
> **Stack Constraints:** Pure HTML5 + CSS3 + vanilla ES modules + native inline SVG. **Zero** runtime npm dependencies, **zero** external CDNs, **zero** Google Fonts, **zero** remote images/icons, **100% offline-capable**.  
> **Accessibility Target:** **WCAG 2.2 Level AA** (contrast, keyboard navigation, target size SC 2.5.8, focus-not-obscured SC 2.4.11, non-dragging alternative SC 2.5.7, non-color redundancy SC 1.4.1).

---

## 1. Brand Personality & Visual Direction

### 1.1 Aesthetic Archetype: **"Ledger & Bill of Lading" (Precision Industrial Finance)**
FreightParity is **not** a generic SaaS dashboard and **must never** use purple-blue gradients, neon glassmorphism, glowing orbs, or playful consumer illustrations. Its audience—COOs, VP Ops, Controllers, Supply-Chain Managers, and Fractional e-Commerce CFOs (`$150–$300+/hr` per [A01](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A01_job_market_2026.md))—lives in **financial ledgers, bills of lading (BOLs), packing manifests, and audit schedules**.

| Attribute | Design Expression | Anti-Pattern to Avoid |
| :--- | :--- | :--- |
| **Trustworthy & Forensic** | Warm neutral waybill-paper canvas, crisp `1px` ledger rules, explicit SHA-256 hashes & exact formulas | Soft pastel blobs, vague rounded marketing cards without numbers |
| **Industrial Freight Identity** | Deep **Maritime Cargo Green** (`#0D5C4B`), **Maritime Steel** (`#285E7A`), **Manifest Amber** (`#9A5B0A`), **Corrugated Bronze** (`#7A4F2B`) | Generic indigo/violet/cyan "AI tool" palettes |
| **Money-First Scannability** | Tabular lining monospace figures right-aligned in every financial column; vermilion reserved strictly for overcharges & expiring cliffs | Proportional fonts for currency columns or red used decoratively |
| **Local-First Sovereignty** | Visible local `.sqlite` path indicator, "0 cloud uploads" lock badge, explicit offline badge | Ambiguous "syncing to cloud" spinners or hidden file storage |
| **Calm Under Urgency** | Quiet neutral chrome (90% of viewport) so `CRITICAL <=3d` cliff rows and dollar deltas pop instantly | Flashing red banners, cluttered confetti animations, badge soup |

### 1.2 Brand Mark (Inline SVG Only — Zero External Assets)
Geometric **Parity Ledger Mark**: two offset horizontal manifest bars locked into equilibrium inside a chamfered freight-label frame (`rx="5"`), representing *billed invoice vs. expected contract parity*.

```html
<!-- 32×32 inline brand mark (inherits currentColor or uses explicit brand token) -->
<svg width="32" height="32" viewBox="0 0 32 32" fill="none" role="img" aria-label="FreightParity">
  <rect x="2" y="2" width="28" height="28" rx="6" fill="var(--brand-solid)" />
  <!-- Top ledger bar: billed line (longer offset) -->
  <rect x="7" y="9" width="18" height="3.5" rx="1" fill="var(--on-brand)" opacity="0.95" />
  <!-- Parity datum rule -->
  <line x1="7" y1="16" x2="25" y2="16" stroke="var(--brand-spark)" stroke-width="2" stroke-linecap="square" />
  <!-- Bottom ledger bar: verified expected + reclaimed notch -->
  <rect x="7" y="19.5" width="12.5" height="3.5" rx="1" fill="var(--on-brand)" />
  <rect x="21" y="19.5" width="4" height="3.5" rx="1" fill="var(--brand-spark)" />
</svg>
```
- **Wordmark Lockup:** Inline SVG mark (`24px` in app sidebar / `28px` in navbar) + `Freight` (weight `700`, `--text-primary`) + `Parity` (weight `500`, `--brand-text`), letter-spacing `-0.02em`.
- **Favicon:** Same SVG encoded directly as an inline `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,...">`.
- **White-Label Override (Tier 3 Agency):** Replaces logo slot + wordmark with client/agency uploaded local PNG/SVG (stored base64/local path inside workspace SQLite) and optional header accent hex validated to `>= 4.5:1` contrast against white before saving (falling back to `#0D5C4B` if unsafe).

---

## 2. Offline Typography System

Zero Google Fonts. Zero `@font-face` network requests. Pure OS-native system font stacks selected for crisp x-height, clear glyph distinction (`0/O`, `1/l/I`), and native tabular numerals.

```css
:root {
  /* UI & Prose Stack */
  --font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto,
    "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji";

  /* Financial Figures, Tracking/PRO #, Rule Codes, Hashes & CLI Commands */
  --font-mono: ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas,
    "Liberation Mono", Menlo, "Courier New", monospace;

  /* Print Serif Optional Fallback (only for legal memo footer quote if needed) */
  --font-serif-legal: Georgia, "Times New Roman", Times, serif;
}
```

### 2.1 Mandatory Numeric Alignment Rule
Every currency value, weight, dimension, density, percentage, SKU count, days-remaining countdown, SHA-256 hash prefix, PRO/BOL/tracking number, and invoice date **MUST** use:
```css
.num, .money, .qty, .days-left, td.num, th.num {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums lining-nums;
  font-feature-settings: "tnum" 1, "lnum" 1;
  text-align: right;
  white-space: nowrap;
}
.code-id {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}
```

### 2.2 Type Scale (Major Second / Compact B2B Density)

| Token | Size (`rem` / `px`) | Line Height | Weight | Tracking | Primary Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `--text-display` | `2.75rem` / `44px` | `1.10` | `700` | `-0.03em` | Landing hero H1 only (`clamp(2rem, 4vw, 2.75rem)`) |
| `--text-h1` | `1.75rem` / `28px` | `1.20` | `700` | `-0.025em` | Landing section titles, Print Report Title |
| `--text-h2` | `1.25rem` / `20px` | `1.30` | `650` | `-0.02em` | App page titles (`Dashboard`, `Workbench`, `Reports`) |
| `--text-h3` | `1.00rem` / `16px` | `1.35` | `650` | `-0.01em` | Card headers, drawer sections, modal titles |
| `--text-kpi` | `1.625rem` / `26px` | `1.15` | `700` | `-0.02em` | KPI ledger figures (`--font-mono`, tabular) |
| `--text-kpi-lg` | `2.125rem` / `34px` | `1.10` | `700` | `-0.03em` | Landing ROI calculator headline savings (`--font-mono`) |
| `--text-body` | `0.875rem` / `14px` | `1.50` | `400` | `0` | App UI default body text, forms, drawer copy |
| `--text-body-lg` | `1.00rem` / `16px` | `1.60` | `400` | `0` | Landing page lead paragraphs, onboarding copy |
| `--text-table` | `0.8125rem` / `13px` | `1.40` | `400` | `0` | Ledger data table rows (comfortable) / `12.5px` compact |
| `--text-label` | `0.75rem` / `12px` | `1.35` | `600` | `+0.04em` | Uppercase table column headers, badge labels, micro-labels |
| `--text-micro` | `0.6875rem` / `11px` | `1.30` | `500` | `+0.02em` | Chart axis ticks, footnotes, SHA-256 tail (never body copy) |

**Minimum Readable Size:** Never render essential user-facing text smaller than `12px` (`0.75rem`) in interactive UI (`11px` permitted solely for secondary SVG axis ticks and print running footers).

---

## 3. Color System & Verified WCAG 2.2 AA Contrast Tokens

### 3.1 Theme Strategy
- **Default Theme:** **Light Mode (`[data-theme="light"]` on `:root`)** — optimal for controllers, CFOs, daylight office monitors, spreadsheets, and seamless transition to `@media print` credit-memo reports.
- **Optional High-Contrast Dark Mode (`[data-theme="dark"]`):** Switchable in Topbar & Settings, persisted in `localStorage` under `fp.theme` (`"light" | "dark" | "system"`). Default is `"light"` (honoring explicit executive-ledger identity on first load; `"system"` follows `prefers-color-scheme: dark`).
- **Elevated Contrast Hook:** `@media (prefers-contrast: more)` tightens `--border-default` to `--border-control` and strengthens subtle badge borders to `1.5px`.

### 3.2 Complete CSS Custom Properties (`public/css/tokens.css`)

```css
/* ============================================================================
   FreightParity Design Tokens — tokens.css
   100% Offline | Zero External CDNs | WCAG 2.2 AA/AAA Verified
   ============================================================================ */

:root,
[data-theme="light"] {
  color-scheme: light;

  /* --- Surfaces (Warm Waybill Paper Hierarchy) --- */
  --bg-canvas:        #F6F7F5;  /* Page background (warm archival ledger paper) */
  --bg-sidebar:       #EFF2EF;  /* App navigation rail */
  --bg-surface:       #FFFFFF;  /* Primary card, modal, table body, sheet */
  --bg-subtle:        #EDF0ED;  /* Wells, recessed summary bars, code chips */
  --bg-thead:         #EEF1EE;  /* Sticky data-table header background */
  --bg-hover:         #E5EAE7;  /* Hover wash for rows & ghost buttons */
  --bg-row-selected:  #E8F3EF;  /* Selected table row wash */
  --bg-row-critical:  #FDF2F1;  /* CRITICAL <=3d cliff row wash */
  --bg-sidebar-act:   #DFEEE9;  /* Active nav item fill */
  --bg-hero-ink:      #0E1C1A;  /* Dark maritime slate hero/CLI code block */
  --bg-tooltip:       #0E1C1A;  /* High-contrast floating tooltip */
  --bg-rule-pill:     #1D2B30;  /* Dark monospace rule-code chip (e.g. PAR-DIM) */
  --bg-backdrop:      rgba(14, 28, 26, 0.48);

  /* --- Text / Ink Hierarchy --- */
  --text-primary:     #0F171A;  /* 18.14:1 on #FFF | 16.88:1 on #F6F7F5 */
  --text-secondary:   #2E3A40;  /* 11.70:1 on #FFF | 10.88:1 on #F6F7F5 */
  --text-muted:       #4B585F;  /*  7.34:1 on #FFF |  6.83:1 on #F6F7F5 */
  --text-thead:       #47545B;  /*  6.87:1 on #EEF1EE */
  --text-sidebar-mut: #4A575E;  /*  6.61:1 on #EFF2EF */
  --text-placeholder: #5E6C73;  /*  5.43:1 on #FFF */
  --text-on-ink:      #F4F7F6;  /* 16.24:1 on #0E1C1A */
  --text-on-ink-mut:  #B3C7C2;  /*  9.89:1 on #0E1C1A */
  --text-rule-pill:   #E7EFEC;  /* 12.47:1 on #1D2B30 */

  /* --- Brand: Maritime Cargo Green --- */
  --brand-solid:      #0D5C4B;  /* Primary CTA fill, active indicator (7.93:1 w/ #FFF) */
  --brand-hover:      #094538;  /* Hover CTA fill (10.94:1 w/ #FFF) */
  --brand-text:       #0D5C4B;  /* Brand text/links on #FFF (7.93:1) */
  --brand-link:       #0A4B3D;  /* Inline links on #F6F7F5 (9.36:1) */
  --brand-soft:       #E4F2EE;  /* Soft brand wash */
  --brand-soft-hover: #D3EAE3;  /* Hover soft brand wash */
  --brand-soft-text:  #0A4B3D;  /*  8.74:1 on #E4F2EE */
  --brand-soft-h-txt: #083D32;  /*  9.66:1 on #D3EAE3 */
  --brand-spark:      #5CE0BC;  /* Accent stripe ONLY on dark #0E1C1A surfaces (10.71:1) */
  --on-brand:         #FFFFFF;  /*  7.93:1 on #0D5C4B */

  /* --- Borders (Decorative vs. Non-Text Contrast >=3:1) --- */
  --border-default:   #D3DAD6;  /* Decorative dividers, card outlines, table gridlines */
  --border-subtle:    #E2E7E4;  /* Soft inner horizontal row dividers */
  --border-strong:    #6B7A80;  /* >=3:1 UI boundary emphasis (4.45:1 on #FFF) */
  --border-control:   #75848A;  /* Interactive inputs/checkboxes/selects (3.87:1 on #FFF) */
  --focus-ring:       #0D5C4B;  /* 2px solid outline + 2px offset (7.93:1 on #FFF) */

  /* --- Semantic Status & Claim-Window Cliffs --- */
  --positive-solid:   #0F593E;
  --positive-bg:      #E3F3EC;
  --positive-text:    #0F593E;  /*  7.26:1 on #E3F3EC | 8.34:1 on #FFF */
  --positive-border:  #7BB79F;

  --warning-solid:    #945000;  /*  6.16:1 w/ #FFF */
  --warning-bg:       #FDF1DC;
  --warning-text:     #7C4300;  /*  7.07:1 on #FDF1DC | 7.90:1 on #FFF */
  --warning-border:   #D5A35A;

  --soon-bg:          #F8F2D6;
  --soon-text:        #6B4D00;  /*  6.95:1 on #F8F2D6 */
  --soon-border:      #C8B25D;

  --critical-solid:   #A8201A;  /*  7.28:1 w/ #FFF */
  --critical-bg:      #FBE7E6;
  --critical-text:    #961C18;  /*  7.14:1 on #FBE7E6 | 8.48:1 on #FFF */
  --critical-banner:  #7D1713;  /*  8.82:1 on #FBE7E6 */
  --critical-border:  #D7817D;

  --info-bg:          #E4EEF3;
  --info-text:        #1F4B63;  /*  7.94:1 on #E4EEF3 | 9.35:1 on #FFF */
  --info-border:      #82ADC2;

  --neutral-bg:       #EBEEF0;
  --neutral-text:     #37444B;  /*  8.62:1 on #EBEEF0 */
  --neutral-border:   #9AA6AC;

  /* --- Demo / Sample Data Disclosure Banner --- */
  --demo-bg:          #FBF4DC;
  --demo-text:        #5E4200;  /*  8.46:1 on #FBF4DC */
  --demo-border:      #C9A63B;

  /* --- CLI Terminal Block --- */
  --cli-bg:           #0F191C;
  --cli-text:         #E2F1EC;  /* 15.33:1 */
  --cli-comment:      #8EA8A0;  /*  7.02:1 */
  --cli-flag:         #66E0C0;  /* 11.04:1 */
  --cli-warn:         #F6C16C;  /* 10.85:1 */

  /* --- Native Inline SVG Chart Palette (All >= 3:1 Non-Text Contrast on #FFF) --- */
  --chart-parcel:     #0D5C4B;  /*  7.93:1 — Maritime Cargo Green (Parcel) */
  --chart-ltl:        #285E7A;  /*  7.07:1 — Maritime Steel (LTL Freight) */
  --chart-3pl:        #9A5B0A;  /*  5.42:1 — Manifest Amber (3PL Warehouse/VAS) */
  --chart-overcharge: #B42A24;  /*  6.37:1 — Forfeiture Vermilion (Overcharge / Cliff) */
  --chart-disputed:   #7A4F2B;  /*  7.05:1 — Corrugated Bronze (Disputed Pipeline) */
  --chart-credited:   #166E4D;  /*  6.23:1 — Recovered Emerald (Credited Cash) */
  --chart-expected:   #52626A;  /*  6.34:1 — BOL Slate (Expected Baseline) */
  --chart-waived:     #6C787E;  /*  4.54:1 — Muted Slate (Waived / Rejected) */
  --chart-grid:       #D7DDD9;  /* Decorative gridline only (1.38:1) */
  --chart-axis-text:  #4B585F;  /*  7.34:1 */

  /* --- Spacing Scale (4px base grid) --- */
  --space-1:  0.25rem;  /*  4px */
  --space-2:  0.5rem;   /*  8px */
  --space-3:  0.75rem;  /* 12px */
  --space-4:  1rem;     /* 16px */
  --space-5:  1.25rem;  /* 20px */
  --space-6:  1.5rem;   /* 24px */
  --space-8:  2rem;     /* 32px */
  --space-10: 2.5rem;   /* 40px */
  --space-12: 3rem;     /* 48px */
  --space-16: 4rem;     /* 64px */
  --space-20: 5rem;     /* 80px */

  /* --- Border Radius (Crisp Ledger Geometry — NOT bubbly) --- */
  --radius-xs:   2px;   /* Progress bars, chart bar caps, focus inner markers */
  --radius-sm:   4px;   /* Rule chips, table checkboxes, compact tags */
  --radius-md:   6px;   /* Buttons, inputs, selects, dropdown menus */
  --radius-lg:   8px;   /* Cards, ledger panels, dropzones, callouts */
  --radius-xl:   12px;  /* Modals, ROI calculator card */
  --radius-pill: 9999px;/* Urgency/status pills only */

  /* --- Elevation (Subtle Architectural Ink Shadows) --- */
  --shadow-none:   none;
  --shadow-xs:     0 1px 2px rgba(15, 23, 26, 0.05);
  --shadow-sm:     0 1px 3px rgba(15, 23, 26, 0.08), 0 1px 2px rgba(15, 23, 26, 0.04);
  --shadow-md:     0 6px 16px rgba(15, 23, 26, 0.10), 0 2px 4px rgba(15, 23, 26, 0.05);
  --shadow-drawer: -8px 0 28px rgba(15, 23, 26, 0.14);
  --shadow-modal:  0 18px 44px rgba(15, 23, 26, 0.22);

  /* --- Layout Metrics --- */
  --sidebar-w:     232px;
  --topbar-h:      56px;
  --drawer-w:      520px;
  --container-max: 1200px;
  --app-max:       1520px;

  /* --- Z-Index Layers --- */
  --z-sticky-thead: 10;
  --z-topbar:       20;
  --z-bulkbar:      30;
  --z-dropdown:     40;
  --z-drawer:       50;
  --z-modal:        60;
  --z-toast:        70;

  /* --- Motion (120–200ms snappy mechanical transitions) --- */
  --ease-snappy: cubic-bezier(0.2, 0, 0, 1);
  --dur-fast:    120ms;
  --dur-base:    180ms;
}

/* ============================================================================
   High-Contrast Dark Mode — [data-theme="dark"]
   ============================================================================ */
[data-theme="dark"] {
  color-scheme: dark;

  --bg-canvas:        #0B1012;
  --bg-sidebar:       #0F1619;
  --bg-surface:       #131B1E;
  --bg-subtle:        #1A2428;
  --bg-thead:         #182226;
  --bg-hover:         #202C31;
  --bg-row-selected:  #122A25;
  --bg-row-critical:  #2B1514;
  --bg-sidebar-act:   #10312A;
  --bg-hero-ink:      #0E1C1A;
  --bg-tooltip:       #233339;
  --bg-rule-pill:     #233339;
  --bg-backdrop:      rgba(4, 8, 9, 0.72);

  --text-primary:     #F0F4F3;  /* 15.74:1 on #131B1E | 17.26:1 on #0B1012 */
  --text-secondary:   #C6D2D6;  /* 11.30:1 on #131B1E | 12.39:1 on #0B1012 */
  --text-muted:       #92A3A9;  /*  6.68:1 on #131B1E |  7.32:1 on #0B1012 */
  --text-thead:       #99AAB0;  /*  6.74:1 on #182226 */
  --text-sidebar-mut: #92A3A9;  /*  6.99:1 on #0F1619 */
  --text-placeholder: #85969C;  /*  5.68:1 on #131B1E */
  --text-on-ink:      #F4F7F6;
  --text-on-ink-mut:  #B3C7C2;
  --text-rule-pill:   #D9E8E4;  /* 10.36:1 on #233339 */

  --brand-solid:      #4CD6B2;  /*  9.61:1 on #131B1E | 9.49:1 w/ #071F19 */
  --brand-hover:      #6FE0C2;  /* 10.76:1 w/ #071F19 */
  --brand-text:       #4CD6B2;
  --brand-link:       #72E3C5;
  --brand-soft:       #10312A;
  --brand-soft-hover: #17443A;
  --brand-soft-text:  #72E3C5;  /*  9.04:1 on #10312A */
  --brand-soft-h-txt: #8CECD2;
  --brand-spark:      #5CE0BC;
  --on-brand:         #071F19;  /*  9.49:1 on #4CD6B2 */

  --border-default:   #273439;
  --border-subtle:    #1E292D;
  --border-strong:    #62747B;  /*  3.58:1 on #131B1E */
  --border-control:   #5A6D74;  /*  3.22:1 on #131B1E */
  --focus-ring:       #5AE0BC;  /* 10.66:1 on #131B1E */

  --positive-solid:   #4CD69C;
  --positive-bg:      #0F2E22;
  --positive-text:    #70E0AE;  /*  9.04:1 on #0F2E22 */
  --positive-border:  #2B7A5A;

  --warning-solid:    #F0AE4E;  /*  9.44:1 w/ #1F1300 */
  --warning-bg:       #332208;
  --warning-text:     #F6C16C;  /*  9.30:1 on #332208 */
  --warning-border:   #8C611F;

  --soon-bg:          #2D2709;
  --soon-text:        #EBD475;  /* 10.11:1 on #2D2709 */
  --soon-border:      #7A6820;

  --critical-solid:   #B82822;  /*  6.24:1 w/ #FFF */
  --critical-bg:      #3A1413;
  --critical-text:    #FF9B95;  /*  8.05:1 on #3A1413 | 8.50:1 on #2B1514 */
  --critical-banner:  #FFA8A3;  /*  8.83:1 on #3A1413 */
  --critical-border:  #9C3B36;

  --info-bg:          #112936;
  --info-text:        #8CC8E8;  /*  8.28:1 on #112936 */
  --info-border:      #3A6E8A;

  --neutral-bg:       #212C31;
  --neutral-text:     #C6D2D6;  /*  9.25:1 on #212C31 */
  --neutral-border:   #5A6D74;

  --demo-bg:          #2E250B;
  --demo-text:        #F5D680;  /* 10.69:1 on #2E250B */
  --demo-border:      #8C7022;

  --chart-parcel:     #4CD6B2;  /*  9.61:1 on #131B1E */
  --chart-ltl:        #6CB8DF;  /*  7.94:1 on #131B1E */
  --chart-3pl:        #F0AE4E;  /*  9.03:1 on #131B1E */
  --chart-overcharge: #F2746C;  /*  6.23:1 on #131B1E */
  --chart-disputed:   #CFA07A;  /*  7.45:1 on #131B1E */
  --chart-credited:   #4CD69C;  /*  9.48:1 on #131B1E */
  --chart-expected:   #7A8D94;  /*  5.04:1 on #131B1E */
  --chart-waived:     #8E9FA6;  /*  6.37:1 on #131B1E */
  --chart-grid:       #26343A;  /* Decorative gridline (1.36:1) */
  --chart-axis-text:  #92A3A9;  /*  6.68:1 on #131B1E */

  --shadow-xs:     0 1px 2px rgba(0, 0, 0, 0.30);
  --shadow-sm:     0 1px 3px rgba(0, 0, 0, 0.40);
  --shadow-md:     0 8px 24px rgba(0, 0, 0, 0.50);
  --shadow-drawer: -10px 0 32px rgba(0, 0, 0, 0.60);
  --shadow-modal:  0 20px 56px rgba(0, 0, 0, 0.72);
}

/* Reduced Motion & High-Contrast Preference Guards */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}

@media (prefers-contrast: more) {
  :root, [data-theme="light"], [data-theme="dark"] {
    --border-default: var(--border-control);
  }
  .badge { border-width: 1.5px; }
}
```

### 3.3 Verified WCAG 2.2 Contrast Audit Matrix (Computed Programmatically via Node.js v24)

| Surface / Pair | Foreground | Background | Ratio | Rating | Required Floor |
| :--- | :--- | :--- | :---: | :---: | :---: |
| Light: `--text-primary` / `--bg-surface` | `#0F171A` | `#FFFFFF` | **18.14:1** | AAA | 4.5:1 |
| Light: `--text-primary` / `--bg-canvas` | `#0F171A` | `#F6F7F5` | **16.88:1** | AAA | 4.5:1 |
| Light: `--text-secondary` / `--bg-surface` | `#2E3A40` | `#FFFFFF` | **11.70:1** | AAA | 4.5:1 |
| Light: `--text-muted` / `--bg-canvas` | `#4B585F` | `#F6F7F5` | **6.83:1** | AA | 4.5:1 |
| Light: `--text-muted` / `--bg-surface` | `#4B585F` | `#FFFFFF` | **7.34:1** | AAA | 4.5:1 |
| Light: `--text-thead` / `--bg-thead` | `#47545B` | `#EEF1EE` | **6.87:1** | AA | 4.5:1 |
| Light: `--on-brand` / `--brand-solid` | `#FFFFFF` | `#0D5C4B` | **7.93:1** | AAA | 4.5:1 |
| Light: `--on-brand` / `--brand-hover` | `#FFFFFF` | `#094538` | **10.94:1** | AAA | 4.5:1 |
| Light: `--brand-soft-text` / `--brand-soft` | `#0A4B3D` | `#E4F2EE` | **8.74:1** | AAA | 4.5:1 |
| Light: `--positive-text` / `--positive-bg` | `#0F593E` | `#E3F3EC` | **7.26:1** | AAA | 4.5:1 |
| Light: `--warning-text` / `--warning-bg` | `#7C4300` | `#FDF1DC` | **7.07:1** | AAA | 4.5:1 |
| Light: `--soon-text` / `--soon-bg` | `#6B4D00` | `#F8F2D6` | **6.95:1** | AA | 4.5:1 |
| Light: `--critical-text` / `--critical-bg` | `#961C18` | `#FBE7E6` | **7.14:1** | AAA | 4.5:1 |
| Light: `--on-critical` / `--critical-solid` | `#FFFFFF` | `#A8201A` | **7.28:1** | AAA | 4.5:1 |
| Light: `--info-text` / `--info-bg` | `#1F4B63` | `#E4EEF3` | **7.94:1** | AAA | 4.5:1 |
| Light: `--demo-text` / `--demo-bg` | `#5E4200` | `#FBF4DC` | **8.46:1** | AAA | 4.5:1 |
| Light: `--text-rule-pill` / `--bg-rule-pill` | `#E7EFEC` | `#1D2B30` | **12.47:1** | AAA | 4.5:1 |
| Light: `--border-control` / `--bg-surface` | `#75848A` | `#FFFFFF` | **3.87:1** | AA | 3.0:1 (SC 1.4.11) |
| Light: `--focus-ring` / `--bg-surface` | `#0D5C4B` | `#FFFFFF` | **7.93:1** | AAA | 3.0:1 (SC 1.4.11) |
| Light: `--text-on-ink` / `--bg-hero-ink` | `#F4F7F6` | `#0E1C1A` | **16.24:1** | AAA | 4.5:1 |
| Light: `--cli-flag` / `--cli-bg` | `#66E0C0` | `#0F191C` | **11.04:1** | AAA | 4.5:1 |
| Dark: `--text-primary` / `--bg-surface` | `#F0F4F3` | `#131B1E` | **15.74:1** | AAA | 4.5:1 |
| Dark: `--text-muted` / `--bg-surface` | `#92A3A9` | `#131B1E` | **6.68:1** | AA | 4.5:1 |
| Dark: `--on-brand` / `--brand-solid` | `#071F19` | `#4CD6B2` | **9.49:1** | AAA | 4.5:1 |
| Dark: `--critical-text` / `--critical-bg` | `#FF9B95` | `#3A1413` | **8.05:1** | AAA | 4.5:1 |
| Dark: `--warning-text` / `--warning-bg` | `#F6C16C` | `#332208` | **9.30:1** | AAA | 4.5:1 |
| Dark: `--positive-text` / `--positive-bg` | `#70E0AE` | `#0F2E22` | **9.04:1** | AAA | 4.5:1 |
| Dark: `--demo-text` / `--demo-bg` | `#F5D680` | `#2E250B` | **10.69:1** | AAA | 4.5:1 |
| Dark: `--border-control` / `--bg-surface` | `#5A6D74` | `#131B1E` | **3.22:1** | AA | 3.0:1 (SC 1.4.11) |
| Dark: `--focus-ring` / `--bg-surface` | `#5AE0BC` | `#131B1E` | **10.66:1** | AAA | 3.0:1 (SC 1.4.11) |

*(Note: All chart series tokens on both light `#FFFFFF` and dark `#131B1E` score **4.54:1 to 9.61:1**, clearing WCAG 2.2 SC 1.4.11 graphic contrast by a wide margin. Do **not** use `--border-default` as the sole border of interactive form controls; always use `--border-control`.)*

---

## 4. Spacing, Grid, Breakpoints & Density

### 4.1 Responsive Breakpoints

| Breakpoint | Width | Layout Adaptation |
| :--- | :--- | :--- |
| **Desktop Wide** | `>= 1280px` | Persistent `232px` sidebar + full multi-column KPI & chart grid + split-pane `520px` Evidence Drawer |
| **Desktop Standard** | `1024px – 1279px` | Collapsible `208px` sidebar + 2-column chart grid + overlay Evidence Drawer |
| **Tablet** | `768px – 1023px` | Top hamburger drawer replaces sidebar; 2×2 KPI strip; tables scroll horizontally inside labeled wrapper with sticky first column |
| **Mobile** | `< 768px` | Single-column stack; Landing ROI calculator inputs stack above output; Workbench shows compact card-row fallback or horizontal scroll with hint; modals become bottom sheets (`max-height: 92dvh`) |

### 4.2 Grid & Density Modes
- **App Canvas Padding:** `--space-6` (`24px`) desktop / `--space-4` (`16px`) mobile.
- **Card Padding:** `--space-5` (`20px`) default / `--space-4` (`16px`) compact.
- **Grid Gutters:** `--space-4` (`16px`) inside app; `--space-6` (`24px`) on Landing Page.
- **Table Density Toggle** (persisted in `localStorage` as `fp.density`):
  - **Comfortable (Default):** row height `42px`, cell padding `10px 12px`, font `13px`.
  - **Compact (CFO Audit Mode):** row height `32px`, cell padding `6px 10px`, font `12.5px`.
- **WCAG 2.2 Target Size (SC 2.5.8):** All interactive controls render hit targets `>= 24×24px`; standard UI buttons/inputs default to `36px` height (`32px` compact row action buttons, `44px` landing CTAs).

---

## 5. Core Component Specifications

### 5.1 Buttons
Minimum hit target `36px` desktop (`44px` `.btn-lg`). Always `display: inline-flex; align-items: center; gap: 8px; border-radius: var(--radius-md); font-weight: 600; transition: background var(--dur-fast) var(--ease-snappy), border-color var(--dur-fast);`.

| Variant | Background | Text | Border | Hover | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Primary** (`.btn-primary`) | `--brand-solid` | `--on-brand` | `1px solid transparent` | `--brand-hover` | One primary action per region: *Run Audit*, *Export Packet*, *Try Demo* |
| **Secondary** (`.btn-secondary`) | `--bg-surface` | `--text-primary` | `1px solid --border-control` | `--bg-hover` | Cancel, Filter, Download CSV, Save Mapping |
| **Danger** (`.btn-danger`) | `--critical-solid` | `#FFFFFF` | `1px solid transparent` | `#871915` (dark: `#9B201B`) | Delete Workspace, Mark Forfeited, Clear Import |
| **Soft Brand** (`.btn-soft`) | `--brand-soft` | `--brand-soft-text` | `1px solid transparent` | `--brand-soft-hover` | Inline drawer upgrades, *Mark Disputed* |
| **Ghost** (`.btn-ghost`) | `transparent` | `--text-secondary` | `1px solid transparent` | `--bg-hover` | Toolbar icons, table sort, theme toggle |
| **Disabled State** | `--bg-subtle` | `--text-muted` | `1px solid --border-default` | *cursor: not-allowed* | Disabled **with** `aria-disabled="true"` + tooltip explaining why |

**Focus Ring (All Interactive Elements):**
```css
:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}
```
Never set `outline: none` without `:focus-visible` replacement.

### 5.2 Badges, Urgency Cliffs, Rule Codes & Dispositions
**WCAG 2.2 SC 1.4.1 (Non-Color Redundancy):** Every status/cliff badge pairs background+text color **with** a distinct leading geometric symbol (`▲`, `◆`, `●`, `✓`, `⊘`) and concise uppercase text label.

#### A. Claim-Window Cliff Pills (`WIN-ALERT`)
| Bucket | Condition | Symbol | Tokens | Exact Label |
| :--- | :--- | :---: | :--- | :--- |
| **CRITICAL** | `<= 3 days` left | `▲` | `--critical-bg` / `--critical-text` / `--critical-border` | `▲ 2d LEFT · CRIT` |
| **URGENT** | `4–7 days` left | `◆` | `--warning-bg` / `--warning-text` / `--warning-border` | `◆ 6d LEFT · URG` |
| **SOON** | `8–14 days` left | `●` | `--soon-bg` / `--soon-text` / `--soon-border` | `● 12d LEFT · SOON` |
| **OPEN** | `> 14 days` left | `○` | `--neutral-bg` / `--neutral-text` / `--neutral-border` | `○ 142d LEFT` |
| **FORFEITED** | `< 0 days` (expired) | `✕` | `--bg-subtle` / `--text-muted` / `--border-control` (strikethrough `$`) | `✕ EXPIRED` |

#### B. Audit Rule Code Chips (9 Deterministic Engine Modules)
Rendered with `.rule-chip`: `background: var(--bg-rule-pill); color: var(--text-rule-pill); font-family: var(--font-mono); font-size: 11px; font-weight: 600; padding: 2px 6px; border-radius: var(--radius-xs); letter-spacing: 0.03em;`.

| Module # | Rule Code(s) | Mode Badge Color | Short Label |
| :---: | :--- | :--- | :--- |
| 1 | `DUP-001`, `DUP-002` | Neutral | Duplicate / Double-Bill |
| 2 | `PAR-RATE` | `--chart-parcel` dot | Parcel Rate-Card |
| 3 | `PAR-DIM` | `--chart-parcel` dot | DIM Weight vs. SKU |
| 4 | `ACC-RESI`, `ACC-LIFT`, `ACC-AUTH` | `--chart-ltl` / `--chart-parcel` | Accessorial / Dock Guard |
| 5 | `3PL-PICK`, `3PL-KIT` | `--chart-3pl` dot | 3PL Pick / Kit Double-Count |
| 6 | `3PL-STOR`, `3PL-VAS` | `--chart-3pl` dot | 3PL Storage / Ghost VAS |
| 7 | `LTL-REWT`, `LTL-CLSS` | `--chart-ltl` dot | LTL Re-Weigh / NMFC Class |
| 8 | `WIN-ALERT` | `--critical-text` dot | Claim-Window Cliff |
| 9 | `REC-TRACK` | `--positive-text` dot | Recovery ROI Ledger |

#### C. Disposition Lifecycle Pills (`REC-TRACK`)
`OPEN` (neutral outline) → `DISPUTED` (Corrugated Bronze / info-soft + `→` arrow) → `CREDITED` (`--positive-*` + `✓`) | `REJECTED` (`--critical-*` + `✕`) | `WAIVED` (neutral muted + `⊘`).

#### D. Demo / Sample Disclosure Banner (Mandatory When Active)
Any workspace seeded with synthetic demo invoices (`$2,840` planted errors in 30 days of fake 3PL/LTL/UPS data) renders a persistent slim `36px` banner right below the topbar:
- Background: `--demo-bg`, text: `--demo-text`, bottom border: `1px solid --demo-border`.
- Copy: `◆ DEMO / SAMPLE DATA — Synthetic 30-day 3PL, LTL & UPS invoices ($2,840 planted variances). Never mix with client records. [Import Your CSVs] [Create Blank Workspace]`

### 5.3 Form Controls & Inputs
- Height: `36px` (`40px` Landing ROI calculator), `border: 1px solid var(--border-control)`, `background: var(--bg-surface)`, `border-radius: var(--radius-md)`.
- Labels always **above** inputs (`font-size: 12px; font-weight: 600; color: var(--text-secondary)`), never placeholder-only.
- Required marker: `*` with `aria-hidden="true"` + visible `(required)` note on form top.
- Inline error: `border-color: var(--critical-solid)`, error icon `▲` + helper text in `--critical-text` linked via `aria-describedby`.
- Suffix/Prefix add-ons (e.g., `$` currency, `days`, `lb`, `in`): muted recessed `--bg-subtle` well separated by `1px solid var(--border-default)`.
- **Number inputs** for ROI calculator & tolerances use `font-family: var(--font-mono); font-variant-numeric: tabular-nums;`.

### 5.4 Ledger Data Tables (Workhorse Component)
- Wrapper: `.table-wrap` with `overflow-x: auto; border: 1px solid var(--border-default); border-radius: var(--radius-lg); background: var(--bg-surface);` and `role="region" aria-label="..." tabindex="0"`.
- **Sticky Header:** `position: sticky; top: 0; z-index: var(--z-sticky-thead); background: var(--bg-thead); border-bottom: 1px solid var(--border-strong);` — uppercase `11–12px`, `--text-thead`, clickable `<button>` inside `<th>` with `aria-sort="ascending|descending|none"` and chevron indicator.
- **Row Accent Rules:**
  - Default row: `border-bottom: 1px solid var(--border-subtle)`.
  - Hover: `--bg-hover`.
  - Selected (checkbox checked): `--bg-row-selected` + `box-shadow: inset 3px 0 0 var(--brand-solid)`.
  - `CRITICAL <=3d` cliff row: `--bg-row-critical` + `box-shadow: inset 3px 0 0 var(--critical-solid)`.
- **Alignment:** Text columns left-aligned; **Rule Code** / **Tracking / PRO** monospace left-aligned; **Expected**, **Billed**, **Variance `$`**, **Days Left** strictly right-aligned `.num`.
- **Bulk Action Bar:** Fixed bottom floating bar (`z-index: var(--z-bulkbar)`, `--bg-hero-ink`, `--text-on-ink`, `--shadow-md`) appearing when `>=1` rows checked: *"14 findings selected · `$1,942.50` variance — [Mark Disputed] [Build Dispute Packet] [Export CSV] [Clear]"*.
- **Empty / Loading / Error States:**
  - *Empty (No Import Yet):* Inline SVG manifest outline + concise heading + *"Load Demo Workspace ($2,840 Sample)"* and *"Import CSV / EDI-210"* buttons.
  - *Zero Findings (Clean Audit):* Positive shield checkmark + *"No variances above `$0.05` tolerance across 1,420 lines audited."*
  - *Error:* `--critical-bg` card showing exact row/column failure + *"Download rejected rows CSV"* + retry action (never generic "Something went wrong").
- **Scroll-Margin Offset (WCAG 2.2 SC 2.4.11 Focus Not Obscured):** Every focusable table row/cell sets `scroll-margin-top: calc(var(--topbar-h) + 44px); scroll-margin-bottom: 72px;`.

### 5.5 Dropzone & Interactive CSV / EDI-210 Column Mapper
**WCAG 2.2 SC 2.5.7 (Dragging Movements):** Drag-and-drop MUST always have an equally prominent click/keyboard button (`<input type="file">`) AND a **Paste CSV / TSV / JSON / EDI-210** tab.
- Idle state: `border: 2px dashed var(--border-control); border-radius: var(--radius-lg); background: var(--bg-subtle); padding: var(--space-8); text-align: center;`.
- Drag-over / Focus-within: `border-color: var(--brand-solid); background: var(--brand-soft);`.
- Accepted format badges: `.CSV` `.TSV` `.JSON` `.EDI (X12 210)` + honest footnote: *"Structured portal exports only. Scanned image PDFs require CSV/XLS download from your carrier or 3PL portal (no native OCR)."*
- **Column Mapper Preview:** 5-row tabular preview showing raw file header → dropdown mapping to canonical FreightParity field (`tracking_or_pro`, `invoice_date`, `billed_amount`, `weight_lb`, `length_in`, `width_in`, `height_in`, `zone`, `accessorial_code`, `order_id`, `sku`, `qty`, `nmfc_class`, `bol_number`). Unmapped required fields highlight with `--warning-border` + `◆ Required`; saved vendor preset name input persists into `vendors` / presets table in SQLite.

### 5.6 Evidence Slide-Over Drawer & Modals
- **Evidence Drawer (`--drawer-w: 520px`, `100%` on `<768px`):** Opens from right on row click or `Enter` on focused row (`aria-modal="false"` side-inspect split on `>=1280px`; `role="dialog" aria-modal="true"` on narrower screens).
  - Contains: (1) Header (Finding ID, Rule Chip, Cliff Pill, Close `×` + `↑/↓` prev/next finding buttons), (2) **Variance Equation Box** (`Billed $148.20 − Expected $89.40 = +$58.80 Overcharge` with monospace exact formula & tolerance note), (3) Evidence JSON rendered as structured key-value table (e.g., `SKU Box: 12×10×8 in (6.9 lb DIM @ 139)` vs `Carrier Scan: 18×14×10 in (18.1 lb DIM)` or `BOL #4410: Class 70 / 480 lb` vs `Invoiced: Class 100 / 610 lb`), (4) Source provenance (Invoice file, line #, SHA-256 hash prefix, WMS/BOL join ref), (5) Disposition Transition controls + internal notes + recovered credit amount input, (6) Sticky Footer: `[Generate Single Dispute Memo] [Copy Email Draft]`.
- **Modals (`max-width: 560px` standard, `760px` packet builder):** Native `<dialog>` element (`showModal()`) for free focus trap, backdrop click/Escape handling, and inert background. `border: 1px solid var(--border-strong); border-radius: var(--radius-xl); box-shadow: var(--shadow-modal);`.
- **Toasts:** Top-right or bottom-right `role="status" aria-live="polite"` stack (`max 3`), auto-dismiss `5s` (errors persist until dismissed, `role="alert"`). Pause timer on hover/focus.

### 5.7 Icons (Inline SVG Micro-Set)
Stroke-based `16×16` / `20×20`, `viewBox="0 0 24 24"`, `stroke="currentColor"`, `stroke-width="1.75"`, `stroke-linecap="round"`, `stroke-linejoin="round"`, `fill="none"`. Keep minimal & industrial (~28 crisp icons: ledger, dashboard grid, filter, upload, download, printer, alert-triangle, clock-cliff, shield-lock, database-local, truck-ltl, box-3pl, parcel-pkg, check, x, chevron, copy, external, sun/moon, eye, settings, keyboard, users-agency).

---

## 6. Native Inline SVG Chart Palette & Specifications

All charts are rendered client-side via pure vanilla ES module helpers creating semantic `<svg viewBox="...">` elements—**zero Chart.js, zero D3, zero Canvas blur** (crisp at 2× Retina and vector-sharp in `@media print` PDFs!).

### 6.1 Accessibility Contract for Every SVG Chart
Every chart wraps inside a `<figure>`:
1. `<svg role="img" aria-labelledby="chart-title-id chart-desc-id">` containing `<title>` + concise `<desc>` summarizing exact totals.
2. Crisp HTML legend immediately below/beside `<svg>` using matching swatches **AND** SVG hatch/dash/marker shapes (colorblind-safe SC 1.4.1).
3. Interactive `<g>` / `<rect>` hover + keyboard focus tooltips (`tabindex="0"` displaying exact tabular values).
4. Optional `<details><summary>View data table</summary>…</details>` accessible raw table right under every chart for screen-reader and copy-paste CFO workflows.

### 6.2 Official 6-Series Industrial Chart Palette

| Semantic Slot | Light Hex | Contrast vs `#FFF` | Dark Hex | Contrast vs `#131B1E` | Non-Color Pattern / Shape Backup |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Parcel (`PAR-*`)** | `#0D5C4B` | 7.93:1 | `#4CD6B2` | 9.61:1 | Solid fill / circle marker `●` |
| **LTL Freight (`LTL-*`)** | `#285E7A` | 7.07:1 | `#6CB8DF` | 7.94:1 | Diagonal `45°` hatch / square `■` |
| **3PL / VAS (`3PL-*`)** | `#9A5B0A` | 5.42:1 | `#F0AE4E` | 9.03:1 | Horizontal stripe / diamond `◆` |
| **Overcharge / Critical Cliff** | `#B42A24` | 6.37:1 | `#F2746C` | 6.23:1 | Cross-hatch / triangle `▲` |
| **Disputed Pipeline** | `#7A4F2B` | 7.05:1 | `#CFA07A` | 7.45:1 | Dashed stroke (`4 3`) / bar outline |
| **Credited / Recovered** | `#166E4D` | 6.23:1 | `#4CD69C` | 9.48:1 | Solid fill w/ check callout |
| **Expected / Baseline** | `#52626A` | 6.34:1 | `#7A8D94` | 5.04:1 | Dotted/thin baseline rule (`2 2`) |
| **Waived / Rejected** | `#6C787E` | 4.54:1 | `#8E9FA6` | 6.37:1 | Light outline only |

### 6.3 Required Chart Blueprints
1. **Claim-Window Cliff Horizon (`WIN-ALERT`, Dashboard):** Vertical stacked bar chart across 5 buckets (`<=3d CRIT`, `4–7d URG`, `8–14d SOON`, `15–60d`, `61–180d`), showing **Recoverable `$` at risk** stacked by mode (Parcel / LTL / 3PL) with direct numeric labels above every bar. Bar min-height `3px` if non-zero.
2. **Variance by Audit Rule Module (Dashboard & Reports):** Horizontal sorted bar chart (e.g., `3PL-KIT`, `LTL-REWT`, `PAR-DIM`, `ACC-RESI`, `3PL-STOR`, `DUP-001`, `PAR-RATE`, `3PL-VAS`), tabular `$` label + finding count right-aligned at bar end, zero Y-axis clipping.
3. **Monthly Recovery ROI vs. Subscription Cost (Dashboard & Reports):** Grouped bar + horizontal cost benchmark line: `Detected $` (`--chart-overcharge` light / outline), `Disputed $` (`--chart-disputed`), `Credited $` (`--chart-credited`), crossed by dashed flat subscription cost reference line (e.g., `$349/mo` `[Estimate]`) visually proving ROI multiple (e.g., `4.8×`).
4. **Contingency vs. Flat-Fee Savings Curve (Landing Page Interactive Calculator):** Dual-line or paired bar SVG updating live on `<input>` events: cumulative annual spend retained under **FreightParity Flat-Fee** vs. **35%–50% Contingency Auditors** (citing A03 observed rates).
5. **Mode Breakdown Ring / Donut (Reports & Agency Rollup):** Minimal thin-ring donut (`stroke-width: 24`, `rx: 0`, `2px` white gap) showing Parcel vs. LTL vs. 3PL share of overcharges with total `$` centered in `--font-mono`.
6. **Expected vs. Billed Waterfall / Comparison (Evidence Drawer & Print Report):** Clean two-bar micro-SVG comparing `Contracted Expected` (`--chart-expected`) vs. `Carrier Billed` (`--chart-overcharge`) with bracket delta label (`+$58.80`).

*Print Chart Rule:* In `@media print`, swap SVG `<rect>` fills smoothly to crisp patterns + solid light-mode tokens (`print-color-adjust: exact`) so monochrome office laser printers distinguish every series clearly.

---

## 7. Full-Page Layout Wireframes

### 7.1 Landing Page (`/`, `public/index.html`)
Executive, conversion-focused, honest about scope & estimates, featuring an interactive **zero-signup ROI / Contingency-Tax Calculator** right above the fold or immediately below hero.

```text
+------------------------------------------------------------------------------+
| [■] FreightParity      Rules  Compare  Pricing  CLI  FAQ   [Try Live Demo]   |  <- sticky 60px, border-b
+------------------------------------------------------------------------------+
|  [● 100% LOCAL · NODE.JS + SQLITE · ZERO CLOUD UPLOADS]                      |
|                                                                              |
|  Stop paying 35%–50% contingency        +----------------------------------+ |
|  to audit your own freight.             | FREE INTERACTIVE ROI CALCULATOR  | |
|                                         | [Estimate / Illustrative Math]   | |
|  Reconcile 3PL pick/pack/storage,       | Monthly freight+3PL: [$40,000 ]  | |
|  LTL re-weighs & BOLs, and UPS/FedEx    | Catchable error %:   [ 3.0%   ]  | |
|  rate cards locally on your machine—    | Contingency fee %:   [  35%   ]  | |
|  and keep 100% of every recovered $.    |   (presets: 35% LS | 50% SAR)    | |
|                                         | -------------------------------- | |
|  [▶ Launch Interactive Demo ($2,840)]   | Leakage found/mo:     $1,200.00  | |
|  [Download / Run Free 1-Mo Check]       | Contingency tax/yr:  -$5,040/yr  | |
|                                         | FreightParity /yr:   -$1,790/yr* | |
|  *No signup · Works offline · CSV/EDI   | NET KEPT VS. 35%:    +$3,250/yr  | |
|                                         | [=== SVG Bar: Kept vs Tax ===]   | |
|                                         | *Illustrative; Starter annual.   | |
|                                         +----------------------------------+ |
+------------------------------------------------------------------------------+
| TRUST STRIP:  [Local .sqlite file]  [9 Deterministic Rules]  [Zero LLM Key]  |
|               [7–14 / 15 / 60 / 180-Day Claim Cliffs]  [No 35–50% Split]     |
+------------------------------------------------------------------------------+
| SECTION 1: WHAT 35%–50% CONTINGENCY AUDITORS MISS  (3-Column Ledger Cards)   |
|  [Parcel: UPS/FedEx]       [LTL Freight & BOL]       [3PL WMS & Storage]     |
|   · Rate-card & fuel %      · Signed BOL vs re-weigh  · Single-to-multi pick |
|   · DIM 139/166 vs SKU      · Cubic density & NMFC    · Kit BOM double-count |
|   · Resi/dock accessorial   · Bogus liftgate/inside   · Ghost VAS & pallets  |
|   · 15d MBG* / 180d bill    · Pre-dispute evidence    · 7–14d pre-pay cliff  |
+------------------------------------------------------------------------------+
| SECTION 2: ALL 9 DETERMINISTIC RULE MODULES (Compact 3×3 Monospace Grid)     |
|  [DUP-001] [PAR-RATE] [PAR-DIM] / [ACC-*] [3PL-PICK/KIT] [3PL-STOR/VAS]      |
|  [LTL-REWT/CLSS] [WIN-ALERT (exit 1)] [REC-TRACK (OPEN→DISPUTED→CREDITED)]   |
+------------------------------------------------------------------------------+
| SECTION 3: HEAD-TO-HEAD COMPARISON MATRIX (Full-width Ledger Table)          |
|  Option | Pricing Model | 3PL+LTL+Parcel | Rate-Card Privacy | Onboarding    |
|  Share A Refund (~50%), LateShipment (~35%), 71lbs (35–50%) [A03 cited]      |
|  Enterprise FAP (ShipSigma, Sifted, Intelligent Audit)                       |
|  Excel / Google Sheets  |  **FreightParity (Flat-Fee Local SQLite)**         |
+------------------------------------------------------------------------------+
| SECTION 4: CLI + WEB UI DUAL WORKFLOW  (--cli-bg dark code block)            |
|  $ freightparity import-invoice --preset ups_billing ups_nov.csv             |
|  $ freightparity audit --tolerance 0.05 --window-alerts   # exits 1 on CRIT  |
|  $ freightparity serve --port 4310                        # drag-and-drop UI |
|  [Pre-shipped presets: UPS · FedEx · Shopify · ShipStation · 3PL · LTL · 210]|
+------------------------------------------------------------------------------+
| SECTION 5: PRICING (Honest [Estimate] labels · Annual toggle: Save ~25%)     |
|  [Entry Wedge: $349] [Starter: $199/mo] [Growth: $349/mo★] [Agency: $599/mo] |
|  100% credited 30d   $1,790/yr · 3 vnd   $3,190/yr · EDI   $5,490/yr · WL    |
|  Optional add-on strip: Free 1-Month Checker · $750 DFY CSV-Mapping Setup    |
+------------------------------------------------------------------------------+
| SECTION 6: HONEST BOUNDARIES & FAQ (No Bluffing Box)                         |
|  ✓ Structured CSV/TSV/JSON/EDI-210 only — NO native OCR for scanned PDFs     |
|  ✓ Generates dispute packets & email drafts — NO brittle portal auto-scrapers|
|  ✓ Contract MBG-waiver toggle so waived late fees are never overstated       |
|  ✓ Informal brand note; figures cited to A03 or flagged [Illustrative Est.]  |
+------------------------------------------------------------------------------+
| FOOTER: FreightParity · Local-First Ledger · /app Demo · Docs · Offline Spec |
+------------------------------------------------------------------------------+
```

### 7.2 Onboarding / First-Run Wizard (`/app#/onboarding`)
Designed so non-technical Ops Managers reach value in `<60 seconds` without touching a terminal.

```text
+------------------------------------------------------------------------------+
| [■] FreightParity Setup      Step 2 of 4: Contract Defaults & Claim Windows  |
| [● Workspace] ─── [● Contract Rules] ─── [○ Vendors & Presets] ─── [○ Import]|
+------------------------------------------------------------------------------+
|  +------------------------------------------------------------------------+  |
|  | How would you like to start? (Step 1 option / Quick Skip above)        |  |
|  | [ (●) Start Blank Private Ledger ]   [ ( ) Load $2,840 Sample Demo ]   |  |
|  +------------------------------------------------------------------------+  |
|                                                                              |
|  Default Workspace Name:    [ Acme Home Goods LLC            ]               |
|  SQLite Database Path:      [ ./data/acme-home-goods.sqlite  ] (local only)  |
|                                                                              |
|  Audit Tolerance ($):       [ $ 0.05 ]  (ignore rounding <= $0.05)           |
|  Parcel DIM Divisor:        [ 139    ]  (presets: 139 Comm | 166 Retail)     |
|  [ ] My UPS/FedEx contract WAIVES Money-Back Guarantee (late delivery)       |
|      ↳ When checked, FreightParity suppresses unclaimable 15d MBG alerts.    |
|                                                                              |
|  Default Claim-Window Cliffs (editable per vendor later):                    |
|   3PL Pre-Pay: [ 14 ] d | MBG: [ 15 ] d | Loss/Dmg: [ 60 ] d | Parcel:[180]d |
|                                                                              |
|  [Skip Setup & Load Demo]                         [← Back]   [Save & Next →] |
+------------------------------------------------------------------------------+
```
- Step 3 (**Vendors & Presets**): Checkboxes to activate UPS Billing Center, FedEx Billing Online, Shopify, ShipStation, Generic 3PL WMS, Standard LTL BOL, or EDI-210 mapping templates.
- Step 4 (**First Import**): Drag-and-drop / File Picker / Paste CSV dropzone with live preview + *"Run Audit Now"* button triggering immediate transition to Dashboard.

### 7.3 App Shell & Dashboard (`/app#/dashboard`)
Persistent left navigation rail (`232px`), slim `56px` topbar with workspace switcher, global search, theme toggle, local-only lock pill, and optional `36px` Demo Disclosure banner.

```text
+---------------+--------------------------------------------------------------+
| [■] Freight   | Workspace: [Acme Demo ▾]  ● Local .sqlite  [?] [◐] [+Import] |
|     Parity    +--------------------------------------------------------------+
|               | ◆ DEMO / SAMPLE DATA — Synthetic 30d invoices ($2,840)       |
| MAIN          +--------------------------------------------------------------+
| > Dashboard   | ▲ $1,142.80 in 7 findings expires in <=3 days! [Triage Now]  |
|   Workbench   +--------------------------------------------------------------+
|   Imports (6) | +--------------+ +--------------+ +-----------+ +----------+ |
|   Reports     | | OPEN LEAKAGE | | <=7d AT RISK | | CREDITED  | | ROI MULT | |
|               | |   $2,840.45  | |   $1,684.20  | |   $920.00 | |   4.6×   | |
| MASTER DATA   | | 43 findings  | | 11 findings  | | 8 claims  | | vs $199  | |
|   Vendors     | +--------------+ +--------------+ +-----------+ +----------+ |
|   Rate Cards  |                                                              |
|   SKU & Addr  | +---------------------------+ +----------------------------+ |
|               | | Claim-Window Cliff Horizon| | Variance by Rule Module    | |
| SYSTEM        | | [SVG Stacked Bar Chart]   | | [SVG Horizontal Bar Chart] | |
|   Settings    | | <=3d | 4-7d | 8-14 | <=60 | | 3PL-KIT  ████████  $780    | |
|               | | $1.1k| $541 | $412 | $590 | | LTL-REWT ██████    $612    | |
| ------------- | +---------------------------+ | PAR-DIM  █████     $495    | |
| ./data/demo   |                               | ACC-RESI ████      $388    | |
| .sqlite · WAL |                               +----------------------------+ |
| Starter Tier  | +---------------------------+ +----------------------------+ |
| Local · Offline| | Monthly Recovery ROI     | | Urgent Expiring Queue      | |
|               | | [SVG Grouped Bar + Line]  | | ▲ 2d · LTL-REWT · +$248.00 | |
|               | | Detected / Disp / Credit  | | ▲ 3d · 3PL-KIT  · +$190.50 | |
|               | +---------------------------+ | ◆ 6d · PAR-DIM  · +$82.40  | |
|               |                               | [View All in Workbench →]  | |
+---------------+--------------------------------------------------------------+
```

### 7.4 Discrepancy Workbench (`/app#/workbench`)
High-density split-pane audit workspace built for fast keyboard triage (`j`/`k` navigate, `Space` select, `Enter` open evidence, `d` mark Disputed, `c` mark Credited, `/` focus search).

```text
+---------------+--------------------------------------------------------------+
| (Sidebar)     | Discrepancy Workbench          [Export CSV] [Build Packet ▾] |
|               +--------------------------------------------------------------+
|               | [🔍 Search tracking, PRO, order, SKU...]  [Filters (3) ▾]    |
|               | Mode:[All|Parcel|LTL|3PL]  Rule:[All ▾]  Cliff:[<=7d ▾]      |
|               | Status:[OPEN ▾]  Min $:[$10]  Density:[Comfort|Compact]      |
+---------------+-------------------------------------+------------------------+
| (Sidebar)     | [ ]| CLIFF   | RULE     | REF / PRO | EVIDENCE DRAWER (520px)|
|               |    |         |          | + EXPECTED| #F-1042  [PAR-DIM]  [×]|
|               |    |         |          | BILLED | $ | ▲ 2d LEFT · CRIT      |
|               | ---+---------+----------+-----------+------------------------|
|               | [x]| ▲ 2d    | LTL-REWT | PRO-88412 | Billed   - Expected =  |
|               |    | CRIT    |          |   +$248.00| $148.20    $89.40      |
|               | ---+---------+----------+-----------+ OVERCHARGE: +$58.80    |
|               | [ ]| ▲ 3d    | 3PL-KIT  | ORD-90211 | [SVG 2-Bar Diff Chart] |
|               |    | CRIT    |          |   +$190.50| ---------------------- |
|               | ---+---------+----------+-----------+ SKU Master vs Carrier  |
|               | [x]| ◆ 6d    | PAR-DIM  | 1Z999AA1  | Box: 12×10×8" (6.9 lb) |
|               |    | URG     |          |    +$58.80| Bill:18×14×10"(18.1 lb)|
|               | ---+---------+----------+-----------+ Divisor: 139 (Comm)    |
|               | [ ]| ○ 142d  | ACC-RESI | 1Z999AA4  | File: ups_nov.csv #412 |
|               |    |         |          |    +$16.20| SHA256: 9f4a...c82e    |
|               |                                     | ---------------------- |
|               | Showing 1–25 of 43 · [‹ 1 2 ›]      | Status: [OPEN ▾]       |
|               |                                     | Notes: [_____________] |
|               +-------------------------------------+ [Copy Email] [Dispute] |
+---------------+-------------------------------------+------------------------+
| (Floating dark bulk bar when >=1 selected): 2 selected · $306.80 [Build Pkt] |
+------------------------------------------------------------------------------+
```
*(Full desktop table columns when drawer is closed: Checkbox · Cliff · Rule · Vendor · Ref/BOL/Order · Expected · Billed · Variance `$` · Status · Action. On `<1280px` drawer overlays main table with backdrop.)*

### 7.5 Reports, Dispute Packets & White-Label Preview (`/app#/reports`)

```text
+---------------+--------------------------------------------------------------+
| (Sidebar)     | Reports & Dispute Packets           [+ New Dispute Packet]   |
|               +--------------------------------------------------------------+
|               | [Packet Builder]  [Packet Archive (4)]  [Executive Summary]  |
|               +--------------------------+-----------------------------------+
|               | BUILD CONFIGURATION      | LIVE PRINT-TO-PDF PREVIEW (8.5×11)|
|               | Vendor: [UPS Parcel ▾]   | +-------------------------------+ |
|               | Group:  [By Rule ▾]      | | [Logo] ACME / AGENCY HEADER   | |
|               | Scope:  [OPEN + <=14d ▾] | | CREDIT-MEMO DISPUTE PACKET    | |
|               | Format: [x] Print HTML   | | Packet #DP-2026-004           | |
|               |         [x] Line CSV     | | SHA256: 3d91...e4b0 · 11 rows | |
|               |         [x] Email Draft  | | TOTAL CLAIMED:     $1,248.60  | |
|               | White-Label Brand (T3):  | | ----------------------------- | |
|               |  Header: [LedgerCFO LLC] | | Line | Ref | Rule | Var ($)   | |
|               |  [ ] Hide FreightParity  | |  01  | 1Z..| DIM  |  +$58.80  | |
|               |                          | |  02  | 1Z..| RESI |  +$16.20  | |
|               | [Freeze SHA-256 & Export]| | ----------------------------- | |
|               | [🖨 Print / Save PDF]    | | Ready-to-send email draft...  | |
|               +--------------------------+ +-------------------------------+ |
|               | FROZEN PACKET ARCHIVE (dispute_packets table)                |
|               | ID | Date | Vendor | Rows | Claimed $ | Recovered $ | Actions|
+---------------+--------------------------------------------------------------+
```

### 7.6 Settings, Workspaces & Data Sovereignty (`/app#/settings`)

```text
+---------------+--------------------------------------------------------------+
| (Sidebar)     | Settings & Workspace Administration                          |
+---------------+--------------------------------------------------------------+
| [Workspaces] [Vendors & Windows] [Master Data] [Presets] [License & Billing] |
| [Appearance & Shortcuts]                                                     |
+------------------------------------------------------------------------------+
| WORKSPACES (Tier 3 Agency: Unlimited isolated SQLite files)                  |
|  ● Acme Home Goods   ./data/acme.sqlite      WAL · 4.2 MB   [Active] [Backup]|
|  ○ Demo Sandbox      ./data/demo.sqlite      WAL · 1.1 MB   [Switch] [Reset] |
|  [+ Create Isolated Client Workspace]  (Tier lock badge if Starter/Growth)   |
| ---------------------------------------------------------------------------- |
| LICENSE, ENTITLEMENTS & BILLING WEBHOOKS                                     |
|  Current Plan:  Ops Starter (1 workspace / 3 vendors)   [Compare Tiers]      |
|  Offline Signed License Key (HMAC/Ed25519 verified locally, zero phone-home):|
|   [ FP1-EYJ...paste key here...                                ] [Verify Key]|
|  Webhook Status (server-side, disabled cleanly until env secrets set):       |
|   · Stripe HMAC Webhook:        ○ Disabled (STRIPE_WEBHOOK_SECRET unset)     |
|   · LemonSqueezy HMAC Webhook:  ○ Disabled (LEMONSQUEEZY_WEBHOOK_SECRET unset|
| ---------------------------------------------------------------------------- |
| APPEARANCE & ACCESSIBILITY                                                   |
|  Theme: (●) Light Ledger  ( ) High-Contrast Dark  ( ) Follow OS              |
|  Table Density: (●) Comfortable (42px)  ( ) Compact CFO (32px)               |
|  [View Keyboard Shortcuts (?)]  [Export Full SQLite Backup (.sqlite)]        |
+------------------------------------------------------------------------------+
```
*(Per [A08](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md), note internally that Stripe is the recommended live US payment rail; LemonSqueezy webhook verification remains cleanly built and disabled-by-default until env secrets are configured, per locked stack spec.)*

---

## 8. Print Stylesheet Rules (`@media print` — `public/css/print.css`)

Used directly for **Carrier / 3PL Credit-Memo Dispute Packets**, **Ready-to-Send Email Memos**, and **White-Label Executive Audit Reports** via `window.print()` → Save as PDF (zero server-side Puppeteer/Chromium needed!).

```css
@media print {
  @page {
    size: letter portrait;
    margin: 0.55in 0.5in 0.65in 0.5in;
    @bottom-left {
      content: "Prepared locally · Confidential Commercial Audit";
      font: 8pt ui-sans-serif, system-ui, sans-serif;
      color: #4B585F;
    }
    @bottom-right {
      content: "Page " counter(page) " of " counter(pages);
      font: 8pt ui-monospace, Consolas, monospace;
      color: #4B585F;
    }
  }

  /* Force crisp high-contrast light ink even if user printed from Dark Mode */
  :root, [data-theme="dark"], [data-theme="light"] {
    --bg-canvas: #FFFFFF !important;
    --bg-surface: #FFFFFF !important;
    --bg-subtle: #F2F4F3 !important;
    --bg-thead: #E9ECEA !important;
    --text-primary: #000000 !important;
    --text-secondary: #1F292E !important;
    --text-muted: #3F4B51 !important;
    --border-default: #9AA6AC !important;
    --border-strong: #1F292E !important;
  }

  /* Strip interactive chrome */
  .sidebar, .topbar, .demo-banner, .filter-bar, .bulk-bar,
  .btn, .no-print, .toast-stack, .drawer-backdrop, dialog:not([open]) {
    display: none !important;
  }

  body {
    background: #FFFFFF !important;
    color: #000000 !important;
    font-size: 9.5pt !important;
    line-height: 1.35 !important;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .app-shell, .main-content, .report-preview {
    display: block !important;
    width: 100% !important;
    max-width: none !important;
    margin: 0 !important;
    padding: 0 !important;
    box-shadow: none !important;
    border: none !important;
  }

  /* Prevent ugly mid-row / mid-chart splits */
  .print-card, .kpi-grid, .chart-figure, .signature-block, tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  /* Keep table headers repeating cleanly on multi-page dispute schedules */
  table.print-ledger { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
  table.print-ledger thead { display: table-header-group; }
  table.print-ledger th {
    background: #E9ECEA !important;
    color: #000000 !important;
    border-top: 1.5pt solid #000000;
    border-bottom: 1pt solid #000000;
    padding: 5pt 6pt;
    text-align: left;
  }
  table.print-ledger td {
    border-bottom: 0.5pt solid #B8C1C5;
    padding: 4pt 6pt;
    vertical-align: top;
  }

  /* Landscape option for wide 10-column line-item annexes */
  .print-annex-wide { page: wide; break-before: page; }
  @page wide { size: letter landscape; margin: 0.45in; }

  /* Preserve rule code badges cleanly with minimal ink */
  .rule-chip {
    background: #FFFFFF !important;
    color: #000000 !important;
    border: 0.75pt solid #000000 !important;
  }

  /* Explicit link target visibility for email/portal references */
  a[href^="mailto:"]::after { content: " (" attr(href) ")"; font-size: 8pt; }

  /* Frozen Packet Audit Stamp Footer */
  .packet-audit-stamp {
    margin-top: 18pt;
    padding-top: 8pt;
    border-top: 1pt solid #000000;
    font: 8pt ui-monospace, Consolas, monospace;
    color: #1F292E;
  }
}
```

**Mandatory Print Packet Anatomy:**
1. Header band with White-Label brand logo (or FreightParity mark), **Packet ID**, **Generated Timestamp**, **Vendor**, **Dispute Basis**, and **Frozen SHA-256 Digest**.
2. Executive Total Box (`Claimed $`, `Line Items`, `Earliest Claim Deadline`, `Recovery Reference`).
3. Ready-to-send concise Cover Note / Credit-Memo Demand Letter (with exact contract/BOL citation placeholders).
4. Optional Chart Summary (SVG Mode Breakdown + Rule Breakdown, vector sharp).
5. Itemized Line-Item Dispute Schedule (Landscape annex automatically if `> 7` columns).
6. Methodology Footnote (*"All variances computed deterministically offline against user-imported contracted rate cards, SKU box-master, address book, WMS logs, and signed BOLs. Rounded tolerance: `$0.05`."*).

---

## 9. Keyboard Navigation & WCAG 2.2 AA Checklist

### 9.1 Required Landmarks & ARIA Structure
- Skip link as first focusable element: `<a class="skip-link" href="#main-content">Skip to main content</a>` (visible on focus).
- Landmarks: `<header>`, `<nav aria-label="Primary">`, `<main id="main-content">`, `<aside aria-label="Finding evidence">`, `<footer>`.
- Unique descriptive `<title>` per route (e.g., `Discrepancy Workbench — FreightParity`).
- Route navigation updates focus or announces route change via `<div class="sr-only" aria-live="polite" id="route-announcer">`.

### 9.2 App Keyboard Shortcuts Matrix (Suppress When Typing in Inputs)

| Key | Action | Context |
| :--- | :--- | :--- |
| `?` | Toggle Keyboard Shortcuts `<dialog>` | Global |
| `g` then `d` / `w` / `i` / `r` / `s` | Jump to Dashboard / Workbench / Imports / Reports / Settings | Global |
| `/` | Focus search input | Workbench / Imports |
| `j` / `k` or `↓` / `↑` | Move active row cursor in ledger table | Workbench |
| `Space` | Toggle checkbox selection on focused row | Workbench |
| `Enter` | Open / focus Evidence Drawer for active row | Workbench |
| `d` / `c` | Mark active/selected finding `DISPUTED` / `CREDITED` | Workbench |
| `Escape` | Close modal, popover, or Evidence Drawer (restore trigger focus) | Global |
| `Shift + E` | Open Export / Dispute Packet builder | Workbench / Reports |

### 9.3 Release QA Verification Gates (Zero Violations)
- [ ] Zero external `http(s)://` font, script, stylesheet, or image requests (`DevTools → Network` clean offline).
- [ ] Light and Dark modes pass WCAG 2.2 AA (`>= 4.5:1` text, `>= 3:1` UI borders & SVG marks).
- [ ] All interactive targets `>= 24×24px` (SC 2.5.8); drag-and-drop has file-picker + paste fallback (SC 2.5.7).
- [ ] Focused table rows clear sticky header and bulk bar via `scroll-margin` (SC 2.4.11).
- [ ] Status, cliff urgency, and SVG chart series convey meaning via text + symbol/pattern, not color alone (SC 1.4.1).
- [ ] Every financial column renders `--font-mono` with `tabular-nums`, right-aligned.
- [ ] Print-to-PDF verified from both Light and Dark themes on US Letter Portrait & Landscape annex with zero clipped columns or cut-off rows.
- [ ] Synthetic demo dataset clearly displays persistent `DEMO / SAMPLE DATA` banner; estimates & competitor rates preserve explicit `[Estimate]` / `[Illustrative]` / source citations.

---

## 10. Editorial Voice & Truthfulness Rules

1. **Be Precise, Never Promotional:** Prefer *"Catches 11 findings expiring within 7 days (`$1,684.20`)"* over *"AI-powered savings magic unlocked!"*.
2. **State Source & Uncertainty Explicitly:**
   - Industry error rates (`5%–11%`) and incumbent contingency splits (`Share A Refund ~50%`, `LateShipment.com ~35%`, `71lbs 35%–50%`) cite [A03](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md).
   - Pricing tiers (`$349` pack, `$199/$349/$599/mo`, `$750` DFY setup) and Landing ROI Calculator defaults carry explicit **`[Estimate]`** / **`[Illustrative Estimate]`** labels.
   - Sample workspace figures (`$2,840`) carry explicit **`DEMO / SAMPLE DATA`** markers.
3. **Never Hide Honest Boundaries:** Prominently clarify no native OCR for scanned image PDFs, no carrier-portal auto-filing scrapers, and configurable MBG-waiver toggles.
4. **Zero Fabricated Metrics or Testimonials:** Never place fake customer quotes, fake logos, fake SOC-2 seals, or fake live-savings counters anywhere in `public/index.html` or `public/app.html`.

---

*Authoritative companion files referenced:*
- [A10_WINNING_BRIEF.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A10_WINNING_BRIEF.md)
- [A03_niche_freight_audit.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A03_niche_freight_audit.md)
- [A08_pricing_wtp_matrix.md](file:///C:/Users/prash/.gemini/antigravity/scratch/venture-studio-product/docs/research/A08_pricing_wtp_matrix.md)
