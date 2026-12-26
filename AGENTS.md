# AGENTS.md — Desk2D Public Open-Source Repository Guidelines

> **PUBLIC REPOSITORY NOTICE:** Desk2D is a **public open-source repository** licensed under **GNU GPL v3.0 or later (`GPL-3.0-or-later`)** and published on GitHub alongside `desk2d.com`.
> Every commit, pull request, issue comment, test fixture, log, and documentation update must follow public open-source best practices.

---

## 1. Public-Repository Security & Privacy Hygiene (Mandatory)

1. **Never commit secrets or credentials:**
   - Never commit API keys, GitHub/Cloudflare tokens, `.env` files, private keys (`.pem`, `.key`, `.pfx`), webhook URLs, or personal passwords — neither in source code, scripts, tests, nor commit messages.
2. **Never commit personal machine paths or private user/customer data:**
   - Never hardcode local filesystem paths (e.g. `C:\Users\...`, `C:\Dev\...`, `D:\Dropbox\...`) in code, tests, reports, or docs. Always use relative paths, environment variables, or CLI flags.
   - Never commit private or customer CAD drawings (`.dwg`, `.dxf`, `.f2d`, `.pdf`) or leak their filenames/paths into tracked manifests, test logs, or history ledgers.
   - `test-lab/corpus/local-dropbox/`, `test-lab/corpus/local-manifest.json`, `private/`, and `docs/youtube-video-suite/` must remain strictly gitignored. Never commit owner-only launch plans, marketing strategy, YouTube video production methods/scripts/renders, or internal audit reports into the public repository — keep them strictly in `private/`. Public fixtures under `test-lab/corpus/public/` must be open-source, public-domain, or synthetic with documented provenance/license.
3. **Never touch unrelated git worktrees:**
   - Do not modify or delete sibling worktrees created for separate development threads unless the user explicitly asks for branch/worktree cleanup.

---

## 2. Architecture, Licensing & Build Discipline

1. **Strictly 2D CAD & GPL-3.0-or-later compliance:**
   - Do not add 3D/WebGL/Three.js pipelines.
   - Keep core geometry, rendering, DXF, PDF, parametric, and scripting libraries free of new runtime dependencies.
   - Any dependency change must pass `npm run check-licenses` (all packages must be GPL-3.0-compatible).
2. **Desktop AI and release boundaries:**
   - Every installed desktop release includes local AI Chat and MCP. Keep AI Chat and Connect AI Agent under Settings → Show Preview / Experimental Features, off by default. Opening a drawing must never start an AI client.
   - The browser app and browser-based portable ZIP set `VITE_ENABLE_MCP=false` and `VITE_ENABLE_AI=false`. The legacy voice/Live Bridge build remains separate. Keep `VITE_TEST_HOOKS=false` for all production builds.
   - Never leak test hooks (`__DESK2D_TEST__`) or mutant harness identifiers into production builds.
3. **Performance Guardrails:**
   - Do not introduce `JSON.parse(JSON.stringify(...))` or unnecessary allocations inside hot render, hit-test, snap, or block traversal loops.

---

## 3. Website (`website/`) Privacy, CSP & GPL Source Gates

