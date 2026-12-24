# Desk2D v1.0.0-beta.37 — Floor plans with Room Tag, Bolt Holes, clearer paste and file messages, and more of the app in your language

- **Release date** 2026-12-24
- **Channel** Public Beta (v1.0.0-beta.37)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.37-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.37-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.37-macos.dmg`, `Desk2D-v1.0.0-beta.37-linux-amd64.deb`, `Desk2D-v1.0.0-beta.37-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)


## What’s new

1.0.0-beta.36 was never published, so this release also brings its changes (ROTATE Reference, Danish modify commands, SCALE Reference by click and the narrow-desktop status bar).

- **Floor plans:** The Home tab has a Floor Plan group with Wall (`MLINE`), Door/Window, Wall Opening and Room Tag one click away.
- **Room Tag:** `ROOMTAG` finds a room through its door openings, closes openings up to 1200 mm along the wall face and shows the area and perimeter. When a room cannot be closed, Desk2D marks the gap on the drawing with a Zoom button instead of tagging the wrong area.
- **Bolt Holes:** `BOLTHOLES` (Annotate) draws center marks and/or a pitch circle through a hole pattern in one step and names the hole that is off the circle. One Ctrl+Z undoes it.
- **Paste:** Paste reads the system clipboard, the newest copy wins whether it came from Desk2D or another program, and DXF and SVG text can be pasted. A pasted copy that is already in view keeps the view.
- **Files Desk2D cannot open:** An IFC export, a ZIP archive or another unsupported file shows one clear message with the supported types and “Open another file…”.
- **New drawings save as .f2d:** New drawings are saved as lossless Desk2D files (.f2d) by default, so dimensions and hatches survive the first Ctrl+S. Opened DWG and DXF files keep their own format, and DWG/DXF stay one click away in Save As.
- **Saving as DWG:** Desk2D says which objects become loose lines and offers an editable .f2d or DXF copy with one click.
- **DWG ordinate dimensions:** Opening a DWG keeps X ordinate dimensions as X ordinates. Earlier versions opened them as Y ordinates with the wrong value, for example “Y=0” instead of “X=100”. Open the original DWG again to get the correct dimensions.
- **Ordinate dimensions:** Ordinate dimensions measure from their own zero point, as in AutoCAD, so opened DXF and DWG files show the right values (for example “X=353.38” instead of “X=666.57”). Ordinates also follow a rotated UCS and keep their value when you move, copy, rotate or mirror them. Files saved by an earlier version measure from 0,0: open the original file again.
- **DWG layer colors:** Opening a DWG in the 2004 format or later no longer turns layers with a standard (indexed) color white. Before, such layers lost their color, and saving the drawing as DWG or DXF wrote them as white (color 7). Open the original DWG again to get the right layer colors.
- **PDF plot:** Desk2D warns when dimensions would print too small to read and offers a one-click dimension scale.
- **AI → Laser:** The new option “Hold inner islands via neighbours” (on by default) holds inner stencil islands through neighbouring islands. Laser Clean stays responsive on large stencils and says what it leaves after Apply to Drawing.
- **Help videos:** F1 Help and desk2d.com/videos/ list the one-minute command videos and 64 task videos, also searchable in Danish.
- **Your language:** Many more messages, history lines, CAM Studio texts and F1 Help names of tabs and buttons now appear in all 13 UI languages.
- **Feedback:** The report shows a copyable one-line client ID (version, build, channel and profile, no user or device ID).
- **ROTATE and SCALE (from beta.36):** `ROTATE` Reference measures the reference angle from two picks with object snap, and a click at the `SCALE` Reference length step measures from the base point. `MOVE`, `COPY`, `SCALE`, `MIRROR` and `ROTATE` speak Danish in the Danish UI.
- **Preview features (off by default):** Academy Mode shows a short guide video beside the drawing for the command you start, `NESTREMNANT` nests parts inside a leftover sheet, and on desktop `AISCRIPT` lets a local AI app write a Script Console script that runs only when you click Run.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.37/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.37-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.37-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.37-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
