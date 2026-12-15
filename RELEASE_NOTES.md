# Desk2D v1.0.0-beta.24 — Save drawings in place and restore earlier versions

- **Release date** 2026-12-15
- **Channel** Public Beta (v1.0.0-beta.24)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 1-Click Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.24-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.24-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.24-macos.dmg`, `Desk2D-v1.0.0-beta.24-linux-amd64.deb`, `Desk2D-v1.0.0-beta.24-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- In the Windows desktop app, Ctrl+S saves a compatible DXF, R2000 DWG or F2D to its original location after checking the opened revision and reading back the proposed drawing. Use Ctrl+Shift+S to choose another name.
- File → Restore previous version opens a local backup in a separate tab. On overwrite, Desk2D keeps earlier versions under your user profile. Cleanup runs on save, with a 30-day window and a configurable space limit of 4 GiB by default.
- If another application changed the file or a backup fails, Desk2D stops the replacement. Use a new name when older formats, unsupported objects or incomplete imports could affect the result. Keep independent backups, especially for shared drawings.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.24/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct 1-Click Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.24-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.24-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.24-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
