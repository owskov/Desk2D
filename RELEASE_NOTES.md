# Desk2D v1.0.0-beta.2 — Stable Core 2D Beta

**Release Date:** 2026-12-04  
**Channel:** Public Beta (`v1.0.0-beta.2`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms:**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~2.9 MB):** `Desk2D-v1.0.0-beta.2-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.2-win-x64.zip`
- **macOS (`.dmg`) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.2-macos.dmg`, `Desk2D-v1.0.0-beta.2-linux-amd64.deb`, `Desk2D-v1.0.0-beta.2-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.2

### 1. Clean, Focused Core 2D Drafting UI (Roadmap Phase 1)
- Desk2D launches into a streamlined **Core 2D Drafting** workspace containing verified everyday CAD tools: Draw, Modify, Dimensions & Text, Basic Blocks, Layers, Properties, Measure/Inquiry, View, and local `.dwg` / `.dxf` / `.f2d` / `.pdf` / `.svg` I/O + Plot.
- New core capabilities: 1:1 multi-sheet tiled/poster PDF printing (`TILEDPLOT`), raster-to-vector tracing (`IMAGETRACE`), PDF underlays & clipping (`PDFATTACH`, `PDFCLIP`), ISO standard parts & involute gears (`STDPART`, `GEAR`), ASCII point import (`IMPORTPOINTS`), English/Danish UI switch (`LANGUAGE`), and privacy-first in-app bug/feature reporting (`FEEDBACK`).
- Advanced & specialty modules (Parametric Constraints, CNC/Nesting, searchable Symbol Library with live preview/favorites/multi-insert, Dynamic Block Editor, XREFs, Scripting, Worksheets, `.ctb`/`.stb` Plot Styles, Sheet Sets, Power Edit) are tucked behind **Settings → Show Preview / Experimental Features** while each group graduates via Test Lab L3 & owner sign-off (see `ROADMAP.md` & `docs/FEATURE_GRADUATION.md`).
- **Zero data loss:** drawings containing preview entities always open, display, and save cleanly even when Preview mode is off.

### 2. True 1-Click Desktop Installers + DWG Drag-and-Drop
- Native Tauri 2 Windows installers (~2.9 MB `.exe` / ~3.4 MB `.msi`) register Start Menu shortcuts, Desktop shortcut, and `.dwg`/`.dxf`/`.f2d`/`.dwt` file associations automatically — zero PowerShell steps required — plus native DWG drag-and-drop and macOS/Linux bundles.
- Prefer zero install? The Portable ZIP includes `Desk2D.cmd` and `Setup-Shortcuts-and-FileTypes.cmd` right in the top folder.

### 3. Verified by Full Test Lab (Suites 01–08 + 17/17 Mutants)
- Passed all automated checks including **Suite 08 (L3 mouse-first CAD workflows, 0 dead-ends)**, **19/19 real-world CAD corpus drawings**, and **17/17 empirical oracle mutants**.
- Automatic `featureRegistry.ts` → `desk2d.com` build-time truth sync ensures the website and comparison matrix always reflect which features are Core vs. Preview.

---

## Installation (Windows x64)
- **Recommended (1-Click Installer):** Download `Desk2D-v1.0.0-beta.2-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.2-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.2-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
