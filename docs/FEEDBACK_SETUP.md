# Desk2D Bug Report & Feature Request System (Cloudflare Free Tier)

Desk2D provides a low-friction, privacy-first feedback workflow both **in-app** (`⚑ Feedback` button in the top bar, `? Help` dialog, or `FEEDBACK` / `BUG` / `FEATUREREQUEST` commands) and **on `desk2d.com`** (`/feedback/` in English, `/da/feedback/` in Danish).

## Privacy & UX Defaults
- **Minimal typing:** Bug vs. Feature toggle, 1-click area chips, one short description field (title is auto-derived from the first sentence), optional email.
- **Privacy-first defaults:**
  - Technical diagnostics (`Desk2D` version, OS/browser metadata, entity/layer/block counts, recent command names, redacted recent errors — **zero drawing geometry or text**) are selected by default for bug reports and inspectable in full before sending.
  - **Client ID:** the dialog shows one copyable line (Copy button) that is also part of Technical diagnostics (`diagnostics.json` → `app.client`, the summary's `Client:` line and local crash reports), for example
    `Desk2D 1.0.0-beta.36 · build 094616ae12c4 · channel Web · profile v1-clean · Preview off · groups 13/18 · SW current`.
    It contains exactly: the app version; the build ID (first 12 hex digits of the git commit the bundle was built from, `+dirty` if tracked files differed, `unknown` without git or `DESK2D_BUILD_COMMIT`); the install channel (`Store`, `NSIS`, `MSI`, `Portable`, `Web`, `DEB`, `AppImage`, `macOS` or `unknown`); the build profile; the Preview setting; the number of enabled feature groups (the JSON also lists their ids); and the Service Worker state (`SW none`, `SW current`, `SW unknown`, or `OLD CODE RUNNING: …` with the other build ID when a newer build is downloaded or active while the old code still runs — the dialog then also shows a reload warning). No user names, paths, file or drawing names, customer data, device or user IDs or IP addresses.
    The channel comes only from existing signals: the bundle kind reported by the desktop shell (MSIX = Microsoft Store), the Portable ZIP launcher's own answer on `GET /__file-associations`, or an `http(s)` page on a non-loopback host. Anything else is `unknown`, never a guess. To check it end to end with two builds of the same version, run `node test-lab/scripts/client-id-acceptance.mjs --a <older ref> --b <newer ref>`.
  - **Current drawing (`.f2d`)**, **original opened source file (`.dwg`/`.dxf`/`.pdf`/`.svg`, auto-captured in memory up to 12 MB even if import fails)**, and **viewport screenshot (`.png`)** are strictly **1-click opt-in** checkboxes.
- **Automatic offline / local fallback:** If the user is offline, running the local desktop launcher without an endpoint, or Cloudflare env bindings are not configured yet, both the app and website automatically offer 1-click **Download Diagnostic ZIP** + **Copy Summary** so no input is lost.

---

## Cloudflare Free Tier Setup (`0 DKK / $0 per month`)

Everything in `website/functions/api/feedback.js` is built to stay comfortably inside **Cloudflare's Free Tier**:

| Service | Free Tier Limit | Used For |
| --- | --- | --- |
| **Cloudflare Pages Functions** | `100,000 requests/day` (free) | Runs `POST /api/feedback` on `desk2d.com` |
| **Cloudflare R2** *(recommended)* | `10 GB storage/mo`, `1M Class A` writes, `10M Class B` reads, `$0 egress` | Privately stores submitted diagnostic `.zip`, `.dwg`, `.dxf`, `.f2d`, and screenshots |
| **GitHub Issues API** *(optional)* | Free | Automatically opens a labeled `bug` or `enhancement` issue with metadata + R2 key (never posts raw drawings or private email to public repos) |
| **Webhook** *(optional, Discord/Slack/ntfy)* | Free | Instant ping when a new report arrives |
| **Cloudflare Email Sending** *(recommended, native)* | Unlimited free emails to verified destination addresses (`0 DKK / $0/mo`) | Direct maintainer email with description, inline diagnostics JSON, and private R2 attachment keys (via `FEEDBACK_MAILER` Service Binding to `website/workers/feedback-mailer/`) |
| **Resend Email** *(optional alternative)* | `3,000 emails/month` free | Direct maintainer email when using `RESEND_API_KEY` |

> **Note on Cloudflare R2:** R2 requires adding a payment method on Cloudflare, while staying `$0/month` within the 10 GB / 1M write free allowance. Add a **90-day Object Lifecycle expiration rule** on the bucket so old diagnostic ZIPs auto-delete and storage never grows past a fraction of 10 GB.

### Step-by-Step Activation in Cloudflare Pages
1. **Create an R2 bucket** (e.g. `desk2d-feedback`), enable a **90-day object expiration lifecycle rule**, and bind it to your Cloudflare Pages project under **Settings → Bindings → R2 bucket** with variable name:
   - `FEEDBACK_BUCKET`

   **Spam-limit secret (required for the shared spam limit):** add the Pages environment variable **`FEEDBACK_RATE_SECRET`** as an encrypted *Secret* in the production environment, with at least 32 random characters (for example the output of `openssl rand -hex 32`), then redeploy. The spam limit (5 submissions per 10 minutes per IP address) stores only `_ratelimit/v2/<key>.json`, where the key is an HMAC-SHA-256 of the UTC date and the IP address under this secret. The key changes every UTC day, and without the secret it cannot be traced back to an address. The limit still holds across midnight.
   - Without the secret (or with a shorter one), feedback stays open, but the spam limit only runs in memory inside each Cloudflare isolate, nothing derived from an IP address is written to R2, a Durable Object or the edge cache, and every submission logs a warning naming `FEEDBACK_RATE_SECRET`. With `FEEDBACK_REQUIRE_ATOMIC_RATE_LIMIT=true`, a missing secret fails closed (HTTP 503), as that mode promises.
   - After each accepted submission, the function deletes `_ratelimit/` records whose 10-minute window has ended, including old records from before the secret. As a backstop for quiet periods, add an R2 **Object lifecycle rule** on the bucket: prefix `_ratelimit/`, *Delete objects* 1 day after upload.
   - Changing the secret starts every counter afresh; that is harmless.
2. *(Optional)* **GitHub Issues auto-creation** — add Pages environment variables (Secrets):
   - `GITHUB_TOKEN` — Fine-grained Personal Access Token with **Issues: Read & Write** on your Desk2D repo
   - `GITHUB_REPO` — e.g. `owskov/Desk2D`
   - `GITHUB_PUBLISH_FREE_TEXT` — defaults to `false` (moderated stub); set to `true` only if you want sanitized free-text descriptions published on GitHub issues
3. *(Optional)* **Webhook notifications** (ntfy.sh / Discord / Slack):
   - `FEEDBACK_WEBHOOK_URL`
4. *(Optional)* **Direct Email via Cloudflare Email Sending (native, $0/mo, zero external API keys):**
   - Onboard `desk2d.com` under **Email Service → Email Sending** and verify your destination email under **Email Routing → Destination addresses**.
   - Deploy the private worker in `website/workers/feedback-mailer/` (`wrangler deploy`), bind it as a Service Binding **`FEEDBACK_MAILER`** on the `desk2d` Pages project, and set the secret **`FEEDBACK_TO_EMAIL`**.
   - *(Alternative)* **Resend Email:** set `RESEND_API_KEY`, `FEEDBACK_TO_EMAIL`, and optional `FEEDBACK_FROM_EMAIL` (defaults to `Desk2D Feedback <feedback@desk2d.com>`).
5. *(Desktop Builds)* Packaged Tauri desktop installers (Windows `.exe`/`.msi`, macOS `.dmg`, Linux `.AppImage`/`.deb`) automatically submit opt-in reports directly to `https://desk2d.com/api/feedback` (and fall back cleanly to 1-click local ZIP download when offline). Web `/app/` uses same-origin `/api/feedback`, and you can override the endpoint at build time with `VITE_FEEDBACK_ENDPOINT` for self-hosted deployments.

---

## Local End-to-End Testing
- **Website preview + local `/api/feedback` inbox:**
  ```bash
  cd website
  npm run preview
  ```
  Open `http://127.0.0.1:8788/da/feedback/` or `http://127.0.0.1:8788/feedback/` — submissions run through the real `functions/api/feedback.js` handler and save locally into `website/.feedback-inbox/` (gitignored).
- **Automated tests:**
  ```bash
  # In repo root
  npm run typecheck
  npm test
  npm run check-licenses
  npm run build

  # In website/
  npm run build
  npm run test:audit
  npm run test:feedback
  ```
