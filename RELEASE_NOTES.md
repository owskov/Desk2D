# Desk2D v1.0.0-beta.16 — Large DXF files, automatic updates and local AI for Windows

- **Release date** 2026-12-12
- **Channel** Public Beta (v1.0.0-beta.16)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 1-Click Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.16-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.16-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.16-macos.dmg`, `Desk2D-v1.0.0-beta.16-linux-amd64.deb`, `Desk2D-v1.0.0-beta.16-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

**Large drawings.** Desk2D reads DXF files in chunks and shows progress while opening them. Press Esc or choose Cancel during import. Closing a tab frees up memory for the next drawing. The Windows app streams large saves to disk and checks that the write finished before marking a drawing as saved. If a drawing exceeds the available memory or a format limit, Desk2D explains what happened.

- **Updates** — New installations use automatic updates by default on the Windows setup EXE, macOS, Linux AppImage and the web. Update statistics are optional and off by default. Choose Ask me first in Settings if you prefer to approve updates. Microsoft Store handles updates to its own edition.
- **Window title** — See the drawing name and Desk2D version even when switching windows. An asterisk marks unsaved changes.
- **Windows x64 setup EXE** — Open AI Chat to work with a locally installed Codex, Claude Code or Antigravity client. Choose which tabs share a conversation, paste a screenshot, watch CAD operations and undo a turn. Use Connect AI Agent for external MCP clients.
- **Folder jobs** — Paste a folder path, confirm the folder and allow new files to produce dimensioned copies. Review the results before fabrication.
- **Save** — Windows remembers the source folder for each dropped drawing. Save waits for the write to finish.
- **Video guides** — In F1 Help, look for the red play icon, title and duration. Open a YouTube video directly from the list or above the steps in an expanded guide.
- **Split Parts** — Select a part to zoom to its outline and holes. Review gaps up to 0.5 mm and choose which ones to close. Perforated plates and stacked labels stay together more reliably.
- **Laser cleanup** — Use Show changes in AI → Laser Studio to highlight edits to an Illustrator drawing. Select a change in the list to zoom to it in both previews.
- **Feedback** — Send feedback from the tool you are using. The dialog makes attachments easier to review and asks before discarding an unfinished report.
- **Windows** — Choose Desk2D as the default app for DXF and DWG files in Windows. Update settings now explain which options are available for your installation.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.16/docs/AI_AGENT_CONNECT.md). The browser, MSI, Store, portable ZIP, macOS and Linux editions do not include local AI.

## Installation (Windows x64)
- **Direct 1-Click Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.16-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.16-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.16-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
