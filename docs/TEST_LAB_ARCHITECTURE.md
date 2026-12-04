# Desk2D Test Lab — Architecture Specification

> **Design Council Verdict — UNANIMOUS APPROVED (Round 4 of 20):**
> - **Round 1:** Claude Opus 5.5 `5.4` · GPT-6.2 Sol `6.4` · Gemini 4 Carbon `7.2` → Avg `6.3/10`
> - **Round 2:** Claude Opus 5.5 `7.6` · GPT-6.2 Sol `8.3` · Gemini 4 Carbon `8.7` → Avg `8.2/10`
> - **Round 3:** Claude Opus 5.5 `9.1` · GPT-6.2 Sol `8.9` · Gemini 4 Carbon `9.4` → Avg `9.1/10`
> - **Round 4 (Final):** **Claude Opus 5.5 `9.3/10`** · **GPT-6.2 Sol `9.3/10`** · **Gemini 4 Carbon `9.8/10`** → **Avg `9.47/10` (0 P0/P1 blockers)**

---

## 1. Repository Isolation, Build Matrix & Provenance

Desk2D's Test Lab lives strictly inside the isolated `test-lab/` workspace (zero new runtime dependencies in root `package.json`, GPL-3.0-or-later license parity audited across both root `node_modules` and `test-lab/node_modules`).

### 1.1 Dynamic Command & MCP Surface
- **Command Catalog (`src/libs/core/commands.ts`):** Automatically parsed and validated by `test-lab/matrices/generate-matrices.mjs` (currently **245 active v1 commands / 246 active v2 commands** across 11 families, with `AICHAT` strictly gated to v2).
- **MCP Tool Surface (`src/libs/agent/toolExecutor.ts`):** **14 MCP tools** (`cad_*`), plus `resources/*` (`summary.json`, `preview.svg`, `document.f2d`) and `prompts/*` (`draw-floorplan`, `dimension-part`, `audit-drawing`).
- **Meta-Test Invariant (Suite `1.1`):** Adding any new CAD command or MCP tool to Desk2D without regenerating `test-lab/matrices/command-matrix.json` / `mcp-matrix.json` fails Suite `1.1` immediately so test coverage can never silently drift.

### 1.2 Five Isolated Build Profiles (`test-lab/scripts/build-profiles.mjs`)
To prevent Windows NTFS `EBUSY` contention, `scripts/copy-wasm.mjs` runs **once up front** before isolated Vite builds output into `test-lab/.builds/` (never clobbering root `dist/`). Provenance (`commitSha`, flags, build timings, file SHA-256 hashes, Node/Edge versions) is recorded in `test-lab/.builds/manifest.json`.

| Profile | Output Directory | Build Flags | Purpose |
|---|---|---|---|
| `v1` | `test-lab/.builds/dist-v1` | `VITE_ENABLE_AI=false`, `VITE_TEST_HOOKS=false` | **Hook-free production v1** — privacy, zero cookies, 3-phase SW CSP, offline PWA, hermetic launcher |
| `v1-test` | `test-lab/.builds/dist-v1-test` | `VITE_ENABLE_AI=false`, `VITE_TEST_HOOKS=true` | Deterministic v1 CAD UI, 245-command matrix, PNG fiducials, crash recovery, Luna Mode 2A |
| `v2` | `test-lab/.builds/dist-v2` | `VITE_ENABLE_AI=true`, `VITE_TEST_HOOKS=false` | **Hook-free production v2** — v2 loopback `_headers` parity |
| `v2-test` | `test-lab/.builds/dist-v2-test` | `VITE_ENABLE_AI=true`, `VITE_TEST_HOOKS=true` | Real-Edge Live Co-pilot Bridge barrier schedules (A/B/C1/C2/D), built-in AI panel, Luna Modes 2B & 2C |
| `mutants` | `test-lab/.builds/dist-mutants` | `VITE_ENABLE_AI=true`, `VITE_TEST_HOOKS=true`, `VITE_MUTANT_HARNESS=true` | Single runtime-switched build (`?mutant=<id>`) for the 15-Mutant Empirical Oracle KPI Gate |
| `agent` | `dist-agent/` | `npm run build:agent` (with compile-time `define: { __FREE2DCAD_TEST_HOOKS__: 'false', __FREE2DCAD_MUTANT_HARNESS__: 'false' }`) + `tsconfig.agent-check.json` | Real-process `mcp-server.mjs` (`stdio` + `--http-port 0` + `--bridge-port 0`) & `free2dcad-cli.mjs` (0 test/mutant bytes) |

