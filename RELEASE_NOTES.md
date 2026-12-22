# Desk2D v1.0.0-beta.36 — ROTATE Reference, Danish modify commands, SCALE Reference by click and narrow-desktop status bar

- **Release date** 2026-12-23
- **Channel** Public Beta (v1.0.0-beta.36)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.36-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.36-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.36-macos.dmg`, `Desk2D-v1.0.0-beta.36-linux-amd64.deb`, `Desk2D-v1.0.0-beta.36-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **ROTATE Reference:** `ROTATE` Reference measures the reference angle from two picks with object snap, offers precise line angles and tells polar tracking apart. The preview and polar guide stay visible and follow the typed target, typed references are protected, and invalid text in the reference picks reports “Invalid input”.
- **Modify commands in Danish:** `MOVE`, `COPY`, `SCALE`, `MIRROR` and `ROTATE` show their select step, prompts, choices and results in Danish. `ROTATE` and `SCALE` accept K/Kopi, and `MIRROR` accepts J/Ja and N/Nej and reports any other answer instead of treating it as No.
- **SCALE Reference by click:** A click at the reference length step measures the length from the base point instead of ending `SCALE`.
- **Narrow desktops and Home:** At 1000–1260 px with many layout tabs, the status controls stay in view and only the layout tab strip scrolls. Escape in a reopened Quick setup returns focus to Welcome, and a focused Home scroll button pages with the arrow keys.
- **Release builds:** macOS release and CI jobs run on the standard Intel runner and still build the Universal app, with Apple Silicon checks in a separate workflow.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.36/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.36-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.36-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.36-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