- `desk2d.com` is a **strict-CSP, consent-gated** static site hosted on Cloudflare Pages (`/` & `/da/`, plus `/cookies/` & `/da/cookies/`).
- Never add third-party ad pixels, external fonts, or unconsented tracking scripts; first-party website analytics (`/api/track` + `d2d_sid`) must remain strictly gated behind explicit cookie consent (`d2d_consent`). Without consent, desk2d.com only counts cookie-free daily totals on the server (`website/functions/_middleware.js` + `website/lib/site-count.js`, D1 binding `VISITS_DB`): page views per page, clicks on Start (`/start/`) and Download (`/dl/`), Bilibili link clicks and a coarse source (YouTube, Bilibili, Facebook, Google, other, direct; `/go/` links add `?via=<channel>`, never an ID). Never store or log an IP address, an ID, browser details, the full referrer or any time finer than the UTC day; nothing is stored in or read from the browser and the page gets no script for it; `?notrack=1` is not counted and robots are counted separately. D1 always keeps a restore copy (Time Travel: 7 days on the Workers Free plan, 30 on Paid) that could show roughly when a total changed; the privacy texts name it with the plan's number of days and must change if the plan changes, and it is used only to recover the database. Functions run only for the paths in the generated `_routes.json`, never for `/app/` or files. The privacy texts on every language page (`data-site-count`) change in the same release as the counting; `build.mjs`, `test:audit` and `check:privacy` fail when they get out of step. Inside Desk2D (`/app/` and desktop), drawings remain 100% local-first with zero cookies, zero user/device IDs, and zero IP storage; anonymous usage counts (`app_active_ping` and `app_usage_summary`, Model 2A) and extended statistics (`app_progress`) are on by default. A one-click opt-out in Quick setup and Settings immediately clears local counters and unsent reports. Respect saved refusals. Send optional purpose and industry answers only on explicit save. Including industry in milestones during the first 14 days requires a separate choice. In-app update statistics (`app_update_*`) remain opt-in via the Update dialog or Settings.
- Publishing the online browser edition (`/app/`) via `npm run build:all` inside `website/` requires a **clean git working tree** outside `website/` so `/app/source/` matches the exact built commit (GPL-3.0 corresponding source).
- `/app/sw.js` must always be served uncached (`Cache-Control: no-cache, no-store, must-revalidate` and `CDN-Cache-Control: no-store`, enforced by `website/build.mjs`) and the Cloudflare zone's Browser Cache TTL must stay on **Respect Existing Headers** so returning visitors never stay stuck on a stale Service Worker.
- Always run `npm run test:audit`, `npm run test:feedback`, and `npm run test:track` inside `website/` after website changes, and run `npm run release:verify-live -- --expect-commit $(git rev-parse HEAD)` after every production deploy to verify the live `/app/` version, commit SHA, and `/app/sw.js` headers.

---

## 4. Required Verification Before Committing / Releasing

Run the relevant checks before committing to `main` or tagging a release:

```bash
npm run check-secrets
npm run typecheck
npm test
npm run check-licenses
npm run build:ai
npm run build
```

Enable the repository's pre-commit secret guard once per clone:
```bash
git config core.hooksPath .githooks
```

