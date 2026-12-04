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
   - `test-lab/corpus/local-dropbox/` and `test-lab/corpus/local-manifest.json` must remain strictly gitignored. Public fixtures under `test-lab/corpus/public/` must be open-source, public-domain, or synthetic with documented provenance/license.
3. **Never touch unrelated git worktrees:**
   - Do not modify or delete sibling worktrees created for separate development threads unless the user explicitly asks for branch/worktree cleanup.

---

## 2. Architecture, Licensing & Build Discipline

1. **Strictly 2D CAD & GPL-3.0-or-later compliance:**
   - Do not add 3D/WebGL/Three.js pipelines.
   - Keep core geometry, rendering, DXF, PDF, parametric, and scripting libraries free of new runtime dependencies.
   - Any dependency change must pass `npm run check-licenses` (all packages must be GPL-3.0-compatible).
2. **Clean v1 Release Boundary:**
   - Default `npm run build` compiles with `VITE_ENABLE_AI=false` and `VITE_TEST_HOOKS=false`.
   - Experimental v2 AI/MCP/Voice code (`src/libs/agent/`, `mcp-server/`, `cli/`) must remain strictly tree-shaken out of the clean v1 production bundle.
   - Never leak test hooks (`__DESK2D_TEST__`) or mutant harness identifiers into production builds.
3. **Performance Guardrails:**
   - Do not introduce `JSON.parse(JSON.stringify(...))` or unnecessary allocations inside hot render, hit-test, snap, or block traversal loops.

---

## 3. Website (`website/`) Privacy, CSP & GPL Source Gates

- `desk2d.com` is a **zero-cookie, zero-tracking, strict-CSP** static site hosted on Cloudflare Pages.
- Never add third-party scripts, external fonts, analytics, cookies, or `localStorage` usage to marketing pages.
- Publishing the online browser edition (`/app/`) via `npm run build:all` inside `website/` requires a **clean git working tree** outside `website/` so `/app/source/` matches the exact built commit (GPL-3.0 corresponding source).
- Always run `npm run test:audit` and `npm run test:feedback` inside `website/` after website changes.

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
