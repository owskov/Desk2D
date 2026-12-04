# Desk2D End-to-End Master Test, Corpus & UI/UX Stabilization Plan

> **Mission:** A complete, repeatable, end-to-end engineering test plan covering **every CAD file format and version**, **large-scale real-world file batches (thousands of production drawings)** to hunt down edge cases, **deep functional E2E tests across all 11 CAD feature categories**, **human-centric UI/UX & visual/accessibility experience audits**, and an **automated Corpus Triage & Regression Promotion pipeline** so every bug-exposing file becomes a permanent regression or feature-donor test asset.

---

## 1. End-to-End Test Architecture & Quality Gates

| Layer | Suite / Script | Scope & Depth | Gate Policy |
|---|---|---|---|
| **L1 — Static & Unit/Integration** | `npm run typecheck`, `typecheck-agent.mjs`, `npm test` (Vitest, 435+ tests across 20 files), dual `check-licenses.mjs` | Type safety (`src/`, `cli/`, `mcp-server/`), geometry/parametric/scripting/DWG/DXF/PDF/export kernel invariants, corpus triage integrity guards, GPL-3.0 license purity | Mandatory 100% PASS |
| **L2 — Build Purity & Security** | `build-profiles.mjs --verify-mutant-guard`, `Suite 01`, `package-v1-release.ps1`, `Launch-Desk2D-App.ps1 -SmokeTest` | 6 isolated profiles (`v1`, `v1-test`, `v2`, `v2-test`, `mutants`, `agent`), zero leaked AI/test-hook/mutant bytes in prod, Cloudflare `_headers` + 3-phase SW CSP, Tauri CSP, Windows launcher CSRF/Host guards, Portable ZIP `dist-v1` parity | Mandatory 100% PASS |
| **L3 — Core Interactive CAD, MCP, Crash & Mutants** | `Suite 02`, `Suite 03`, `Suite 04`, `run-mutants.mjs` (15 mutants), `pilot:luna` + 3× 0-LLM replay | 245 v1 / 246 v2 command matrix, PNG fiducials across DPR `{1.0,1.25,1.5}` + 4-`VPORTS`, Window/Crossing & Grip commits (`DEFECT-03/04` fixed!), lossless DWG export (`DEFECT-08` fixed!), dual-transport 14 MCP tools + 5-schedule Live Bridge, Offline PWA + CDP `Page.crash` 105k IDB recovery, **15/15 empirical mutant kills (100%)** | Mandatory 100% PASS (0 FAIL, 0 XPASS, 0 release-blocking XFAIL) |
| **L4 — Large-Batch CAD Edge-Case Hunter** | `test-lab/corpus/batch-hunter.mjs` | Parallel multi-worker sweep across **large real-world file pools** (up to all **13,178** Dropbox `.dwg`/`.dxf`/`.dwt` files + sibling `.dwg`/`.dxf` pair cross-checks) verifying parse survival, 0 `NaN`/infinite coordinates across model/paper/blocks, non-zero 2D geometry, verified `writeDxf -> parseDxf` round-trip survival, and error-signature clustering | Generates triage queue; every App bug cluster fixed or explicitly tracked |
| **L5 — Curated Permanent CAD Corpus (Suite 05)** | `test-lab/e2e/05-cad-corpus-e2e.mjs` + `manage-corpus.mjs` + `triage-promote.mjs` | SHA-256-pinned **Public** (open-source, git-tracked) + **Local Dropbox** (gitignored) corpus covering **100% of CAD formats & versions** (`AC1004`–`AC1032` DWG & ASCII DXF, R12 & R2018 Binary DXF, binary/JSON `.dwt`, `.f2d` v3, `.svg`, `.pdf`, misnamed DWG-as-DXF, headerless DXF, 7 legacy codepages, regressions & stress cases) verified in **CLI + Edge UI + `ZOOM E` + `AUDIT` + `DXFOUT`** | Mandatory 100% PASS (0 FAIL, 0 XPASS; only explicitly documented upstream/corrupt XFAILs) |
| **L6 — Deep Functional E2E across All 11 Feature Categories (Suite 06)** | `test-lab/e2e/06-deep-features-e2e.mjs` | End-to-end browser UI & independent geometry-oracle workflows covering **all 11 categories** (`draw`, `modify`, `annotate`, `blocks`, `layers`, `inquiry`, `view`, `settings`, `parametric`, `express`, `file`) **plus live edit/export workflows directly on real `feature-donor` Dropbox drawings** | Mandatory 100% PASS |
| **L7 — UI / UX Experience, Visual & Accessibility Audit (Suite 07)** | `test-lab/e2e/07-ui-ux-experience-e2e.mjs` | Real Edge UX evaluation across **Desktop (`1440×900`) & Laptop (`1280×720`)**, **Dark & Light themes**: all 7 ribbon tabs & 396 controls/cell audited for labeling/clipping/pairwise overlap plus 5-command representative live activation per cell, all 23 modals/panels open+Escape+viewport-fit, command-line autocomplete + error clarity, input-focus keyboard ergonomics (`DEFECT-09`), WCAG AA contrast audit, canvas pixel responsiveness, zero horizontal page overflow | Mandatory 100% PASS |
| **L8 — Version & Feature History Ledger** | `historyLedger.mjs`, `query-history.mjs`, `verified-history.jsonl`, `docs/TEST_HISTORY.md` | Permanent audit trail stamping `appVersion`, `gitBranch`, `commitSha`, `worktreeFingerprint`, every feature/suite, every CAD version, and corpus triage totals | Auto-updated on every run; promoted & committed per milestone |