For Windows desktop launcher changes:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -SmokeTest
powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -Web -SmokeTest
```

For website / release changes:
```bash
npm --prefix website run test:audit
npm --prefix website run test:feedback
```

---

## 5. Versioning, Releases & Commit Style

- Follow **Semantic Versioning 2.0.0** (`vX.Y.Z` or pre-release `vX.Y.Z-beta.N`) and **Keep a Changelog** (`CHANGELOG.md`).
- Use **Conventional Commits** (`feat:`, `fix:`, `perf:`, `docs:`, `test:`, `chore:`).
- Every public binary/web release must include its **GPL-3.0-or-later corresponding source** and **SHA-256 checksums** (see `docs/VERSIONING_AND_RELEASES.md`).
- Pushing a `v*` tag triggers `.github/workflows/release.yml` — verify version parity across `package.json`, `package-lock.json`, `website/site.config.json`, `website/content/releases.json`, `CHANGELOG.md`, and `RELEASE_NOTES.md` before tagging.

---

## 6. Branch & Worktree Hygiene

- **Never leave finished work uncommitted:** Before ending a task in a feature worktree, commit all intended changes on the branch (or explicitly warn the user about any uncommitted/untracked files left behind).
- **Merging into `main`:** When asked to merge a feature branch into `main`, verify a clean working tree and passing checks (Section 4), merge cleanly into `main`, and clearly report:
  1. Whether `main` has been pushed to `origin` or is still local-only.
  2. Whether the merged branch/worktree has been removed or is clean and ready for cleanup.
- **Deleting branches & worktrees:** When asked to clean up or delete a branch/worktree, **always** check both unmerged commits (`git rev-list main..<branch>`) and uncommitted/untracked working-tree files (`git status --porcelain`) before removing anything. Keep active or locked worktrees intact until their thread finishes.
- **Large media assets:** Do not leave large video renders or untracked media archives inside temporary git worktrees; move them outside the repository before deleting the worktree.

---

## 7. CAD Interaction Contract & L3 Workflow Gate (Mandatory for User-Facing Features)

Every new or modified user-facing CAD feature must satisfy these ergonomics invariants (enforced automatically by `Suite 08: 08-cad-workflows-e2e.mjs`):

1. **Zero Dead-End Modals (Verb-First + Noun-First):**
   - Tools must work whether the user selects geometry first (*noun-first*) OR clicks the Ribbon button with 0 entities selected (*verb-first*).
   - Never open a blocking modal whose only primary CTA is `disabled` without an enabled interactive escape hatch (e.g., *"Pick Objects on Canvas →"*, *"Select Objects on Canvas →"*, or *"Browse Symbol Library →"*).
2. **Canvas-First Placement with Ghost Preview & OSNAP:**
   - Symbol, block, and geometry insertion tools must default to interactive canvas placement (`PLACEBLOCK`) with live vector ghost preview, full OSNAP, quick rotation/scale controls, and continuous stamping until `Esc`/`Enter` — never forcing raw X/Y coordinate inputs or dumping blocks blindly at viewport center behind an open modal.
3. **Visible Outcome & Actionable Error Guidance:**
   - After committing an operation (e.g., 2D Nesting, Constraint Solving), do not leave a large blocking modal obscuring the generated geometry — close/zoom to reveal the result and offset generated sheets cleanly away from source parts.
   - When 0 eligible objects exist (e.g., open lines passed to Nesting), always show a clear actionable explanation and 1-click remediation where possible (never silent 0-part success).
4. **Single Source of Truth, Top-Menu Graduation & Ribbon Discoverability:**
   - Every core and graduated user workflow must be reachable directly from the visible top-menu / Ribbon in default Core mode (`showPreviewFeatures = false`, not CLI-only and not hidden on an invisible Preview tab), and each user task must have a single unified library/UI rather than competing duplicate modals.
   - Whenever moving a feature group out of Preview, follow `docs/FEATURE_GRADUATION.md` §3: keep `primaryCommands` and `ribbonTabs` in `src/libs/core/featureRegistry.ts` aligned with `src/components/Ribbon.tsx` and `src/libs/core/commandHints.ts` (enforced automatically by `featureRegistry.test.ts`, `commandHints.test.ts`, and Suite 07/08.1a), update F1 Help (`helpContent.ts`), and sync `website/content/`.
5. **L3 Maturity Definition of Done:**
   - A user-facing feature is only complete when it passes **L1** (engine/CLI unit + Suite 06), **L2** (WCAG/layout/Escape in Suite 07), and **L3** (mouse-first real-user workflow in `npm run test:lab:workflows` / Suite 08).

---

## 8. Owner-Only Video Production (Strictly Private)

- All YouTube video production methods, scripts, manifests, Council logs, and rendered media belong strictly in gitignored `private/youtube-video-suite/` and must **never** be committed to the public repository (`scripts/check-secrets.mjs` enforces this).
- Whenever asked to create or update Desk2D videos or Shorts, read and follow the current method standard in `private/youtube-video-suite/00_MASTER_VIDEO_STRATEGY_AND_AI_PIPELINE.md` (Section 6) and run its verification suite plus visual/audio MP4 review before delivery.

---

## 9. Owner-Only Agent Rules (Private)

- If `private/AGENTS.private.md` exists (gitignored, owner machine only), read and follow it as well: it holds the owner's private working rules (mandatory work log, account access, crash-resume and publishing boundaries).
- Never copy its contents into tracked files.
