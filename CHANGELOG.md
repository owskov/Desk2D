# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- **Split Parts no longer shatters a perforated plate into hundreds of parts:**
  - Plate outlines drawn from loose LINE/ARC entities now close when a straight edge line overshoots a corner (a T-junction), so the plate stays one part with all its holes instead of every hole becoming its own part. The same repair applies to Nesting contour extraction. Only the overshoot itself is cut off (also in the split part files and their sizes), so bend, etch or hatch lines that end on an outline do not split the part, stray lines touching an overshoot are ignored, and lines on dimension/centre/hatch/text layers are never used for the repair. Known limits: an exploded dimension drawn on a cutting layer (e.g. layer 0) can still look like an overshooting outline, and two loose lines forming a small closed shape on an overshoot, several parts sharing one long overshooting line, or another line ending exactly at the T-corner, leave the outline open (shown as unused edges).
  - A stacked two-line label (e.g. quantity over material) placed between two parts now stays together on the part it sits closest to, within the text search distance. Separate labels (e.g. two part numbers, also when they share a line with a quantity or material, or labels that sit closer to their own parts than to each other), labels that would give a part a second name, material or thickness, and text inside blocks are left as they were.
- **Split Parts reports plate outlines that stop just short of closing, and closes them only when you ask:**
  - When the lines of an outline stop a small gap short of closing (at most 0.5 mm, e.g. a corner drawn without snapping), Split Parts now warns on that part ("Outline not closed (gap 0.20 mm) — 1 hole inside is exported as a separate part"), sums it up at the top ("1 part has an open outline"), and marks each gap on the map and in the close-up; **Show** zooms to it. Nothing is changed automatically.
  - **Close gap** on a part, or **Close all gaps** at the top, draws one straight LINE across exactly each reported gap, on the outline's layer. The holes then belong to the plate, the closing lines are part of the drawing and of the exported DXF, and **Undo** in Split Parts (or Ctrl+Z) takes them out again. Names, settings, merges and text links stay with the plate when the gap closes (a hole switched off never switches the plate off). Undo takes out the latest Close and puts back exactly the names, settings, merges and text links from just before it; if you changed any of them since, the notice says first that Undo reverts that too. Switching the profile preset is a new starting point: the dialog's Undo is then unavailable and says so (the lines stay; Ctrl+Z in the drawing still removes them). In a loaded file the lines are added to that file only.
  - Gaps are never offered between side-by-side strokes, hatch or dashed lines, small open marks, lines on dimension/centre/hatch/text layers, or between strokes drawn inside an already closed plate. Where an etch or leader line ends near a gapped corner, only the gap of the outline is offered. Lines inside blocks are not checked.
- **Merging Split Parts counts holes correctly:** a part merged into another part that lies inside it now counts as one hole of the merged part (its own holes become islands), so the hole count always matches the exported DXF, and the merged area no longer counts that material twice.

## [1.0.0-beta.11] - 2026-12-09

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Microsoft Store `.msix` `0.99.11.0`, Portable ZIP, Universal macOS `.dmg`, Linux `.deb`/`.AppImage`) — graduating **Adobe Illustrator (`.ai`) & AI → Laser Studio** to Core UI, upgrading **Flexible DXF Engraving**, adding **native Microsoft Store MSIX update routing**, and launching the **searchable 38-video `/videos/` catalog**.

### Added
- **Adobe Illustrator (`.ai`) & AI → Laser Studio Graduated to Default Core UI (`33b0b2b9`):**
  - `AIIMPORT` and `AILASER` are now active by default in the standard Ribbon and offline F1 Help Center (no longer hidden behind Settings → Preview).
- **Flexible DXF Engraving (`d7a83406` / `db107e6f`):**
  - Added interactive click-to-place positioning, configurable placement rules, filename trimming, custom batch text lines, and a full-browser before/after & split-slider vector preview with synchronized zoom/pan.
- **Microsoft Store MSIX Detection & Store-Managed Updater (`ffcc265a`):**
  - Detects packaged Microsoft Store installs via Win32 `GetCurrentPackageFullName` and routes updates to a dedicated *"Updates managed by Microsoft Store"* UI with a 1-click **Open Microsoft Store ↗** button (preventing side-by-side unsigned NSIS `.exe` installs on Store machines).
