# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- **Very large DXF files no longer crash the app with "Out of Memory" (`fix/large-dxf-oom`):**
  - DXF import now streams the file in parts instead of holding the whole text and every group-code pair at once. On a 340 MB survey DXF, peak memory while opening dropped from ~4.8 GB to ~1.4 GB and opening is about twice as fast.
  - Opening a DXF shows a progress banner with a **Cancel** button (Esc works from the moment the file is chosen, and a Cancel that lands just as reading finishes is still honoured; the banner switches to "Preparing … for display", without Cancel, before the final screen build, so the window never sits frozen showing a Cancel button that no longer works); very large blocks are read in short steps, so the window no longer freezes for seconds before the banner appears. If a drawing needs more memory than the app can use, the import stops with a clear message (close other drawings or restart, then try again) instead of a crashed window.
  - Closing a drawing tab now releases its memory right away; before, a closed drawing's scene index stayed cached, so opening and closing large files a few times ran out of memory. In the desktop app the memory of a closed large drawing is also reclaimed right away (and once more before an import would stop for lack of memory), so re-opening a huge file straight after closing one no longer fails with "too large".
  - Closed drawings are also released after a window resize, a docked-panel change, a "too large to open" message or **Close All**: a few memoized screen handlers kept the screen state from before the close (and with it every drawing open at that moment) alive. After an open was refused as too large, closing all drawings as the message advises left ~2.5 GB in use until restart, and the next large open could be refused again; now the memory is back (~30 MB) within a second in the desktop app.
  - Autosave of huge drawings is written in parts to IndexedDB, and the recovery check no longer loads every stored autosave into memory every 10 seconds (the main cause of the crash after the first edit).
  - Ctrl+A on hundreds of thousands of objects now takes well under a second (was about a minute).
  - Saving files over 32 MiB in the desktop app streams them to disk in 16 MiB parts (no base64 copy, written to a temp file and renamed only when complete), lifting the old 128 MiB save limit to 1 GiB. A ~700 MB DXF that crashed the desktop window on Ctrl+S now saves.
  - The DXF writer and `.f2d` serializer build the file in chunks kept outside the JavaScript heap (byte-identical output), for Ctrl+S, Save As and the tab menu alike. If a drawing is still too large to save in the chosen format, or the file would exceed 1 GiB, a clear message says so (inside the Save As dialog, which stays open so another format can be chosen) and nothing is changed, instead of a crash or a raw "Invalid string length" error. Save As and tab-menu saves now wait for the result: a cancelled or failed save no longer marks the drawing as saved.
  - Editing a huge drawing no longer doubles its memory: the scene index kept for the undo snapshot is dropped once cached indexes exceed a size budget (undo then rebuilds it; ordinary drawings keep fast undo), and the desktop app reclaims unused memory before a large save. A ~750 MB drawing that could not be saved in any format after one edit now saves.
  - A drawing restored from autosave keeps its original file name and format; before, a restored DXF became an untitled `.dwg` tab, and Ctrl+S then wrote a binary DWG.
  - A drawing that has been read but would leave too little memory to show it is refused with the same "too large" message (after the desktop app has tried to free memory), instead of risking the "Out of Memory" page while it is being displayed. A small (up to 32 MB), simple drawing is never refused this way just because other open drawings fill most of the memory (a small file whose nested block references expand to a huge scene still is).
  - Saves that finish after the drawing was edited, or after tabs were closed or reordered, now mark the right tab and only clear its unsaved mark if it was not edited meanwhile (zooming or panning during a long save no longer leaves it marked unsaved; renaming the drawing meanwhile keeps the new name and leaves it marked unsaved). A failed Save As that was already closed shows its error as a notice instead of only in the log, and a late Save As result no longer closes or writes into another dialog (or a Save As reopened for another tab). The drawing-tab menu's Save keeps the file name picked in the desktop Save dialog, as Ctrl+S does (only when it has a drawing extension), and Save As then suggests the name the drawing was last saved as instead of its original name.
  - A slow background autosave of a huge drawing (or the recovery copy rewritten after saving another tab) can no longer overwrite a newer recovery copy, or bring back one that was deleted after a save; recovery copies of one window are written in order (without making the last write on closing the window wait for a large earlier one to finish), and an autosave overtaken this way is retried (after the copy that overtook it has been stored) so the latest edits still reach the recovery copy, without writing the same drawings twice. The recovery copy rewritten after a save is also built in time slices and parts, never as one huge string, and a background autosave that started before the save no longer brings the just-saved drawing back as unsaved.
  - Two large imports running at once each keep their own progress banner and Cancel: when the first one finishes, the second one's banner (with its Cancel) comes back instead of disappearing, and Esc cancels the import whose banner is shown.
  - DXF files that end lines with a carriage return only (old Mac style) are read as fast as other DXF files; the streaming reader used to rescan the rest of each 4 MB part for every line (about a minute per part, with Cancel unresponsive).
  - A `.f2d` save or a recovery copy that would be too large for the app to open again (over ~500 million characters: it is read back as one piece of text) is refused like any other too-large save, instead of being written as a file that saves fine but never reopens; for autosave the log says once that the drawing (or the open drawings together) is too large for a recovery copy, and that any earlier recovery copy is older. Measured with a 300 MB synthetic DXF (~447 M characters, 1.1 M objects): its `.f2d` reopens in ~8 s and its recovery copy restores in 11–21 s, in the browser and on the desktop, with a peak heap of ~2.7 GB. The 340 MB survey DXF (~300 M characters) is well within this.
  - In the desktop app, a streamed save whose page reloads or closes mid-save no longer leaves a temporary file behind (it is removed as soon as the page starts loading again), and a save that did not receive every byte it announced is discarded instead of replacing the file. Only real engine size limits are reported as "too large to save"; other errors keep their own message.

