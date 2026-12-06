# Desk2D v1.0.0-beta.5 — 2D Sheet Nesting Studio (Graduated to Core) & Command Guidance

**Release Date:** 2026-12-06  
**Channel:** Public Beta (`v1.0.0-beta.5`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~3.1 MB):** `Desk2D-v1.0.0-beta.5-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.5-win-x64.zip`
- **macOS (`.dmg`) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.5-macos.dmg`, `Desk2D-v1.0.0-beta.5-linux-amd64.deb`, `Desk2D-v1.0.0-beta.5-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.5

### 1. 2D Sheet Nesting Studio Graduated Out of Preview (`NEST`)
- **Available by default** directly in **Output → 2D Nesting** (`NEST` / `NESTING`) and in the offline **F1 Help Center** — no Preview toggle required.
- **Multi-File Batch Import & Parts Spreadsheet:** Import multiple `.dxf`, `.dwg`, `.svg`, or `.f2d` files at once and manage quantities, rotation angles, grain lock, and priorities in an Excel-style parts table.
- **Clean CAD Output:** Background Web Worker true-shape multi-sheet nesting preserves internal bolt holes and exports clean per-sheet DXF cut files (or applies directly back to your drawing).

### 2. File Menu & Multi-Drawing Batch Export (`EXPORTALLPDF`, `BATCHEXPORT`, `SAVEALL`)
- Added a unified **File ▾ / Filer ▾** menu in the topbar and right-click tab actions for *Save As*, *Save All*, *Rename Drawing*, *Duplicate Tab*, *Close Others*, and *Close All*.
- Export all open drawings in one click via **Output → All to PDF** (`EXPORTALLPDF`, merged PDF or ZIP of PDFs) or **Output → Batch ZIP** (`BATCHEXPORT` to DWG, DXF, `.f2d`, SVG, or PDF).

### 3. Bidirectional Command Line ↔ Ribbon Learning Guidance
- Typing commands or aliases highlights matching Ribbon/QAT buttons (with a subtle tab indicator when the tool lives on another tab), while clicking Ribbon buttons surfaces concise command & alias tips in the Command Line (configurable under **Settings / `OPTIONS`**).

### 4. Expanded Command History (`F2`) & Core Drafting Polish
- Press **F2** (or run `TEXTSCR` / `GRAPHSCR`) to toggle an expanded command history window.
- Hardened autosave/BEDIT safety, spatial HATCH boundary detection, European decimal input, trackpad zoom, UTM precision, and user-confirmed diagnostic error reporting.

---

## Installation (Windows x64)
- **Recommended (1-Click Installer):** Download `Desk2D-v1.0.0-beta.5-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.5-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.5-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
