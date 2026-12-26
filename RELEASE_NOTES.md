# Desk2D v1.0.0-beta.39 — Safer CAD & laser exports, decimal commas on the command line, true text height, and faster F1 Help

- **Release date** 2026-12-26
- **Channel** Public Beta (v1.0.0-beta.39)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Important fixes: please check these files

These five fixes repair issues in 1.0.0-beta.38 and earlier versions that could produce wrong sizes, overlaps, or cut files:

- **Sheets set up in inches in DWG or DXF files (earlier versions, including beta.38).** A layout set up in inches (such as ANSI B) opened with its frame, title block, text and blocks 25.4 times too small in a corner of the sheet, changed the paper to the nearest A size, and wrote that back if you saved over the original DXF with Ctrl+S. Model space was not affected. Layouts in inches now open and save at their true size, and ANSI B, C and D are supported directly. If you saved over such a DXF in beta.38 or earlier, open a copy of the original file.
- **2D Nesting with Part Gap 0 and Kerf 0 (earlier versions, including beta.38).** When both Part Gap and Kerf were set to `0`, straight-edged parts (such as L-, T-, U- and Z-profiles or mixed rectangles) could overlap or stack on top of each other, sheet utilization could read over 100 %, and smaller parts stopped nesting inside holes. Zero-gap nesting now keeps every part separate while still allowing touching common-line cuts. Check any sheets nested with both Part Gap and Kerf set to `0` before cutting.
- **Laser Cleanup (Preview) put engraving and kept bend lines on the cut layer (earlier versions, including beta.38).** Saving a DXF (R12, R2000, or batch ZIP) directly from Laser Cleanup merged engraving layers (`ENGRAVE`, `GRAVERING`, `ETCH`, `SCORE`, `RIDS`, `MARKING`, `RASTER`) and kept bend lines onto the `CUT` layer without warning, so a laser could cut through engraving or bend lines. Engraving and kept bend lines now stay on their own layers (with bend lines dashed and press-brake notes kept off the cut layer). Inspect any previously cleaned DXF files that contained engraving or bend layers before cutting.
- **EXTEND on open polylines starting or ending with an arc (earlier versions, including beta.38).** `EXTEND` treated an open polyline's end arc as a straight chord, rejecting boundaries on the continued circle and distorting the arc's radius and center when a boundary crossed the chord. `EXTEND` now extends along the arc's true circle. Check open polylines with arc ends that you extended with earlier versions.
- **Decimal commas such as `80,5` at single-number prompts on the command line (earlier versions, including beta.38).** When typing a number with a comma at steps that expect one number (such as `RECTANG` Dimensions, `OFFSET`, `FILLET`, `CHAMFER`, `LENGTHEN`, or `TEXT` height), or typing a pair with a space such as `95,5, 52,25`, Desk2D could read it as coordinates and draw a wrong rectangle (for example `95 × 5`) or use the wrong distance without warning. The one-time comma dialog now defaults to **Decimal mark (12,5)**, and when **Separates x and y** is selected, a comma-pair at a single-number step is refused with a short hint instead of guessing. Check rectangles and dimensions entered with commas on the command line in earlier versions.

Also fixed from beta.38's known issues and earlier versions:

