# Desk2D Master Test & Stabilization Plan

> **Purpose:** A concrete, repeatable engineering plan for keeping the **Desk2D Test Lab** rock-solid during continuous app development, tracking **when** and on **which Desk2D version + Git commit** every feature and CAD format was verified, and progressively scaling up real-world **CAD corpus testing** from smoke waves to thousands of production drawings to discover and eliminate real App bugs.

---

## 1. Core Principles (Parallel Development + Testing)

1. **Test while developing without blocking or polluting production builds:**
   - All Test Lab artifacts live in isolated `test-lab/.builds/` (`dist-v1`, `dist-v1-test`, `dist-v2`, `dist-v2-test`, `dist-mutants`, `dist-agent`) — never modifying root `dist/` or `src/` runtime behavior.
   - Every build and run stamps `appVersion` (from `package.json`), `gitBranch`, `commitSha`, `gitDirty`, and a SHA-256 `worktreeFingerprint` over `src/`, `cli/`, `mcp-server/`, `public/`, `vite.config.ts`, and `package.json`. Stale builds are refused loudly instead of running against yesterday's code.
   - Dedicated developers can also run full Lab waves in an isolated git worktree (`git worktree add ../Desk2D-testlab HEAD`) while continuing active edits on `main`.
2. **Permanent Version & Feature History Ledger:**
   - **Local append-only log:** `test-lab/runs/history.jsonl` (gitignored) records EVERY Tier 0, Tier 1, 15-Mutant, Luna 3-Mode, and Suite 05 CAD Corpus run automatically.
   - **Committed release/milestone ledger:** `test-lab/verified-history.jsonl` + generated human-readable report [`docs/TEST_HISTORY.md`](./TEST_HISTORY.md) (updated via `--record-history` and `npm run test:lab:history -- --write-md`) answer at any time:
     - *When was `FILLET` / `DWG AC1032` / `Binary DXF` / `MCP` last verified green?*
     - *Which Desk2D version (`v1.0.0`, `v1.1.0`, ...) and exact Git commit SHA passed or failed?*
3. **Immutable, SHA-256-Pinned CAD Test Corpus Library (`test-lab/corpus/`):**
   - **Public Open-Source Corpus (`test-lab/corpus/public/`, tracked in git, `manifest.json`):** **35 files** (~10.6 MB, `MIT` / `Apache-2.0` / `GPL-3.0`) covering **100% of CAD format versions** (`AC1004`–`AC1032` DWG, `AC1004`–`AC1032` ASCII DXF, R12 & R2018 Binary DXF, advanced DXF tables/MTEXT/hatches/XCLIP/Turkish Unicode, pure-vector SVG, and pure-vector PDF) so CI and any contributor can test every CAD era reproducibly.
   - **Private Local Dropbox Corpus (`test-lab/corpus/local-dropbox/`, strictly gitignored, `local-manifest.json`):** **38 curated real-world drawings** (~46.2 MB) sampled from 13,188 production CAD files across `AC1009`–`AC1032` DWG, `AC1009`–`AC1032` DXF, 7 legacy codepages (`ANSI_1250/1251/1252/1255/932`, `DOS850`, `MACINTOSH`), multi-layout Paper Space DWGs, Autodesk Inventor `.dwg`, 3D-solid DWGs, AutoCAD binary `.dwt`, headerless DXFs, misnamed binary DWG-as-`.dxf`, and a 0-byte negative crash test. Private filenames/paths are **never** committed to Git or release archives (history logs record only anonymized IDs like `dbx-17-dwg-ac1032`).
4. **Fail-Closed Defect Tracking (`xfail` → `XPASS` → Green Gate):**
   - Real defects that cannot be fixed in the current commit (e.g., upstream C/WASM limitations or scheduled P2 improvements) are explicitly tracked with exact failure signatures (`xfailMatch` / `knownDefect`). If a tracked defect starts passing, the Lab fails with **`XPASS`** until promoted to a permanent green gate.

---

## 2. Current CAD Version Coverage Matrix (73 Immutable Corpus Files)