---

## 2. File Format & Version Matrix (100% Coverage)

Every format supported by Desk2D is covered across both synthetic/public open-source samples (`test-lab/corpus/public/`) and real-world private production drawings (`test-lab/corpus/local-dropbox/`, strictly gitignored):

- **Binary `.dwg`:** `AC1004` (R9), `AC1006` (R10), `AC1009` (R11/R12), `AC1012` (R13), `AC1014` (R14), `AC1015` (R2000), `AC1018` (R2004), `AC1021` (R2007), `AC1024` (R2010), `AC1027` (R2013), `AC1032` (R2018–R2024), Autodesk Inventor `ACIDBLOCKREFERENCE` DWGs, pure-3D solid DWGs, multi-layout Paper Space DWGs, high-entity stress DWGs (39k–100k+ entities), and `EMPTY_0B` / truncated corrupt negative tests.
- **ASCII `.dxf`:** `AC1004`–`AC1032` (all 10 eras), `NO_HEADER_SECTION`, `HEADER_NO_ACADVER`, 7 legacy codepages (`ANSI_1250`, `ANSI_1251`, `ANSI_1252`, `ANSI_1255`, `ANSI_932`, `DOS850`, `MACINTOSH`), Turkish/Danish Unicode, MTEXT inline formatting, curved hatches, nested block dimensions, viewport frozen layers, XCLIP, wipeout, tables, and multi-megabyte DXF files.
- **Binary `.dxf`:** R10–R12 1-byte group codes (`0xFF` escape) and R13–R2024 2-byte `Int16LE` group codes.
- **Templates, Misnamed & Native:** AutoCAD binary `.dwt` (`AC1015`–`AC1032`), Desk2D JSON `.dwt`, binary DWG misnamed as `.dxf`, and Desk2D native `.f2d` (schema v3 round-trip).
- **Vector Interop:** Pure-vector `.svg` import/export and pure-vector `.pdf` (`PDFIMPORT` + `PUBLISH` PDF 1.4 round-trip).
- **Cross-Format Sibling Pairs:** Matching `.dwg` + `.dxf` files of the same drawing compared automatically to flag DWG-vs-DXF entity/layer/bbox drift.

---

## 3. Automated Corpus Triage & File Promotion Policy

When **Batch Hunter (`L4`)** scans thousands of real-world CAD files, every evaluated file is classified into one of **5 explicit roles** (`corpusRole` in manifest + `test-lab/corpus/triage-policy.json`):