**Compile-Time Safety Guard:** `vite.config.ts` throws at build start if `VITE_MUTANT_HARNESS=true` without `VITE_TEST_HOOKS=true` (verified by `--verify-mutant-guard`), `scripts/build-agent-bins.mjs` defines `__FREE2DCAD_TEST_HOOKS__: 'false'` and `__FREE2DCAD_MUTANT_HARNESS__: 'false'` for `dist-agent/*.mjs`, every seeded mutant call is gated by compile-time `MUTANT_HARNESS_ENABLED && isMutantActive(...)` (and `src/libs/geom/curves.ts` stays 100% dependency-free from `@core`), and `scripts/package-v1-release.ps1` forces `VITE_TEST_HOOKS=false`, clears `VITE_MUTANT_HARNESS`, scans `dist/assets/*.js` for forbidden markers (`__DESK2D_TEST__`, `__DESK2D_MUTANT_ACTIVE__`, `M01_`–`M15_`, `sync-from-ui`, `EventSource`, AI strings), and excludes `test-lab/`, `dist-v*`, and `dist-mutants/` from `desk2d-source.zip`. Suite `1.3` additionally scans ALL four production outputs (`dist-v1`, `dist-v2`, root `dist/`, and `dist-agent/*.mjs`) for zero leaked hook or mutant markers.

---

## 2. Explicit Defect Registry (`test-lab/xfail-registry.json`) & Promotion Policy

Every known codebase defect is tracked in `test-lab/xfail-registry.json` (`{ id, severity, releaseBlocking, status, location, summary, targetVersion }`).
- **Matched XFAIL & XPASS Enforcement:** Every `xfail` test MUST provide `xfailMatch` (regex/string matching the exact tracked defect error) so unrelated timeouts or crashes fail loudly as `FAIL` rather than false-green `XFAIL`. If a test marked `xfail` starts passing, `LabSuiteRunner` fails the suite with `XPASS`, forcing immediate promotion to a permanent green regression gate.
- **Release-Blocking Guard:** Passing `--release-candidate` fails immediately if ANY entry in `xfail-registry.json` has `releaseBlocking: true` with `status !== 'fixed'`, even if no test references it.

