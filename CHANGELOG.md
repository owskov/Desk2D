# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- Placeholder for upcoming v1.x bug fixes and drafting improvements (see `docs/VERSIONING_AND_RELEASES.md`).

## [1.0.0-beta.2] - 2026-12-04

Focused Core 2D Drafting milestone (Phase 1 of `ROADMAP.md`) with clean default UI, 1-click native Windows installers, and automatic website feature-maturity sync.

### Added
- **Feature Maturity & Graduation Registry (`src/libs/core/featureRegistry.ts`, `docs/FEATURE_GRADUATION.md`):**
  - Default UI now opens into a clean, focused **Core 2D Drafting** workspace (Draw, Modify, Annotate, Basic Blocks, Layers, Properties, Inquiry, View, and `.dwg`/`.dxf`/`.f2d`/`.pdf`/`.svg` I/O + Plot).
  - Unverified or UI-in-polish advanced toolsets (Parametric, CAM/Nesting, Symbol Library, Dynamic Blocks/XREF, Regions/Booleans, Advanced Tables/GD&T, Scripting, Compare/QA, Power Edit, Sheet Sets) are soft-gated behind **Settings → Show Preview / Experimental Features** and graduate one group at a time once Test Lab L3 and owner sign-off pass.
  - Existing drawings containing preview entities always open, render, and round-trip cleanly regardless of toggle state.
- **Native 1-Click Windows Installers & Click'n'Run Portable ZIP:**
  - Ships signed-free native Tauri 2 **NSIS Setup `.exe`** (`Desk2D-v1.0.0-beta.2-win-x64-setup.exe`, ~2.9 MB) and **WiX `.msi`** (`Desk2D-v1.0.0-beta.2-win-x64.msi`) alongside the zero-install Portable ZIP featuring root-level `Desk2D.cmd` and `Setup-Shortcuts-and-FileTypes.cmd`.
- **Automatic Website Truth Sync & Public Roadmap (`ROADMAP.md`):**
  - `website/build.mjs` reads `src/libs/core/featureRegistry.ts` directly so `desk2d.com` feature cards and the 35-row comparison matrix automatically mark gated features as **Preview / Experimental** (`Eksperimentel`) until graduated.
- **True-Shape 2D Nesting & Hardening:**
  - Improved true-shape 2D sheet nesting engine, worker, and Nesting Studio UX (available under Preview), plus public repo governance (`ARCHITECTURE.md`, `CODE_OF_CONDUCT.md`, GitHub CI workflow & Issue/PR templates).

## [1.0.0-beta.1] - 2026-12-04

First public Beta release of Desk2D (`GPL-3.0-or-later`), available as both a zero-install local browser edition (`https://desk2d.com/app/`) and a portable Windows x64 package.

### Added
- **Public Beta Distribution & Website (`desk2d.com`):**
  - Zero-cookie, strict-CSP bilingual website (English `/` and Danish `/da/`) with feature catalog, interactive comparison table, changelog, and privacy-first `/feedback/` workflow.
  - Clean v1 browser edition published at `/app/` with channel-specific GPL-3.0-or-later corresponding source archive at `/app/source/` and standalone Windows x64 source archive alongside the portable ZIP.
  - Public open-source repository governance (`AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`, `LICENSES.md`).
- **CNC / Maker, Parametric, Trades & Review Toolset:**
  - Cut-file preparation (`GEOMDOCTOR`, `KERFCOMP`, `NEST`, `DOGBONE`, `FINGERJOINT`, `TABSLOT`, `CUTLIST`, `GCODEOUT`).
  - 2D geometric & dimensional constraints (`GEOMCONSTRAINT`, `DIMCONSTRAINT`, `PARAMETERS`, `DOFCHECK`) and visual Dynamic Block Editor (`DYNBLOCKEDITOR`).
  - Drafting & review tools (`MEASUREGEOM`, `COUNT`, `DWGCOMPARE`, `SHAREVIEWER`, `IMPORTREDLINES`, `WALLOPENING`, `ROOMTAG`, `WIRECONNECT`, `WORKSHEET`, `PLOT`, `PUBLISH`).