| `corpusRole` | When Assigned | Action & Retention |
|---|---|---|
| **`core-corpus`** | Small/medium clean representative for a distinct `(format, cadVersion, codepage)` bucket | Kept permanently in `public/` (open-source) or `local-dropbox/` (private, gitignored) as the fast Wave 1–2 baseline |
| **`regression-bug`** | A "special" file that triggered a real Desk2D bug (crash, `NaN`, silent 0-entity drop, parse/export failure) | **Promoted permanently** to `local-dropbox/regressions/` with `{ defectId, rootCause, fixedInVersion }` AND paired with a minimal anonymized/synthetic public reproducer in `public/regressions/` + Vitest unit test so the bug can never regress! |
| **`edge-case`** | Valid or boundary file exposing extreme geometry/structure (large entity count, extreme coords `>1e6`, 10+ Paper Space layouts, exotic codepage, pure-3D solid, Inventor views, misnamed format, headerless DXF, corrupt negative test) | Kept permanently in Wave 2–3 (`local-dropbox/edge-cases/` or `public/`) with explicit expectations (`expectReject` or `knownDefect`) |
| **`feature-donor`** | Clean, representative real-world drawing with diverse 2D geometry (lines, arcs, circles, polylines, blocks, layers, dimensions, layouts) | Tagged `featureDonor: true` and **reused directly in Suite 06 (`6.7`)** as a live working document for edit (`LINE`, `CIRCLE`, `DIMLINEAR`), `UNDO`/`REDO`, and `DXFOUT` export + re-import verification (alongside `.f2d` / `DXFOUT` / `DWGOUT` / `SVGOUT` / Vector `%PDF-1.4` export checks in `6.7` and `PDFIMPORT` corpus checks in Suite 05) |
| **`discard-duplicate`** | Normal file whose format, version, codepage, and structure are already well-covered by the permanent corpus | Not copied into the repo/corpus; logged only in local batch summary statistics so the corpus stays fast, lean, and high-signal |

**Privacy Invariant:** Private Dropbox files remain strictly inside gitignored `test-lab/corpus/local-dropbox/` and `local-manifest.json`; committed manifests, history ledgers, and release archives (`desk2d-source.zip`) NEVER contain private Dropbox filenames, paths, or binary contents (only anonymized IDs like `dbx-reg-01-dwg-ac1032`).

---

## 4. Deep Functional Coverage Map (Suite 06 — All 11 Feature Categories)

Suite 06 (`test-lab/e2e/06-deep-features-e2e.mjs`) executes real browser UI / CLI-command / canvas workflows with **independent geometry & state oracles** across every Desk2D command family:

