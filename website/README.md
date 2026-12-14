# Desk2D Website (`desk2d.com`)

Zero-dependency, strict-CSP bilingual static product website for **Desk2D** (Cloudflare Pages).

- **English (default international root):** `/`, `/features/`, `/changelog/`, `/feedback/`, `/cookies/`
- **Dansk (DK launch URL):** `/da/`, `/da/features/`, `/da/changelog/`, `/da/feedback/`, `/da/cookies/`
- **Consent-gated first-party analytics & strict CSP:** zero tracking before consent; verified automatically on every build.
- **YouTube video guides:** configured cleanly in [`content/youtube.json`](./content/youtube.json) (local posters, zero embedded iframes).
- **Auto-synced command counts:** read from the clean release catalog in `../test-lab/matrices/command-matrix.json`. The build verifies both source hashes. Run `npm run release:sync` from the repository root after changing command or feature definitions.

## Adding a new feature (30 seconds)
1. **Prepend** one item at the top of `items` in [`content/features.json`](./content/features.json) with `"persona": "lt" | "maker" | "occasional" | "studio"` (set `"featured": true` if it should appear in the homepage **Latest highlights** band, which automatically guarantees 1 newest featured card per target group).
2. **Prepend** a release highlight (or new version block) at the top of `releases` in [`content/releases.json`](./content/releases.json) with optional `"featureId"` to link directly to `/features/#feat-<id>`.
3. Run `npm run build` inside `website/` — the build validates all command names against `../src/libs/core/commands.ts`, verifies schema & version parity, and updates both English and Danish pages + `sitemap.xml`.

## Publishing & verifying the online `/app/` edition
1. Commit app changes in the repository root and keep `package.json` and [`site.config.json`](./site.config.json) versions in sync.
2. Ensure `"demo": { "url": "/app/" }` is set in [`site.config.json`](./site.config.json) (and update `releases[0].status` to `"released"` when shipping publicly).
3. Run `npm run build:all`, `npm run test:audit`, and `npm run test:feedback` inside `website/`. This builds the clean (AI-free) Desk2D bundle, archives the exact commit's GPL-3.0-or-later corresponding source + GNU LibreDWG source at `/app/source/` (`demo.sourceUrl`), and enforces strict CSP + uncached `/app/sw.js` headers (`no-cache, no-store, must-revalidate` + `CDN-Cache-Control: no-store`).
4. Deploy `website/dist/` to Cloudflare Pages (via push to `main` or `wrangler pages deploy dist --project-name desk2d`). Keep Cloudflare **Caching → Configuration → Browser Cache TTL** set to **Respect Existing Headers** so `/app/sw.js` is never cached with Cloudflare's default 4-hour TTL (`max-age=14400`).
5. Run live post-deploy verification from the repo root (or `npm run verify:live` inside `website/`):
   ```bash
   npm run release:verify-live -- --expect-commit $(git rev-parse HEAD)
   ```

## Scripts
- `npm run build` — build bilingual marketing site into `website/dist/` + run privacy & header audit
- `npm run build:all` — build clean `/app/` + GPL source offer + bilingual site
- `npm run preview` — build and serve locally via `serve.mjs`
- `npm run test:audit` — negative security/privacy test suite verifying the audit rejects broken CSP/headers/scripts/media
- `npm run test:feedback` — unit tests for the Cloudflare Pages `/api/feedback` function
- `npm run verify:live` — verify live `desk2d.com` + `/app/` version, commit SHA, clean v1 bundle, and uncached `/app/sw.js` headers
