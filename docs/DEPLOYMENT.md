# Deployment & Operations Guide — FreightParity

## 1. $0/Month Student Deployment Path (Start Here)

### Option A: Local Machine + Free Cloudflare Tunnel (Recommended $0/mo)
Run FreightParity locally on Windows, macOS, or Linux with zero cloud bills and zero data leaving your disk:
```sh
node --version   # Requires Node.js v24.16.0+ (built-in node:sqlite)
PORT=4310 DB_PATH=./data/app.sqlite node src/server.js
```
To share a **live customer demo** (`SAMPLE — DEMO DATA`) securely without deploying to a paid server:
```sh
cloudflared tunnel --url http://127.0.0.1:4310
```
- Costs **$0/month**, requires no credit card, and gives you an instant HTTPS URL for live walkthroughs.

### Option B: Free Container + External SQLite Cloud Note (Future Scale)
- You can host stateless `free_preview` demos on free container platforms if you treat them as **ephemeral demo sandboxes only** (`POST /api/demo/start`).
- Because FreightParity uses local `node:sqlite` (`DatabaseSync`), multi-tenant cloud hosting at scale would later pair with a free-tier SQLite-compatible backend (e.g., **Turso** or **Cloudflare D1**) — not yet wired into the current zero-dependency local engine.

## 2. CRITICAL WARNING: Render's Paid Disk Trap
> **DO NOT deploy customer or production workspaces to Render's free web service tier.**
> - Render's **free tier uses an ephemeral filesystem**: every sleep (~15 min idle) or redeploy **permanently wipes `/data/sqlite/app.sqlite`**.
> - Persistent `disk:` mounts in [`render.yaml`](../render.yaml) **require a paid Render plan + credit card on file**.
> - Use Option A ($0 local + Cloudflare Tunnel) until paid customer revenue covers a paid Render disk or VPS.

## 3. Production Container (`docker-compose.yml` & `render.yaml`)
- **Docker Compose (VPS or local container):**
  ```sh
  docker compose up -d --build
  curl http://127.0.0.1:4310/api/health
  ```
  Persists SQLite in Docker volume `freightparity_sqlite` mounted at `/data/sqlite` (`DB_PATH=/data/sqlite/app.sqlite`, `SQLITE_JOURNAL_MODE=WAL`).
- **Render Paid Tier:** Push repo and deploy via [`render.yaml`](../render.yaml) (`plan: starter` or higher, `disk:` mounted at `/data/sqlite`, `healthCheckPath: /api/health`).

## 4. Daily Backups (`freightparity backup` via `VACUUM INTO`)
Never copy a live WAL-mode `.sqlite` file directly while writes occur. Use `freightparity backup`, which runs SQLite `VACUUM INTO` for a consistent, atomic snapshot:
```sh
node bin/cli.js backup --out ./backups/freightparity-$(date +%F).sqlite
# Or via linked CLI bin:
freightparity backup --out /backups/freightparity-daily.sqlite
```
- **Windows Task Scheduler / Linux cron:** Run daily and sync the resulting snapshot file to encrypted off-site storage (Backblaze B2 / S3 / Google Drive).

## 5. Ed25519 Offline License Keygen Steps
FreightParity verifies offline license tokens (`v`, `tierId`, `email`, `maxWorkspaces`, `issuedAt`, `exp`, `lid`) using Node's built-in `node:crypto` Ed25519:
```sh
node -e "const c=require('node:crypto');const {publicKey,privateKey}=c.generateKeyPairSync('ed25519',{publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});console.log(publicKey);console.error(privateKey);"
```
1. Store the **private key** strictly offline on your founder machine (never commit it or upload to Render).
2. Set `LICENSE_PUBLIC_KEY_PEM` (PEM) in `.env` / `docker-compose.yml` / Render secrets so `POST /api/billing/license/activate` verifies signatures locally.