- **Searchable `/videos/` & `/da/videos/` Catalog & Synchronized F1 Help (`561dc3e8`, `1582bb1c`):**
  - Published a searchable bilingual video library with all 38 video guides, curated 5 homepage highlights, and synced Pack 7–12 tutorial links across F1 Help, `/v/*`, and `/go/*`.

## [1.0.0-beta.10] - 2026-12-09

Hotfix release ensuring anonymous, ID-free daily usage summaries (`app_usage_summary`, Model 2A) reliably flush on real browser `pagehide` teardown and desktop window switching without delaying app close.

### Fixed
- **Synchronous `pagehide` Exit Flush (`src/libs/core/usageAnalytics.ts`):**
  - Removed `await navigator.locks.request(...)` from `mode: 'exit'` so `fetch(..., { keepalive: true })` is initiated synchronously inside `pagehide` before Chromium/WebView2/WebKit freezes or tears down the page context.
  - Always acquires the fast synchronous Lamport storage mutex in `mutateEnvelopeAtomically` so synchronous `exit` flushes and Web-Lock-guarded sibling writers remain mutually exclusive with zero double-counting or lost deltas.
  - Uses CORS-safelisted `Content-Type: text/plain;charset=UTF-8` on `mode: 'exit'` so packaged Tauri desktop origins (`http://tauri.localhost` → `https://desk2d.com/api/track`) skip the `OPTIONS` preflight roundtrip during teardown.
- **Desktop Active-Session & Blur Flushing (`src/libs/core/appUpdater.ts`):**
  - Added cooldown-gated 3-minute active-session background flushes (no-op when idle) and Tauri `window` `blur` background flushes so desktop users who close the app without minimizing still deliver aggregated feature usage summaries cleanly.

## [1.0.0-beta.9] - 2026-12-09

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, `.msix`, Portable ZIP, Universal macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — graduating **Regions, 2D Booleans & Curves** to the default Core UI, adding **Adobe Illustrator (`.ai`) import & AI-to-Laser Studio** in Preview, redesigning the **Update dialog**, and adding **ID-free daily usage summaries**.

### Added
- **Regions, 2D Booleans & Curves Graduated to Core UI (`regions_boolean_curves`):**
  - `REGION`, `UNION`, `SUBTRACT`, `INTERSECT`, `GRADIENT`, `SUPERHATCH`, `SKETCH`, `BLEND`, and `SPLINECV` are now active by default in the Ribbon and offline F1 Help Center, with hardened DXF-safe fill containment and tangent tolerances.
- **Adobe Illustrator (`.ai`) Import & AI-to-Laser Studio (Preview — `ai_laser_studio`):**
  - Added native `.ai` vector/OCG layer import (`AIIMPORT`) and `AILASER` Studio (opt-in via Settings → Preview) with exact DCEL/winding nested-hole handling, automatic 1/2-bridge island retention, thin-web QA, layer inspection/removal, and a full-browser synchronized vector before/after & split-slider preview.
- **Redesigned Update Dialog & Privacy-First Daily Usage Summaries (Model 2A / F-003):**
  - Redesigned `UpdateDialog` with 3 clear visual modes (`auto`, `notify`, `off`), keyboard-accessible radio navigation, and manual-save guardrails.
  - Added anonymous, cookie-free, ID-free daily active usage & feature workflow summaries (`usageAnalytics.ts` + `/api/track` allowlists) with immediate 1-click opt-out in Settings (zero IP storage, zero user/device IDs, zero drawing filenames).
- **Responsive Sticky/Rope Topbar Navigation on `desk2d.com`:**
  - Upgraded `desk2d.com` with WCAG 2.2 AA sticky/rope-transpose topbar navigation verified across Chromium & WebKit, plus new `/go/yt-*` campaign slugs.

### Changed
- **Architectural Wall Openings & Multilines (`WALLOPENING`, `MLINE`):**
  - Cut collinear cavity runs cleanly with exact segment-parameter spans, ignore distant worktops, and harden `MLINE` option/`WAIT_W` states.
- **Preview Annotation & GD&T Tools:**
  - Auto Space orders shorter dimensions inside longer ones to avoid crossing extension lines; Dim Break automatically detects crossings in selected or all visible dimensions with matching empty stroke gaps on canvas, SVG, and PDF.
  - GD&T feature-control frames can be assembled from symbol, tolerance, and datum menus with a live preview and multiple control rows before canvas placement.