- **CAD Format Hardening & Test Lab:**
  - Hardened binary DWG (R9–R2018 / AC1004–AC1032), ASCII/Binary DXF, Inventor DXF blocks, SVG, and DWT parsing with CSP compliance and regression corpus tests.

## [1.0.0] - 2026-12-03

First public v1 release of the strictly 2D CAD drafting studio (clean v1 build without AI UI, GPL-3.0-or-later, Windows App + Web modes).

### Added
- **High-Performance 2D Scene Engine (`src/libs/core/spatialIndex.ts`):**
  - Zero-dependency STR-packed 2D `FlatBvh2D` spatial index over typed `Float64Array` bounds.
  - Zero-clone compiled block insert cache (`DocumentSceneIndex`) eliminating redundant `JSON.parse(JSON.stringify(...))` passes on nested blocks.
  - O(1) WeakMap layer lookup cache (`getLayerMap`) and cached polyline/ellipse/spline tessellation.
  - Style-batched Canvas2D `StrokeBatcher`, viewport frustum culling (Model Space & Paper Space viewports), sub-pixel LOD culling, and WeakMap hatch caching.
  - Dual-layer canvas architecture (`renderCadScene` + `renderCadOverlay`) with offscreen bitmap snapshot preview for 120 FPS interactive pan and wheel zoom on 140,000+ entity DWG drawings.
  - RAF-coalesced mouse input and imperative Status Bar coordinate updates (zero root React re-renders on mouse movement).
- **Searchable English Help Center (`F1` / `? Help`):**
  - 16 plain-English workflow guides, full command & alias reference with category filters, 24 keyboard & mouse shortcuts, instant multi-word AND search with live match counts, and one-click command execution (`Run`).
- **Asynchronous IndexedDB Autosave for Heavy Drawings:**
  - Automatically routes large drawings (4,000+ top-level entities or 12,000+ block entities) to idle asynchronous IndexedDB storage, preventing synchronous `localStorage` stalls and 5 MB quota failures while preserving per-window RDS crash recovery.
- **Clean v1 Production Build & v2 AI Feature Flag:**
  - Default `npm run build` compiles with `__FREE2DCAD_ENABLE_AI__ = false`, tree-shaking AI UI and `@agent` out of `dist/` (−155 kB).
  - `npm run build:ai` keeps the full v2 AI/MCP/Voice code buildable from the same repository.
- **Windows Desktop Experience & File Associations:**
  - Dedicated App Mode (`desktop/Desk2D-App.cmd`, port `42741`) and Browser Web Mode (`desktop/Desk2D-Web.cmd`, port `42740`) with automatic loopback idle shutdown.
  - Per-user Start Menu shortcut installer (`desktop/Install-StartMenu-Shortcuts.ps1`) and Windows Default App registration for `.dwg`, `.dxf`, `.f2d`, and `.dwt` (`desktop/Register-FileAssociations.ps1` + Settings UI).
  - `Ctrl+N` (App) / `Alt+N` (Web) / `NEW` blank drawing tabs with configurable Default New Drawing File Type (`DWG` / `DXF` / `F2D`).
- **Release Engineering & GPL v3.0 Compliance:**
  - Full official GNU GPL v3.0 text in `LICENSE`, automated Windows release packager (`scripts/package-v1-release.ps1`) with bundled `source/desk2d-source.zip`, third-party source provenance, SHA-256 checksums, and SemVer bump helper (`scripts/bump-version.mjs`).

### Fixed
- **Zoom Extents on Large Millimeter Layouts:** Lowered minimum camera zoom from `0.02`/`0.01` to `1e-5` (and raised max zoom to `10000`) so 400m × 160m factory layouts fit completely inside the viewport.
- **Deeply Nested Block Truncation:** Raised block recursion depth limit from `8` to `32` (`MAX_BLOCK_RECURSION_DEPTH`) across geometry bounds, hit-testing, OSNAP, and rendering.
- **Canvas Backing-Store Thrashing:** Stopped reallocating GPU canvas backing buffers on mouse move when viewport dimensions have not changed.
