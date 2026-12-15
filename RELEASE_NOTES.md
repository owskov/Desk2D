# Desk2D v1.0.0-beta.23 — DXF and DWG compatibility with AutoCAD

- **Release date** 2026-12-15
- **Channel** Public Beta (v1.0.0-beta.23)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 1-Click Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.23-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.23-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.23-macos.dmg`, `Desk2D-v1.0.0-beta.23-linux-amd64.deb`, `Desk2D-v1.0.0-beta.23-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

- DWG export now splits curves over 20,000 vertices into connected pieces so all segments reopen in Desk2D.
- Keep Defpoints non-printing on export so AutoCAD accepts drawings even if this layer was marked printable.
- Fixed DWG files that AutoCAD could reject with 256 or more layers or block records. Hidden layers retain their colors and anonymous blocks keep their references.
- Fixed a DXF save issue that could prevent AutoCAD from opening drawings containing solid fills, including dimension arrows.
- Desk2D now keeps anonymous *X blocks and marks anonymous definitions correctly so AutoCAD can resolve their references.
- **Previously saved files** — Keep the original and the edited file. Save a separate copy with this version and check it in AutoCAD. If block definitions were lost in an earlier save, recovery may require the original drawing.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.23/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct 1-Click Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.23-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.23-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.23-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
