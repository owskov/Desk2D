# Desk2D v1.0.0-beta.33 — Turkish and Chinese, clearer DWG save notices, DIMARC and Power Edit picks

- **Release date** 2026-12-22
- **Channel** Public Beta (v1.0.0-beta.33)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.33-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.33-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.33-macos.dmg`, `Desk2D-v1.0.0-beta.33-linux-amd64.deb`, `Desk2D-v1.0.0-beta.33-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **Turkish and Simplified Chinese:** Türkçe and 简体中文 are new app languages with the full interface and F1 Help. Choose them in Settings or with `LANGUAGE`. The command line waits for an active input method, such as Pinyin, to finish before Enter, Space and the arrow keys act.
- **DWG save notices:** The palette notice explains that DWG has 256 fixed colors and names the layers and the number of objects whose colors change. Direct DWG export warns about a pending block edit.
- **Opening drawings:** Rejected drawing files are explained, drawing errors are dismissed when idle, and the report dialog opens in the app language after a failed open.
- **Power Edit and SUBTRACT:** A mouse drag from an empty spot in Power Edit picks (`REVERSE`, `TCASE`, `BURST`, `SPLINEDIT` and others) selects by Window or Crossing. Typing `ALL` in `SUBTRACT` keeps the base you picked first.
- **DIMARC:** Labels, the arc-length symbol and manual gaps stay clear and readable in the drawing, SVG, PDF, DXF and DWG, also after reopening.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.33/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.33-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.33-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.33-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
