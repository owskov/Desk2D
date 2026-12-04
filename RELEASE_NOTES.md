# Desk2D v1.0.0-beta.1 — Public Beta Release Notes

**Release Date:** 2026-12-04  
**Channel:** Public Beta (`v1.0.0-beta.1`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms:**
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)
- **Windows x64 Portable Desktop Package (zero Admin rights):** `Desk2D-v1.0.0-beta.1-win-x64.zip`

---

## Highlights

### 1. Local-First 2D CAD Drafting Studio (No Account, No Subscription)
- Classic AutoCAD-style command line, Shift+Right-Click one-shot OSNAPs, editable F12 HUD, gap-tolerant hatching with leak detection (`HATCHLEAKS`), and `Z=0` plane lock (`PURE2D`).
- High-speed 2D spatial BVH (`FlatBvh2D`), compiled block cache, style-batched Canvas2D renderer, dual-layer Scene/Overlay pipeline, and asynchronous IndexedDB autosave for heavy drawings.
- Native local reading of supported 2D content in binary `.dwg` (R9–R2018 / `AC1004`–`AC1032`), ASCII & binary `.dxf`, editable vector `.pdf` (`PDFIMPORT`), `.svg` (`SVGIMPORT`), `.dwt` templates, and multi-sheet vector PDF export (`PLOT` / `PUBLISH`).

### 2. CNC, Maker, Parametric & Review Workflows
- **CNC & Makers:** `GEOMDOCTOR`, `KERFCOMP`, `NEST`, `DOGBONE`, `FINGERJOINT`, `TABSLOT`, `CUTLIST`, `GCODEOUT`.
- **Parametric & Blocks:** `GEOMCONSTRAINT`, `DIMCONSTRAINT`, `PARAMETERS`, `DOFCHECK`, `DYNBLOCKEDITOR`, and 69+ built-in symbols.
- **View, Measure & Trades:** `MEASUREGEOM`, `COUNT`, `DWGCOMPARE`, offline HTML `SHAREVIEWER` + `IMPORTREDLINES`, `WALLOPENING`, `ROOMTAG`, `WIRECONNECT`, `WORKSHEET`, and sandboxed JS/LISP scripting (`JSRUN`, `APPLOAD`).

### 3. Clean v1 Build & Zero-Admin Windows Desktop Launchers
- Ships as a clean, distraction-free, strictly 2D CAD workspace (AI UI and test hooks are completely excluded from production builds).
- **App Mode** (`desktop\Desk2D-App.cmd`, loopback port `42741`) and **Web Mode** (`desktop\Desk2D-Web.cmd`, loopback port `42740`) with per-user Start Menu shortcuts and `.dwg`/`.dxf`/`.f2d`/`.dwt` file associations (`HKCU`).

---

## Installation (Windows x64 Portable ZIP)
1. Download `Desk2D-v1.0.0-beta.1-win-x64.zip` and verify its checksum against `Desk2D-v1.0.0-beta.1-win-x64.zip.sha256`.
2. Extract the entire ZIP folder to a permanent location (e.g. `C:\Tools\Desk2D\`).
3. Double-click `desktop\Desk2D-App.cmd` (dedicated window) or `desktop\Desk2D-Web.cmd` (default browser).
4. Optional: run `desktop\Install-StartMenu-Shortcuts.ps1` for Start Menu shortcuts.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Windows Release Source Archive:** `Desk2D-v1.0.0-beta.1-source.zip` (also bundled inside the Windows ZIP under `source\`, including Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources).
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues) or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
