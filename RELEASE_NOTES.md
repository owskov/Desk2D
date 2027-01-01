# Desk2D v1.0.0-beta.40 — Sheet setup, SVG export and drawing tools

- **Release date** 2027-01-01
- **Channel** Public Beta (v1.0.0-beta.40)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Known issues

- **Missing, wrong or duplicate cuts.** Inspect every layer in the actual file before cutting, especially in older drawings. Exporting the whole drawing still includes CAM paths, as in beta.39. Whole drawing and partial selections can include originals, nested copies and offset toolpaths together. An edge can be cut twice. Holes can be missing, doubled or separated from their outlines. Check the number and size of parts and holes against the source. Keep the original .f2d. DXF can lose CAM and nesting information. Reopening or recalculating cannot restore lost links reliably.
- **Export stops with CAM paths.** Sheets only, Laser Studio, Laser Clean and part export can refuse a job when toolpaths are present. Recalculating does not unlock these exports. Do not bypass a warning by changing format, selecting part of the drawing or exporting everything. A successful save does not verify the cut.
- **Marking and layer choices.** Turning Plot off can hide a line in a PDF while leaving it in a laser file. A mark may appear as SCORE with automatic settings, disappear with Cut Only or become a cut line during cleanup. Check saved presets, layer assignments, slits, scores and engraving in the output, including after reopening. Do not send unverified files to a machine.
- **Hole dimensions.** After moving or resizing a hole, its position, diameter or centre marks can still refer to the old hole, even after saving and reopening. A position dimension can keep its old value from a moved start point. SMARTDIM on the changed part adds new dimensions and leaves the old ones in place. Check Drawing Before Export only covers changes made since the drawing was opened, so after reopening it can report no issues while these dimensions are out of date. Showing a dimension does not link it to a hole. Check the geometry and count the holes and centre marks directly. Delete outdated or duplicate dimensions and centre marks, and recreate them before making a part.
- **Large tables.** Keep tables within 5,000 rows including headings and 1,000 columns. Larger tables can prevent both reopening a saved .f2d file and restoring an autosave. Keep the original file unchanged. Save a separate copy and check that it reopens.
- **Cut lists.** A layer name alone does not set the material or thickness, and older nesting DXF files may lack both. Fields Desk2D cannot confirm stay empty until you type a material and thickness. When the parts have different materials, the message after placing the cut list names only the material you chose, while each row shows its own material and thickness. Check each row against the original drawing before exporting or cutting.
- **SVG placement and older imports.** CSS positioning on `use` can put copies in the wrong place or on top of each other. CSS transforms on a path, including horizontal scaling, rotation and mirroring, can be ignored. Use a copy with the final coordinates written into the paths. Measure the outlines and hole spacing again in the exported file. Existing drawings can contain misplaced or incorrectly sized circles, ellipses, rectangles and paths, or missing contours. Reopening a saved drawing does not repair it. Keep a backup, import the original SVG again and compare every contour, hole and corner with the source.
- **Large SVG files.** Split or simplify a copy before importing. A path with more than 200,000 commands can lose its end. At 250,000 vertices the last arc can already be missing. Check the command history and compare the result with the original. Some complex CSS paths can cause the entire import to stop.
- **SVG viewing copies.** Ordinary SVG files can include dimensions and leaders. After you reopen a DXF, the line, arrowhead and text of a leader may appear as separate objects on layer 0. A cutter could follow these lines. Do not send a viewing copy directly to a cutter. Check the actual paths and scale of any file you plan to cut.
- **Extra view on sheets from DWG.** A sheet in an opened DWG file can get an extra viewport that is much larger than the paper, and the sheet can look empty. Open Sheets, find the extra viewport and click Remove. Check the sheet before printing. This is also in beta.39, and the fix comes in a later beta.
- **Foot and inch marks in millimetre drawings.** Properties in Model Space drops the mark while you type, so 1' is saved as 1 mm, as in beta.39. Type the length in millimetres.
- **Earlier BREAK edits.** A short piece near the end of a long line or an arc may be missing in older drawings. Compare them with a backup. Reopening a drawing does not restore lost pieces.

## What’s new

- **SVG import.** Circles, ellipses and rectangles now use CSS geometry, including font-relative lengths and rounded rectangle corners. Paths can use CSS path data. Repeated placements share parsed data and count towards the import limits individually.
- **Laser Studio.** Check the preset when you reopen the studio. Cut Only keeps closed slits on CUT. The automatic preset can treat a narrow slit as a score.
- **Part files.** Changing the source or export settings clears the previous save confirmation. Check the files from the current job before using them.
- **Sheets.** Hide the sheet border when printing or making a PDF. Place a sheet index in the drawing and show sheet numbers in the title block.
- **SVG.** Export SVG (SVGOUT) and Save As › SVG keep ordinary drawings as viewing copies with a page and margin. Text stays text. Save As keeps the whole drawing.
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
