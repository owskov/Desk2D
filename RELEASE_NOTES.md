# Desk2D v1.0.0-beta.9 — Regions & 2D Booleans (Core), AI-to-Laser Studio (Preview) & Redesigned Updater

**Release Date:** 2026-12-09  
**Channel:** Public Beta (`v1.0.0-beta.9`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~4.3 MB, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.9-win-x64-setup.exe` (also available as `.msi` and Store `.msix`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.9-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.9-macos.dmg`, `Desk2D-v1.0.0-beta.9-linux-amd64.deb`, `Desk2D-v1.0.0-beta.9-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.9

### 1. Regions, 2D Booleans & Curves Graduated to Default UI
- **`REGION`, `UNION`, `SUBTRACT`, `INTERSECT`, `GRADIENT`, `SUPERHATCH`, `SKETCH`, `BLEND`, and `SPLINECV`** are now active by default in the Ribbon and offline F1 Help Center, with hardened DXF-safe fill containment and tangent tolerances.

### 2. Adobe Illustrator (`.ai`) Import & AI-to-Laser Studio (Preview)
- Enable **Settings → Preview** to try native `.ai` import (`AIIMPORT`) and **AI-to-Laser Studio (`AILASER`)** — featuring laser-grade curve conversion, OCG layer handling, automatic 1- or 2-bridge island retention, thin-web QA, and a synchronized full-browser before/after & split-slider vector preview.

### 3. Redesigned Update Dialog, ID-Free Usage Summaries & Drafting Polish
- **Redesigned Update Dialog (`CHECKUPDATE`, `OPTIONS`):** 3 clear visual update modes (*Automatic*, *Notify*, *Off*), keyboard-accessible controls, and anonymous ID-free daily usage summaries with immediate 1-click opt-out (zero cookies, zero IP storage, zero user/device IDs).
- **Drafting & Preview Upgrades:** Hardened `WALLOPENING` / `MLINE` cavity cuts and worktop detection, improved Preview Auto Space / Dim Break / multi-row GD&T frames, and added a responsive sticky topbar on `desk2d.com`.

---

## Installation (Windows x64)
- **Recommended (1-Click Installer with Auto-Updates):** Download `Desk2D-v1.0.0-beta.9-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.9-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA — zero installer needed.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.9-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
