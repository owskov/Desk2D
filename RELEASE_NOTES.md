# Desk2D v1.0.0-beta.7 — Ctrl+V Screenshot Feedback, Consent-Gated Update Stats & Work-PC Distribution

**Release Date:** 2026-12-08  
**Channel:** Public Beta (`v1.0.0-beta.7`)  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platforms (all built from the exact same commit):**
- **Windows x64 1-Click Installer (NSIS `.exe`, ~4.2 MB, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.7-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.7-win-x64.zip`
- **macOS (`.dmg`) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.7-macos.dmg`, `Desk2D-v1.0.0-beta.7-linux-amd64.deb`, `Desk2D-v1.0.0-beta.7-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

---

## What's New in v1.0.0-beta.7

### 1. Direct `Ctrl+V` Screenshot Paste in Feedback (`FEEDBACK` & `desk2d.com/feedback/`)
- Paste screenshots straight from the clipboard with **`Ctrl+V`**, drag and drop images, and review or remove live thumbnail previews before sending — both inside the in-app **Feedback** dialog and on the online feedback page (EN & DA).

### 2. Consent-Gated Anonymous Update Statistics (`CHECKUPDATE`, `OPTIONS`)
- Automatic updates and 1-click in-app updates now require explicit opt-in to anonymous, cookie-free update statistics (app version, runtime/OS, and country/region only — zero IP addresses, zero device or user identifiers).
- Prefer zero telemetry? Leave update statistics off and use manual direct download links anytime — full CAD functionality stays 100 % local and offline.

### 3. Free Windows Distribution, MSIX/SignPath Readiness & Work-PC Download UX
- Added Microsoft Store MSIX packaging (`scripts/build-msix.ps1` + `src-tauri/msix/AppxManifest.xml.template`), SignPath Foundation code-signing readiness (`docs/CODE_SIGNING_POLICY.md`), and clearer work-PC browser/PWA & Windows SmartScreen guidance alongside direct cookie-free cross-platform download links on `desk2d.com`.

---

## Installation (Windows x64)
- **Recommended (1-Click Installer with Auto-Updates):** Download `Desk2D-v1.0.0-beta.7-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.7-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA — zero installer needed.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.7-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
