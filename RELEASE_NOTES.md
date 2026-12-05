# Desk2D v1.0.0-beta.4 — Unified Nordisk Designsystem (NDS) v2.0 & Brand Release

**Release Date:** 2026-12-05  
**Channel:** Public Beta (`v1.0.0-beta.4`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~3.1 MB):** `Desk2D-v1.0.0-beta.4-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.4-win-x64.zip`
- **macOS (`.dmg`) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.4-macos.dmg`, `Desk2D-v1.0.0-beta.4-linux-amd64.deb`, `Desk2D-v1.0.0-beta.4-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.4

### 1. New Unified Desk2D Brand & Icon Set
- Introduced the new geometric chamfered **Desk2D** logo (with OSNAP diamond and drafting line) across the CAD interface, PWA manifest/icons (`apple-touch-icon`, standard & maskable `192`/`512`), native desktop icons (`.ico`, `.icns`, PNG), and `desk2d.com`.

### 2. Nordisk Designsystem (NDS) v2.0 App Skin
- Updated the Desk2D workspace skin (`src/styles.css`) for calmer mineral surfaces, sharper 1px borders, and clearer hierarchy across both Dark and Light themes.
- Verified with **Test Lab Suite 07** (5/5 PASS strict WCAG AA 4.5:1 contrast across both Dark and Light themes) and **Test Lab Suite 08** (5/5 PASS mouse-first CAD workflows across all 7 Ribbon tabs).

### 3. Redesigned Scandinavian Editorial Website (`desk2d.com`)
- Rebuilt `desk2d.com` (English `/` and Danish `/da/`) on NDS v2.0 with automatic Light/Dark mode parity (*Nordisk Dagslys* / *Nordisk Skumring*), zero cookies, strict CSP, live `featureRegistry.ts` Preview/Core sync, and hardened uncached `/app/sw.js` instant updates.

---

## Installation (Windows x64)
- **Recommended (1-Click Installer):** Download `Desk2D-v1.0.0-beta.4-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.4-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.4-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