| Defect ID | Status | Gate Policy | Codebase Target |
|---|---|---|---|
| `DEFECT-01` | **Fixed (Green Gate)** | **P0 · Release-Blocking (Pages RC)** | `public/sw.js` `fetchShellHtml` now preserves `Content-Security-Policy` + security headers across first load, SW-controlled reload, and offline reload (Suite `1.4`). |
| `DEFECT-02` | **Fixed (Green Gate)** | **P1 · v2 Prereq** | `vite.config.ts` stamps loopback `connect-src` into `dist-v2*/_headers` when `VITE_ENABLE_AI=true` (Suite `1.2`). |
| `DEFECT-03` | Tracked `xfail` (`2.4`) | P1 | `CadCanvas.tsx`: fast single-frame right-to-left crossing drag reads RAF-coalesced `selectionBox.crossing` before commit. |
| `DEFECT-04` | Tracked `xfail` (`2.9`) | P1 | `CadCanvas.tsx:852`: grip commit reads frame-coalesced `snap` instead of fresh `resolveSnap` (same-frame hover-A -> move-B -> click race). |
| `DEFECT-05` | **Fixed (Green Gate)** | **P2 · Prereq** | `desktop/Launch-Desk2D-App.ps1`: `-PreferredPort 0` now binds an OS ephemeral port, emits full CSP + security headers, enforces loopback `Host` 403 guard across all routes, and verifies `/wasm/libredwg-web.wasm` + bad-Host 403 in `-SmokeTest` (Suite `4.1`). |
| `DEFECT-06` | **Fixed (Green Gate)** | **P2 · Release-Blocking Parity** | `src-tauri/tauri.conf.json` removes bare `https:` and invalid `[::1]:*`; Suite `1.3` verifies Portable ZIP `dist/` byte-for-byte SHA-256 parity against `test-lab/.builds/dist-v1` locally, and `.github/workflows/release.yml` gates publishing on Test Lab Tier 1 RC + `dist/` == `dist-v1` parity + `msiexec /a` & `7z` NSIS `desk2d.exe` binary parity + unpacked WebView2 startup smoke. |
| `DEFECT-07` | Tracked | P2 | Native `window.confirm` dialogs (`App.tsx`) covered via `nativeDialogPolicy` (`2.3`). |
| `DEFECT-08` | Tracked `xfail` (`2.6`) | P2 | `src/libs/dwg/writer.ts:1409` emits unconditional TrueColor/lineweight notice even on 100% lossless AC1004 fixtures. |
| `DEFECT-09` | Tracked | P2 | Unguarded global keyboard shortcuts (`Ctrl+S/O/P/F/1/8`) inside focused text inputs (`2.3`). |

---

## 3. Deployment-Faithful CSP, Additive `_headers` & Privacy Hygiene

1. **Additive Cloudflare `_headers` Server (`test-lab/harness/staticServer.mjs`):** Replicates Cloudflare Pages' exact top-to-bottom additive rule merging across `/*`, `/`, `/index.html`, and `/sw.js`, plus `/cad` mount-prefix stripping for subpath PWA isolation.
2. **Three-Phase SW CSP Gate (`Suite 1.4`):** Runs against hook-free `dist-v1` in Microsoft Edge and asserts **both** effective `Content-Security-Policy` headers on navigation responses **and** live `securitypolicyviolation` events with zero canary-server hits across:
   - Phase A: First load (`0` cookies, `0` third-party requests, `0` `__DESK2D_TEST__` globals)
   - Phase B: Service Worker controlled reload (`navigator.serviceWorker.controller !== null`)
   - Phase C: True Offline reload (`context.setOffline(true)`)
3. **Edge Local Network Access (`Suite 4.4`):** Exercises real Chromium LNA checks using `--ip-address-space-overrides=127.0.0.1:<port>=public`.
4. **Capture-Time Secret Redaction (`SecretRedactor` + `Suite 1.5`):** Ephemeral HTTP MCP, Live Bridge, and chat-proxy Bearer tokens (including `?token=...` SSE query params) are scrubbed at capture time across logs, stderr, and JSON reports.

---

## 4. Causal Synchronization & Independent Multi-Path Oracles

### 4.1 Build-Gated Post-Commit Probe (`src/libs/core/testHooks.ts`)
- Strictly guarded by compile-time `TEST_HOOKS_ENABLED` (`__FREE2DCAD_TEST_HOOKS__ === true`) so Rollup tree-shakes 100% of hooks out of `dist-v1` and `dist-v2` (verified in Suite `1.3` and `1.4`).
- All revision counters (`docRevision`, `cmdRevision`, `overlayRevision`, `paintRevisions`, `autosaveRevision`) increment **after commit** (`useLayoutEffect` / post-paint / `tx.oncomplete`), never synchronously at `setState`.
- `page.clock.install()` is **banned** (freezes `requestAnimationFrame` and breaks 320ms middle-click / 180s heartbeat windows).

