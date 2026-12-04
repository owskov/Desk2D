# Desk2D v1.0.0-beta.2 — Stable Core 2D Beta

**Release Date:** 2026-12-04  
**Channel:** Public Beta (`v1.0.0-beta.2`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms:**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~2.9 MB):** `Desk2D-v1.0.0-beta.2-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.2-win-x64.zip`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.2

### 1. Clean, Focused Core 2D Drafting UI (Roadmap Phase 1)
- Desk2D now launches into a streamlined **Core 2D Drafting** workspace containing only verified, polished everyday CAD tools: Draw, Modify, Dimensions & Text, Basic Blocks, Layers, Properties, Measure/Inquiry, View, and local `.dwg` / `.dxf` / `.f2d` / `.pdf` / `.svg` I/O + Plot.
- Advanced & specialty modules (Parametric Constraints, CNC/Nesting, Symbol Library, Dynamic Block Editor, XREFs, Scripting, Worksheets, Sheet Sets, Power Edit) are cleanly tucked behind **Settings → Show Preview / Experimental Features** while their UI and automated L3 workflow tests are polished one by one (see `ROADMAP.md` & `docs/FEATURE_GRADUATION.md`).
- **Zero data loss:** drawings containing preview entities always open, display, and save cleanly even when Preview mode is off.

### 2. True 1-Click Windows Installation (NSIS `.exe` & WiX `.msi`)
- Native Tauri 2 Windows installers (~2.9 MB `.exe` / ~3.4 MB `.msi`) register Start Menu shortcuts, Desktop shortcut, and `.dwg`/`.dxf`/`.f2d`/`.dwt` file associations automatically — zero PowerShell steps required.
- Prefer zero install? The Portable ZIP now includes `Desk2D.cmd` and `Setup-Shortcuts-and-FileTypes.cmd` right in the top folder.

### 3. Engine & Quality Improvements
- Improved true-shape 2D sheet nesting engine and Nesting Studio UI (available in Preview mode).
- Automatic `featureRegistry.ts` → `desk2d.com` build-time truth sync so the website and comparison matrix always reflect which features are Core vs. Preview.
- Hardened DWG/DXF/SVG/PDF pipeline verified against the Test Lab Release-Candidate suite (Suites 01–07 + CAD corpus + mutant guards).

---

## Installation (Windows x64)
- **Recommended (1-Click Installer):** Download `Desk2D-v1.0.0-beta.2-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.2-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Windows Release Source Archive:** `Desk2D-v1.0.0-beta.2-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues) or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