## [1.0.0-beta.8] - 2026-12-08

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — graduating **7 major CAD toolsets** into the default Core UI alongside **customizable top-menu Ribbon tabs**.

### Added
- **7 Graduated CAD Toolsets Active by Default in Core UI (`featureRegistry.ts`):**
  1. **Power Edit & Drafting Utilities (`power_edit_tools`):** Advanced polyline/edit workflows directly in the default Ribbon.
  2. **Blocks, Attributes & XREF (`advanced_blocks_xref`):** Block editor (`BEDIT`), attributes, dynamic block tools, and external references (`XATTACH`/`XCLIP`).
  3. **DXF Filename Engraving (`dxf_engrave_filename`):** Batch and single-part filename/text engraving (`ENGRAVETEXT`) for laser & CNC parts.
  4. **Sheets, Publish, Packaging & View Drafting Aids (`sheets_publish_packaging`, `view_drafting_aids`):** Paper-space layouts (`LAYOUT`, `MVIEW`), multi-sheet `PUBLISH`, `SHEETSET`, `ETRANSMIT`, `LAYERSTATE`, `ISOPLANE`, and `VPORTS`.
  5. **Parametric Constraints (`parametric_constraints`):** Geometric & dimensional constraints (`GEOMCONSTRAINT`, `DCDISTANCE`, `PARAMETERS`, `AUTOCONSTRAINT`, `CONSTRAINTINFER`).
  6. **Compare, BOM & Quality Assurance (`compare_data_qa`):** Visual `DWGCOMPARE`, `COUNT`, `DATAEXTRACTION`, `TRACE`, `AUDIT`, `PREEXPORTAUDIT`, `SHAREVIEWER`, and `IMPORTREDLINES`.
  7. **Symbol Library (`symbol_library`):** Interactive `TOOLPALETTES`, architectural wall/room helpers (`WALLOPENING`, `ROOMTAG`), and electrical wiring tools (`WIRECONNECT`, `WIREREPORT`, `AUTOWIRENUM`).
- **Customizable Top-Menu Ribbon Tabs (`feat/customize-ribbon-tabs`):**
  - Users can toggle individual Ribbon tabs on or off to tailor the top menu to their workflow, persisted cleanly in preferences.
- **Website & YouTube Campaign Links:**
  - Added 14 new cookie-free `/go/yt-*` campaign redirects for the 7 new feature-group walkthrough videos and kept the simplified OS-aware 3-layer download UX on `desk2d.com`.

### Changed
- **Preview Feature Groups (opt-in via Settings → Preview):**
  - `split_parts` (`SPLITPARTS`) is now organized under Preview alongside `cam_nesting` (CNC/CAM), `automation_scripting` (LISP/Scripts/JS Macros), `regions_boolean_curves` (Regions/Booleans/Curves), `advanced_annotate_gdt` (Tables/GD&T), and `dxf_laser_cleanup` (DXF Laser Cleanup), all with hardened fill/tolerance/workflow fixes.

## [1.0.0-beta.7] - 2026-12-08

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — adding **Ctrl+V screenshot paste in Feedback**, **consent-gated anonymous update statistics**, and **free Windows MSIX/SignPath distribution & work-PC download UX**.

### Added
- **Direct Clipboard Screenshot Paste in Feedback (`FEEDBACK` & `desk2d.com/feedback/`):**
  - Paste screenshots directly with `Ctrl+V`, drag and drop image files, and inspect/remove live thumbnail previews before submitting in both the in-app `FeedbackDialog` and `website/src/assets/feedback.js` (EN/DA).
- **Consent-Gated Anonymous Update Statistics (`CHECKUPDATE`, `OPTIONS`, `/api/track`):**
  - Added privacy-first, cookie-free anonymous update telemetry (app version, runtime/OS, and Cloudflare country/region/timezone — zero IP storage, zero user/device IDs).
  - Automatic updates (`auto`) and 1-click in-app updates now require explicit opt-in to anonymous update statistics; manual updates via direct download links remain always available with zero telemetry.
  - Updated bilingual EN/DA cookie & privacy policy copy on `desk2d.com`.