| Format | Version / Variant | Public (Git) | Local Dropbox (Gitignored) | Total | Wave Assignment |
|---|---|---:|---:|---:|---|
| **DWG** | `AC1004` (R9) | 1 | — | 1 | Wave 1 |
| **DWG** | `AC1006` (R10) | 1 | — | 1 | Wave 1 |
| **DWG** | `AC1009` (R11/R12) | 1 | 2 | 3 | Wave 1–2 |
| **DWG** | `AC1012` (R13) | 1 | 2 | 3 | Wave 1–2 |
| **DWG** | `AC1014` (R14) | 1 | 2 | 3 | Wave 1–3 (incl. 39,500-entity drawing) |
| **DWG** | `AC1015` (R2000) | 1 | 3 | 4 | Wave 1–3 (incl. 6.7 MB / 16,960-entity drawing) |
| **DWG** | `AC1018` (R2004) | 1 | 1 | 2 | Wave 1–2 |
| **DWG** | `AC1021` (R2007) | 1 | 2 | 3 | Wave 2–3 (incl. 1 tracked upstream LibreDWG xfail) |
| **DWG** | `AC1024` (R2010) | 1 | 2 | 3 | Wave 2–3 (incl. 20-layout Paper Space DWG) |
| **DWG** | `AC1027` (R2013) | 1 | 2 | 3 | Wave 1–2 (incl. pure `3DSOLID` graceful skip) |
| **DWG** | `AC1032` (R2018+) | 1 | 3 | 4 | Wave 1–3 (incl. Autodesk Inventor `ACIDBLOCKREFERENCE`) |
| **DWG** | `EMPTY_0B` (0-byte negative test) | — | 1 | 1 | Wave 1 (`expectReject`) |
| **DXF** | `AC1004`–`AC1032` ASCII (all 10 eras) | 18 | 14 | 32 | Wave 1–3 (incl. 7 legacy codepages, 9.2 MB DXF, Turkish Unicode, curved hatches, XCLIP, tables) |
| **DXF** | `BINARY_DXF` (R12 1-byte + R2018 2-byte) | 3 | — | 3 | Wave 1–3 |
| **DXF** | `NO_HEADER_SECTION` / `HEADER_NO_ACADVER` | — | 2 | 2 | Wave 1–2 |
| **DXF** | `DWG_MISNAMED_DXF` (binary `AC1021` saved as `.DXF`) | — | 1 | 1 | Wave 1 |
| **DWT** | Binary AutoCAD Template (`AC1015`) | — | 1 | 1 | Wave 1 |
| **SVG** | Pure-Vector Architectural & Mechanical SVG | 2 | — | 2 | Wave 1–2 |
| **PDF** | Pure-Vector PDF 1.4 (`PDFIMPORT`) | 1 | — | 1 | Wave 1 |
| **Total** | **100% of AutoCAD R9–R2024 + Binary DXF + DWT + SVG + PDF** | **35** | **38** | **73** | **Waves 1–3** |

---

## 3. Phased Stabilization & Scale-Up Roadmap

### Phase 1 — Test Lab Self-Stability & History Ledger (Baseline Hardening)
- **Objective:** Prove the Test Lab itself has 0 flakiness, 0 false positives, 0 leaked test hooks, and complete historical traceability.
- **Gates & Commands:**
  - `npm run typecheck` + `node test-lab/scripts/typecheck-agent.mjs` + `npm test` (Vitest unit/integration)
  - `node scripts/check-licenses.mjs` + `node scripts/check-licenses.mjs --dir test-lab/node_modules`
  - `node test-lab/scripts/build-profiles.mjs --verify-mutant-guard`
  - `node test-lab/scripts/run-suite.mjs --tier 1 --skip-build --release-candidate --record-history`
  - `npm --prefix test-lab run pilot:luna` + standalone 0-LLM 3× replay (`replayRunner.mjs`)
- **Exit Criteria:**
  - 100% green Suites 01–04 (`0` FAIL, `0` XPASS, `0` release-blocking xfail)
  - 15/15 empirical mutant kills (`100%`), `0` invalid kills, `0/15` false anomalies
  - Luna 3-mode pilot 3/3 deterministic replay per mode + `M08` canary caught
  - History ledger populated and queryable via `npm run test:lab:history`

