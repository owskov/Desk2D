# Desk2D v1.0.0-beta.3 — Unified Web & Desktop Stable Core 2D Beta

**Release Date:** 2026-12-05  
**Channel:** Public Beta (`v1.0.0-beta.3`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~3.1 MB):** `Desk2D-v1.0.0-beta.3-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.3-win-x64.zip`
- **macOS (`.dmg`) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.3-macos.dmg`, `Desk2D-v1.0.0-beta.3-linux-amd64.deb`, `Desk2D-v1.0.0-beta.3-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.3

### 1. Desktop Feedback & Stability Fixes (Synchronized Across Web + Desktop)
- **In-App Feedback in Desktop Builds:** Packaged Windows/macOS/Linux apps now submit bug reports and feature requests directly to `desk2d.com/api/feedback`, with automatic 1-click diagnostic ZIP fallback whenever offline or encountering a non-JSON response.
- **Autofill Crash Guard:** Protected the global keyboard shortcut handler against synthetic browser autofill events where `e.key` is `undefined`.

### 2. Safe Instant PWA Updates (Zero Stale Cache)
- Hardened `/app/sw.js` cache headers (`no-cache, no-store, must-revalidate` + `CDN-Cache-Control: no-store`) and upgraded Service Worker lifecycle (`v4-*`) with safe client-driven updates and a non-blocking DA/EN update banner whenever unsaved drawings are open.

### 3. Dynamic Constraint Inference (Preview) & Automatic Website Truth Sync
- Integrated live dynamic constraint inference into the interactive drawing workflow (available under **Settings → Show Preview / Experimental Features**).
- `desk2d.com` now automatically syncs Core vs. Preview command counts (`136` core / `+140` preview) and badges across the entire homepage, feature catalog, and comparison matrix directly from `src/libs/core/featureRegistry.ts`.

---

## Installation (Windows x64)
- **Recommended (1-Click Installer):** Download `Desk2D-v1.0.0-beta.3-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.3-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.3-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
