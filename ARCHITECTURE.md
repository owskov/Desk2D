# Desk2D Architecture Guide

This document gives new contributors a fast, accurate map of the **Desk2D** codebase, module boundaries, build profiles, and verification gates.

---

## 1. High-Level Design Principles

1. **Strictly 2D CAD:** Pure 2D geometry kernel and Canvas 2D renderer — no 3D/WebGL/Three.js pipelines.
2. **Zero-Dependency Core:** Core geometry (`src/libs/geom/`), document operations (`src/libs/core/`), DXF/PDF/SVG I/O, parametric solver, scripting, and Canvas renderer use zero third-party runtime dependencies. The only runtime dependencies are `react`, `react-dom`, and `@mlightcad/libredwg-web` (WASM DWG reader, loaded on demand as the fallback behind Desk2D's own native DWG reader in `src/libs/dwg/native/`).
3. **Clean v1 / Experimental v2 Boundary:** Default production builds (`npm run build`) compile with `VITE_ENABLE_AI=false` and `VITE_TEST_HOOKS=false`, strictly tree-shaking `src/libs/agent/`, `mcp-server/`, and test hooks out of the v1 bundle.
4. **Local-First & Zero Telemetry:** No cookies, no analytics, no accounts, no silent network traffic. Diagnostics (`src/libs/core/diagnostics.ts`) stay strictly in memory and export only on explicit user action with personal paths scrubbed.

---

## 2. Directory Map

| Path | Responsibility |
| --- | --- |
| `src/main.tsx` | Entrypoint, root `<AppErrorBoundary>`, global local diagnostics handlers, PWA SW registration. |
| `src/App.tsx` | Top-level workspace state (tabs, undo/redo, command execution, autosave, dialogs). |
| `src/components/` | React UI: `CadCanvas.tsx` (dual-layer Canvas2D + interactive tools), `Ribbon.tsx`, `CommandBar.tsx`, `PropertiesPanel.tsx`, `LayerManager.tsx`, `StatusBar.tsx`, dialogs. |
| `src/engine/` | Command dispatcher (`commandRunner.ts`, `v3Commands.ts`, `v4Commands.ts`) executing CAD commands against `CadDocument`. |
| `src/libs/geom/` | Pure 2D math: vectors, intersections, curves/bulges/splines, offset/trim/fillet/hatch scanline (`operations.ts`), planar boundary graphs (`advanced.ts`). |
| `src/libs/core/` | `CadDocument` & entity types, spatial index (`FlatBvh2D` + bounded LRU scene cache in `spatialIndex.ts`), OSNAP (`snap.ts`), entity/block/modify operations, multi-instance autosave (`instanceAutosave.ts`), local diagnostics (`diagnostics.ts`). |
| `src/libs/renderer/` | HiDPI Canvas 2D renderer (`canvasRenderer.ts`), stroke batching, sub-pixel LOD, Paper Space layout rendering. |
| `src/libs/dwg/` | Binary `.dwg` reader (`reader.ts`): R13–R2018 (`AC1012`–`AC1032`) are decoded by the dependency-free native reader in `native/` (container → sections → objects → drawing database); LibreDWG WASM is loaded lazily only for pre-R13 files and as the fallback for drawings the native reader declines. Writer: `writer.ts`, `v4Writer.ts`. |
| `src/libs/dxf/` | ASCII DXF parser (`parser.ts`) and writer (`writer.ts`). |
| `src/libs/export/` | Native `.f2d` project I/O, Vector PDF 1.4 generator (`multiPagePdf.ts`), PDF importer (`pdfImporter.ts`), SVG importer/exporter, raster vectorization. |
| `src/libs/parametric/` | Expression evaluator, geometric/dimensional constraint solver (`solver.ts`), Jacobian-assisted DOF analyzer (`dofAnalyzer.ts`), associative dimensions & hatches (`associative.ts`). |
| `src/libs/scripting/` | Sandboxed AST CAD LISP interpreter (`lisp.ts`), script runner (`scriptRunner.ts`), sandboxed JS plugin runner (`jsPluginRunner.ts`). |
| `src/libs/cam/` | 2D CNC / laser G-code generation (`camOps.ts`). |
| `src/libs/agent/` | Experimental v2 AI/Voice assistant & Live Bridge (excluded from clean v1 builds). |
| `cli/` & `mcp-server/` | Experimental v2 headless CLI and MCP server binaries (`npm run build:agent`). |
| `desktop/` | Zero-dependency Windows RDS PowerShell loopback launcher (`Launch-Desk2D-App.ps1`) & file-association helpers. |
| `src-tauri/` | Native Tauri 2 desktop shell & MSI/NSIS installer configuration. |
| `website/` | Zero-cookie, strict-CSP static marketing site + Cloudflare Pages feedback function (`desk2d.com`). |
| `test-lab/` | End-to-end Playwright verification suites (01–07), public CAD corpus, and 15-mutant KPI gate. |

---

## 3. Coordinate Precision & Performance Rules

- **Large Coordinates (UTM / Surveying):** Geometric operations involving squared terms (`circleFrom3Points`), shoelace areas (`polygonSignedArea`, `polygonCentroid`), and line/segment tolerances must translate to a local origin or scale tolerances by segment length so `(500000, 6100000)` drawings keep full IEEE-754 accuracy.
- **Spatial Index & Caching:** `getOrCreateDocumentSceneIndex` (`src/libs/core/spatialIndex.ts`) uses a bounded LRU cache (`SCENE_INDEX_LRU_MAX = 8`) keyed on structural references so shallow document clones (`buildSnapDoc`, pan/zoom `renderDoc`) hit the cache while old `undoStack` snapshots are evicted promptly.
- **Hot Loops:** Never use `JSON.parse(JSON.stringify(...))` inside render, hit-test, OSNAP, or block-traversal paths. Guard associative post-passes (`associative.ts`) with fast-exit checks when no associative dimensions/hatches exist.

---

## 4. Verification Pipeline

Run these checks locally before opening a pull request (matching `.github/workflows/ci.yml`):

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
# On a clean git working tree outside website/ (matching .github/workflows/ci.yml):
npm --prefix website run build:app
npm --prefix website run test:audit
```
