# Desk2D v1.0.0-beta.35 — Clearer DWG color notices, FILLET guidance, unsaved-tab mark and extended statistics

- **Release date** 2026-12-22
- **Channel** Public Beta (v1.0.0-beta.35)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.35-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.35-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.35-macos.dmg`, `Desk2D-v1.0.0-beta.35-linux-amd64.deb`, `Desk2D-v1.0.0-beta.35-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **DWG color notices:** Saving to DWG names the layers and objects whose colors change, with their colors before and after. Save All names the changes for every DWG file, and a long notice grows instead of scrolling.
- **FILLET guidance:** `FILLET` asks for each pick in the same words, explains a valid radius, accepts a decimal comma and keeps its prompt clear of the drawing. Its prompts, options and `RESTORECORNER` texts are shown in Danish and English, and a typed command ends the repeating FILLET.
- **Unsaved-tab mark:** The tab gets its `*` when grid or snap spacing, units or other drawing settings change. The mark clears when Undo or Redo return to the saved drawing or when you confirm a browser download.
- **Help and translations:** Remaining English help steps, `LINE` and `ZOOM` prompts and panel texts are translated, and translated texts no longer show raw HTML entities.
- **Status bar and navigation:** The status bar stays on one line at 1280 px in every language. A horizontal mouse wheel or touchpad swipe no longer navigates the app back.
- **Extended usage statistics:** Anonymous extended statistics (active minutes, return visits and milestones, with no user or device IDs) are now on by default together with the basic usage counts. One click in Quick setup or Settings turns both off and clears local counters and unsent reports. A saved refusal is kept.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.35/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.35-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.35-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.35-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
