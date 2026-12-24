# Contributing to Desk2D

Thank you for your interest in **Desk2D**! This repository is publicly available under `GPL-3.0-or-later` (see [`LICENSES.md`](./LICENSES.md) for combined distribution details).

## Bug Reports, Feedback & Feature Requests (Welcome!)

The best way to help improve Desk2D is through real-world testing and feedback:
- **Bug reports & broken DWG/DXF/PDF files:** Open a GitHub Issue or use the in-app **Report Bug / Feature** button (F1 Help).
- **Feature requests & workflow feedback:** Share how you use Desk2D in practice and what slows you down.

## Pull Request Policy (No External Code PRs)

To keep copyright and licensing clean and straightforward under single-author ownership, **Desk2D does not currently accept external code Pull Requests**. Unsolicited code PRs may be closed without merging.

If you spot a bug or want to suggest a fix, please describe the issue and expected behavior in a GitHub Issue instead — or feel free to fork the repository under the terms of `GPL-3.0-or-later`.

---

## Internal Engineering & Repository Guidelines

Please read [`ARCHITECTURE.md`](./ARCHITECTURE.md) for a module map and [`AGENTS.md`](./AGENTS.md) for repository-wide engineering and public-hygiene rules.

### Public Repository Hygiene
- **No secrets or credentials:** Never commit tokens, API keys, `.env` files, or private keys. Enable the repo pre-commit hook once per clone: `git config core.hooksPath .githooks`.
- **No local paths or private CAD files:** Use relative paths and open-source/synthetic fixtures only (`test-lab/corpus/local-dropbox/` is gitignored and must never be committed or referenced by personal filename).

### Engineering Rules
1. **Strictly 2D CAD:** Do not add 3D modeling pipelines or heavy WebGL/Three.js dependencies.
2. **Zero New Runtime Dependencies (Default):** Keep core geometry, rendering, DXF, PDF, parametric, and scripting libraries dependency-free. Any third-party dependency must pass `npm run check-licenses` (GPL-3.0-compatible).
3. **v1 Clean Build Discipline:** Experimental v2 AI/MCP features must remain strictly behind `__FREE2DCAD_ENABLE_AI__` so `npm run build` produces a clean, AI-free v1 bundle.
4. **Performance Guardrails:** Never reintroduce `JSON.parse(JSON.stringify(...))` inside hot render, hit-test, snap, or block traversal loops.
5. **Security & DoS Hygiene:** Always bound untrusted input loops/allocations (DXF/DWG/PDF/LISP) and block prototype-pollution keys (`__proto__`, `constructor`, `prototype`).

### Development & Verification Commands
```bash
npm install
npm run dev          # Local dev server (clean v1 UI)
npm run dev:ai       # Local dev server with v2 AI panel enabled

npm run check-secrets
npm run typecheck
node test-lab/scripts/typecheck-agent.mjs
npm test
npm run check-licenses
node scripts/check-licenses.mjs --dir test-lab/node_modules
npm run build:ai
npm run build
```

For Windows desktop launcher changes, also run:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -SmokeTest
powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -Web -SmokeTest
```

### UI Text & Translations
UI strings live in `src/locales/ui/<lang>.json` (one flat catalog per language) and F1 Help in `src/locales/help/<lang>.json`. English is the master; every other language must have the same keys.

```bash
node scripts/extract-i18n.mjs --check   # report what the code adds, write nothing (exit 1 if a run would change a file)
node scripts/extract-i18n.mjs           # add the new keys to ui/en.json (+ inline Danish to ui/da.json) and help/en.json
npm run check-i18n                      # list the keys the other languages still need
```

The extractor only adds keys and never changes, moves or deletes an existing one, so keys added by hand are safe and the Git diff is just the new lines. Keys that no code seems to use are listed in the terminal; check them before deleting with `--prune` (keys built at run time also show up there). It never writes the other languages: add their translations yourself, then run `npm run check-i18n`. Its own test: `node --test scripts/extract-i18n.test.mjs`.

### Commit Style
Use clear Conventional Commits (`feat:`, `fix:`, `perf:`, `docs:`, `test:`, `chore:`). Every user-visible change should include an entry under `[Unreleased]` in `CHANGELOG.md`.
