# Desk2D v1.0.0-beta.6 — 1-Click In-App Auto-Updater & Batch DXF Tools

**Release Date:** 2026-12-08  
**Channel:** Public Beta (`v1.0.0-beta.6`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~3.1 MB, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.6-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.6-win-x64.zip`
- **macOS (`.dmg`) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.6-macos.dmg`, `Desk2D-v1.0.0-beta.6-linux-amd64.deb`, `Desk2D-v1.0.0-beta.6-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.6

### 1. Built-In Version Check & 1-Click Auto-Updater (`CHECKUPDATE`, `OPTIONS`)
- **1-Click Update in the Topbar:** When a newer Desk2D version is published, a compact pill (`↑ vX.Y.Z`) appears in the topbar (hidden when up to date) with bilingual EN/DA release notes and a CAD Save Gate protecting unsaved drawings.
- **Ed25519-Signed Desktop Updates:** Windows NSIS (`.exe`), macOS (`.app`), and Linux (`.AppImage`) installs now verify cryptographic Ed25519 signatures and update in-app from this release onward. MSI, `.deb`, and Portable ZIP fall back cleanly to verified direct download links.
- **Instant Web PWA Updates & User Control:** The online browser edition coordinates clean Service Worker reloads without losing work, and **Settings (`OPTIONS`)** lets you choose *Notify*, *Automatic*, or *Off*.

### 2. Batch DXF Production Tools & Split Parts Studio
- **Split Parts Studio (`SPLITPARTS`):** Split multi-part drawings into individual DXF files cleanly.
- **Batch DXF Laser Cleanup (`LASERCLEAN`):** Clean duplicate geometry, tiny fragments, and open contours across multiple DXF files.
- **Batch Filename / Text Engraving (`ENGRAVE`):** Batch-engrave part filenames or custom text labels directly into DXF files for laser and CNC production.

### 3. In-App Video Guides & Preview Tool Polish
- Added multilingual YouTube tutorial links directly inside the offline **F1 Help Center** (via cookie-free `desk2d.com/v/` links).
- Major UX, accuracy, and stability upgrades across all Preview tool groups (still safely gated behind **Settings → Show Preview / Experimental Features**).

---

## Installation (Windows x64)
- **Recommended (1-Click Installer with Auto-Updates):** Download `Desk2D-v1.0.0-beta.6-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.6-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.6-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
