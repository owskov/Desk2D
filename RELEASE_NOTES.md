# Desk2D v1.0.0-beta.8 — 7 Graduated CAD Toolsets & Customizable Ribbon Tabs

**Release Date:** 2026-12-08  
**Channel:** Public Beta (`v1.0.0-beta.8`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~4.2 MB, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.8-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.8-win-x64.zip`
- **macOS (`.dmg`) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.8-macos.dmg`, `Desk2D-v1.0.0-beta.8-linux-amd64.deb`, `Desk2D-v1.0.0-beta.8-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.8

### 1. Seven Major CAD Toolsets Graduated to Default UI
The following verified toolsets are now active by default in the Ribbon and offline F1 Help Center (no longer requiring Preview mode):
1. **Power Edit & Drafting Utilities** — fast curve, polyline, and batch modification tools.
2. **Blocks, Attributes & XREF** — block editing, attributes, and external drawing references (`XATTACH`, `XCLIP`).
3. **DXF Filename Engraving (`ENGRAVETEXT`)** — engrave part filenames or labels directly into DXF drawings for laser and CNC workflows.
4. **Sheets, Publish, Packaging & View Drafting Aids** — layouts (`LAYOUT`, `MVIEW`), multi-sheet `PUBLISH`, `SHEETSET`, `ETRANSMIT`, `LAYERSTATE`, `ISOPLANE`, and `VPORTS`.
5. **Parametric Drafting & Constraints** — geometric and dimensional constraints (`GEOMCONSTRAINT`, `DCDISTANCE`, `PARAMETERS`, `AUTOCONSTRAINT`, `CONSTRAINTINFER`).
6. **Drawing Compare, BOM & QA** — visual `DWGCOMPARE`, `COUNT`, `DATAEXTRACTION`, `TRACE`, `AUDIT`, `PREEXPORTAUDIT`, and redline review.
7. **Symbol Library** — interactive `TOOLPALETTES` with architectural and electrical symbols & wire numbering.

### 2. Customizable Top-Menu Ribbon Tabs
- Show or hide individual Ribbon tabs to keep your 2D drafting workspace focused on the tools you actually use every day.

### 3. Updated Preview Feature Groups
- **CNC/CAM**, **Split Parts (`SPLITPARTS`)**, **LISP/Scripts/JS Macros**, **Regions/Booleans/Curves**, **Tables/GD&T**, and **DXF Laser Cleanup (`LASERCLEAN`)** remain cleanly gated behind **Settings → Preview**, with major fill-boundary, tolerance, and workflow improvements.

---

## Installation (Windows x64)
- **Recommended (1-Click Installer with Auto-Updates):** Download `Desk2D-v1.0.0-beta.8-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.8-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA — zero installer needed.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.8-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