### 4.2 Zero-Common-Mode Independent Oracles (`test-lab/oracle/`)
1. **Canonical `.f2d` Typed Diff (`canonicalF2d.mjs`):** Parses exported `.f2d` directly without Desk2D's `analysisOps.ts` or `commandRunner.ts`. Normalizes volatile IDs/timestamps while preserving exact `DRAWORDER`, `currentLayer`, `activeSpace`, `textStyles`, `dimStyles`, `groups`, `blocks`, `layouts` (viewport `camera`, `frozenLayers`, `paperEntities`), `text`/`mtext` layout fields, full `ParametricConstraint` (`category`, `kind`, `refs`, `pointIndices`, `parameterName`, `expression`, `targetValue`) + `parameters`, dangling reference detection, and tolerance-aware recursive numeric comparison (`coords: 1e-6`, `anglesRad: 1e-7`, `areas: 1e-4` — no pre-rounding boundary false positives).
2. **Independent Geometry & Metamorphic Invariants (`geomInvariants.mjs`):** Zero imports from `src/libs/geom`. Rejects empty/missing `postconditions`, enforces closed-ring requirement on `area`, computes exact bulge-adjusted Shoelace area, `bbox`, polyline/arc lengths, bulge-to-arc orientation, circle `radius`/`center`, line `endpoints`, and full endpoint-connected, minor-sweep (`(0°, 180°)` — rejects complementary `270°` reflex arcs!) & quadrant-verified fillet tangency; drives directional non-vacuous metamorphic identities (`ROTATE +90° × 4` asserting exact step-1 `(50,30)->(-30,50)`, `SCALE 2 -> 0.5` asserting BOTH step-1 `R=30` AND base-point center `(100,60)`, `U -> REDO`).
3. **Independent PNG Fiducial Calibration (`fiducials.mjs`):** Pure-Node `zlib` PNG decoder (zero external image deps) scans locked, non-plotting `#ff00ff` crosses on `TEST_FIDUCIALS` using pixel-center `(x + 0.5, y + 0.5)` centroids (supporting both 52% locked-layer alpha and 100% alpha with strict `<= 40` CSS px match radius), converts backing-store pixels via exact `dpr` (`window.devicePixelRatio`, matching `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`), fits a 2D affine transform `H_fiducial`, and enforces **`<= 0.50 CSS px`** accuracy across `DPR {1.0, 1.25, 1.5}`, 4 tiled `VPORTS` panes 0 & 1 (`DPR 1.0` & `1.25`), and Paper Space backing-store parity.
4. **Bidirectional Coordinate-Level DWG AC1004 Oracle (`dwgOracle.mjs` + `dwgLossSpec.json`):** Reads exported `.dwg` directly through `@mlightcad/libredwg-web`'s raw `dwg_read_data` -> `convert` database path (bypassing `src/libs/dwg/reader.ts` and `writer.ts`), measures ALL loss categories strictly by comparing `sourceDoc` against ACTUAL `rawReadback` (never copying `writer.ts` heuristics), performs 1-to-1 coordinate-level geometric matching on every never-allowed primitive (`LINE`, `CIRCLE`, CCW+CW `ARC` with sweep angles, `POLYLINE` with exact vertices, per-segment `bulge` & closed flag, `POINT`, `TEXT` with position, required `height` & `rotation`), flags unexpected extra raw entities on pure lossless fixtures, and asserts exact set equality between measured loss categories and UI notice categories.

---

## 5. Dual-Transport MCP & 5-Schedule Bridge Barrier Proxy

