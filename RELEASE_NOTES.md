# Desk2D v1.0.0-beta.18 — Smart dimensions, working drawings and Microsoft Store updates

- **Release date** 2026-12-13
- **Channel** Public Beta (v1.0.0-beta.18)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 1-Click Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.18-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.18-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.18-macos.dmg`, `Desk2D-v1.0.0-beta.18-linux-amd64.deb`, `Desk2D-v1.0.0-beta.18-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- **Smart Dimension** — Open a flat part, select Annotate → Smart Dimension and check the proposed overall dimensions, hole positions, grouped diameters, centre marks and symmetry axes. Apply the result in one undoable step.
- **Working Drawing** — Fit the part to a scaled sheet with a frame, title block and optional hole table. Save a local profile and compare revisions. Check the datum, tolerances and any unmeasured features before fabrication.
- **Windows Store edition** — Check for updates inside Desk2D. Save open drawings before installing. Availability depends on Microsoft Store certification and rollout.
- **Drawing files** — Follow long saves, check for changes from other tabs and choose a DXF version per export.
- **Windows setup EXE** — Local agents can plan dimensions, check drawings and export paired DXF and PDF files in folder jobs.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.18/docs/AI_AGENT_CONNECT.md). The browser, MSI, Store, portable ZIP, macOS and Linux editions do not include local AI.

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct 1-Click Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.18-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.18-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.18-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
