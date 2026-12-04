# Desk2D Website (`desk2d.com`)

Zero-dependency, cookie-free, bilingual static product website for **Desk2D** (Cloudflare Pages).

- **English (default international root):** `/`, `/features/`, `/changelog/`
- **Dansk (DK launch URL):** `/da/`, `/da/features/`, `/da/changelog/`
- **Zero cookies / zero tracking / strict CSP:** verified automatically on every build.
- **Auto-synced command counts:** derived directly from `../src/libs/core/commands.ts` on every build.

## Adding a new feature (30 seconds)
1. **Prepend** one item at the top of `items` in [`content/features.json`](./content/features.json) with `"persona": "lt" | "maker" | "occasional" | "studio"` (set `"featured": true` if it should appear in the homepage **Latest highlights** band, which automatically guarantees 1 newest featured card per target group).
2. **Prepend** a release highlight (or new version block) at the top of `releases` in [`content/releases.json`](./content/releases.json) with optional `"featureId"` to link directly to `/features/#feat-<id>`.
3. Run `npm run build` inside `website/` — the build validates all command names against `../src/libs/core/commands.ts`, verifies schema & version parity, and updates both English and Danish pages + `sitemap.xml`.

## Publishing the online `/app/` edition
1. Commit app changes in the repository root.
2. Set `"demo": { "url": "/app/" }` in [`site.config.json`](./site.config.json) (and update `releases[0].status` to `"released"` when shipping publicly).
3. Run `npm run build:all` inside `website/`. This builds the clean (AI-free) Desk2D bundle, archives the exact commit's GPL-3.0-or-later corresponding source + GNU LibreDWG source at `/app/source/` (`demo.sourceUrl`), and audits everything.

## Scripts
- `npm run build` — build bilingual marketing site into `website/dist/` + run privacy & header audit
- `npm run build:all` — build clean `/app/` + GPL source offer + bilingual site
- `npm run preview` — build and serve locally via `serve.mjs`
- `npm run test:audit` — negative security/privacy test suite verifying the audit rejects broken CSP/scripts/media