- **Free Windows Distribution, MSIX Packaging & SignPath Readiness:**
  - Added Microsoft Store MSIX packaging script (`scripts/build-msix.ps1`, `src-tauri/msix/AppxManifest.xml.template`), SignPath Foundation policy (`docs/CODE_SIGNING_POLICY.md`), conditional release workflow signing hook, and Windows distribution guide (`docs/WINDOWS_DISTRIBUTION_FREE.md`).
  - Added clearer work-PC PWA & Windows SmartScreen guidance alongside direct cookie-free cross-platform `/dl/*` download links (Windows `.exe`/`.msi`/Portable ZIP, macOS `.dmg`, Linux `.AppImage`/`.deb`, `SHA256SUMS.txt`, GPL source) on `desk2d.com` (EN/DA).

## [1.0.0-beta.6] - 2026-12-08

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — introducing **1-Click In-App Auto-Updates** across all runtimes alongside batch DXF production tools.

### Added
- **In-App Version Check & 1-Click Auto-Updater (`CHECKUPDATE`, `OPTIONS`):**
  - Compact topbar update pill (`↑ vX.Y.Z` / progress / `↻ Restart`, hidden when up to date) with bilingual EN/DA update dialog, release notes, and CAD Save Gate to protect unsaved drawings before restart.
  - **Native Desktop (Tauri 2):** Ed25519-signed 1-click updates on Windows NSIS (`.exe`), macOS (`.app`), and Linux (`.AppImage`) backed by a signed rolling `updater-latest/latest.json` manifest, with automatic download-link fallback for MSI, `.deb`, Portable ZIP, and unsigned local builds.
  - **Windows NSIS/WiX Hardening:** Crash-safe transactional WAL swap (`COMMITTED` + SHA-256 verification), single-instance mutex serialization, and WiX/NSIS mutual-exclusion guard.
  - **Browser PWA & Portable ZIP:** Unified Service Worker update handoff (`DESK2D_SKIP_WAITING`) and zero-install PowerShell launcher update check, plus `notify` / `auto` / `off` update preference in `OPTIONS`.
- **Split Parts Studio (`SPLITPARTS`) & Batch DXF Production Tools (`LASERCLEAN`, `ENGRAVE`):**
  - Split multi-part drawings into individual DXF files, batch-clean DXF files for laser cutting, and batch-engrave filenames/text onto DXF parts.
- **In-App YouTube Video Guides (`F1` Help Center):**
  - Added quick-access multilingual YouTube tutorial links directly inside the offline F1 Help Center via cookie-free `desk2d.com/v/` redirects.
- **Top-Menu Graduation Discoverability Guardrails:**
  - Declarative `primaryCommands` / `ribbonTabs` derivation in `featureRegistry.ts` with automated Vitest + Suite 07/08 gates ensuring graduated features are always reachable in Core mode.

### Changed
- **Preview Feature Groups (gated behind Settings → Preview):** Comprehensive UX, accuracy, and stability upgrades across CNC/CAM, Blocks/Attributes/XREF, Regions/Booleans/Curves, Tables/GD&T/Fields/Styles, Power Edit, Sheets/Publish/Packaging, and LISP/Scripts/JS Macros.

### Removed
- Retired the experimental `FINGERJOINT` and `TABSLOT` commands. They did not produce configurable, matched parts ready for assembly.

## [1.0.0-beta.5] - 2026-12-06

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — graduating **2D Sheet Nesting Studio (`NEST`)** out of Preview into the default Core UI.

### Added
- **2D Sheet Nesting Studio Graduated to Core (`nesting_2d`):**
  - `NEST` is no longer gated behind Preview / Experimental Features — it is now available by default under **Output → 2D Nesting**, in CLI autocomplete, and in the offline **F1 Help Center**.
  - Added multi-file batch import (`.dxf`, `.dwg`, `.svg`, `.f2d`), an Excel-style parts spreadsheet (quantities, rotation steps, grain lock, priorities), background Web Worker true-shape nesting preserving internal holes, and clean per-sheet DXF export (with blind G-code export removed from Nesting Studio).
