# Desk2D v1.0.0-beta.40 — Sheet setup, SVG export and drawing tools

- **Release date** 2026-12-30
- **Channel** Public Beta (v1.0.0-beta.40)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Known issues

- **Hole dimensions.** After moving or resizing a hole, its position, diameter or centre marks can still refer to the old hole, even after saving and reopening. A position dimension can keep its old value from a moved start point. Check the geometry directly. Recreate incorrect dimensions and centre marks before making a part.
- **Large tables.** Keep tables within 5,000 rows including headings and 1,000 columns. Larger tables can make a saved .f2d file impossible to reopen. Split the data first. Save a separate copy and check that it opens before replacing the original.
- **Cut lists.** A layer name alone does not set the material or thickness, and older nesting DXF files may lack both. Fields Desk2D cannot confirm stay empty until you type a material and thickness. The message after placing a cut list can name a material or thickness that no row has. Check each row against the original drawing before exporting or cutting.

## What’s new

- **Sheets.** Hide the sheet border when printing or making a PDF. Place a sheet index in the drawing and show sheet numbers in the title block.
- **SVG.** Choose a viewing copy or a full-size SVG for a cutter or plotter without a page rectangle or margins.
- **Blocks.** Fetch named blocks from a DWG, DXF or Desk2D drawing and choose where to place them.
- **Drafting.** Radius and diameter dimensions can show an extension arc to the arrow. TRIM and EXTEND provide more guidance when a click misses.

See [CHANGELOG.md](CHANGELOG.md) for the full list of changes.

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.40-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.40-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.40-macos.dmg`, `Desk2D-v1.0.0-beta.40-linux-amd64.deb`, `Desk2D-v1.0.0-beta.40-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.40/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.40-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.40-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.40-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
