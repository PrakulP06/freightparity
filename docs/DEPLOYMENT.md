# Cloud Deployment Guide — FreightParity

## 1. Recommended: GitHub → Render Blueprint (`render.yaml`)
1. Push your repo to GitHub (`.gitignore` already excludes `.env` and `data/`).
2. In **[dashboard.render.com](https://dashboard.render.com)**, choose **New + → Blueprint** and select **`PrakulP06/freightparity`**.
3. [render.yaml](../render.yaml) sets up:
   - Docker runtime (`./Dockerfile`)
   - Health check: `/api/health`
   - Port `4310` with `TRUST_PROXY=true` and `EMAIL_MX_CHECK_ENABLED=true`
   - **1 GB persistent disk at `/data/sqlite`** (`DB_PATH=/data/sqlite/app.sqlite`)
4. Add your secret env vars inside Render's **Environment** dashboard (never commit `.env`!):
   - `PUBLIC_BASE_URL=https://YOUR-APP.onrender.com`
   - `RESEND_API_KEY` + `NOTIFY_FROM`
   - `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`
   - `DODO_API_KEY` + `DODO_WEBHOOK_SECRET` + `DODO_PRODUCT_IDS_JSON`
5. Update **Google Cloud Console** (`https://YOUR-APP.onrender.com` + `.../api/auth/google/callback`) and **Dodo Payments Webhook** (`https://YOUR-APP.onrender.com/api/webhooks/dodo`).

> **Important Disk Warning:** Render's **free** tier uses an ephemeral disk that wipes SQLite whenever the container sleeps or redeploys. Always use the **Starter (~$7/mo)** persistent disk before storing real customer accounts.

## 2. $0/Month Live Demo Alternative (No Credit Card)
```powershell
$env:PORT="4323"
$env:PUBLIC_BASE_URL="http://127.0.0.1:4323"
node --no-warnings=ExperimentalWarning --env-file=.env src/server.js

# In a second terminal, create a free temporary HTTPS link:
cloudflared tunnel --url http://127.0.0.1:4323
```

## 3. Docker Compose (Self-Hosted VPS)
```sh
docker compose up -d --build
curl http://127.0.0.1:4310/api/health
```
Persists SQLite in the `freightparity_sqlite` volume mounted at `/data/sqlite` (`WAL` mode + `busy_timeout=5000`).

## 4. Safe SQLite Backups (`VACUUM INTO`)
Never copy a live WAL-mode `.sqlite` file directly while writes occur. Run:
```sh
node bin/cli.js backup --out ./backups/freightparity-daily.sqlite
```
Schedule daily backups and sync them to encrypted off-site storage (Backblaze B2, S3, or Drive).

## 5. Custom Domain & Resend Email Note
- Render gives you `https://your-app.onrender.com` for free (`Google Sign-In` and `Dodo Payments` work on it).
- Without a custom domain verified in **Resend → Domains**, `onboarding@resend.dev` can only send emails to the Gmail on your Resend account. Buy a domain when ready to email external users and switch `NOTIFY_FROM` to `FreightParity <noreply@yourdomain.com>`.
