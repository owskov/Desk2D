# Desk2D v1.0.0-beta.21 — Large DXF files, Welcome and Store updates

- **Release date** 2026-12-14
- **Channel** Public Beta (v1.0.0-beta.21)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 1-Click Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.21-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.21-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.21-macos.dmg`, `Desk2D-v1.0.0-beta.21-linux-amd64.deb`, `Desk2D-v1.0.0-beta.21-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **Welcome** — Choose when to show setup and reopen it from Home.
- **Large DXF** — Follow progress and elapsed time. Cancel with Esc. Files over 1 GiB require confirmation and the reader accepts files under 2 GiB when memory permits.
- **Microsoft Store** — Starting with this version, Desk2D asks Windows to reopen the app after Update now. Install on close keeps it closed.
- **Desktop DXF saves** stream files smaller than 2 GiB. Other desktop formats retain their 1 GiB limit.
- **Windows restart** requires the version initiating the update to support it. If the app stays closed, reopen it from Start.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.21/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct 1-Click Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.21-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.21-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.21-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
