# Desk2D Test Lab — Reusable Operator & Contributor Guide

This guide explains how to run, extend, and reuse the **Desk2D Test Lab** repeatedly for both **existing features** and **every new CAD command, UI interaction, MCP tool, Live Bridge flow, or release artifact** added to Desk2D.

For the full Council-approved design specification (`9.47/10` unanimous across Claude Opus 5.5, GPT-6.2 Sol, and Gemini 4 Carbon), see [`docs/TEST_LAB_ARCHITECTURE.md`](./TEST_LAB_ARCHITECTURE.md).

---

## 1. Prerequisites & One-Time Setup

- **Node.js** `>= 20` (tested on Node `v24.19.0`, Windows PowerShell 5.1)
- **Microsoft Edge** pre-installed on Windows (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`) — **no 200 MB Chromium download required**.
- **Isolated `test-lab/` dependencies** (zero runtime dependencies added to Desk2D's root `package.json`):

```powershell
# Install root + isolated test-lab dependencies once
npm.cmd install
npm.cmd --prefix test-lab install

# Verify GPL-3.0-or-later license parity across BOTH root and test-lab
node scripts/check-licenses.mjs
node scripts/check-licenses.mjs --dir test-lab/node_modules
```

---

## 2. Quick Command Reference

| Goal | Command (PowerShell / Bash) | Typical Time | Cost |
|---|---|---:|---:|
| **Rebuild all 5 isolated profiles + `dist-agent` + verify mutant guard** | `node test-lab/scripts/build-profiles.mjs --verify-mutant-guard` | ~20 s | $0 |
| **Regenerate Command & MCP Matrices** (required after adding commands/tools) | `node test-lab/matrices/generate-matrices.mjs` | < 1 s | $0 |
| **Regenerate & CLI-validate all 7 Frozen Producer Packs + `packs.lock.json`** | `node test-lab/fixtures/producer.mjs` | ~2 s | $0 |
| **Typecheck `mcp-server/` + `cli/`** | `node test-lab/scripts/typecheck-agent.mjs` | ~2 s | $0 |
| **Tier 0 — Fast PR / Commit Gate** (`--skip-build` reuses `.builds/`) | `node test-lab/scripts/run-suite.mjs --tier 0 --skip-build` | ~25 s | $0 |
| **Tier 1 — Full E2E + 15-Mutant Empirical KPI Gate** | `node test-lab/scripts/run-suite.mjs --tier 1 --skip-build` | ~75 s | $0 |
| **Tier 1 — Strict Release-Candidate Mode** (forbids `releaseBlocking` xfails) | `node test-lab/scripts/run-suite.mjs --tier 1 --release-candidate` | ~95 s | $0 |
| **Run single E2E suite** (`01`, `02`, `03`, `04`) | `node test-lab/e2e/02-cad-ui-and-commands-e2e.mjs` | 1–20 s | $0 |
| **Run 15-Mutant KPI Gate standalone** | `node test-lab/scripts/run-mutants.mjs` | ~28 s | $0 |
| **Run 3-Mode `gpt-6-luna` Pilot (committed recorded plan) + `M08` Canary + 3× Replay** | `npm.cmd --prefix test-lab run pilot:luna` | ~20 s | $0 (replay) |
| **Run Live Mode 2C against OpenAI-compatible `gpt-6-luna` API** | `node test-lab/luna/pilotRunner.mjs --openai-url https://.../v1` (with `OPENAI_API_KEY`) | ~25 s | Capped |
| **Run Standalone 0-LLM 3× Deterministic Replay** (from any saved pilot report) | `node test-lab/luna/replayRunner.mjs --report test-lab/runs/<ts>_luna-3mode-pilot.json` | ~18 s | $0 |
| **Verify SHA-256 & print CAD Corpus coverage matrix** | `node test-lab/corpus/manage-corpus.mjs verify` | < 1 s | $0 |
| **Scan large local CAD file batches & cluster edge cases** | `npm.cmd run test:lab:hunt -- --root <path-to-cad-folder> --all --workers 6` | ~28 s (13k files) | $0 |
| **Triage & promote regressions, edge cases & feature donors** | `npm.cmd run test:lab:triage -- --apply` | < 1 s | $0 |
| **Run Suite 05 — Real-World CAD Corpus (Wave 1 smoke / `all` 94 files)** | `node test-lab/e2e/05-cad-corpus-e2e.mjs --wave all` | ~15–90 s | $0 |
| **Run Suite 06 — Deep Functional E2E (all 11 categories + feature-donors)** | `npm.cmd run test:lab:features` | ~12 s | $0 |
| **Run Suite 07 — UI/UX Experience, 23 Modals, Viewports & WCAG Contrast** | `npm.cmd run test:lab:ux` | ~6 s | $0 |
| **Query Version & Feature Test History / regenerate `docs/TEST_HISTORY.md`** | `npm.cmd run test:lab:history -- --feature FILLET` / `--write-md` | < 1 s | $0 |

Convenience root `npm` scripts (zero root dependencies added):
- `npm run test:lab:build` — rebuild all 5 isolated profiles + `dist-agent` with `--verify-mutant-guard`
- `npm run test:lab:matrices` — regenerate `command-matrix.json` & `mcp-matrix.json`
- `npm run test:lab:packs` — regenerate & self-validate all 7 Producer packs + `packs.lock.json`
- `npm run test:lab:tier0` — fast Tier 0 PR smoke gate (reusing existing builds)
- `npm run test:lab:tier1` — full Tier 1 E2E + 15-Mutant KPI Gate (reusing existing builds)
- `npm run test:lab:mutants` — standalone 15-Mutant KPI Gate
- `npm run test:lab:corpus` — run Suite 05 CAD Corpus Wave 1 smoke (or `--wave all` for all 94 files)
- `npm run test:lab:features` — run Suite 06 Deep Functional E2E across all 11 feature categories + real feature-donors
- `npm run test:lab:ux` — run Suite 07 UI/UX Experience, responsive layout, modal & WCAG AA contrast audit
- `npm run test:lab:hunt` — run multi-worker Batch Hunter across large local CAD directories
- `npm run test:lab:triage` — evaluate & promote batch findings into `regression-bug` / `edge-case` / `feature-donor`
- `npm run test:lab:history` — query the version/feature/CAD test history ledger (`--feature`, `--version`, `--cad-version`, `--failures`, `--write-md`)

For the phased stabilization and multi-wave CAD expansion roadmap, see [`docs/TEST_PLAN.md`](./TEST_PLAN.md) and [`docs/TEST_HISTORY.md`](./TEST_HISTORY.md).

---

## 3. Standard Release & PR Verification Checklist

Before tagging or publishing a Desk2D release, run the full stack in order:

```powershell
# 1. Root static & unit/integration checks
npm.cmd run typecheck
node test-lab/scripts/typecheck-agent.mjs
npm.cmd test
node scripts/check-licenses.mjs
node scripts/check-licenses.mjs --dir test-lab/node_modules

# 2. Refresh matrices & frozen Producer packs
node test-lab/matrices/generate-matrices.mjs
node test-lab/fixtures/producer.mjs

# 3. Build all 5 isolated profiles + verify Vite mutant guard
node test-lab/scripts/build-profiles.mjs --verify-mutant-guard

# 4. Run full Tier 1 + 15-Mutant KPI Gate in Release-Candidate mode
node test-lab/scripts/run-suite.mjs --tier 1 --skip-build --release-candidate

# 5. Clean production v1 bundle + portable ZIP + source-zip hygiene check
npm.cmd run build
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/package-v1-release.ps1 -SkipBuild
node test-lab/e2e/01-release-hygiene-and-csp.mjs --release-candidate
```

---

## 4. Playbook: Reusing the Test Lab on New & Existing Features

### 4.1 When You Add or Change a CAD Command
1. Implement the command in `src/libs/core/commands.ts` + `src/engine/` / `src/App.tsx`.
2. Run **`node test-lab/matrices/generate-matrices.mjs`**.
   - If you forget this step, **Suite `1.1`** fails immediately listing the exact unmapped command name(s) — coverage can never silently drift!
   - Verify whether the command triggers a browser file picker or download (if so, add its canonical name to `SKIP_DIRECT_INVOKE` in `test-lab/e2e/02-cad-ui-and-commands-e2e.mjs` and add a dedicated E2E test for it).
   - If the command is v2-AI-only, keep it gated by `ENABLE_AI` so clean `dist-v1` remains pure.
3. Add an **independent oracle assertion** (never reuse `src/libs/geom` or `src/engine` helpers to check themselves!):
   - For geometry outputs: assert independent invariants via `test-lab/oracle/geomInvariants.mjs` (`evaluatePostconditions`, `verifyFilletTangency`, `independentBulgeArc`) or canonical `.f2d` equality via `diffCanonicalF2d()`.
   - For canvas interaction: always start blank tests with `await startBlankDrawing(page)` (Desk2D boots on the 32-entity floorplan!) and wait on post-commit counters (`waitForDocRevision`, `waitForOverlayRevision`, `waitForPaintRevision`), never `waitForTimeout` guessing or `page.clock.install()`.
4. Rebuild profiles (`npm run test:lab:build`) and run `npm run test:lab:tier1`.

### 4.2 When You Add or Change an MCP Tool or Live Bridge Behavior
1. Implement the tool in `src/libs/agent/toolExecutor.ts` / `mcp-server/`.
2. Run **`node test-lab/scripts/typecheck-agent.mjs`** and **`node test-lab/matrices/generate-matrices.mjs`**.
3. Rebuild `dist-agent/` + v2 profiles: `node test-lab/scripts/build-profiles.mjs --profiles v2,v2-test,agent`.
4. Extend `test-lab/e2e/03-mcp-and-live-bridge-e2e.mjs`:
   - Test new tools over **both** `stdio` (newline & `Content-Length` framing) and `--http-port 0` in `3.1`.
   - For concurrency/ordering changes in `AiAssistantPanel.tsx` or `liveBridgeServer.ts`, pin the exact interleaving with `test-lab/harness/bridgeBarrierProxy.mjs` (`uiPostBarrier`, `uiResponseBarrier`, `sseEventBarrier`, `dropAllSseStreams`) in `3.2`.
   - Always pass an isolated workspace dir (`createIsolatedTempDir()`) and assert zero token leaks via `SecretRedactor`.

### 4.3 When You Add a New Producer Test Pack for `gpt-6-luna` (Producer → Consumer)
Follow strict **Producer → Consumer isolation** so the Consumer model never sees oracle internals and NEVER supplies its own `expectedPostconditions`:
1. Add a new pack generator block (`pack-08-<feature>`) in `test-lab/fixtures/producer.mjs`:
   - Build the fixture using `makeBaseDoc(...)` (automatically ensures valid `ltscale`, `layers`, `layouts`, `textStyles`, `dimStyles` matching `projectIO.ts`).
   - Optionally include 4 locked, non-plotting `#ff00ff` crosses via `buildFiducialLayerAndEntities(...)` if the mission tests pointer picking across DPRs.
   - Define `manifest.json` with: `taskId`, `fixture.{file, sha256}`, `preconditions`, natural-language `intent`, `nativeDialogPolicy`, independent `oracle.postconditions`, `budget`, and `seed`.
2. Run `node test-lab/fixtures/producer.mjs` — it automatically verifies every SHA-256 hash and validates every generated `.f2d` file against `dist-agent/free2dcad-cli.mjs inspect` (failing loudly if `dist-agent/` is missing or invalid).
3. Run the Consumer (`gpt-6-luna`) giving it **only** the mission `intent`, public CLI/UI/MCP schemas, and budget — **never** `test-lab/oracle/*` code.
4. Execute via `npm.cmd --prefix test-lab run pilot:luna` (defaults to committed `test-lab/luna/fixtures/gpt6-luna-pilot-plan.json`, recorded honestly as `executionSource: 'recorded_gpt6_luna_plan'`) or pass `--openai-url <https://.../v1>` with `OPENAI_API_KEY` for live Mode 2C calls (`executionSource: 'live_openai_api'`):
   - Grades ALL 3 modes strictly against frozen Producer manifests (`pack-02/manifest.json`, `pack-02/manifest-mode2b.json`, `pack-06/manifest.json`).
   - Automatically executes the live `M08_LAYER_FREEZE_DROP` mutant canary (asserting the exact `FROZEN_NOTES` failure) and **3× 0-LLM deterministic replays** with canonical `.f2d` parity per mode.
   - Re-verify any saved report offline anytime with `node test-lab/luna/replayRunner.mjs --report <report.json>`.

### 4.4 When You Add a New Seeded Mutant (`M16_*`) to Test Your Oracle
Whenever you add a major new feature family or oracle, prove the oracle actually catches real bugs:
1. Guard the fault strictly behind compile-time `MUTANT_HARNESS_ENABLED && isMutantActive('M16_YOUR_BUG')` from `src/libs/core/testHooks.ts` (compile-time tree-shaken to 0 bytes in `dist-v1`, `dist-v2`, root `dist/`, and `dist-agent/*.mjs` — and keep `src/libs/geom/` free of `@core` imports!).
2. Add an entry to `MUTANT_CHECKS` in `test-lab/scripts/run-mutants.mjs` calling your shared Tier 1 oracle check with a strict `expectedErrorRegex` so timeouts or unrelated harness errors fail loudly as `INVALID_KILL` rather than false kills.
3. Rebuild `mutants` (`node test-lab/scripts/build-profiles.mjs --profiles mutants`) and run `node test-lab/scripts/run-mutants.mjs`.
4. Confirm **0 false anomalies**, **0 invalid kills**, and **≥ 93.3% kill rate** (current baseline: **15/15 = 100.0% killed, 0/15 false anomalies, 0 invalid kills**).

### 4.5 Tracking, Fixing & Promoting Bugs (`xfail` → `XPASS` → Green Gate)
1. When a real product bug is discovered and reproduced deterministically in a suite, register it in `test-lab/xfail-registry.json` using the exact schema enforced by `runner.mjs`:
   ```json
   {
     "id": "DEFECT-10",
     "severity": "P2",
     "releaseBlocking": false,
     "status": "xfail",
     "location": "src/components/CadCanvas.tsx:123",
     "summary": "Short factual description of the real bug",
     "targetVersion": "1.1.0"
   }
   ```
2. Attach `{ xfailDefectId: 'DEFECT-10', xfailMatch: /exact expected failure text/i }` to the reproducing `runner.test(...)` — `xfailMatch` is **mandatory** so timeouts or unrelated crashes fail loudly as `FAIL` instead of silently passing as `XFAIL`.
3. Once you fix the product bug, the suite automatically **fails with `XPASS`** — reminding you to remove `{ xfailDefectId, xfailMatch }` and mark `"status": "fixed"` in `xfail-registry.json`, permanently promoting the test into a green regression gate!
4. Any defect in `xfail-registry.json` with `"releaseBlocking": true` and `status !== "fixed"` immediately **fails** `--release-candidate` runs.

---

## 5. Failure Triage & Safety Rules

### 5.1 Strict Failure Classification (`test-lab/runs/*.json`)
All JSON reports are written to `test-lab/runs/` (gitignored) with automatic capture-time token redaction:
- **`product`**: Fails the independent oracle AND reproduces deterministically on 0-LLM 3× replay with zero harness errors → fix in Desk2D and promote to permanent Tier 1 regression test.
- **`harness`**: Browser crash, selector mismatch, timeout, or non-deterministic replay (`1/3` or `2/3`) → fix causal wait or test isolation in `test-lab/harness/`.
- **`operator`**: Luna budget exhaustion (`maxActions`, `maxTokens`, `maxUsdSpend`, 3× no-op/loop) or malformed tool arguments while the product is healthy → tighten public tool schema / prompt contract, do not blame the product.

### 5.2 Non-Negotiable Windows & Security Invariants
- **Zero host mutation:** `Suite 4.1` copies `desktop/` to a temp dir, stubs `Register-FileAssociations.ps1`, strips case-colliding Windows env vars via `buildIsolatedWindowsEnv()`, and **never** passes `-IncludeDesktop` to `Install-StartMenu-Shortcuts.ps1`.
- **Zero secret leaks:** Always register ephemeral tokens with `SecretRedactor` so `?token=` SSE query strings and `Authorization: Bearer` headers are scrubbed before touching logs or JSON reports.
- **Zero production test-hook leaks:** Never bypass `scripts/package-v1-release.ps1` marker scans or `vite.config.ts`'s `VITE_MUTANT_HARNESS` guard.

---

## 6. Verified Baseline Metrics (Live Measured on Desk2D `bcf2fa2` + Council Hardening)

| Gate | Scope | Measured Result |
|---|---|---|
| Root TypeScript & Agent Typecheck | `src/` + `mcp-server/` + `cli/` | **0 errors** |
| Vitest Unit & Integration | 19 test files | **430 / 430 PASS** (~7 s) |
| Dual GPL-3.0 License Audit | root `node_modules` (104 pkgs) + `test-lab/node_modules` (3 pkgs) | **100% PASS** |
| Isolated 5-Profile Build + Mutant Guard | `dist-v1`, `dist-v1-test`, `dist-v2`, `dist-v2-test`, `dist-mutants`, `dist-agent` (per-profile & top-level worktree provenance) | **PASS** (~19 s; Vite refused unguarded mutant build; 0 leaked hook/mutant bytes in all 4 prod outputs) |
| Launcher `-SmokeTest` | `desktop/Launch-Desk2D-App.ps1 -SmokeTest` | **PASS** (`/wasm/`, CSP, CSRF 403, Host 403) |
| Tier 0 Fast PR Gate | Hygiene/3-phase SW CSP + top-25 UI/DWG/fiducials + Dual MCP/Bridge | **PASS** (~17 s) |
| Tier 1 Suite 01 (`01-release-hygiene-and-csp`) | 245 v1 / 246 v2 matrix, `_headers`, 4-output purity, Portable ZIP `dist-v1` parity & source archive hygiene, branding, Tauri CSP, 3-phase SW CSP, split-chunk redaction | **5/5 PASS** (~1.4 s) |
| Tier 1 Suite 02 (`02-cad-ui-and-commands`) | 225 direct CLI (zero silent no-ops) + 20 dedicated-flow = 245 v1 catalog + 11 strict aliases + v1/v2 `AICHAT`, `<=0.50px` PNG fiducials across DPR `{1.0, 1.25, 1.5}` + 4-VPORTS (DPR 1.0 & 1.25, panes 0 & 1) + Paper Space, raw LibreDWG 1-to-1 oracle (incl. bulge, TEXT height/rotation, extra entities), minor-sweep & quadrant-verified FILLET, OSNAP + one-shot OSNAP + `pack-07` bulge explode (all 15/15 mutant probes actively run in Tier 1!), `DEFECT-03`/`04`/`08` promoted green | **9/9 PASS · 0 XFAIL · 0 FAIL** |
| Tier 1 Suite 03 (`03-mcp-and-live-bridge`) | Dual-transport (`stdio` + HTTP tool lifecycle + `resources/read`) 14 MCP tools, causal Bridge Schedules A/B/C1/C2/D + canonical parity, Multi-Peer `pagehide` `/retire-client` + restart `serverEpoch`, security, `AiAssistantPanel` | **5/5 PASS** |
| Tier 1 Suite 04 (`04-launcher-pwa-crash-perf`) | Hermetic Launcher (CSP + Host 403 + `-PreferredPort 0`), True Offline PWA (DWG + DXF + `/cad/` isolation), CDP `Page.crash` LS + IDB 105k recovery, v1+v2 LNA | **4/4 PASS** |
| Tier 1 Suite 05 Smoke (`05-cad-corpus`) | Public Wave 1 CAD corpus (DWG AC1004–AC1032, ASCII/Binary DXF, DWT, SVG, PDF, regressions & negative cases; full Wave all runs 90+ public + local files) | **100% PASS (0 FAIL)** |
| Tier 1 Suite 06 (`06-deep-features`) | All 11 CAD feature categories (`draw`, `modify`, `annotate` assoc dim move, `blocks`/`EXPLODE`, `layers`/`LAYFRZ`, `inquiry`/`UCS`/`PURGE`, `view`, `settings`, `parametric` live solver, `express` LISP/SCRIPT, `file` round-trip + pinned `feature-donor` edit/reimport) | **7/7 PASS** |
| Tier 1 Suite 07 (`07-ui-ux-experience`) | `1440×900` & `1280×720` layout/clipping, 23 modals (incl. `v4Studio` ghost-modal & ARIA/focus-trap gate), CLI autocomplete/chips, `DEFECT-09` (`Ctrl+F/1/8`, checkbox `Ctrl+Z`, side-dock `Escape`), strict WCAG AA `4.5:1` contrast (Dark & Light) | **5/5 PASS** |
| Single-Build 15-Mutant Empirical KPI Gate | `dist-mutants` (`M01`–`M15`, 15/15 shared Tier 1 oracles actively executed in Tier 1 suites + strict `expectedErrorRegex` + per-profile worktree provenance) | **15/15 KILLED (100.0%) · 0 Invalid Kills · 0/15 False Anomalies (0.0%)** |
| 3-Mode `gpt-6-luna` Pilot + Replay | Committed recorded `gpt-6-luna` plan (`executionSource: recorded_gpt6_luna_plan`, incl. non-OSNAP fiducial `pick_world` in Mode 2A), 100% `packs.lock.json`-verified Producer manifests + wired `referenceOracleOk` + live `M08` `FROZEN_NOTES` canary (`product`) + build provenance + standalone 0-LLM 3× replay with canonical `.f2d` parity | **ALL PASS · Canary M08 caught · 2A=3/3, 2B=3/3, 2C=3/3** |
