# Desk2D v1.0.0-beta.32 — Safer DWG and DXF saving, sheet sets, BOUNDARY and MVIEW

- **Release date** 2026-12-21
- **Channel** Public Beta (v1.0.0-beta.32)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.32-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.32-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.32-macos.dmg`, `Desk2D-v1.0.0-beta.32-linux-amd64.deb`, `Desk2D-v1.0.0-beta.32-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **DWG with hidden objects:** Saving or exporting a DWG while objects are hidden with `HIDEOBJECTS` or `ISOLATEOBJECTS` stops first. Show all objects, continue with the visible objects only or keep everything in a `.f2d` file. The status bar shows how many objects are hidden.
- **DXF copies with arrays:** Saving or exporting a DXF copy warns before editable arrays are saved as separate objects, also in Save All, batch export and package export.
- **Sheet sets:** Sheet sets and their PDFs use the drawing layouts instead of block editor geometry. Sheet indexes and layout switches stay out of `BEDIT`.
- **BOUNDARY:** Shows the picked contour, reports closed and gap-bridged results, clears old gap hints and no longer adds a duplicate closing grip.
- **MVIEW:** Shows viewport scales, lets you choose the model centre, matches the preview to the paper and warns when viewport frames overlap.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.32/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.32-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.32-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.32-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
