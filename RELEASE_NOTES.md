# Desk2D v1.0.0-beta.38 — Correct numbers in fields and at the cursor, safer DWG saves, nesting exports that cut each part once, and FILLET radius 0

- **Release date** 2026-12-25
- **Channel** Public Beta (v1.0.0-beta.38)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.38-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.38-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.38-macos.dmg`, `Desk2D-v1.0.0-beta.38-linux-amd64.deb`, `Desk2D-v1.0.0-beta.38-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **Numbers in dialogs:** Number fields read a decimal comma as a decimal point in every UI language. Before, typing or pasting 12,5 in Properties, 2D Nesting, CAM Studio, AI → Laser, Laser Cleanup and other dialogs gave 125 without a word. Now it gives 12.5. Check drawings where you typed decimal commas in a dialog with an earlier version. The command line is unchanged: 12,5 there is still the point (12,5).
- **Numbers at the cursor:** A number typed in the field at the cursor (Dynamic Input) now means what the command asks for, the same as on the command line. Before, `SCALE` 2 scaled by 0.02 instead of 2, `ROTATE` Copy turned to the pointer instead of the typed degrees, and `MLINE` and `SLOT` widths and `SPIRAL` turns were read as points.
- **Saving as DWG:** A DWG you open is never overwritten. The first Ctrl+S saves a new file, says what it lacks, and the tab then shows that file. The first time a DWG save would turn content into loose lines, Desk2D asks once: save as DWG, or also save a lossless .f2d (recommended). DWG now keeps dimensions as real dimensions, the exact colors you choose and Default lineweights.
- **2D Nesting export:** Exporting a nested drawing no longer makes a laser cut every part twice without warning. Export asks once: Sheets only (recommended) writes just the packed parts, Whole drawing writes everything as before. Fill Sheet places more parts, the same number whichever way the sheet size is typed, and the studio is in your language.
- **DXF for other programs:** A saved DXF contains every dimension style, layer and block it refers to, under names other CAD programs accept, so they no longer reject the whole file.
- **FILLET:** Radius 0 makes rounded corners sharp again, also on a polyline. A new radius replaces the old rounding in one undo step, a line and its fillet arc work as a corner, and the first picked line stays marked while you pick the second.
- **Bolt Holes:** `BOLTHOLES` draws the pitch circle, radial centerlines and main centerlines as on a technical drawing, finds each flange in one selection, and counts only the bolt holes.
- **Files and tabs:** Files that do not open get one compact notice with a next step for each. Opening a file that is already open switches to its tab. New drawings are named in your language, for example Tegning1.f2d in Danish.
- **Smaller fixes:** Laser Clean's close warning counts only unsaved files, QuickCalc closes with a second click or one Esc, the Laser Clean file list fits wide screens, and AI → Laser explains “Hold inner islands via neighbours”.
- **Your language:** Many more prompts, result messages, history lines and studios now appear in all 13 UI languages.
- **Preview features (off by default):** Find Blocks (`FINDBLOCKS`) turns repeated loose geometry, such as exploded blocks in imported files, into one block. Box Maker (`FINGERBOX`) draws the plates of a finger-joint box for laser or CNC. With Preview off, typing a Preview command shows a short notice with “Turn on Preview”. Academy Mode turns off when you close its column and opens the right film for each command.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.38/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.38-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.38-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.38-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