- **File Menu & Batch Multi-Tab Actions (`SAVEALL`, `EXPORTALLPDF`, `BATCHEXPORT`, `CLOSEALL`):**
  - Added a dedicated **File ▾ / Filer ▾** topbar menu and drawing-tab context menu with *Save As*, *Save All*, *Duplicate Tab*, *Rename Drawing*, *Close Others*, *Close All*, *All to PDF* (merged multi-page PDF or ZIP of PDFs via `EXPORTALLPDF`), and *Batch ZIP* export (`BATCHEXPORT` across DWG, DXF, F2D, SVG, or PDF).
- **Bidirectional Command Line ↔ Ribbon Learning Guidance (`commandHints.ts`, `commandLearningStore.ts`):**
  - Typing a command or alias in the Command Line highlights the corresponding Ribbon/QAT button (with an off-tab indicator dot when on another tab), and clicking a Ribbon tool displays a calm inline alias hint in the Command Line. Opt-out persisted in Settings (`OPTIONS`).
- **Expanded Command History Window (`F2` / `TEXTSCR` / `GRAPHSCR`):**
  - Added an AutoCAD-style toggleable expanded command history drawer (`F2`).
- **Ask before sending error reports:** after an unexpected error Desk2D offers to show and send a report; nothing is sent automatically.
- **Website & Cookie-free Redirects on `desk2d.com`:** `/dl/<target>` download links and `/go/<channel>` campaign links (302 to a same-site page, no cookies or identifiers), multilingual YouTube guides, consent-gated cookie policy, and updated Hero / `/features/` / comparison matrix reflecting graduated 2D Nesting.

### Fixed
- **Help (F1) and Status Bar only show released tools:** while Preview features are off, the Help Center no longer names Preview commands, Ribbon tabs or shortcuts (guides adapt or hide), and the Status Bar hides the `CONSTR` and `ISO` toggles unless the drawing already uses them.
- **Core CAD & Rendering Hardening:** Hardened autosave/BEDIT flows, spatial HATCH boundary detection, European decimal comma input, trackpad zoom smoothness, and UTM coordinate precision.

## [1.0.0-beta.4] - 2026-12-05

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — introducing the Nordisk Designsystem (NDS) v2.0 visual identity across Desk2D.

### Added
- **Unified Brand & Logo System (NDS v2.0):**
  - Rolled out the new geometric chamfered **Desk2D** brand mark (with OSNAP diamond and dimension line) consistently across the CAD app chrome, PWA icons (`apple-touch-icon`, `192/512` standard & maskable), desktop app icons (`.ico`, `.icns`, PNG), and `desk2d.com`.
- **Nordisk Designsystem (NDS) App Skin (Dark & Light Themes):**
  - Refined the CAD workspace styling (`src/styles.css`) on NDS v2.0 surfaces, typography, crisp 1px hairlines, and high-contrast focus states — verified 5/5 PASS on strict WCAG AA 4.5:1 contrast in both Dark and Light themes (Test Lab Suite 07) and 5/5 PASS across all 7 Ribbon tabs (Test Lab Suite 08).
- **Scandinavian Editorial Website Redesign (`desk2d.com`):**
  - Rebuilt `desk2d.com` (EN `/` and DA `/da/`) on NDS v2.0 with automatic system Light/Dark parity (*Nordisk Dagslys* / *Nordisk Skumring*), zero cookies, strict CSP, and preserved single-source-of-truth `featureRegistry.ts` Preview badges and `/app/sw.js` uncached update headers.

## [1.0.0-beta.3] - 2026-12-05

Synchronized Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit.

### Added
- **Safe PWA Service Worker Update Lifecycle & Live Deploy Verifier:**
  - Hardened `/app/sw.js` cache headers (`Cache-Control: no-cache, no-store, must-revalidate` + `CDN-Cache-Control: no-store`), upgraded SW cache namespace to `v4-*` with one-time auto-promotion from `v3-*`, and added a non-blocking DA/EN update banner (`src/libs/core/swUpdate.ts`) when unsaved work is open.
  - Added `npm run release:verify-live` (`website/tools/verify-live-deploy.mjs`) to verify 20 live deployment invariants after every production deploy.
- **Automatic Full-Homepage Feature-Maturity Sync (`website/build.mjs`):**
  - Automatically syncs Core vs. Preview command counts (`136` core / `+140` preview) and applies `Preview / Experimental` badges across hero, keycaps, trade tabs, cards, real-time videos, `/features/`, and comparison rows directly from `src/libs/core/featureRegistry.ts`, enforced in GitHub CI.
