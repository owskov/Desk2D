# Desk2D v1.0.0-beta.12 — Modeless CAD Workspace, Dockable Side Panels, Styles & Spell (Core)

**Release Date:** 2026-12-11  
**Channel:** Public Beta (`v1.0.0-beta.12` · MSIX `0.99.12.0`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Microsoft Store (Windows 10/11 x64 — Signed MSIX `0.99.12.0`):** [Microsoft Store (`9PDX50LBDZB5`)](https://apps.microsoft.com/detail/9PDX50LBDZB5) · `Desk2D-v1.0.0-beta.12-win-x64.msix`
- **Windows x64 1-Click Installer (NSIS `.exe`, ~4.4 MB, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.12-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.12-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.12-macos.dmg`, `Desk2D-v1.0.0-beta.12-linux-amd64.deb`, `Desk2D-v1.0.0-beta.12-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.12

### 1. Dockable Edge Side Panels & Modeless CAD ToolDock
- **Properties & Layers Edge Tabs:** Collapse to clean edge tabs, toggle auto-hide pin, or swap sides left/right to maximize 2D drawing canvas space — with unified `Esc` handling and responsive 1280px edge-rail ergonomics.
- **Modeless Workflows:** `ARRAY`, `QSELECT`, `TRACE`, `STYLE`, `DIMSTYLE`, and `SPELL` now stay alongside the live canvas with non-blocking `CommandOutcomeBar` actions and live canvas highlights.

### 2. Visual Hatch, Layer States, Live Plot PDF Preview & Core Graduation
- **Styles & Spell Graduated to Core UI:** `STYLE`, `DIMSTYLE`, and `SPELL` (`annotation_styles_qa`) are now enabled by default in the Ribbon and offline F1 Help Center.
- **Drafting & Output Polish:** Visual Hatch pattern thumbnails with automatic gap bridging, Layer States directly inside the Layers panel, live Plot PDF preview, Sheets overview cards, Compare flow cards, and CAM/Studio refinements.

### 3. `desk2d.com` `/trades/` Showcase & Web-to-Desktop Ergonomics
- Added dedicated `/trades/` & `/da/trades/` industry pages with lightbox previews, scroll-linked homepage navigation, clearer above-the-fold Free 2D CAD & Download CTAs with plain-language Store fallback, and a discreet web-only desktop app nudge (72h cooldown).

---

## Installation (Windows x64)
- **Microsoft Store (Recommended — Signed MSIX):** Install directly from [Microsoft Store (`9PDX50LBDZB5`)](https://apps.microsoft.com/detail/9PDX50LBDZB5).
- **Direct 1-Click Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.12-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.12-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.12-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
