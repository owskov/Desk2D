# Contributing to Desk2D

Thank you for contributing to Desk2D! This is a **public open-source repository** strictly focused on fast, reliable **2D CAD drafting** under `GPL-3.0-or-later` (see [`LICENSES.md`](./LICENSES.md) for combined distribution details).

Please read [`ARCHITECTURE.md`](./ARCHITECTURE.md) for a module map and [`AGENTS.md`](./AGENTS.md) for repository-wide engineering and public-hygiene rules.

## Public Repository Hygiene
- **No secrets or credentials:** Never commit tokens, API keys, `.env` files, or private keys. Enable the repo pre-commit hook once per clone: `git config core.hooksPath .githooks`.
- **No local paths or private CAD files:** Use relative paths and open-source/synthetic fixtures only (`test-lab/corpus/local-dropbox/` is gitignored and must never be committed or referenced by personal filename).
- **Licensing:** All original contributions are licensed under `GPL-3.0-or-later`.

## Engineering Rules
1. **Strictly 2D CAD:** Do not add 3D modeling pipelines or heavy WebGL/Three.js dependencies.
2. **Zero New Runtime Dependencies (Default):** Keep core geometry, rendering, DXF, PDF, parametric, and scripting libraries dependency-free. Any third-party dependency must pass `npm run check-licenses` (GPL-3.0-compatible).
3. **v1 Clean Build Discipline:** Experimental v2 AI/MCP features must remain strictly behind `__FREE2DCAD_ENABLE_AI__` so `npm run build` produces a clean, AI-free v1 bundle.
4. **Performance Guardrails:** Never reintroduce `JSON.parse(JSON.stringify(...))` inside hot render, hit-test, snap, or block traversal loops.
5. **Security & DoS Hygiene:** Always bound untrusted input loops/allocations (DXF/DWG/PDF/LISP) and block prototype-pollution keys (`__proto__`, `constructor`, `prototype`).

## Development Workflow
```bash
npm install
npm run dev          # Local dev server (clean v1 UI)
npm run dev:ai       # Local dev server with v2 AI panel enabled
```

## Required Checks Before Opening a Pull Request
```bash
npm run check-secrets
npm run typecheck
node test-lab/scripts/typecheck-agent.mjs
npm test
npm run check-licenses
node scripts/check-licenses.mjs --dir test-lab/node_modules
npm run build:ai
npm run build
npm --prefix website run test:feedback
# On a clean git working tree outside website/ (see AGENTS.md §3):
npm --prefix website run build:app
npm --prefix website run test:audit
```

For Windows desktop launcher changes, also run:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -SmokeTest
powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -Web -SmokeTest
```

## Commit Style
Use clear Conventional Commits (`feat:`, `fix:`, `perf:`, `docs:`, `test:`, `chore:`). Every user-visible change should include an entry under `[Unreleased]` in `CHANGELOG.md`.
