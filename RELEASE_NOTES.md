# Desk2D v1.0.0-beta.34 — Grips and LIST, Array fields, PDFCLIP, wire list and QuickCalc units

- **Release date** 2026-12-22
- **Channel** Public Beta (v1.0.0-beta.34)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.34-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.34-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.34-macos.dmg`, `Desk2D-v1.0.0-beta.34-linux-amd64.deb`, `Desk2D-v1.0.0-beta.34-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **Grips and LIST:** `LIST` shows the newest report in full and lets you select objects after you start it. Starting `LIST` cancels a pending grip placement, and LIST and `DWGCOMPARE` messages are shown in Danish.
- **Polar Array and Array fields:** The Array panel blocks empty fields and a 1×1 rectangular array, closes on the first Esc and keeps the polar centre controls and snap labels readable. Array undo entries are translated.
- **PDFCLIP with object picking:** Pick a selectable PDF underlay after you start `PDFCLIP`. Locked underlays are explained, clip targets are told apart, cropped boundaries are shown and undo and redo are kept.
- **Wire list in WIREREPORT:** The wire list sits beside the live drawing, outlines the active wire, names the wire terminals and shows properties for several selected wires.
- **Clearer selection and receipts:** Distance, duplicate and save receipts and selection guidance appear in the app language. File notices and results stay clear of the drawing and the command history.
- **Relay coil symbol:** The relay coil in `SYMBOLS` no longer carries a fixed “K1” text.
- **Units and QuickCalc:** Open the drawing units from the status bar or Output. `QUICKCALC` shows lengths with their unit and accepts unit suffixes, and changing units explains that the drawing is not scaled.
- **Compact top bar:** In narrower windows, such as 1280 px, the top bar uses short labels and hides the Desk2D logo. Home and Annotate tools fit across desktop widths with visible keyboard focus.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.34/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.34-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.34-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.34-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
