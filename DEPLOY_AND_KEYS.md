# FreightParity — Free API Keys & Cloud Deploy Checklist

> **Everything is already wired in code.** Once you paste your free keys below into your cloud host (Render / Railway / Fly.io) or `.env`, every SaaS feature switches on automatically.

## 1. Free API Keys You Need (All Have $0/mo Starter Tiers)

| Feature | Env Variable(s) | Free Option & Where to Get It |
| :--- | :--- | :--- |
| **Sending Emails** (verification, forgot password, alerts) | `RESEND_API_KEY`<br>`NOTIFY_FROM` | **[Resend](https://resend.com)** — **3,000 emails/mo free**. Sign up → API Keys → Create Key. Verify a domain (or use their test sender while testing). |
| **Continue with Google** (verified sign-in, no passwords!) | `GOOGLE_CLIENT_ID`<br>`GOOGLE_CLIENT_SECRET` | **[Google Cloud Console](https://console.cloud.google.com)** — **Free forever**. Create project → OAuth consent screen (External) → Credentials → OAuth Client ID (Web app). Add redirect URL: `https://YOUR-DOMAIN/api/auth/google/callback`. |
| **Payments & Tax/VAT/GST** *(supports UPI & cards!)* | `DODO_CHECKOUT_URL`<br>`DODO_WEBHOOK_SECRET`<br>`DODO_API_KEY`<br>`DODO_PRODUCT_IDS_JSON` | **[Dodo Payments](https://dodopayments.com)** — **$0/mo fixed fee** (small % per sale, no Pvt Ltd/LLP required, native **UPI & UPI AutoPay** in India + global cards). Create products matching **Basic ($20/mo, $200/yr)**, **Pro ($49/mo, $490/yr)**, **Agency ($99/mo, $990/yr)**, and **One-Time Audit Pack ($349 once)** + webhook pointing to `https://YOUR-DOMAIN/api/webhooks/dodo`. |
| **Server URL & Security** | `NODE_ENV=production`<br>`HOST=0.0.0.0`<br>`PORT=4310`<br>`PUBLIC_BASE_URL=https://YOUR-DOMAIN`<br>`TRUST_PROXY=true`<br>`EMAIL_MX_CHECK_ENABLED=true` | Built-in — just set your live HTTPS URL! |
| **2FA (Authenticator App)** | *None needed!* | **Built-in & $0 forever** (works with Google Authenticator, Microsoft Authenticator, Authy). |
| **Email Domain Check (MX + Temp-Mail Block)** | *None needed!* | **Built-in & $0 forever** (uses Node.js DNS). |

> **Never commit `.env` to GitHub!** Paste secrets directly into your host's Environment Variables dashboard. `.gitignore` already blocks `.env` and `data/`.

---

## 2. Recommended Cloud Hosting Options
- **Best for $0 Demoing (No card):** Run locally (`node src/server.js`) + `cloudflared tunnel --url http://127.0.0.1:4310` for an instant free HTTPS link.
- **Best for Real 24/7 Cloud SaaS (~$5–$7/mo once you have 1st paying customer):** **Render Web Service** (with persistent disk mounted at `/data/sqlite` using `render.yaml`) or **Railway / Fly.io** with a persistent volume at `/data/sqlite`.
  - *Warning:* Render's **free** tier wipes local files on sleep — use a persistent disk before storing real customer accounts!

## 3. GitHub + Deploy Steps (5 Minutes)
```powershell
cd C:\Users\prash\.gemini\antigravity\scratch\venture-studio-product
git init
git status          # Confirm .env and data/ are NOT listed!
git add .
git commit -m "FreightParity Cloud SaaS v1.0"
# Create a PRIVATE repo on github.com, then:
# git remote add origin https://github.com/YOUR-USER/freightparity.git
# git branch -M main
# git push -u origin main
```
Then on **Render**: **New → Blueprint** → pick your GitHub repo → paste the env vars from Section 1 → **Deploy**!

## 4. Before Taking Real Customer Money
1. Have a lawyer review `public/terms.html` and `public/privacy.html` (starter drafts only).
2. Test 1 real checkout & webhook in Dodo Payments test mode.
3. Send 1 real Forgot Password + Email Verification email via Resend.
4. Set a daily backup (`node bin/cli.js backup --out /data/backups/daily.sqlite`).