1. **`draw` (28 cmds):** `LINE`, `PLINE` (closed + bulge arc), `CIRCLE`, `ARC`, `RECTANG`, `POLYGON`, `ELLIPSE`, `SPLINE`, `XLINE`, `RAY`, `POINT`, `DONUT`, `MLINE`, `REVCLOUD`, `WIPEOUT`, `HATCH`.
2. **`modify` (45 cmds):** `MOVE`, `COPY`, `ROTATE`, `SCALE`, `MIRROR`, `OFFSET`, `TRIM`, `EXTEND`, `FILLET`, `CHAMFER`, `STRETCH`, `BREAK`, `JOIN`, `EXPLODE`, `ARRAYRECT`, `ARRAYPOLAR`, `OVERKILL`, `REVERSE`, `MATCHPROP`, `UNDO`/`REDO`/`OOPS`.
3. **`annotate` (33 cmds):** `TEXT`, `MTEXT`, `DIMLINEAR`, `DIMALIGNED`, `DIMRADIUS`, `DIMDIAMETER`, `DIMANGULAR`, `LEADER`, `TABLE`, `TOLERANCE` (GD&T), associative dim update after geometry `MOVE`.
4. **`blocks` (18 cmds):** `BLOCK`, `INSERT`, `BEDIT`/`BSAVE`/`BCLOSE`, `ATTDEF`, `EXPLODE` block, `GROUP`/`UNGROUP`, `XREF`/`XCLIP`.
5. **`layers` (16 cmds):** `LAYER` create/color/freeze/lock, `LAYOFF`/`LAYON`, `LAYFRZ`/`LAYTHW`, `LAYLCK`/`LAYULK`, `LAYISO`/`LAYUNISO`, `LAYCUR`, `LAYMRG`, `LAYDEL`, locked-layer mutation guard.
6. **`inquiry` (14 cmds):** `DIST`, `AREA`, `ID`, `LIST`, `COUNT`, `AUDIT`, `PURGE`, `STATUS` — numeric outputs verified against independent math.
7. **`view` (20 cmds):** `ZOOM` (`E`/`A`/`W`/factor), `PAN`, `VPORTS`, `UCS`, `DRAWORDER`, Model ↔ Layout Paper Space switching & `MVIEW`.
8. **`settings` (28 cmds):** `GRID`, `SNAP`, `ORTHO`, `POLAR`, `OSNAP`, `UNITS`, `LTSCALE`, `LWDISPLAY`, `PDMODE`, theme toggle & persistence.
9. **`parametric` (5 cmds):** `PARAMETERS` equation evaluation, `GEOMCONSTRAINT`, `DIMCONSTRAINT` live geometry solver update.
10. **`express` (19 cmds):** AutoLISP `(defun ...)` + `(command ...)` execution, `.scr` `SCRIPT` batch runner, `FLATTEN`, `BURST`, `TCOUNT`, `TXT2MTXT`, `FIND`.
11. **`file` (20 cmds) + Live `feature-donor` Editing (`6.7`):** `.f2d` save/reopen parity, `DXFOUT` re-import geometry verification, `DWGOUT` AC1004 header/size verification, `SVGOUT` export, and Vector `%PDF-1.4` export via the Plot dialog on a deterministic synthetic fixture (`PDFIMPORT` vector import is verified across Suite 05 `pub-pdf-*` fixtures and `v3export.test.ts`), plus live `LINE`/`CIRCLE`/`DIMLINEAR` edit→`UNDO`→`REDO`→`DXFOUT` export & re-import verification (checking `>= baseCount + 3` entities — allowing DXF block/dimension primitive expansion on re-import — plus 5 original sampled entities including arc midpoints and bidirectional polyline bulges and all 3 added marker entities) on 2 hash-verified `feature-donor` drawings.

---

## 5. UI / UX Experience & Accessibility Audit (Suite 07)

Suite 07 (`test-lab/e2e/07-ui-ux-experience-e2e.mjs`) audits Desk2D's real user experience across **Desktop (`1440×900`)** and **Compact Laptop (`1280×720`)** in **both Dark and Light themes**:

1. **Ribbon, Toolbars & Discoverability (`7.1`):** Every visible ribbon tab (all 7 tabs) and tool button (396 controls per viewport×theme cell) is audited for accessible name/tooltip, zero viewport clipping, zero horizontal page overflow, and zero pairwise overlapping labels (`>1.5px`), paired with live command activation across a 5-command representative sample per cell (full 245-command CLI resolution is covered separately in Suite 02 `2.7`).
2. **Modals, Panels & Escape Ergonomics:** Open, interact with, and close `LayerManager`, `Properties`, `BlockManager`, `XrefManager`, `DimStyle`, `TextStyle`, `Parameters`, `Settings`, `Help Center (F1)` live search, `Plot/Publish`, `DwgCompare`, `Count`, and `DataExtraction` — verifying viewport containment at `1280×720` and clean `Escape` dismissal.
3. **Command-Line & Statusbar Feedback:** Partial-command autocomplete popup + completion, clear user-facing feedback on invalid commands, clean `Escape` cancellation back to `Idle`, and live statusbar readouts (`ORTHO`, `OSNAP`, `GRID`, `POLAR`, coordinates, active layer).
4. **Keyboard × Input-Focus Safety (`DEFECT-09`, `7.4`):** Verify typing inside the focused `LayerManager` text input is NEVER hijacked by canvas shortcuts (`Ctrl+F`, `Ctrl+1`, `Ctrl+8`), verify side-dock `Escape` blurs the input without clearing canvas selection, verify focused `LayerManager` checkboxes do not block canvas `Ctrl+Z` Undo, and verify the three canvas shortcut counterparts (`Ctrl+F`, `Ctrl+1`, `Ctrl+8`) still activate when canvas has focus.
5. **Dark & Light Theme Contrast Audit:** Compute effective foreground-vs-background WCAG contrast ratios across ribbon tabs, primary buttons, command-line input, statusbar toggles, and modal headers in both themes — flagging unreadable low-contrast controls.
6. **Canvas Visual Health & Interaction Latency:** Non-zero canvas backing dimensions, immediate visual pixel delta on Zoom/Theme/Layout switches, zero stuck overlays/spinners, zero console/page errors.