## [1.0.0-beta.12] - 2026-12-11

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Microsoft Store `.msix` `0.99.12.0`, Portable ZIP, Universal macOS `.dmg`, Linux `.deb`/`.AppImage`) — delivering the **UX Wave 0–2 & Dockable Side Panels** workspace overhaul, graduating **Styles & Spell Check (`annotation_styles_qa`)** to Core UI, and launching the dedicated **`/trades/` & `/da/trades/`** showcase on `desk2d.com`.

### Added
- **Dockable Edge Side Panels (`feat/side-panel-dock-tabs`):**
  - Properties and Layers panels now support edge tabs, auto-hide pinning, left/right side swap, unified Esc routing, and responsive 1280px edge-rail ergonomics.
- **Modeless CAD ToolDock & Visual Studios (UX Waves 0, 1A, 1B, 1C & 2):**
  - Converted Array, QSelect, Trace, Text Styles (`STYLE`), Dimension Styles (`DIMSTYLE`), and Spell Check (`SPELL`) into modeless canvas-friendly workflows with live canvas highlights, `CommandOutcomeBar`, and accessible `ConfirmDialog`.
  - Added Hatch pattern thumbnails and automatic gap bridging, Layer States inside the Layers panel, live Plot PDF preview, Sheets overview cards, Compare flow cards, and CAM/Studio polish.
- **Graduated `annotation_styles_qa` (`STYLE`, `DIMSTYLE`, `SPELL`) to Core UI (`df1e6735`):**
  - Text/Dimension Styles and Spell Check are now active by default in the standard Ribbon and F1 Help Center.
- **Web App & `desk2d.com` Upgrades:**
  - Added a discreet web-only desktop app download nudge (72h cooldown) in `/app/`, plus `?notrack=1` / `DESK2D_NO_TELEMETRY=1` suppression for clean UI/UX testing.
  - Added dedicated `/trades/` & `/da/trades/` pages with lightbox previews, scroll-linked homepage navigation, above-the-fold Free 2D CAD / zero-subscription messaging, prominent topbar Download CTA, and plain-language Microsoft Store fallback UX.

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
