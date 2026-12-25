# Desk2D v1.0.0-beta.38 — Correct numbers in fields and at the cursor, safer DWG saves, nesting exports that cut each part once, and FILLET radius 0

- **Release date** 2026-12-25
- **Channel** Public Beta (v1.0.0-beta.38)
- **License** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

## Important fixes: please check these files

- **SAVEAS on the command line could save the wrong drawing (since 1.0.0-beta.14).** Typing `SAVEAS` or `SA` with more than one drawing open could save another open drawing under the new name, or save nothing. File › Save As… and Ctrl+Shift+S were not affected. If you used `SAVEAS` or `SA` with several drawings open, open the files you saved that way and check that they hold the right drawing.
- **A dialog could work on another tab's drawing (earlier versions).** If a drawing was dropped on the window, opened from Explorer or finished loading while a dialog was open, the dialog then used that drawing: Package & Export wrote it under the first drawing's file name, and Rename Drawing renamed the other tab. If that happened to you, open the files you exported and check them.
- **Block attribute text stayed behind (since v1.0.0).** Attribute text in blocks from DXF or DWG files, such as a room number or a title block field, stayed where it was when you moved, rotated, scaled, mirrored or copied the block, also in the saved file. A drawing already saved like this is not changed when you open it: open the original DXF or DWG again and make the change there, or insert the block again.
- **Saving as DXF or DWG could drop block attribute text (earlier versions).** An attribute whose field is not in the block's definition, common in files from other CAD programs, was left out of the saved file without a word. If you saved such drawings as DXF or DWG, open the original file again and save it with this version.
- **Hatch area could be wrong (since v1.0.0).** The area of a hatch with several pieces or with islands could be wrong or 0 in Properties, LIST, fields and data extraction. If you used such areas, for example in a table or a quote, measure them again.
- **A hatch could lose its hole (since v1.0.0).** Moving, rotating or scaling a hatch together with only some of its boundaries, for example when a hole's boundary was on a locked layer, could fill the hole without a word. Check hatches with holes in drawings where boundaries are on locked, frozen or turned-off layers.
- **Saving as DWG could change the dimension style Standard (earlier versions).** When another dimension style was active, Standard got that style's values, so dimensions in Standard could show other numbers after reopening, for example 200.0 instead of 100. DWG files already saved like this are not repaired: open them and check the dimension style Standard.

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
- **Copy between drawings:** Copy and paste, and XATTACH, between drawings in different units (for example millimetres and inches) keep the real size. Before, the result was 25.4 times too large or too small.
- **PNG previews:** The command-line `preview` command and the MCP drawing preview work again with Microsoft Edge 159 on Windows.
- **DXF for other programs:** A saved DXF contains every dimension style, layer and block it refers to, under names other CAD programs accept, so they no longer reject the whole file.
- **FILLET:** Radius 0 makes rounded corners sharp again, also on a polyline. A new radius replaces the old rounding in one undo step, a line and its fillet arc work as a corner, and the first picked line stays marked while you pick the second.
- **Bolt Holes:** `BOLTHOLES` draws the pitch circle, radial centerlines and main centerlines as on a technical drawing, finds each flange in one selection, and counts only the bolt holes.
- **Files and tabs:** Files that do not open get one compact notice with a next step for each. Opening a file that is already open switches to its tab. New drawings are named in your language, for example Tegning1.f2d in Danish.
- **Smaller fixes:** Laser Clean's close warning counts only unsaved files, QuickCalc closes with a second click or one Esc, the Laser Clean file list fits wide screens, and AI → Laser explains “Hold inner islands via neighbours”.
- **Your language:** Many more prompts, result messages, history lines and studios now appear in all 13 UI languages.
- **Preview features (off by default):** Find Blocks (`FINDBLOCKS`) turns repeated loose geometry, such as exploded blocks in imported files, into one block. Box Maker (`FINGERBOX`) draws the plates of a finger-joint box for laser or CNC. With Preview off, typing a Preview command shows a short notice with “Turn on Preview”. Academy Mode turns off when you close its column and opens the right film for each command.
- **Experimental AI Chat** is included in every installed desktop edition, including Microsoft Store. Enable Show Preview / Experimental Features in Settings and save to show the AI button. The browser and portable ZIP do not include local chat.

Local AI is optional. Your selected provider can receive prompts, images and drawing data. Full Agent also uses the client's own permissions. Read the [setup and permissions guide](https://github.com/owskov/Desk2D/blob/v1.0.0-beta.38/docs/AI_AGENT_CONNECT.md).

## Known issues

All five are also in 1.0.0-beta.37 and will be fixed in the next beta.

- **REVERSE can change the shape of a spline from a DWG or DXF file.** Undo with Ctrl+Z, or use SPLINEDIT → Reverse instead.
- **OVERKILL can delete a visible object and keep a hidden one.** Undo with Ctrl+Z, or run UNISOLATEOBJECTS before OVERKILL.
- **The "Architectural Floor Plan (mm)" template and the Studio_FloorPlan sample are drawn 10 times too small.** They are drawn in centimetres but marked as millimetres. Scale the drawing by 10 before you use its dimensions.
- **A block with two attributes of the same name keeps only one of them when you open the file.** The other value is not shown and is not saved again. Check such blocks in files from other CAD programs.
- **Layouts set up in inches in a DWG or DXF file open at the wrong size.** The frame, title block and text on the sheet, or in some files the viewport, are off by a factor of 25.4, so prints and PDFs of the sheet are wrong too. Saving over the original DXF with Ctrl+S also writes the sheet wrong. Model space is not affected. Until this is fixed, keep your original file and use Save As with a new name.

## Installation (Windows x64)
- [Microsoft Store](https://apps.microsoft.com/detail/9PDX50LBDZB5) manages updates to the Store edition. The Store may still offer an earlier version during rollout.
- **Direct Installer (Auto-Updates):** Download `Desk2D-v1.0.0-beta.38-win-x64-setup.exe`, optionally verify against `.exe.sha256`, and double-click to install.
- **Portable ZIP (No Install):** Download `Desk2D-v1.0.0-beta.38-win-x64.zip`, extract anywhere, and double-click `Desk2D.cmd`.
- **Work PC without admin rights:** Open [https://desk2d.com/app/](https://desk2d.com/app/) in Edge or Chrome and install it as an offline-capable PWA.

## GPL-3.0-or-later Corresponding Source & Feedback
- **Release Source Archive:** `Desk2D-v1.0.0-beta.38-source.zip` (Desk2D source + pinned `@mlightcad/libredwg-web` & GNU LibreDWG upstream sources) + unified `SHA256SUMS.txt`.
- **Browser Edition Source Archive:** [https://desk2d.com/app/source/](https://desk2d.com/app/source/)
- **Bug Reports & Feature Requests:** In-app `⚑ Feedback` (`FEEDBACK`), [https://github.com/owskov/Desk2D/issues](https://github.com/owskov/Desk2D/issues), or [https://desk2d.com/feedback/](https://desk2d.com/feedback/)