### Phase 2 — Wave 1 & Wave 2 CAD Corpus Stabilization (Format & Version Matrix)
- **Objective:** Verify every CAD format and every AutoCAD release (`AC1004`–`AC1032`, Binary DXF, DWT, SVG, PDF, legacy codepages, headerless & misnamed files) through **both** Headless CLI (`inspect`) and real Microsoft Edge UI (`file-open-input` → `ZOOM E` → `AUDIT` → finite-geometry check → `DXFOUT` round-trip) under strict production CSP.
- **Commands:**
  - `node test-lab/e2e/05-cad-corpus-e2e.mjs --wave 1 --record-history` (fast smoke across all format families)
  - `node test-lab/e2e/05-cad-corpus-e2e.mjs --wave 2 --record-history` (broad version + codepage + complex feature matrix)
- **Real App Bugs Already Caught & Fixed in Phase 2:**
  1. **P0 CSP Crash on ALL Browser Binary DWG Imports (`vite.config.ts`):** `@mlightcad/libredwg-web` used Emscripten `new Function(...)` inside `craftInvokerFunction` and `__emval_get_method_caller`, crashing every browser DWG import under strict `script-src 'self' 'wasm-unsafe-eval'`. Fixed cleanly at build time via `patchLibreDwgNoEval()` without weakening CSP!
  2. **P1 Native Binary DXF Decoding (`src/libs/dxf/parser.ts`):** Added full Autodesk Binary DXF decoder (`decodeBinaryDxfToAscii`, supporting both R10–R12 1-byte codes with `0xFF` escapes and R13–R2024 2-byte `Int16LE` codes + `$DWGCODEPAGE`).
  3. **P1 Autodesk Inventor `ACIDBLOCKREFERENCE` Support (`src/libs/dwg/reader.ts` & `src/libs/dxf/parser.ts`):** Inventor `.dwg` sheets (`dbx-17-dwg-ac1032`) imported 0 entities because LibreDWG `convertEx` omitted `ACIDBLOCKREFERENCE` and `parseDxf` dropped anonymous `*I*`/`*U*` blocks. Fixed in both DWG & DXF parsers!
  4. **P1 Unified `.svg`, Binary `.dwt` & Misnamed DWG-as-`.dxf` Routing (`src/App.tsx` & `src/libs/agent/toolExecutor.ts`):** Added `.svg` routing to `importSvgToCadDocument` and 6-byte `AC10xx` binary DWG magic-byte sniffing for `.dwt` templates and misnamed `.dxf` files.
  5. **P2 CLI Clean Exit on Node v24 (`cli/free2dcad-cli.ts`):** Replaced hard `process.exit(code)` with `process.exitCode = code` to eliminate libuv `UV_HANDLE_CLOSING` aborts after Emscripten WASM runs.
- **Exit Criteria:** `0` untriaged `FAIL` across Waves 1–2; every discovered bug fixed with a dedicated Vitest regression test or logged with root cause (`knownDefect` / `xfail`).

### Phase 3 — Wave 3 Heavy Real-World Stress & Round-Trip Fidelity (Full 73-File Corpus)
- **Objective:** Stress-test large production drawings (up to 9.2 MB DXF, 6.7 MB / 39,500-entity DWG, 20-layout Paper Space DWG, 4,453-entity SVG) for memory safety, finite coordinates (`0 NaN/Infinity`), frame stability, and `DXFOUT` export reliability.
- **Commands:**
  - `node test-lab/e2e/05-cad-corpus-e2e.mjs --wave all --record-history`
  - `npm run test:lab:history -- --promote-latest --write-md`
- **Exit Criteria:** All 73 files finish cleanly (`0` crashes, `0` `NaN` geometry, `0` uncaught console/page errors, `0` untriaged failures); updated [`docs/TEST_HISTORY.md`](./TEST_HISTORY.md).