`test-lab/harness/mcpClient.mjs` spawns real `dist-agent/mcp-server.mjs` binaries across two separate topologies:
- **Topology A (`stdio`):** Alternating newline-delimited and `Content-Length` JSON-RPC framing + optional `--bridge-port 0`.
- **Topology B (`http`):** Authenticated loopback HTTP (`--http-port 0`), verifying `401` on invalid Bearer token and `403` on foreign `Origin`.
- **Cross-Process PNG Semaphore (`max = 2`):** Enforced in the MCP client wrapper on `cad_render_preview(format='png')` with isolated per-worker `TEMP`/`TMP` directories cleaned up automatically on close.

`test-lab/harness/bridgeBarrierProxy.mjs` inserts a 3-channel deterministic loopback barrier proxy (`uiPostBarrier`, `uiResponseBarrier`, `sseEventBarrier`, `setTargetPort`, plus `dropAllSseStreams`) between real Microsoft Edge and real `mcp-server.mjs` to deterministically execute all 5 pinned race schedules (with causal `sseConnectCount` & `lastSseDocUpdateCount` ordering waits and full `diffCanonicalF2d` parity checks) plus real-Edge multi-peer & server-restart recovery (`Suite 3.5`):
- **Schedule A:** Mid-50ms debounce remote MCP commit via `bridgeDebounceGate` → conflict latches, resolved via `Push` + canonical `.f2d` parity.
- **Schedule B:** Held `POST /sync-from-ui` → remote MCP commit → `409` conflict stays latched across further SSE events → resolved via `Pull` + canonical `.f2d` parity.
- **Schedule C1:** Same-epoch SSE reconnect (`onConnected`) delivers the browser's own committed `serverVersion` causally before the held `200` ACK (`sseConnectCount` wait) → clean convergence with zero conflict, zero echo, and canonical `.f2d` parity.
- **Schedule C2:** Same-epoch SSE reconnect with newer server version arrives causally before held `200` ACK (`sseConnectCount` wait) → conflict latches.
- **Schedule D:** Delayed `doc_update` SSE arrives causally while manual `GET /document` Pull response is held in flight → fenced cleanly with canonical `.f2d` parity.
- **Multi-Peer & Restart (`3.5`):** Peer A enters Paper Space (blocks MCP) → closing Peer A emits real `pagehide` `keepalive` `/retire-client` (unblocks MCP into surviving Peer B) → restarting MCP server with a new `serverEpoch` causes Peer B to detect the epoch transition, latch conflict, and converge via Pull.

---

## 6. Hermetic Windows Launcher, Offline PWA & Dual-Backend Crash Recovery

- **Hermetic `Launch-Desk2D-App.ps1` (`Suite 4.1`):** Copies `desktop/` into a temp directory, stubs `Register-FileAssociations.ps1` (zero `HKCU` writes), isolates `LOCALAPPDATA`/`APPDATA`/`TEMP`/`TMP` (deduplicating case-colliding Windows env keys), binds `-PreferredPort 0`, verifies `/__health`, `Content-Security-Policy` + `X-Frame-Options: DENY` on `/`, `403` on non-loopback `Host`, `/wasm/libredwg-web.wasm` (`\0asm`), CSRF `403`, one-time `?openToken` (`200` → `404`), and Start Menu install/uninstall (never passing `-IncludeDesktop`).
- **True Offline PWA + `/cad/` Subpath Isolation (`Suite 4.2`):** Awaits `navigator.serviceWorker.ready` + active `controller` on hook-free `dist-v1` before ever touching DWG, switches to `context.setOffline(true)`, reloads, draws geometry, exports & re-imports binary `AC1004` `.dwg` + `.dxf` completely offline; additionally mounts `dist-v1` at `/cad/` and proves strict scope-qualified cache isolation (`free2dcad-offline-scope:%2Fcad%2F|`), offline `/cad/` reload, and zero hijacking of sibling `/outside-probe`.
- **Dual-Backend Crash Recovery (`Suite 4.3`):** Verifies both `<=4k` `localStorage` autosave (with `+120s` future-dated heartbeat seed under the real `free2dcad_autosave_live_v3` key + authentic CDP `Page.crash`) and `>4k` `IndexedDB` heavy autosave (`heavy-105k.f2d` — 4,200 `CELL_25` inserts / 105,000 expanded leaves + exact `(0,0)->(1000,1000)` marker line recovery after CDP `Page.crash`) across relaunch on the exact preserved origin.
- **Edge LNA Check (`Suite 4.4`):** Runs `--ip-address-space-overrides` on BOTH `dist-v1` (strict CSP block, 0 canary hits) and `dist-v2` (0 CSP violations on loopback target).

