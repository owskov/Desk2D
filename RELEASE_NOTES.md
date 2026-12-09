# Desk2D v1.0.0-beta.11 — AI → Laser Studio (Core), Flexible DXF Engraving & Microsoft Store Updates

**Release Date:** 2026-12-09  
**Channel:** Public Beta (`v1.0.0-beta.11` · MSIX `0.99.11.0`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Microsoft Store (Windows 10/11 x64 — Signed MSIX `0.99.11.0`):** [Microsoft Store (`9PDX50LBDZB5`)](https://apps.microsoft.com/detail/9PDX50LBDZB5) · `Desk2D-v1.0.0-beta.11-win-x64.msix`
- **Windows x64 1-Click Installer (NSIS `.exe`, ~4.4 MB, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.11-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.11-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.11-macos.dmg`, `Desk2D-v1.0.0-beta.11-linux-amd64.deb`, `Desk2D-v1.0.0-beta.11-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.11

### 1. Adobe Illustrator (`.ai`) & AI → Laser Studio Graduated to Core UI
- Native `.ai` import (`AIIMPORT`) and **AI → Laser Studio (`AILASER`)** are now enabled by default in the standard Ribbon and F1 Help Center — featuring laser-grade curve conversion, OCG layer inspection, automatic island/bridge generation, thin-web QA, and full-browser synchronized before/after & split-slider vector preview.

### 2. Flexible DXF Engraving (`ENGRAVETEXT`)
- Upgraded single-part and batch DXF engraving with interactive click-to-place positioning, flexible placement rules, filename trimming, extra custom batch text lines, and a full-browser before/after & split-slider vector preview with synchronized zoom and pan.

### 3. Native Microsoft Store MSIX Update Routing
- Store installations now detect their packaged MSIX identity via Win32 `GetCurrentPackageFullName` and present a dedicated *"Updates managed by Microsoft Store"* dialog with 1-click **Open Microsoft Store ↗** (ensuring Store users never accidentally install a duplicate side-by-side `.exe`).

### 4. Searchable 38-Video Library & Synchronized F1 Help
- Added searchable `/videos/` and `/da/videos/` catalog pages on `desk2d.com` covering all 38 tutorials, curated 5 homepage highlights, and synchronized Pack 7–12 tutorials across F1 Help, `/v/*`, and `/go/*`.

---

## Installation (Windows x64)
- **Microsoft Store (Recommended — Signed MSIX):** Install directly from [Microsoft Store (`9PDX50LBDZB5`)](https://apps.microsoft.com/detail/9PDX50LBDZB5).
- **Direct 1-Click Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.11-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.11-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.11-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
