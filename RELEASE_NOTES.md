# Desk2D v1.0.0-beta.10 — Reliable Tab-Close & Desktop Usage Summary Delivery

**Release Date:** 2026-12-09  
**Channel:** Public Beta (`v1.0.0-beta.10`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~4.4 MB, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.10-win-x64-setup.exe` (also available as `.msi` and Store `.msix`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.10-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.10-macos.dmg`, `Desk2D-v1.0.0-beta.10-linux-amd64.deb`, `Desk2D-v1.0.0-beta.10-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's Fixed in v1.0.0-beta.10

- **Synchronous `pagehide` Delivery for Anonymous Usage Summaries:** Fixed an issue where awaiting `navigator.locks.request()` during browser `pagehide` prevented `keepalive` usage summaries from starting before page teardown. Exit flushes now run synchronously with CORS-safelisted `text/plain` keepalive requests (zero preflight roundtrip from Tauri desktop origins) while preserving strict multi-tab mutex safety and immediate 1-click opt-out in Settings.
- **Desktop Window-Blur & Periodic Active Flush:** Added cooldown-gated 3-minute active-session flushes (no-op when idle) and Tauri window-blur background flushes so desktop sessions reliably report anonymous aggregated feature usage without delaying window close.
- Includes everything shipped in `v1.0.0-beta.9` (Regions & 2D Booleans/Curves graduated to default UI, Adobe Illustrator `.ai` import & AI-to-Laser Studio in Preview, redesigned Update dialog, and responsive sticky topbar on `desk2d.com`).

---

## Installation (Windows x64)
- **Recommended (1-Click Installer with Auto-Updates):** Download `Desk2D-v1.0.0-beta.10-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.10-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA — zero installer needed.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.10-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