---

## 6. Execution & Council Governance Protocol

1. **Execute Plan End-to-End:**
   - Run **Batch Hunter** across the full Dropbox CAD archive → cluster every anomaly → triage & promote `regression-bug`, `edge-case`, and `feature-donor` files.
   - Fix **all** discovered App, CAD-format, geometry, and UI/UX defects (including closing `DEFECT-03`, `DEFECT-04`, `DEFECT-08`, and `DEFECT-09` and promoting them from `xfail`/`tracked` to green gates!).
   - Build & pass **Suite 06** (all 11 feature categories + `feature-donor` live editing) and **Suite 07** (UI/UX across 2 viewports × 2 themes).
   - Run full regression verification: `typecheck` + `typecheck-agent` + `Vitest` + dual `check-licenses` + `build` + `package-v1-release` + `SmokeTest` + `build-profiles --verify-mutant-guard` + `Tier 1 RC` + `Suite 05 (all)` + `Suite 06` + `Suite 07` + `Luna 3-mode`.
2. **Independent 3-Member Council Audit (Max 10 Rounds, Approval Bar ≥ 9.0 / 10 & 0 P0 / 0 P1):**
   - **Member 1 (QA, Determinism & Corpus Triage):** `codex / gpt-6.2-sol`
   - **Member 2 (CAD Domain, Formats & Independent Oracles):** `claudeAgent / claude-opus-5-5`
   - **Member 3 (UI/UX Experience, Security & Release Purity):** `antigravity / gemini-4-carbon`
   - Every P0/P1 (and high-value P2) finding from each round is fixed, re-verified end-to-end, and re-audited by a fresh Council round until unanimous approval (`≥ 9.0/10`, `0 P0`, `0 P1`).
3. **Final Ledger & Local Commit:** Promote verified runs into `test-lab/verified-history.jsonl` + regenerate `docs/TEST_HISTORY.md`, confirm zero private Dropbox leaks, and commit cleanly locally on `main`.

---

## 7. Operator Cheatsheet

```powershell
# Hunt edge cases across the entire local Dropbox CAD pool (--all disables sampling caps)
node test-lab/corpus/batch-hunter.mjs --root <path-to-cad-folder> --all --workers 6

# Triage & promote discovered regressions, edge-cases & feature-donors
node test-lab/corpus/triage-promote.mjs --apply

# Verify corpus hashes & coverage matrix
node test-lab/corpus/manage-corpus.mjs verify

# Run full Test Lab locally against ONE build fingerprint (stages runs into gitignored test-lab/runs/history.jsonl)
node test-lab/scripts/run-suite.mjs --tier 1 --skip-build --release-candidate
node test-lab/e2e/05-cad-corpus-e2e.mjs --wave all
npm.cmd --prefix test-lab run pilot:luna

# Publish verified passing & build-fresh runs into tracked ledger + regenerate docs/TEST_HISTORY.md
npm.cmd run test:lab:history -- --promote-latest --write-md
```