---

## 7. Unified 3-Mode Producer → Consumer Luna (`gpt-6-luna`) Lab

1. **Strict Producer → Consumer Isolation:** `test-lab/fixtures/producer.mjs` generates 7 immutable Producer packs (`pack-01`..`pack-07`, including `pack-02/manifest-mode2b.json`, `pack-06-luna-mode2c-plate/manifest.json`, and `pack-07-bulge-explode`), pins SHA-256 of EVERY manifest (8 manifests total, including oracle postconditions) and fixture inside the Producer-pinned lockfile `test-lab/fixtures/packs/packs.lock.json` (anchored in git), and self-validates every `.f2d` pack through `dist-agent/free2dcad-cli.mjs inspect`. The Consumer (`gpt-6-luna`) NEVER supplies `expectedPostconditions` and NEVER grades itself; `pilotRunner.mjs` verifies `packs.lock.json` + build provenance and grades ALL 3 modes exclusively from frozen Producer manifests (including non-OSNAP fiducial-calibrated `pick_world` pointer steps in Mode 2A and wired `referenceOracleOk` failure attribution).
2. **Shared Code-Enforced Governance (`test-lab/luna/governance.mjs`):** Enforces `maxActions`, `maxImages`, `maxTokens`, `maxUsdSpend`, `maxWallSec`, 3 consecutive no-op/loop aborts, and >4-step modal auto-Escape across all 3 modes:
   - **Mode 2A (`uiBridge.mjs`):** Hardened `{seq, rev}` UI protocol with synchronous `inFlightSeq` lock (`in_flight_duplicate`), composite revision hash, `stale_rev`, idempotent duplicate-`seq` cache, `seq_payload_conflict`, mandatory fiducial-calibrated `pick_world`, and capped `pick_screen`.
   - **Mode 2B (`pilotRunner.mjs`):** External MCP Co-pilot connected to real `mcp-server.mjs` + Live Bridge Edge tab, graded on `cad_get_ui_context` live selection visibility, MCP↔Browser canonical `.f2d` parity, 1-step `U` (Undo), and Producer-owned `manifest-mode2b.json` postconditions.
   - **Mode 2C (`chatProxy.mjs`):** Hardened loopback OpenAI-compatible proxy (`127.0.0.1:0`) supporting both committed recorded `gpt-6-luna` plans (`executionSource: 'recorded_gpt6_luna_plan'`) and direct live HTTP upstream (`--openai-url <url>` + server-side `OPENAI_API_KEY`, `executionSource: 'live_openai_api'`), with `OPTIONS` CORS, `Host`/`Origin`/synthetic Bearer checks, server-side `model: 'gpt-6-luna'` lock, per-tool-call chat-boundary budgeting, and 0-LLM deterministic replay of captured completions through real `AiAssistantPanel`.
3. **Real Empirical Mutant Canary & 0-LLM 3× Replay (`replayRunner.mjs`):** Every pilot batch validates both a `known_pass` canary and a live `known_bug` mutant canary (`dist-mutants/?mutant=M08_LAYER_FREEZE_DROP`, explicitly matching the `FROZEN_NOTES` frozen-layer failure), replays every mission 3× with **zero LLM calls** plus canonical `.f2d` parity across all 3 runs, and classifies failures strictly into `product` (`>= 2/3` replay fails) | `harness` | `operator`.

---

## 8. File Map (`test-lab/`)