- **REVERSE on splines from DWG/DXF** now keeps the exact curve shape instead of shifting uneven-knot splines (check splines you reversed in drawings from DWG/DXF).
- **OVERKILL and Geometry Doctor** no longer delete or alter hidden objects or replace a visible line with a hidden one (if you ran them with hidden objects or layers turned off, unhide and verify).
- **Architectural Floor Plan (mm) / `Studio_FloorPlan` sample** is now drawn in real millimetres instead of 10× too small (already-saved drawings from the old sample are not changed).
- **Blocks with repeated attribute names** now keep all values through open, edit, field removal (`BEDIT`/`BATTMAN`), and save without mixing up or shifting the wrong field.
- **COUNT and Parts List (BOM)** respect block clip boundaries at every nesting level (including stretched dynamic blocks) with one shared grouping rule, **opened `.dwg` sheets** show the file's real name instead of `Imported_DXF`, and **editing a dimension badge** directly on a constrained figure keeps the figure's origin in place.
- **CNC / CAM and 2D Nesting sheet exports** keep stable sheet numbering regardless of draw order, convert stored sheet origins and kerf/array/cut-list lengths when units change, refuse stale sheet corners after edits without a frame, keep copied sheets and parts intact, skip engraving and marking layers (`ENGRAVE`, `BEND`, `SCORE`, etc.) unless explicitly selected, and block any sheet-zeroed export whose cut falls outside the sheet or whose origin is uncertain (offering to export in the drawing's own coordinates).
- **Linked images with matching filenames in different folders** are disambiguated by visible folder path instead of filling the wrong image.
- **2D Nesting with several sheets** now exports every sheet (one DXF per sheet in a ZIP by default) instead of writing only sheet 1, and checks for duplicates, open contours and title blocks before cutting.
- **Polylines with arcs (`AREA`, `LIST`, Properties, hatches, BOM, nesting)** now use the exact arc formula instead of straight chords (~0.16 % too small before), **Text to Lines (`TXTEXP`)** engraves accented capitals and lower-case letters at the exact on-screen width, and **Path Array (`ARRAYPATH`)** on closed paths places all `N` items evenly from the source without a hidden double copy.

## Known issues (to be fixed in the next beta)

- **"Unsaved work" can offer changes you already undid (new in beta.39).** If you open a drawing, draw something, undo it and then reload the page or close the drawing tab, Desk2D can offer the undone version under **Unsaved work**. Your saved file is not changed, and the offer does not appear after saving. **Workaround:** Choose **Discard** (if you already chose **Restore**, undo or delete the change, or reopen the file).
- **Dashed lines in scaled symbols when opening a DXF or DWG file (new in beta.39).** When Desk2D opens a DXF or DWG file (including files from other CAD programs), dashed lines inside scaled symbols (for example a door swing arc in a 1:50 plan) are shown too long, so a door arc can look cut short; a PDF exported from that reopened DXF or DWG shows the same long dashes. The saved DXF or DWG file is right in other CAD programs, and drawing geometry, dimensions, `.f2d` files, and PDFs exported from `.f2d` are unaffected. **Workaround:** Keep working in the `.f2d` file.
- **F1 Help search for `SPLITPARTS` (new in beta.39).** Searching for `SPLITPARTS` in F1 Help suggests the wrong tool. **Workaround:** Type `SPLITPARTS` on the command line or open **Split Parts** from the **Output** tab (with Preview features enabled).
- **Save before you close the installed Windows app.** The installed Windows app can close without asking you to save, and the last few seconds of work can be lost. Earlier changes are offered under **Unsaved work** the next time you start. The browser edition is not affected. **Workaround:** Press `Ctrl+S` before you close.
- **Mirrored or skewed `IMAGE` entities in DXF/DWG files (also in beta.38).** Mirrored or skewed `IMAGE` entities are skipped on open with the unsupported-entity notice (same as in beta.38) rather than flipped on save; rotated and non-square-pixel orthogonal images open and save with their exact vectors.
- **`TRIM` in the middle of a dimensioned line (also in beta.38).** Trimming out the middle of a line can leave its dimension showing the shortened piece (for example `30 mm` instead of `100 mm`). **Workaround:** Check and re-place dimensions after using `TRIM` on the middle of a line.
- **CNC / CAM (Preview) — parts on a remnant or overlapping sheets (also in beta.38).** Parts nested on a remnant sheet or on overlapping sheets can be cut on the wrong side of the line (a whole part counted as a hole). **Workaround:** Check the count of part outlines and holes in CAM Studio before cutting. If a whole part is shown as a hole, stop, work on a copy, move overlapping sheets apart together with their parts and frames (or put the remnant outline on `DEFPOINTS`), select only the nested parts, check the count again, and generate new compensated toolpaths. Never reuse the old cut file.
- **CNC / CAM (Preview) — saving a nest or toolpath as DXF/DWG and reopening (also in beta.38).** Saving a nested drawing or cutter toolpath as DXF or DWG and reopening it can cause originals to be cut along with the sheets and lose cutter width and material. **Workaround:** Save a working copy as `.f2d` first while the nested sheets are still registered, and use that `.f2d` for per-sheet CNC exports. If you opened a DXF or DWG and the sheets are missing from the count, return to the original `.f2d` — saving the reopened DXF or DWG as `.f2d` does not bring the sheets back.
- **CNC / CAM (Preview) — generating toolpaths before nesting (also in beta.38).** Creating cutter toolpaths before running 2D Nesting can cut a hole in the wrong place (19 mm off in testing). **Workaround:** Run 2D Nesting first and generate CNC toolpaths afterward.
- **`FILLETRAD` on a copied or mirrored fillet (also in beta.38).** Changing the radius of a copied or mirrored fillet also changes the original, and a line on a locked layer can be shortened. **Workaround:** For copies, delete the copied arc and recreate it with `FILLET`. `Ctrl+Z` undoes the change.
- **`IMPORTPOINTS` with an empty first field in tab-separated files (also in beta.38).** When the first field (point number) is empty in a tab-separated file, the coordinates are read shifted. **Workaround:** Fill in the point number, or use semicolons instead of tabs.
- **Copying from an inch drawing to a mm drawing (also in beta.38).** The part gets the right size, but dimension text can show the wrong unit and value (including in PDF), and the next `GEAR` with the same parameters can come out 25.4 times too large. **Workaround:** Delete the dimension and place it again; copy the first gear instead of creating a new one.
- **Laser Studio (Preview) — outer edge made of loose lines with small gaps (also in beta.38).** If a part's outer edge consists of loose lines with small gaps, Laser Studio can route the outer edge to `SCORE` (scribing) instead of `CUT`, even though the status says ready. **Workaround:** Close and join the outer edge into one closed contour first (for example with `FILLET` radius `0` and `JOIN`), and check that the outer edge shows as cut and that the reported size matches the whole part before saving the file.

## Downloads

- **Windows x64 Installer (NSIS `.exe`, Ed25519-signed updater):** `Desk2D-v1.0.0-beta.39-win-x64-setup.exe` (also available as `.msi`)
- **Windows x64 Portable ZIP (zero install):** `Desk2D-v1.0.0-beta.39-win-x64.zip`
- **macOS Universal (`.dmg` — Apple Silicon + Intel) & Linux (`.deb` / `.AppImage`):** `Desk2D-v1.0.0-beta.39-macos.dmg`, `Desk2D-v1.0.0-beta.39-linux-amd64.deb`, `Desk2D-v1.0.0-beta.39-linux-x86_64.AppImage`
- **Browser Edition (Windows, macOS, Linux — Chromium browsers):** [https://desk2d.com/app/](https://desk2d.com/app/)

## What’s new

- **Comma on the command line:** Choose in Settings whether `,` separates `x,y` (default) or is the decimal mark. The first time you type `12,5` where one number is expected, a short dialog asks and defaults to **Decimal mark (12,5)**.
- **F1 Help opens on "Buttons & functions":** Lists every tool in Ribbon order with its real button icon, exact place (such as `Home › Modify › Fillet`), a compact Ribbon map, **Show on the Ribbon**, and 33 newly published one-minute command and task videos.
- **Text at true capital height & crisp PDFs:** Text renders and prints at the chosen capital height (ISO 3098) across screen, PDF, SVG, PNG and print; Vector PDF embeds CJK characters on demand, keeps light room fills legible in color and luminance grayscale in monochrome (even with custom CTB/STB plot styles), prints every layout on its own paper in **Export All as PDF** following each sheet's own settings (including after Undo, while drafts closed with Esc stay inside Plot PDF only), keeps your paper/scale choices in Plot PDF, and ignores non-printing `DEFPOINTS` objects when fitting.
- **Everyday drafting upgrades:**
  - **Paste on the cursor (`Ctrl+V`)** with live preview and OSNAP, plus **`PASTEORIG`** for original coordinates.
  - **Double-click edits text** (single text, MText, dimensions, leaders, tables, and block attributes) in one undo step.
  - **Properties multi-edit** changes shared sizes, text heights, dimension styles, block scales, and hatch settings across many objects at once.
  - **Unsaved work recovery** now appears first on the Start card (backed by IndexedDB for crash safety).
  - **SVG import** shows physical size in mm (or inches) before inserting and preserves smooth circular arcs instead of 12-segment chords.
  - **Curves & editing:** `EXPLODE` opens blocks one level at a time; `ZOOM Object` / `ZOOM Previous`; `TRIM`, `BREAK`, and `JOIN` support ellipses and splines, and `LENGTHEN` supports open polylines (keeping end-arc center and radius); `BOUNDARY` keeps true circular arcs; `DIMRADIUS`/`DIMDIAMETER`/`DIMARC` measure rounded polyline corners; `CENTERLINE` draws true angle bisectors; `OOPS` restores the entire latest `ERASE`.
  - **DWG & DXF fidelity:** Preserves title block fields, associative dimension links, associative arrays, groups, XREFs with their own layer colors/linetypes, wire/pipe connections, GD&T frames with Ⓜ/Ⓛ/Ⓢ/Ⓟ, hidden objects, and linked images (with safe non-ASCII paths in DXF/eTransmit) — and warns clearly before saving when a format cannot keep something.
  - **Layers, blocks & Find:** Choose the layer for new dimensions (`DIMLAYER`), rename blocks/layers/styles (`RENAME`), filter layers with `*` and `?`, search block attributes and layouts in Find & Replace (with Whole words only), and see clear locked-layer notices with one-click Unlock.
- **Preview features (off by default):**
  - **Academy Mode** has three views (Pop out by itself / Always / Manually), resizable width, and opens videos in their own window.
  - **Sketch Dimensions (`SKETCHDIM`)** also drive circles, arcs, and angles without pulling corners apart.
  - **CNC / CAM Studio** exports one G-code/DXF/SVG file per nested sheet zeroed at the sheet corner, warns about holes too small for the bit (with one-click separate file for a smaller bit), and warns about blind holes and double paths.
  - **Split Parts** sorts out drawing frames, title blocks, and non-cutting layers using Laser Cleanup's classification.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.39/docs/AI_AGENT_CONNECT.md).

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.39-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.39-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.39-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