- **Dynamic Constraint Inference (Preview):**
  - Integrated live dynamic geometric/dimensional constraint inference into the interactive drawing workflow (opt-in via **Settings → Show Preview / Experimental Features**).

### Fixed
- **Packaged Desktop Feedback Routing:** In-app `FEEDBACK` submissions from packaged desktop builds now route cleanly to `https://desk2d.com/api/feedback` and automatically fall back to diagnostic ZIP export on non-JSON HTTP 200 responses.
- **Global Keyboard Autofill Guard:** Guarded the global `keydown` handler against synthetic browser autofill events with `undefined` `e.key`.
- **CI Test Stability:** Added CI-only timing margins for sub-second performance assertions in `src/libs/parametric/dynamicConstraints.test.ts` while keeping strict local thresholds.

## [1.0.0-beta.2] - 2026-12-04

Focused Core 2D Drafting milestone (Phase 1 of `ROADMAP.md`) with clean default UI, 1-click cross-platform native installers, competitor-gap tools, in-app feedback, Test Lab Suite 08 L3 verification, and automatic website feature-maturity sync.

### Added
- **Feature Maturity & Graduation Registry (`src/libs/core/featureRegistry.ts`, `docs/FEATURE_GRADUATION.md`):**
  - Default UI now opens into a clean, focused **Core 2D Drafting** workspace (Draw, Modify, Annotate, Basic Blocks, Layers, Properties, Inquiry, View, and `.dwg`/`.dxf`/`.f2d`/`.pdf`/`.svg` I/O + Plot).
  - Unverified or UI-in-polish advanced toolsets (Parametric, CAM/Nesting, Symbol Library, Dynamic Blocks/XREF, Regions/Booleans, Advanced Tables/GD&T, Scripting, Compare/QA, Power Edit, Sheet Sets) are soft-gated behind **Settings → Show Preview / Experimental Features** and graduate one group at a time once Test Lab L3 and owner sign-off pass.
  - Existing drawings containing preview entities always open, render, and round-trip cleanly regardless of toggle state.
- **Core Drafting & Interop Upgrades (GAP-01–GAP-15):**
  - 1:1 multi-sheet tiled/poster PDF printing with overlap & crop marks (`TILEDPLOT`), raster-to-vector image tracing (`IMAGETRACE`), PDF underlays & clipping (`PDFATTACH`, `PDFCLIP`), ISO standard parts & involute gears (`STDPART`, `GEAR`), ASCII coordinate point import (`IMPORTPOINTS`), and English/Danish UI chrome switching (`LANGUAGE`).
  - Preview additions: AutoCAD `.ctb`/`.stb` plot styles (`PLOTSTYLE`), multi-file Sheet Set Manager (`SHEETSET`), CSV/table Data Links (`DATALINK`), isometric projection (`ISOPROJECT`), and upgraded searchable Symbol Library with live previews, favorites & multi-insert.
- **In-App Bug/Feature Reporting & Diagnostics (`FEEDBACK`):**
  - Low-friction privacy-first in-app feedback dialog with optional diagnostics ZIP, drawing/screenshot opt-in, and native Cloudflare Email Sending notification worker (`website/workers/feedback-mailer/`).
- **Native 1-Click Installers (Windows, macOS & Linux) & Desktop Polish:**
  - Native Tauri 2 Windows **NSIS Setup `.exe`** and **WiX `.msi`**, macOS `.dmg`, and Linux `.deb`/`.AppImage` alongside the Click'n'Run Portable ZIP (`Desk2D.cmd` in root), plus DWG drag-and-drop and Windows file-association prompt.
- **Automatic Website Truth Sync, Branding Cleanup & Test Lab L3 Gate:**
  - `website/build.mjs` reads `src/libs/core/featureRegistry.ts` directly so `desk2d.com` feature cards and the comparison matrix automatically mark gated features as **Preview / Experimental** (`Eksperimentel`) until graduated.
  - Replaced legacy `Free2dCad` strings with `Desk2D` across user-visible UI, added Test Lab Suite 08 (L3 mouse-first CAD workflows) and expanded the empirical oracle gate to 17/17 mutants.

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