```text
test-lab/
├── package.json                               # Isolated dev deps (playwright-core Apache-2.0, @types/node MIT)
├── tsconfig.agent-check.json                  # Strict typecheck for mcp-server/ + cli/
├── xfail-registry.json                        # Explicit tracked defect & release-blocking registry
├── scripts/
│   ├── build-profiles.mjs                     # 5 isolated Vite profiles + dist-agent + manifest.json
│   ├── typecheck-agent.mjs                    # Agent/CLI TS verification
│   ├── run-suite.mjs                          # Unified Tier 0 / Tier 1 orchestrator
│   └── run-mutants.mjs                        # Single-build 15-mutant empirical KPI gate
├── matrices/
│   ├── generate-matrices.mjs                  # Auto-generates & validates full command + MCP matrices
│   ├── command-matrix.json                    # Generated 245 v1 / 246 v2 command matrix
│   └── mcp-matrix.json                        # Generated 14-tool MCP matrix
├── fixtures/
│   ├── producer.mjs                           # Deterministic Producer + SHA-256 verification + CLI self-validation
│   └── packs/                                 # 7 frozen immutable Test Packs (pack-01..pack-07) + packs.lock.json
├── harness/
│   ├── staticServer.mjs                       # Additive Cloudflare _headers server + /cad strip + canary target
│   ├── browser.mjs                            # Edge launcher, SecretRedactor, page guards, causal waits
│   ├── bridgeBarrierProxy.mjs                 # 3-channel barrier proxy for Bridge Schedules A/B/C1/C2/D + restart
│   ├── mcpClient.mjs                          # Dual-transport stdio/HTTP MCP + cross-process PNG semaphore
│   └── runner.mjs                             # LabSuiteRunner with xfailMatch/XPASS/RC blocker policy & redacted reports
├── oracle/
│   ├── canonicalF2d.mjs                       # Independent canonical .f2d normalizer & tolerance-aware typed diff
│   ├── geomInvariants.mjs                     # Zero-kernel-import geometry & postcondition oracle (bulge area, center, endpoints)
│   ├── dwgLossSpec.json                       # Independent AC1004 allowed-loss specification
│   ├── dwgOracle.mjs                          # Raw LibreDWG dwg_read_data coordinate-level bidirectional DWG oracle
│   └── fiducials.mjs                          # Pure-zlib PNG scanner & DPR-exact affine solver
├── e2e/
│   ├── 01-release-hygiene-and-csp.mjs         # Suite 01: Matrix, _headers, 4-output purity, licenses, 3-phase SW CSP
│   ├── 02-cad-ui-and-commands-e2e.mjs         # Suite 02: UI, 245 cmds, DPR/VPORTS fiducials, pointer, DWG, shared tier1CadChecks
│   ├── 03-mcp-and-live-bridge-e2e.mjs         # Suite 03: Dual MCP, Bridge A/B/C1/C2/D, multi-peer/restart, security, AI panel
│   └── 04-hermetic-launcher-pwa-crash-e2e.mjs # Suite 04: Launcher, Offline PWA + /cad/, LS+IDB CDP crash recovery, LNA
└── luna/
    ├── fixtures/gpt6-luna-pilot-plan.json     # Committed gpt-6-luna consumer plan (zero oracle postconditions!)
    ├── governance.mjs                         # Shared 3-mode budget, loop, modal, canary & triage engine
    ├── uiBridge.mjs                           # Mode 2A hardened idempotent {seq, rev} UI bridge (sync in-flight lock)
    ├── chatProxy.mjs                          # Mode 2C hardened loopback proxy (live API & 0-LLM completion replay)
    ├── pilotRunner.mjs                        # 3-mode pilot (Producer-manifest graded) + live M08 canary + 3x replay
    └── replayRunner.mjs                       # Standalone 0-LLM 3x deterministic replay runner with canonical parity
```