### Phase 4 — Progressive Corpus Scale-Up (Waves 4 & 5: Hundreds → Thousands of Real Drawings)
Once Waves 1–3 are 100% green and stable, systematically expand testing across the full 13,188-file local Dropbox archive without slowing down daily PR gates:
- **Wave 4 (Curated 150–250 File Production Expansion — UI + CLI):**
  - Sample additional Dropbox drawings targeting under-tested areas: dense electrical schematics, architectural floorplans with XREFs/hatches, 3D-exported Inventor/SolidWorks sheets, multi-sheet layouts, CJK/Hebrew/Cyrillic/Polish/Nordic texts, and DWG+DXF sibling pairs (comparing Desk2D's DWG parse directly against Desk2D's DXF parse of the *same* drawing!).
  - Run in `--mode cli` first (< 30 s) to triage parse/geometry anomalies quickly, then run UI+round-trip on newly promoted files.
- **Wave 5 (Batch Headless CLI Sweep — 1,000+ Drawings Nightly / On-Demand):**
  - Run `free2dcad-cli.mjs inspect` in parallel worker batches across 1,000+ local Dropbox DWGs/DXFs (`--mode cli`), automatically clustering failures by error signature (`category`) and promoting the **1 smallest minimal reproducer** per newly discovered bug cluster into the permanent local corpus (and creating a synthetic minimal public fixture in `test-lab/corpus/public/` whenever an App bug is fixed!).

### Phase 5 — Close Tracked App Defects & Expand Interactive UX Testing
1. **Fix Tracked Product `xfail` Defects (`test-lab/xfail-registry.json`):**
   - `DEFECT-03`: Wire `MINSERT` command cleanly in `commandRunner.ts` / `App.tsx` → verify `XPASS` → promote to green gate.
   - `DEFECT-04`: Eliminate Paper Space / Model Space tab switch canvas blink → verify `XPASS` → promote to green gate.
   - `DEFECT-08`: Align `dist-agent` CLI/MCP inspect parity edge cases → verify `XPASS` → promote to green gate.
2. **Add Suite 06 — Interactive Workflow & Usability Verification:**
   - Multi-command real drafting journeys (draw → constrain → dimension → hatch → Paper Space `MVIEW` → `PUBLISH` PDF → save `.f2d` → reopen → `DXFOUT` → compare canonical geometry).
   - Keyboard shortcuts, ribbon/toolbar discoverability, undo/redo stack depth stress (100+ mixed operations), and light/dark theme contrast checks.
3. **Continuous Release Cadence:**
   - **Every PR / commit:** `npm test` + `npm run test:lab:tier0` + `node test-lab/e2e/05-cad-corpus-e2e.mjs --wave 1 --source public` (~40 s total).
   - **Before every release tag (`v1.x.y`):** Full Phase 1 + Phase 3 with `--release-candidate --record-history`, regenerate [`docs/TEST_HISTORY.md`](./TEST_HISTORY.md), verify `scripts/package-v1-release.ps1` + `desktop/Launch-Desk2D-App.ps1 -SmokeTest`.

---

## 4. Day-to-Day Operator Cheatsheet

```powershell
# 1. Inspect corpus coverage & verify every file's SHA-256 hash
node test-lab/corpus/manage-corpus.mjs verify

# 2. Run fast CAD Wave 1 smoke (public + local Dropbox)
npm.cmd run test:lab:corpus

# 3. Run full 73-file CAD corpus (Waves 1-3) and record in verified history
node test-lab/e2e/05-cad-corpus-e2e.mjs --wave all --record-history

# 4. Run full Tier 1 + 15-Mutant Gate (Release-Candidate mode) and record history
node test-lab/scripts/run-suite.mjs --tier 1 --skip-build --release-candidate --record-history

# 5. Query history for any feature, Desk2D version, or CAD format version
npm.cmd run test:lab:history -- --feature FILLET
npm.cmd run test:lab:history -- --cad-version AC1032
npm.cmd run test:lab:history -- --version 1.0.0
npm.cmd run test:lab:history -- --failures

# 6. Refresh committed Markdown history report (docs/TEST_HISTORY.md)
npm.cmd run test:lab:history -- --write-md
```
