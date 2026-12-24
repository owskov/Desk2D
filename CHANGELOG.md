# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Insert › Find Blocks (FINDBLOCKS, Preview) turns repeated loose geometry into blocks, for example the exploded blocks in imported DXF and DWG files. Select one copy, and Desk2D finds every exact copy that is moved or rotated, but not mirrored or scaled. The copies are highlighted, and you confirm the block name before they become inserts of one new block. One Undo reverts the conversion. When no copies are found, Desk2D says why and offers a larger tolerance.
- Preview: Box Maker (`FINGERBOX`, Output → CNC, Laser & Nesting) generates the 5 or 6 plates of a finger-joint box for laser or CNC from inside or outside size, material thickness, kerf and finger width. The dialog shows a live preview and the outside and inside sizes. Invalid values get a message that jumps to the field. The plates are closed, kerf-compensated outlines laid out without overlap, placed on the canvas with a ghost and object snap, and ready for 2D Nesting and DXF export. Placement keeps stamping copies until Done, Enter or Esc, R turns the next copy 90°, and each copy is one Undo step.
- Academy Mode (Preview, off by default): turn it on under Settings → Show Preview / Experimental Features or with View → Academy (ACADEMY). When you start a command from the Ribbon or the command line, a slim column docked beside the drawing (never on top of it) shows that command's short guide video, for example the LINE video for LINE. Commands without a guide of their own show a neutral note. The column shows only the self-hosted poster and title; the video opens on YouTube in your browser when you click it. Fold the column to a slim strip, or close it with ✕ or Esc once no command is running. The command keeps the keyboard and works as before.
- Comma on the command line (Settings): choose whether a comma separates x and y (the default, as before) or is the decimal mark. The first time you type a number with one comma, such as 12,5, where Desk2D waits for one number (radius, height, distance, factor, angle …), a short dialog asks whether you mean the point x=12, y=5 or the number 12.5, shows what each choice does, and continues with your answer; Esc goes back to the command line with the text kept. Where a point is expected (for example the next point of a LINE) nothing is asked. With the decimal mark, 12,5 is a number, also as a direct length after LINE, and points are typed 10,5;20; @ and < work with both choices. Where a point is asked, a value that can only be a coordinate (12,5,0, 1.5,2.5 or @10,5) is that point; where one number is asked it is refused with a hint and kept on the line instead of being guessed, and so is a comma number where only a point fits (100,100 at a center point). The history says how each comma was read. The field at the cursor gives the same result and the same history line as the command line. A single pasted value, such as 12,5 copied from a spreadsheet cell, is read like typed text. Scripts, LISP, AI commands and pasted command lists with several values or lines always read a comma as x,y.
- Sketch dimensions (SKETCHDIM, Preview, off by default) also drive circles, arcs and angles. Click a circle, an arc or a curved polyline segment, choose Radius or Diameter, place the dimension and type the value. Or click two lines, move the mouse into the angle you want and type the angle. Double-click the dimension later to change the value. Both 12,5 and 12.5 work.
- Sketch dimensions: when other dimensions or rules are in the way, the value box names them in plain words, outlines them in red on the drawing and offers Add as driven (Make driven on a placed dimension).

### Changed

- Academy Mode (Preview): a film now opens in its own browser window of about 960 × 600 instead of a new tab, on the web and on the desktop (in the desktop app, the default browser opens a new window when it is a known browser and otherwise opens the address as before). When the browser blocks the window, the film opens in a new tab, and the panel shows the film's address as a link in case nothing opened. Only Desk2D film addresses are opened, and no address is passed through a shell.
- Academy Mode (Preview): the column has three views under "Show the panel:". Pop out by itself (standard) opens the column when a command has a film and folds it to a slim strip when it has none. Always keeps it open, and Manually keeps it folded until you click the strip. The column never pops out under the pointer or while a mouse button is held: it waits as a strip with a ▶ mark and opens once the pointer rests in the drawing, clear of the place it will take (with the pointer on the Ribbon or the command line it waits too). It never takes focus, also not when you click Play, never interrupts a running command, and the drawing stays where it is when it opens or folds. Esc in the drawing with nothing left to cancel now folds the open column instead of turning Academy Mode off; ✕, or Esc inside the column, still closes it.
- Academy Mode (Preview): drag the column's left edge, or use the − and + buttons, or Tab to the edge and press ← or →, to change its width (200–560 px and at most 40 % of the window). The width and the view are remembered, and the drawing does not move sideways.
- Anonymous usage counts (Model 2A) now also count how Academy Mode is used: turned on, the chosen view, popped out, opened by hand, Play and the tab fallback. They are plain counters with no IDs, and the same opt-out in Settings turns them off.
- QuickCalc has one name everywhere: the Home and View buttons, their tooltips, the panel title, the command list and F1 Help all say QuickCalc (in Danish Regnemaskine). CAL, QC, QUICKCALC and Ctrl+8 open it as before.
- Side panels close the same way: every ✕ is the same ✕ and says "Close <panel> (Esc in the panel)" (Properties adds "· Ctrl+1"). Esc in QuickCalc, Layers or Properties closes that panel like its ✕ and its Ribbon button, and a running command and the selection are kept. Right after a mouse click on a button in Layers or Properties (such as a layer's lock), Esc acts on the drawing as before and the panel stays open. Esc in the drawing or on the command line cancels the command and clears the selection, and no longer closes QuickCalc. Esc in a Layers or Properties field first leaves the field. F1 → Shortcuts lists Esc in a side panel and Ctrl+1, and Ctrl+1 also works while the keyboard is in a QuickCalc field.

### Fixed

- **Layers: the current layer can no longer be frozen, and drawing on a hidden layer is announced.** Freezing the current layer in the Layers panel, with `-LAYER` Freeze (also `*`) or with LAYFRZ is refused with a clear message, so new objects can no longer become invisible without a word (before, LAYFRZ even said "Froze layer" while nothing happened). Making a frozen layer current thaws it. When new objects land on a current layer that is turned off or frozen, Desk2D says so on screen once per layer.
- **A received drawing keeps its own layers.** A DXF or DWG with 9 layers opens and saves with 9: Desk2D no longer adds DEFPOINTS when the file did not have it. Nesting creates DEFPOINTS (non-printing) when it places its sheet frames there.
- **New dimensions follow the drawing's own dimension layer.** DIMLINEAR, DIMALIGNED, DIMANGULAR, DIMRADIUS, DIMDIAMETER, DIMARC, DIMORDINATE, DIMCONTINUE, DIMBASELINE and LEADER put a new dimension on the layer where the drawing already keeps its dimensions (for example a customer's own dimension layer), not on DIMENSIONS, and the history names the layer when it is not the current layer.
- **Area and perimeter of polylines with arcs were slightly too small.** Arcs in polylines were measured as many short straight pieces, so a circle drawn as two half arcs with radius 1000 got an area of 3 136 548 instead of 3 141 593 (0.16 % too little), and a slot lost about 0.05 %. Desk2D now measures arc segments with the exact formula in one shared place, and AREA, LIST, Properties, quick measure, hatch and gradient area (also with islands), room tags, fields and formulas, data extraction and parts lists, nesting utilisation, regions and boolean results, and the AI agent all give the same number. A polyline circle now gives the same area as a CIRCLE. Ellipses use the exact area and perimeter, and closed splines are measured to within one part in a hundred million, at any zoom. Hatches read from DXF and DWG files keep their exact area, also after moving, rotating, mirroring or scaling. Values that other programs read from the file are not changed. **Check older work:** areas and perimeters of shapes with arcs that you noted down or used in prices, quotes or parts lists may be a little too small.
- The browser edition no longer carries the names of the AI commands (AI Chat, Connect AI Agent, AI Script) in its code. They were only used to leave those commands out of F1 Help and the history text and never started anything, but the browser edition is built without AI and now holds none of it.
- Block attributes in opened DXF and DWG files: a copy with two attributes of the same name keeps both values when opened and saved (before, only the last one survived). An attribute that has no field in the block is shown on the drawing and can be seen and edited in Properties. A copy that had no attributes in the file shows none and gets no empty attributes when saved, while copies placed in Desk2D keep their default values. Constant fields are read, shown on every copy and saved as constant. Parts List, Find and Replace, Edit Attribute Values (ATTEDIT) and Compare Data use the values the drawing shows. Sync Fields (ATTSYNC) keeps an opened copy's own attributes that have no field, saving keeps the attributes in the order of the file, and the Verify, Preset and Lock position settings of a field are kept. The sync buttons and the field dialog are fully translated. A field whose name looks like a numbered repeat, such as `POS (2)` next to fields named `POS`, keeps its own value and is shown, listed and saved once under its own name.
- Save as DWG keeps a space in a block field name (such as `POS (2)` in a DXF from another program). Before, the space was changed to an underscore without a message.
- **OVERKILL could delete the visible copy and keep the hidden one.** With two equal lines or circles where one was hidden (HIDEOBJECTS, layer off or frozen), OVERKILL said "Removed 1 duplicate." and nothing was left on screen; a visible line overlapping a hidden one was merged into the hidden line. OVERKILL now never deletes, changes or keeps a hidden line, circle, arc, point or polyline in place of a visible one, and its message says how many hidden objects were skipped, in all 13 languages. Two objects only count as duplicates when all their properties match, as for polylines already: colour incl. ACI and truecolor, linetype scale, transparency, plot style, section style, annotative and imported Z. Objects in a group, with a hyperlink, from nesting, CAM, a cut list, an array or a slot, and objects that a constraint, associative dimension or hatch, kerf toolpath, array or FILLET memory refers to are left alone. Geometry Doctor no longer deletes a hidden line lying on a visible polyline edge, and the AI agent overkill check reports the hidden objects it skipped. OVERKILL is also faster on large drawings. **Check older work:** if you ran OVERKILL with hidden objects or layers turned off, turn them back on and check that nothing visible is missing.
- **REVERSE changed the shape of splines from DWG and DXF files.** REVERSE turned only the spline's points around and left its knots and weights as they were. Most splines in DWG and DXF files have uneven knots, so the curve moved without warning (up to 58 mm in the public example drawings) and was saved that way. REVERSE now keeps every spline exactly where it was, open or closed, rational or not, and only turns its direction around; the start becomes the end, and REVERSE twice gives the original spline. SPLINEDIT › Reverse uses the same reversal and is now also exact for closed splines with weights and for splines with extra knots. Sketch rules and dimensions on the spline stay at the same point, the result is the same after saving as DXF, DWG or .f2d, and Undo gives the drawing back. **Check older work:** splines you have reversed with REVERSE in a drawing from DWG or DXF.
- A drawing that does not open is now named on the file card with a reason, whatever its type. An empty, cut-off or renamed DWG or DXF (and a PDF or AI file that cannot be imported) used to show only “Error while opening a file. Send an error report?” without the file name, and several such files shared that one message. Each file now gets its own line, for example “The file is empty” or “The file may be incomplete”, in all 13 UI languages; Report this problem… is still on the card. A DXF saved with a .dwg name now opens as DXF from its contents (as a DWG saved as .dxf already did), and Desk2D drawings, templates and DXF files saved as UTF-16 (Notepad’s “Unicode”) open too. The first save of a DXF read this way goes to a new file, so the original is not overwritten.
- **Title block information was lost when a drawing was saved as DWG.** Title, drawing number, revision and drawn by from Page Setup came back as the file name and empty fields after saving as DWG and opening the file again, and a title block that was switched off came back on. They now survive DWG and DXF, also on several sheets and with long or non-Latin text, together with the sheet's print settings (scale, black and white, PDF choices). Other programs now see the title block with its text: each sheet with filled-in fields gets one title block with attributes in the file, which Desk2D recognises as its own when the file is opened again, so the sheet never gets two. A sheet with its own title block gets nothing added, and before saving Desk2D names the fields other programs will not show. A title Desk2D filled in by itself (the file name) never adds a title block, also after Save As or renaming.
- PDF, print and Publish PDF no longer print Desk2D's own title block on top of a customer's. A sheet from a DXF or DWG that already has content where Desk2D's title block goes (usually the customer's own title block) starts with Desk2D's turned off; empty sheets and Model space keep it. The PDF dialog and Publish PDF say why, can turn it on and off, and keep the choice with the drawing, so both give the same result. Desk2D's title block is printed in the app language instead of always in English. When the drawing has several sheets, the PDF dialog offers All sheets in one PDF →, which opens Publish PDF. Batch PDF's Include Title Block now takes effect (unticked, no Desk2D title block), and with shared paper settings a sheet drawn on its own paper keeps its paper size and orientation, so nothing on it is cut off. In Chinese, the PDF embeds the font for the title block's labels even when the drawing itself has no Chinese text, so every recipient can read them.
- Opening a DXF or DWG now says in one line in the command history what reading it replaced, and with what: linetypes Desk2D does not have (for example GAS_LINE or ZIGZAG became CONTINUOUS), SOLID, TRACE and 3DFACE objects that became solid-fill hatches, polyface meshes that became polylines, and hatch patterns Desk2D does not have. It counts the layers and objects, and says that saving writes them this way. Nothing is said when nothing was replaced. Attach Xref, pasting DXF text, adding drawings to a sheet set and the batch studios (Laser Cleanup, Engrave File Name, AI to Laser, Nesting, Split Parts) say the same; Split Parts now also shows the other notes from reading a file. The line is in all 13 languages.
- A DWG with ISO linetypes such as ACAD_ISO02W100 opens with dashed lines, as the same drawing does from DXF, instead of continuous lines.
- PNG previews (the command-line `preview` command and MCP `cad_render_preview`) work again with Microsoft Edge 159 on Windows. On some PCs Edge hands the screenshot over to a new process, and the preview then failed every time; Desk2D now waits for that process and removes it and its temporary folder afterwards.
- Save As from the command line (SAVEAS or SA) now always saves the drawing you are working in. Since 1.0.0-beta.14 it could save another open drawing under the new name without a warning, if Save As had been opened for that drawing earlier (even if it was cancelled), or save nothing and say "The drawing was closed" although it was open. File › Save As… and Ctrl+Shift+S were not affected. If you have used SAVEAS or SA since 1.0.0-beta.14 with more than one drawing open, open the files you saved that way and check that they hold the right drawing. That message now only appears when the drawing really was closed.
- Academy Mode (Preview) and AI script help in the Script Console (AISCRIPT, desktop Preview) are now in all 13 UI languages, not only English and Danish. The texts name the buttons as each language shows them (for example View → Academy, Run, Edit, Discard), and the Script Console selection line uses singular and plural correctly ("1 selected object", "3 selected objects").
- The F1 Help guide for Academy Mode (Preview) is now in all 13 languages too, and the Settings description says what Esc does: Esc in the drawing folds the column (with Always it stays open); ✕, or Esc inside the column, turns Academy Mode off.
- Number fields keep an `aria-invalid` state set by their dialog, so screen readers announce invalid values.
- Dialog placement on the canvas shows "‹ Back to dialog" and its messages in the UI language.
- The command history lines of the Insert, Power Edit, Output and Preview tools (sheets and publishing, xrefs and styles, blocks and symbols, selection tools, CAM, laser cleanup, data links and placement) are shown in every UI language with real singular and plural forms instead of English or "object(s)" forms. The DXF Laser Cleanup studio and the Sheets Publish button show their counts, warnings and buttons in the UI language.
- FILLET with radius 0 on a corner that is already rounded removes the old fillet arc (also arcs left behind by an earlier re-round of that corner) and extends both lines to the sharp corner, in one undo step. FILLET Polyline with radius 0 makes every rounded (tangent fillet) corner of the polyline sharp again instead of reporting that radius 0 is too large; slot ends and other arcs stay.
- FILLET with a new radius on a corner that is already rounded replaces the old fillet arc in one undo step, both between two lines and with the Polyline option, instead of leaving the old arc behind or reporting that the radius is too large. A corner whose new radius does not fit keeps its rounding.
- FILLET on a line and its fillet arc, picked in either order, works on that corner as if both lines were picked: radius 0 makes it sharp and another radius replaces the old rounding, instead of doing nothing, leaving the old arc or turning an arc into a full circle. A line and arc fillet never commits a full-circle arc.
- FILLET adds no undo step when nothing changes (a corner that is already sharp or already has the radius) and says so, and radius 0 on parallel lines says that the lines are parallel instead of that the radius is too large. The new messages are in all 13 languages.
- A layer whose lineweight is Default keeps Default when saved as DWG, instead of becoming 0.25 mm.
- Academy Mode (Preview): closing the column with ✕ or Esc now turns Academy Mode off. View → Academy no longer looks pressed afterwards, and one click on it opens the column again (before, that click turned the mode off).
- Laser Clean: the file list fits its pane on wide screens too. The category columns now follow the width of the list, not of the window, so at 1366–2560 px the list needs no sideways scrolling and the file name, status and the row's ✕ stay in view. Tick "Show category columns" to see them.
- 2D Nesting: a DXF, DWG or SVG of the whole drawing no longer makes a laser cut every part twice without warning. Nesting still leaves your originals where they were. After Apply, one click exports the sheets only (DXF). Export on the ribbon or the File menu asks once per nest: Sheets only (recommended) writes a separate `_sheets` file with just the packed parts and no sheet frames or labels, and Whole drawing writes everything as before. A later export with the remembered answer shows a notice with the sheets-only button. The question also comes when the originals were replaced, because the sheet frames would be cut too. Nesting a nested drawing again uses only the originals, never the packed copies. DWG + DXF (Package & Export) offers the same choice and starts on Sheets only. An SVG of a nested drawing has no white page rectangle. Saving as .f2d never asks. Save or Save As in DXF or DWG keeps the whole drawing and shows the sheets-only button once. The command line, scripts, the CLI and AI agents never stop on a question: they write the whole drawing and warn. CNC / CAM Studio starts on "Sheets only (packed parts)" and warns when "All parts" would cut every part twice.
- 2D Nesting: Batch ZIP (DXF, DWG, SVG), All to PDF, Plot PDF, WBLOCK of the whole drawing and the typed DXFOUT, DWGOUT and SVGOUT now ask the same question as Export DXF after nesting, and Publish PDF and Send as ZIP offer the same choice in their window, starting on Sheets only. So no export writes both the originals and the packed copies. Sheets only writes a separate `_sheets` file (in Batch ZIP, one per nested drawing, named in the question when several drawings are exported) and is kept for that nest; Whole drawing applies to that one file, so the next export asks again. Drawings without a nest are exported as before, and .f2d is never asked about. Split Parts on the whole drawing splits the parts on the sheets, as many as ordered, without the originals, sheet frames and labels. Undo of a nest also removes its "Export sheets only" notice. A PDF from the CLI or an AI agent warns like DXF, DWG and SVG do. F1 Help for 2D Nesting explains Sheets only. The Batch Export tabs, footer and result line are now translated in every UI language.
- Command Line with Preview features off: a Preview command or its alias (for example TABLE, GCODE or NESTREMNANT) no longer starts when typed or repeated with Enter. A short notice names the Preview feature and offers "Turn on Preview", which turns Preview on and then starts the command in one click. Core commands and aliases are unchanged (when a Core and a Preview command share an alias, Core wins), the suggestion list still shows only Core commands, and scripts, LISP, MCP and the headless CLI keep running every command. Drawings with objects made by Preview features still open, show and save with Preview off. The notice is shown in all 13 app languages, and the AI, Academy Mode and Sketch Dimensions group names are now translated too.
- A drawing dropped on the window, opened from Explorer or still loading while a dialog was open became the active tab behind the dialog, and the dialog then used it: Package & Export (SAVEGIT, ETRANSMIT, TEMPLATE, DWGOUTMODERN) wrote that other drawing under the first drawing's file name, so saving could overwrite the first drawing's file, and Rename Drawing renamed the other tab. A dialog that belongs to one drawing now keeps working on that drawing, with everything typed into it: its drawing stays the active tab, the other drawing opens in its own tab, and a notice says so. If the dialog's drawing was closed meanwhile, the dialog closes and says that nothing was changed. Rename Drawing typed on the command line renames the tab it was opened on. "Discard & Close" for one tab, Close Others and Close All closes exactly the tabs the question named, also when tabs open or close meanwhile, and discards nothing that was not listed. The Text and Dimension Styles panel shows the active drawing's styles after a tab switch, so "Save & Set Current" no longer copies one drawing's style into another.
- **Hatch area was wrong for hatches with more than one piece or with islands (since v1.0.0).** Properties › Area, LIST, fields, DATAEXTRACTION and table data, and the AI area tools took the first boundary loop and subtracted every other loop from it. Two separate areas in one hatch showed 0 instead of their sum. An island inside a hole was subtracted instead of added: a 100×100 square with a 60×60 hole and a 20×20 island showed 6000 instead of 6800. A hatch whose outer loop was not stored first, which is common in imported DXF and DWG files, could show 0. The area is now the area that is drawn: separate pieces add up, islands on any level count, the order of the loops does not matter, and overlapping loops count as drawn. Gradients and regions show the same net area in Properties and fields. Holes and islands that follow circles and arcs are measured on the drawn outline, within 0.2 % of the exact area. **Check older work:** any area you read or copied from a hatch with more than one boundary loop, DATAEXTRACTION exports, and fields that show such an area (Refresh All Fields in the FIELD dialog updates them).
- **An associative hatch could lose its hole without a word (since v1.0.0).** When a hatch was moved, rotated or scaled together with only some of its boundaries, for example Select All and MOVE while the hole's circle was on a locked, frozen or turned-off layer, Desk2D pulled the hole back onto the boundary that stayed behind and then dropped it: the whole area became hatched and the saved drawing changed shape. Moving only the hatch made it jump back to its boundary although the history said it was moved. Now, as in AutoCAD, a hatch you move, rotate, scale or stretch away from a boundary that stays in place keeps the shape you gave it, its holes included, and is no longer associative; the command history says so in every UI language. Moving or editing only the boundaries still drags the hatch along. **Check older work:** hatches with holes in drawings where boundaries are on locked, frozen or turned-off layers and that were moved together with other objects; if a hole is filled, Undo (in the same session) or redraw the hatch.
- AREA › Object accepts a hatch or gradient and gives the same net area as Properties, with the perimeter of all its boundary loops. Before, it said "Object is not a closed boundary" although the prompt offered hatches.
- Academy Mode (Preview) and AI script help in the Script Console (AISCRIPT, desktop Preview) are now in all 13 UI languages, not only English and Danish. The texts name the buttons as each language shows them (for example View → Academy, Run, Edit, Discard), and the Script Console selection line uses singular and plural correctly ("1 selected object", "3 selected objects").
- Collected text fixes in all 13 UI languages: the drawing tab tooltip, the Insert and Annotate ribbon group titles, UNDO, copy/paste, import, export and tab-closing lines with real singular and plural, the engraving placement, the TABLE/TOLERANCE placement prompt and the default table headers, the Nest on Remnant lines, the Sketch Dim Preview line, the Nesting title, quality, sheet presets and "in background" label, the feature group names in Settings, and clearer save messages: a protected original now says that it is not overwritten and that you choose a new name, and the download question names its "Download verified" button next to a new "Not yet" button. The update statistics texts and "What is shared?" now name region, time zone, error type and how often the built-in sample drawings are opened, as sent.
- The remaining command prompts (for example ID, LAYER, XLINE, WIPEOUT, REVCLOUD, the Boolean, CAM, sheet, table and placement tools), the STYLE and DIMSTYLE result messages, the Find "Replace all" message and the prompt at the end of the XATTACH history line are shown in all 13 UI languages. Option lists in a prompt use the same words as the option buttons, followed by the letter to type, for example "[Fase (C)/…]". What you type in answer works exactly as before. A new test fails when a prompt in the code has no translation in a language.
- Ctrl+V on an empty command line while a command waits for an answer (for example the radius of a circle) now pastes the copied text into the command line. Before, Desk2D tried to paste it as drawing objects and showed a paste message.
- Number fields read a decimal comma as a decimal point in every UI language. Typing or pasting 12,5 in Properties, SuperHatch, Block Attributes, CAM Studio, Engrave, AI → Laser, Laser Cleanup, 2D Nesting, Split Parts, Gradient or the BOM text height gave 125 without a word; it now gives 12.5, the same as 12.5. The fields still show a point, keep their arrow-key steps, Enter, Escape, Tab and empty-field behaviour, and no longer show the browser's spinner buttons. By default the command line still reads 12,5 as the point (12,5); see Comma on the command line above.
- FILLET and CHAMFER are easier to use on rectangles and closed polylines: pick two edges of a rectangle or polyline to round or bevel the corner between them, in one undo step (radius 0 makes a rounded corner sharp again). After the Polyline option FILLET waits for the next pick instead of ending. Refusals, such as a radius that is too large, and removed constraints are shown on the canvas instruction as well as in the history. The first Esc after one pick clears only that pick and says that Esc again leaves the command; the second Esc ends it, and ✕ still ends it at once. The instruction moves off a constraint badge before the first click, and opening or closing the Layers panel no longer shifts the drawing. The new texts are in all 13 languages.
- Attribute text in a block from a DXF or DWG file, for example a room number or a title block field, now stays on its block when you move, copy, rotate, scale, mirror, array, align or stretch the block, drag its grip or change its X, Y, angle or scale in Properties. Before, the text stayed in the old place, also in the saved .f2d, DXF and DWG file. Mirrored text stays readable, as with other text. Blocks made in Desk2D are unchanged. A drawing already saved with the text in the wrong place is not changed when you open it: open the original DXF or DWG file again and make the change there, or insert the block again and type its value. Scaling arc text now also scales its distance from the arc.
- Copy and paste between drawings with different units keeps the real size. Objects copied from a millimetre drawing came out 25.4 times too large in an inch drawing (and other unit pairs were wrong by their factor). Paste, Ctrl+V of DXF text from another program and Attach Xref (XATTACH) now convert lengths, text heights, dimensions and their arrows, hatch and linetype scale, blocks with their attributes, and new text and dimension styles to the drawing's units, and the command history says so with the factor, for example "Scaled 1/25.4: millimeters to inches", in all 13 languages. One Undo removes the whole paste. Copies between drawings with the same units are unchanged to the last decimal. When one of the drawings does not declare its units (for example a DXF without $INSUNITS), nothing is converted and the history says why.
- The canvas no longer goes down with "Cannot read properties of null (reading 'startPanX')" when you release the mouse right after moving it on a layout sheet, for example in a quick double click on the title block or a short drag on a busy PC. The sheet pan is now worked out before it is handed to React. Other places that read a changing value at the same late moment (the command-line anchor, the Batch File Studio, the File and tab menus, 2D Nesting imports, Sheets, the Sheet Set, CAM Studio zoom, file associations and the MCP bridge status) now read it first as well.
- PDF, SVG and print now draw every dimension the way the screen does. A radius or diameter dimension with its text outside the circle lost the line from the arrow to the text in the PDF and SVG; the jog of a jogged radius dimension, the DIMJOGLINE zigzag and the DIMINSPECT frame were drawn differently in each output. All outputs now share one calculation for the dimension lines, the jog and the inspection frame, checked against an answer key of every dimension type with the text inside and outside in the PDF's vector data.
- The PDF dialog warns before export when a drawing at a fixed scale would fall off the sheet or under the title block, and offers one-click fixes: turn the sheet, a larger sheet or a smaller scale. It measures the same area the PDF draws into.
- The PDF dialog's pre-export chip names each item to check. Clicking one opens the Pre-Export Check on that item, and "‹ Back to PDF dialog" returns to the PDF dialog with the paper, scale, title block and other choices you made. On another drawing it opens the PDF dialog fresh instead. The new texts are in all 13 languages.
- Saving as DXF or DWG keeps a block attribute whose field is not (or no longer) in the block, with its text, position, height, angle, layer, style and visibility. Such attributes are common in AutoCAD drawings, for example after a block was redefined without ATTSYNC or when AutoCAD saved a multi-line attribute in an older format, and their text was lost without a warning. Opening a DWG file also keeps each attribute's own layer and color.
- A diameter or radius dimension whose text sits at the centre of its circle keeps its side of the circle when a DXF or DWG file is saved again. Before, the second save could move it to the opposite side.
- Saving as DWG keeps the arc symbol ⌒ in texts and attributes. Before, it became "ARC " on the next DWG save, for example in the label of an arc length dimension that DWG turned into lines and text.
- Opening a DWG 2000 or older file keeps the order of a block's attribute fields. Before, the order could change each time the file was opened and saved again.
- Saving as DXF keeps every line of a multi-line attribute value. A DXF or DWG attribute holds one line, so the lines are now saved on one line, separated by spaces, and the save says so; DWG says so before it saves. Before, DXF kept only the first line without a word.
- Drawing commands checked against a list of expected results. PLINE ignores a point on top of the last vertex and says so, as LINE does, instead of adding a zero-length segment. SPLINE ignores a fit point on top of the previous one, so two clicks on one point no longer make a spline. XLINE and RAY no longer draw a horizontal line when the through point is the first point, and say why. ELLIPSE says at once when the axis endpoint is the center. POLYGON with a typed radius has a horizontal bottom edge, so 4 sides give an upright square instead of a diamond, and Circumscribed with a picked point puts the midpoint of an edge on that point. RECTANG no longer reports a fillet or chamfer that was too large to apply. A coordinate with four or more commas, such as 20,5,3,25, is refused instead of quietly becoming the point 20,5. The new messages are in all 13 languages.
- Vector PDF (Plot, Publish PDF, Batch and Package export) now embeds the Chinese, Japanese and Korean characters a drawing uses, so the text reads the same for every recipient, also in viewers and print shops without Asian fonts, where it used to be missing or shown as boxes. Only the used glyphs are embedded (about 0.2 KB per character) with a text layer for search and copy. Positions, widths and Latin-only PDFs are unchanged. The font (Desk2D CJK Sans, an OFL-1.1 subset of Noto Sans CJK covering GB2312, JIS X 0208, kana, common hangul and common traditional characters) is read only when such a drawing is exported. The browser app fetches it from its own address the first time and keeps it offline after that. Before export, Desk2D lists any text with characters the font does not have, or says when the font could not be loaded, and lets you export anyway.
- **The Architectural Floor Plan (mm) sample was ten times too small.** The start drawing Studio_FloorPlan and Drawings… › Architectural Floor Plan (mm) were drawn in centimetres but saved as millimetres, so the 9 × 6 m office measured 900 × 600 mm, a door was 90 mm wide and a 1:50 PDF came out ten times too small. The plan is now in real millimetres: walls, 900 mm doors, windows, furniture, text, dimensions (9000, 5200, 3800, 6000), hatch and start view. The studio's area text now says 27.2 m², which is what AREA gives on the room (it said 27.4 m²). The entrance door now has its opening in the outer wall, and the archive door stands in a 900 mm opening (it was 1250 mm). Both sheets plot at 1:50 (A3 and A4), and new text, hatches and the grid in the plan follow that scale. Plans you already saved from the old sample are not changed.
- 2D Nesting on a messy file: a new "Check before cutting" box in the nesting window says what is wrong before you cut. It counts lines, arcs and circles that are drawn twice, which would be cut twice, and removes them in one click (Overkill on the parts, one Ctrl+Z; as with OVERKILL, a copy that a dimension, hatch or group is linked to is kept and named as still cut twice); the part and hole counts update at once, and a warning next to Export stays while duplicates are left. An outline that does not close is shown with a small picture, its size and the reason in numbers (for example "2 lines overlap by 40 mm" or "2 ends are 0.300 mm apart"), with one click to remove the duplicates or to close gaps up to 1 mm for nesting (the drawing is not changed), or "Show on Drawing", which selects and zooms to it and keeps your nesting settings. The window says when a fix did not close it and when loose discs inside it would be nested as separate parts. A title block or drawing frame, as lines or as a block, is no longer nested as a part without a word: a sure one (named TITLEBLOCK, CARTOUCHE, SCHRIFTFELD …, or a title, stamp or frame name with text or parts inside) is left out with "Nest it as a part", an unsure one (for example a sign on a layer named ROTULO or STEMPEL) stays in with a warning and "Leave it out". JOIN on lines that overlap gives one closed polyline without a double path, a closed polyline with a spike from an old JOIN nests by its real outline, and a click on a checkbox word in Properties (Closed, Bold …) works like a click on the box. The new texts are in all 13 languages.
- **Radius, diameter and arc length dimensions on rounded polyline corners.** DIMRADIUS and DIMDIAMETER answered "Click a Circle or Arc" on the rounded corner of a RECTANG with fillet or a polyline rounded by FILLET, and DIMARC asked for an arc. All three now measure the curved polyline segment under the cursor, also in a block (mirrored or scaled too). The dimension follows the polyline when it is moved, stretched or rounded again with a new radius; when the arc goes away (FILLET radius 0, a straight segment), the dimension stays where it was and shows R?, Ø? or ⌒? instead of a value that no longer exists. A click on a straight segment says that the segment is straight. The result lines of DIMRADIUS and DIMDIAMETER and the DXF save note about arc length dimensions are now shown in the UI language.
- Drawings with hidden objects can be saved as DWG again. Hidden objects are now written to the DWG as hidden, as in DXF, instead of stopping the save until you used Show All or left them out. They stay hidden in the file (in Model, on sheets and inside blocks), AutoCAD shows them again when you unhide them, and Desk2D opens them hidden. This applies to Save, Save As, Save All, DWG export, batch DWG ZIP, Package & Export and WBLOCK.
- A construction line (XLINE) or ray saved as DWG now still crosses the whole drawing. DWG R2000 stores it as an ordinary line, and that line was always 10,000 units long, so in a drawing in large units it shrank to a dot and seemed to be gone after saving.
- An opened DXF or DWG no longer gets Desk2D's standard layers (DIMENSIONS, TEXT, HATCH, CENTER and HIDDEN) that the file did not have, so they are no longer added to the file when you save it. Layer 0 and DEFPOINTS stay. A tool that needs one of these layers creates it when you use it, and the number of layers in the open message now matches the Layers panel. New drawings and templates keep their layers.
- **Laser Clean cut through bend lines that you kept.** With »Bend lines« cleared under Remove, or with the bend layer under Keep layers, the bend lines landed on the cut layer CUT as open contours, so the laser would cut the sheet apart at every bend. Kept bend lines now stay on their own layer (the layer's own name, such as BEND or BUKKELINJER, or BEND for a dashed bend line on layer 0) in After, in the drawing after Apply to Drawing and in the saved DXF (R12 and R2000), in a colour other than the cut colour, so the cutting program can skip that layer. They are no longer counted as cut objects or open contours. An object on a bend layer that is not a straight line (a circle, an arc or a closed shape) is highlighted, and Save and Apply wait until you choose Bend lines — do not cut, or Cut them. The same rule applies to every file in a batch. All new texts are in the 13 languages.
- **Geometry Doctor changed polylines you could not see.** Healing and simplifying (steps 3 and 4) also closed, cleaned and simplified polylines that were hidden with HIDEOBJECTS or lay on a layer turned off or frozen; zero-length hidden objects were deleted, and a visible loose line could be pulled onto the end of a hidden one. Geometry Doctor now never changes or deletes a hidden object in any step, never uses one as the reason to change a visible object, and leaves objects on locked layers alone as before. Its preview and result say how many hidden objects were skipped (the same sentence as OVERKILL), in all 13 languages; nothing is said when none were. Simplify Curves › Whole drawing no longer simplifies hidden polylines either. **Check older work:** if you ran Geometry Doctor or Simplify Curves with hidden objects or layers turned off, turn them back on and check the hidden outlines.
- The Command Line understands more of the command words CAD users type: BH (HATCH), SU (SUBTRACT), IN (INTERSECT), QLEADER and MLD (LEADER), CHPROP and PROPS (PROPERTIES), PAINTER (MATCHPROP), DIMCENTER and DCE (CENTERMARK), JOG (DIMJOGGED), DST and DIMSTY (DIMSTYLE), AP (APPLOAD), IAT (IMAGEATTACH), REGENALL, REA, REDRAW and REDRAWALL (REGEN), DDPTYPE and PTYPE (UNITS, where the point style is), and ISODRAFT and ISOMETRIC (ISOPLANE). SNAP (SN) switches the grid snap like F9, also as SNAP ON or SNAP OFF. Your own shortcuts and LISP commands keep their meaning, also with more typed after them.
- A command word Desk2D does not have, such as DIMEDIT, TEXTEDIT, COLOR, LINETYPE or TILEMODE, now says that it is not available and names the closest thing that does the same (for example: select the text and edit it in Properties), instead of only "Unknown command". ISOCIRCLE and the ELLIPSE option I give the half-axes to use, and RENAME points to Insert › Name Blocks for blocks without a name. Scripts give the same hint.
- Clearer messages when a command cannot start: AUTOCONSTRAINT on an empty drawing says what to draw first, LAYDEL on layer 0 says what to select, and PURGE during a review trace says where to exit it. The UNION, SUBTRACT and INTERSECT buttons and the isometric plane names in the ISOPLANE message are translated in every UI language.
- **Wire and pipe connections were lost in DWG and DXF without a warning.** A wire drawn with Connect Wire (WIRECONNECT) follows its symbol in a .f2d, but after saving as DWG or DXF and opening the file again the wire stayed behind when the symbol moved, a gap opened in the pipe and the wire list was empty. The connections, wire numbers, signal names and the symbols' pins are now kept in the file (as Desk2D data that other CAD programs keep and ignore), for power, control and pipe diagrams. When another program has moved a symbol or redrawn a wire, Desk2D releases that connection on open, keeps the line exactly as drawn and says how many were released. A connection a save cannot keep (for example a symbol that DXF writes as loose geometry) is named with its count before the save, with .f2d as the safe choice. Also fixed: Renumber no longer gives a wire the number a released wire still shows; MIRROR with "erase source" keeps the wire on the mirrored symbol; an edited wire number on the drawing renames the wire in the wire list at once; wires removed together with a deleted or replaced symbol (Create Block, Explode) are named on screen; and DWG and DXF say before saving how many objects lose their Annotative setting.
- **Text in a block inserted with different X and Y scales got the wrong height.** With scale 2,1, a text 2.5 high was shown 3.75 high (the average of the two scales), and EXPLODE, PDF, SVG, PNG and new block attributes saved to DXF and DWG used that height too. Now the height follows the Y scale and the width factor the X scale, seen in the text's own direction, as in AutoCAD: 2.5 high with width factor 2. This also applies to turned, mirrored and nested blocks, to attributes and to MTEXT, which is drawn and exploded as lines of text with a width factor, as AutoCAD does. A hatch in such a block keeps its pattern scale and angle, as AutoCAD's EXPLODE does. Blocks with the same X and Y scale are unchanged.
- **Sheets with an inch Page Setup were opened and saved at the wrong size.** In a DXF or DWG whose sheet is set up in inches (for example ANSI B), the frame, title block, text, blocks, hatches and dimensions on the sheet kept their inch numbers but were read as millimetres, so the frame was 25.4 times too small in a corner of the sheet and text in the PDF was 0.8 pt. The sheet itself became the nearest A size (ANSI B became A3, ANSI D became A1), and saving wrote this into the file. Everything on such a sheet is now converted to millimetres together with the viewports, and the sheet keeps its size: ANSI B, C and D are now paper sizes in Sheets, PDF and print. A dimension on the sheet still shows the same number. A sheet set up in inches on a millimetre drawing (1 in = 25.4 units), whose viewports used to become 25.4 times too large, now opens correctly too. Saving a drawing in inches as DWG now writes its sheets in millimetres too, as DXF does, so the sheet content is no longer 25.4 times too large in other CAD programs. Sheets already in millimetres are unchanged. **Check older work:** a DXF or DWG with such a sheet that was opened in Desk2D 1.0.0-beta.37 or earlier and saved over itself now has an A size and a small frame in a corner of the sheet. Open a copy of the original file if you have one.
- **Find & Replace skipped block attributes and layouts and changed text on locked layers.** It now searches Model and every layout: text, MText, leaders, tables, dimension text and the attributes of each block copy (of two attributes with the same name only the one you chose). Text on a locked layer is listed but never changed, and the panel, the message and the history say how many were left and on which layers, with a Layers button to unlock them. The replacement is used exactly as typed, so `$&` and `$$` no longer turn into other text, and MText format codes such as `\P` stay intact. The count is the number actually changed (text that already reads as the replacement is not counted and makes no Undo step), the message is the same from the Ribbon, Ctrl+F and the FIND command, and one Ctrl+Z takes the whole Replace All back. FIND now also works while a layout is open, a match on another sheet opens that sheet and zooms to it, and the panel keeps what you typed when Layers takes its place on a narrow screen. Text inside block definitions, field expressions and the engineering title block that Print adds are not searched, and the panel says so.
- **Objects on DEFPOINTS or on a layer with Plot off no longer push or shrink the drawing in the PDF.** They never print, but they still set where the drawing sat on the sheet: one DEFPOINTS line far from the part gave an empty PDF at 1:1, a tiny part at Fit to Paper, a sheet warning that asked for the wrong scale and a tiled print of empty pages. Plot, the PDF preview and sheet warning, tiled print, Publish PDF, Batch Export and Send as ZIP now place the drawing by what actually prints: hidden or frozen layers, layers frozen in a viewport, hidden objects and such objects inside blocks (also on layer 0 of a block on such a layer) are left out. The zoom on screen and SVG export are unchanged. When nothing on a sheet prints, Plot and Publish PDF say why and offer Open Layers instead of writing an empty PDF; Batch Export leaves such a sheet out and says so, and Send as ZIP adds no empty PDF. After 2D Nesting, Sheets only fits as before; Plot now shows the Sheets only / Whole drawing choice in its own dialog (as Publish PDF and Send as ZIP do), so the sheet warning and preview measure what will be printed (and say when the page would be empty), and Download writes it without asking again. Export All as PDF names the selected drawings and offers Open Layers as well.
- **Groups and saved layer states were lost when a drawing was saved as DXF or DWG.** GROUP only marked the objects, the file got an empty group list, and after reopening the objects no longer selected together. Saved layer states disappeared without a word. Groups are now written as real groups in DXF and DWG, with name, description, order and whether they can be selected, and they are read back, also from files made by other CAD programs. Unnamed groups are kept as unnamed groups. Saved layer states are kept in DXF, in the format other CAD programs read. DWG files from Desk2D do not hold layer states yet: before such a DWG save, the question names each layer state that the DWG will lack. An object is in one group only in Desk2D: when a file puts an object in several groups, it stays in the largest one, and the command history names the groups that changed. Empty groups are left out and named. A group that a file marks as not selectable keeps that mark in the file, but Desk2D selects it as usual. The note for a DWG opened from another program no longer says that groups are missing.
- Block attributes in opened DXF and DWG files: a copy with two attributes of the same name keeps both values when opened and saved (before, only the last one survived). An attribute that has no field in the block is shown on the drawing and can be seen and edited in Properties. A copy that had no attributes in the file shows none and gets no empty attributes when saved, while copies placed in Desk2D keep their default values. Constant fields are read, shown on every copy and saved as constant. Parts List, Find and Replace, Edit Attribute Values (ATTEDIT) and Compare Data use the values the drawing shows. Sync Fields (ATTSYNC) keeps an opened copy's own attributes that have no field, saving keeps the attributes in the order of the file, and the Verify, Preset and Lock position settings of a field are kept. The sync buttons and the field dialog are fully translated.
- Sketch dimensions (SKETCHDIM, Preview) no longer pull corners apart. An angle on two lines that meet turned the second line about its own middle and left a gap at the corner, a new radius on a fillet arc let go of both lines, and on a polyline the edges next to the dimension changed length. Ends that meet before now still meet after an angle, radius or length change, on lines, arcs and polylines: the second line turns about the corner, a fillet arc keeps touching both lines like a new fillet, a length moves the edges it meets without turning them, an angle moves the edges after the corner along without turning them where their lengths allow it, and edges you did not dimension keep their length where the shape allows it. When a closed shape can only follow by changing such an edge, the command history says so. The meeting ends are joined with Join points rules, so later changes keep them together too. Locked and fixed objects do not move. A value that cannot be met changes nothing and says what to do, in all 13 languages: for example a radius that no longer fits between its lines, also on a polyline. One Undo takes the whole change back.
- **COUNT and the Parts List (BOM) counted too few blocks when blocks lay inside other blocks.** A kitchen island block with 3 stools inside and one loose stool gave "STOOL 1". COUNT now counts the copies at every level, also in rows and columns (MINSERT), mirrored or scaled blocks and anonymous blocks, and shows where they are, for example "STOOL 4 (1 in the drawing, 3 inside other blocks)". Select on such a row picks the loose copies and the blocks that hold the others. The Parts List counts them by default ("Count blocks inside other blocks"): a block that holds others keeps its own row and each block inside it is counted once in its own row, with a column "Inside other blocks", so nothing is counted twice; turn it off for the old list. COUNT, the Parts List, both tables, the CSV and the AI agent count check give the same numbers. Hidden objects follow the same rule as before, also inside blocks: off, frozen or hidden is not counted unless you include objects on hidden layers. Blocks inside external references and blocks drawn on a sheet are not counted, and a block that contains itself through other blocks is reported instead of stopping the count. Large drawings stay fast: the content of each block is counted once and reused.
- Properties no longer comes back by itself when the window gets wider after you closed it at a laptop width such as 1280 px. When you opened it there, it stays open when the window gets wider and narrower again.
- Narrowing the window to 1600 px or less with QuickCalc (or another tool panel, or the Symbol Library) open now gives the same layout as opening it at that width: Layers steps aside until the panel closes, so the drawing keeps its room.
- QuickCalc selects the entry it kept from last time when it opens again, and selects the sum when you press Enter, so typing a new sum replaces it instead of giving "Invalid expression".
- The Layers row buttons (Hide, Freeze, Lock and their opposites), the object count and a few Properties tooltips are now translated in all 13 languages. The command list describes CAL as QuickCalc, and the Danish QuickCalc hint and example use decimal commas.
- Home still fits at 1280 px in Portuguese with wider system fonts (such as on Linux) now that its calculator button shows the full name QuickCalc: Home may narrow its tool rows a little more before it shows scroll buttons.
- QuickCalc: a second click on Home → QuickCalc or View → QuickCalc now closes the panel, and one Esc in any of its fields closes it too (before, the button only opened it and Esc needed two presses). The button no longer looks pressed once QuickCalc is closed, Esc in QuickCalc keeps a running command going, and the calculator keeps what you typed.
- **2D Nesting cut a title block drawn with lines as a part, and cut an edge twice without a word.** A title block or drawing frame drawn as loose lines inside a block (TITLEBLOCK, TITELBLOK, FRAME, BORDER and the other names Check before cutting knows, also nested in another block and with attributes) was nested as an ordinary contour. It is now left out with the same explanation and "Nest it as a part" as one drawn as a polyline; parts drawn as lines in blocks with ordinary names, and a plate lying inside a frame, are still parts. Check before cutting now also counts a line, arc or polyline lying on top of another object's edge, such as a line on a polyline edge (also only partly or the other way round), an arc on the arc of a slot, or the same outline drawn twice with other vertices. Remove duplicates removes such a copy or trims it to what is not on the edge, in one undo step, and never removes what closes an outline, so the shared edge of two neighbouring parts is not reported. A closed loop on a bend or marking layer (BEND, FOLD, SCORE …) outside every part, such as a loose bend circle, is no longer cut as a disc: it is left out with an explanation and can be nested with one click. The new texts are in all 13 languages.
- **Block field values typed on the command line kept only the first word, and ATTEDIT with several copies selected changed one of them without saying which.** After placing a field (Insert › Add Field), the next field typed as `NR=Rum 101` was stored as "Rum": Space ended the line. Now the whole value is kept once you type `=`, also with æøå, ², a second `=` or an empty value, pasted or typed while the drawing has the focus. Space on an empty line still finishes, and Space still runs typed commands elsewhere. ATTEDIT with several copies selected now places the dialog beside the drawing, numbers the copies on the drawing and marks the one being edited. Next, Previous and a list move between them, and the dialog stays open after each save. "All selected copies" (only for copies of the same block) shows fields whose copies differ as "Different values" and keeps them unless you type a new one, and says so before saving. Each save is one undo step. With nothing selected, the dialog offers Pick a Block on the Drawing.
- **Keys went missing after a click in a panel.** After a mouse click on a button or a dropdown in the Layers panel (☀, ❄, lock, isolate, linetype), the Symbol Library, Properties, Academy, the status bar (GRID, SNAP, Model/Layout), the command line's history button or the Ribbon's Current Layer list, the next keys stayed there: LINE + Enter clicked the button again (a layer turned back on without a message), letters changed the dropdown, and typed x,y while placing a symbol vanished, so nothing was placed. Now the keys go to the command line, and Enter and Space answer or repeat the command, as after a Ribbon click. A keyboard user who moves to a button with Tab still presses it with Enter or Space, and a letter or position typed there goes to the command line. Fields, lists and dialogs keep their keys.
- Placing a symbol or an INSERT block: typed points such as 0,0, 100,50 and @15,0 (from the last copy) place a copy at once. R rotates and F flips while nothing has been typed, also with the command line focused, and R or F followed at once by a position, or by Enter, keeps placing. Enter or Space on the symbol's own tile (with the keyboard) ends placing. An entry that is not a point, such as 50, now says why and how to type a point, and placing goes on.

### Changed

- Saving as DWG keeps linear, aligned, angular, radius, diameter and ordinate dimensions as real dimensions. Desk2D, AutoCAD and other CAD programs open them as dimensions you can edit, instead of loose lines and text. Arc length and jogged dimensions, and dimensions with breaks or an inspection frame, still become loose lines in DWG, and the save notice now names them.
- The first time you save a drawing as DWG with Ctrl+S, Save or Save As, and DWG would turn some of it into loose lines or leave out Desk2D data, Desk2D asks once for that drawing: Save as DWG, or also save a .f2d (recommended). The question names what is lost, also viewports on the sheets that other CAD programs will not show. After you answer, Ctrl+S updates the DWG file Desk2D saved the drawing to; a DWG you opened is never overwritten, so its first save goes to a new file. The command line, scripts and automatic saves never stop for the question; they write the warning in the command history.
- In a browser that can choose where to save, Ctrl+S on a DWG that loses content now opens the file picker and saves a new copy, as on the desktop, instead of downloading it. Every browser download, with or without loss, now says that the file is in the browser's downloads folder.
- A DWG you open is never overwritten, in the browser or on the desktop, also a DWG 2000 (R2000) file: Desk2D does not keep everything another program stores in a DWG. The first Ctrl+S saves to a new file, the tab then shows that file, and the next Ctrl+S updates it. Before, the desktop app updated an R2000 DWG in place, and in a browser with a file picker a DWG 2004 or later that lost nothing Desk2D shows could replace the original. The first DWG save says once that the new file has what you see in Desk2D but not some AutoCAD data, such as groups, named views and styles, and names what was left out when the file was opened: images, PDF underlays, shapes, 3D objects and other objects, and tables that became lines and text.
- DWG keeps the exact colors you choose in Desk2D. DWG R2000 has only 255 indexed colors, so other CAD programs show the nearest one, and Desk2D now stores the exact color next to it. A drawing made in Desk2D reopens with its own colors, its color is no longer a loss, the tab loses its * and Ctrl+S saves straight to the file. A color changed in another program wins. True colors in a DWG from another program still count as a loss for the programs that read the file, so Ctrl+S saves a new copy there, and the notice says once per drawing that other programs show the nearest color.
- Bolt Holes (BOLTHOLES, Annotate) draws a bolt pattern as on a technical drawing: with Both, the pitch circle through the hole centers, one radial centerline through each hole a little past its edge, and a horizontal and a vertical main centerline through the center, past the pattern and its outline. No hole gets a cross of its own, a hole on a main centerline shares that line, and a second run adds nothing. Center marks, and holes without a valid pitch circle, still get a plain cross on each hole. Several patterns in one selection, for example two flanges with bores side by side, each get their own pitch circle and centerlines, and a pitch circle drawn earlier is no longer counted as a hole. Center marks counts the bolt holes, not the bore and outline in the middle, which still get their mark. The command description in F1 Help says what the tool draws. Bolt Holes has its own Ribbon icon: a pitch circle with small holes.
- Sketch dimensions: Esc in the value box goes back to picking an object; Esc again ends the tool.
- Files that cannot be opened: one card lists every file from the latest open with the next step for each, and it always offers the same actions in the same order (Open another file… · Report this problem… for a damaged drawing · Close). The technical reason sits on the line itself, so the extra Technical details button is gone. A new open closes the earlier card and says so on the command line, Esc on the drawing no longer closes it unannounced, and the card keeps Show all after the report form. Its texts are in all 13 UI languages.

## [1.0.0-beta.37] - 2026-12-24

1.0.0-beta.36 was stopped before it was published. Its changes (listed under 1.0.0-beta.36 below) ship in this release.

### Added

- Home › Floor Plan group in Core: Wall (MLINE), Door/Window, Wall Opening and Room Tag are one click away on the Home tab, and the wall, opening, room tag and placement tools speak the app language.
- Room Tag (ROOMTAG) finds a room across its door openings, whether the opening is a gap between wall lines, an MLINE gap or a Wall Opening cut. Openings up to 1200 mm are closed along the wall face (Opening width… / W changes it), the area stops at the wall face, the tag also shows the perimeter, and the closed openings are marked in green. When a room cannot be closed, the gap or the open wall ends are marked on the drawing with a Zoom button, an open area, a wall band or a column is never tagged, and every Room Tag prompt and message, and the default room name, is shown in the app language.
- Bolt Holes (BOLTHOLES, Annotate): center marks and/or a pitch circle through a hole pattern in one step. Select the holes first or pick them afterwards, choose Both, Center marks or Pitch circle in the preview, and the tool names the hole that is off the circle instead of drawing a wrong pitch circle. One Ctrl+Z undoes it.
- PDF Clip (PDFCLIP) accepts its keywords in the app language, unlocks an underlay on a locked layer with one click and changes page as often as needed before clipping.
- Nest in a remnant (NESTREMNANT, Preview): nest parts inside the outline of a leftover sheet.
- Sketch dimensions (SKETCHDIM, Preview, off by default): driving sketch dimensions on lines and polylines. Click an edge, place the dimension and type the length, and the geometry follows.
- AI script help in the Script Console (AISCRIPT, desktop Preview, off by default): describe a script in your own words, a local AI app on this PC writes it, you check it and click Run. Nothing runs before you click Run, and one Ctrl+Z undoes the whole run. Its texts are in English and Danish for now; the other UI languages show English.
- Academy Mode (Preview, off by default): turn it on under Settings → Show Preview / Experimental Features or with View → Academy (ACADEMY). When you start a command from the Ribbon or the command line, a slim column docked beside the drawing (never on top of it) shows that command's short guide video, for example the LINE video for LINE. Opening, folding or closing the column leaves the drawing where it is on screen. Commands without a guide of their own show a neutral note. The column shows only the self-hosted poster and title; the video opens on YouTube in your browser when you click it. Fold the column to a slim strip, or close it with ✕ or Esc once no command is running. The command keeps the keyboard and works as before. Academy Mode's texts are in English and Danish for now; the other UI languages show English.
- F1 Help lists the published one-minute command videos (MOVE, CHAMFER, EXTEND, OFFSET, COPY and more) and the newer task videos, so searching for a command, also in Danish (for example "flyt", "affasning" or "forlæng"), finds its video. desk2d.com/videos/ lists the command videos too.
- F1 Help and desk2d.com/videos/ list the 64 public task videos (for example a stair railing with DIVIDE, a spur gear for CNC, a fire evacuation plan or System 32 shelf pin holes), with self-hosted posters and desk2d.com/v/ links. Danish search words find them too (for example "gelænder", "tandhjul" or "flugtvejsplan"). Two videos that show Preview tools appear only with Preview features on.
- F1 Help: the working drawing video now lists its related commands (SMARTDIM, LAYOUT and PLOT).
- AI → Laser: new option "Hold inner islands via neighbours" (on by default) holds inner stencil islands through neighbouring islands that are already held. Saved AI → Laser settings without the option keep the beta.35 result.
- Feedback: the report and Technical diagnostics show a copyable one-line client ID (version, build, channel and profile, no user or device ID), and it updates while the dialog is open when a newer build arrives.
- Feedback: after a PDF export Desk2D rarely asks for an optional 👍/👎 on the result, and the feedback form reminds you that an email address is optional.

### Changed

- New drawings are saved as lossless Desk2D files (.f2d) by default, so dimensions and hatches survive the first Ctrl+S. DWG and DXF stay one click away in Save As, opened DWG/DXF files keep their own format, and a default type chosen in Settings is kept. Save As now says when a DWG/DXF copy cannot take over the tab because it would lose objects.
- Paste: Paste from the menu reads the system clipboard, the newer copy wins whether it came from Desk2D or another program, DXF and SVG text can be pasted, and Ctrl+V from another program explains what to do instead. A pasted copy that is already in view keeps the view.
- Opening a file now follows one rule on every path (Open, Ctrl+O, drag and drop, opening from Windows or the installed app, import and a restored version): the first file replaces the untouched start drawing when it is the only tab, like drag and drop already did; otherwise it opens in a new tab.
- Saving as DWG says which objects become loose lines and offers an editable .f2d or DXF copy with one click.
- Opening a file type Desk2D cannot read (for example an IFC export or a ZIP archive) shows one message in the app language with the supported types and "Open another file…", instead of a JSON parser error and an error-report offer.
- PDF plot: Desk2D warns when dimensions would print unreadably small and offers a one-click dimension scale, reads 1:50 as a scale, and the sheet a PDF download saves has its own undo step.
- Desktop: an install whose kind cannot be detected is reported as unknown instead of being treated as the NSIS installer, and it still offers the update as a download.
- Usage statistics: Quick setup and Settings explain once, under "What is shared?", what is sent, and that the server derives the country without storing the IP address.

### Fixed

- The app language now covers many more messages in all 13 UI languages: command runner results, JOIN and nearby edit commands, Undo/Redo history lines, PDF plot lines, CAM Studio (counts in the singular and plural, the whole Cutter option, Bit and Machine selects with their own row), PURGE results and details, save and export messages, hidden-object DWG dialogs, Compare, Laser Clean history, studio and result bar texts, the fixed DWG palette, the damaged-drawing notice and the error-report banner after a failed open, the "Opened" history line, the locked-layer note in Properties, and Quick setup and the usage statistics settings.
- The file studio (BatchFileStudio) shows its save and close texts with the right singular and plural, its feedback button and the DXF reader's unit messages in the app language.
- The Scripts panel's tab hints, example names and the Run LISP / Run JavaScript buttons are shown in the app language.
- F1 Help names the Ribbon tabs, groups, buttons and dialog buttons as they appear in each language, keeps translated guide lines in Core mode, and describes what Skip and Esc keep in Quick setup. Closing Quick setup with Escape keeps the chosen language.
- DXF and DWG: per-dimension DSTYLE overrides are applied on open and kept on save. SVG import keeps tspan lines and inherits the text size from groups.
- Opening a DWG no longer turns X ordinate dimensions into Y ordinates. Before, an X ordinate showed the wrong value, for example "Y=0" instead of "X=100", and saving kept the wrong axis. All earlier versions were affected. Open the original DWG again to get the correct dimensions.
- Ordinate dimensions measure from their own zero point, as in AutoCAD. Before, Desk2D always measured from 0,0, so ordinate dimensions in an opened DXF or DWG could show wrong values, for example "X=666.57" instead of "X=353.38", and saving wrote the wrong value back. Ordinates also follow a rotated UCS, show the distance without a minus sign, and keep their value when you move, copy, rotate or mirror them (scaling scales the value). Ordinates you place with a 2D UCS measure from the UCS origin. Files already saved by an earlier version measure from 0,0: open the original file again, or place those ordinates again with the 2D UCS on the zero point.
- Opening a DWG in the 2004 format or later no longer turns layers with a standard (indexed) color white. Before, such layers lost their color, and saving the drawing as DWG or DXF wrote them as white (color 7). Open the original DWG again to get the right layer colors.
- Imported circles, ellipses and splines stay smooth when zoomed in, and fit-point spline loops close.
- Laser Clean and AI → Laser: AI → Laser stays responsive on one hole with many islands (bridges are found in a worker, with Cancel, and the result is unchanged), Laser Clean says what it leaves after Apply to Drawing and selects it, says when islands are still loose, and no longer asks to enable bridges, Repair self-X or Merge that are already on. A repeated ⚠ in the result bar is shown once.
- With "Hold inner islands via neighbours" off, AI → Laser reports the right number of bridged islands in the dialog, the note, the command summary and the ZIP report. The cut geometry is unchanged.
- The error report form names the attached Desk2D .f2d copy.
- The status bar shows a focused layout tab in full.
- "Start blank next time" next to the drawing tabs explains what it does, confirms the choice and offers "Keep the sample" to undo it, in all 13 UI languages.
- WebKit (Safari, macOS): the Nesting hardware probe no longer creates an unused WebGL context.

### Security

- The developer test runner Vitest is upgraded from 3.2 to 5.1. This removes two critical and one moderate `npm audit` advisory in development-only dependencies (tinypool, @vitest/mocker). The app and its runtime dependencies are unchanged.

## [1.0.0-beta.36] - 2026-12-23 [NOT RELEASED]

Stopped before it was published. These changes ship in 1.0.0-beta.37.

### Changed

- Release and CI macOS jobs run on the standard Intel runner and still build the Universal app. Apple Silicon checks run in a separate, non-blocking workflow, and the runner diagnostics explain GitHub capacity cancellations and runners lost mid-job.

### Fixed

- ROTATE Reference measures the reference angle from two picks with object snap, offers precise line angles, tells polar tracking apart and keeps the preview and polar guide visible and aligned with the typed target. Typed references are protected, and text that is neither degrees nor a choice in the reference picks reports "Invalid input".
- MOVE, COPY, SCALE, MIRROR and ROTATE show their select step, prompts, choices and results in Danish in the Danish UI. ROTATE and SCALE accept K/Kopi, and MIRROR accepts J/Ja and N/Nej and reports any other answer instead of treating it as No.
- A click at the SCALE Reference length step measures the reference length from the base point instead of ending the command.
- On narrow desktops (1000–1260 px) with many layout tabs, the status controls stay in view and only the layout tab strip scrolls. Escape in a reopened Quick setup returns focus to the Welcome button, and a focused Home scroll button pages with the arrow keys.
- The CLI PNG preview accepts a finished image when headless Chrome hangs, retries once and reports why rasterization failed instead of claiming that no browser was found.
- Test lab: the symbol library workflow stays valid at 1280 and 1920 px, and symbol deletion is deterministic.

## [1.0.0-beta.35] - 2026-12-22

### Changed

- Extended usage statistics (active minutes, return visits and milestones, with no user or device IDs) are on by default together with the basic usage counts. One click in Quick setup or Settings turns both off and clears local counters and unsent reports, and a saved refusal is kept. Optional purpose and industry answers are sent only when you save them.

### Fixed

- DWG save notices name the layers and objects whose colors change, with their colors before and after, also when Save All writes several DWG files, and a long notice grows instead of scrolling.
- FILLET asks for each pick in the same words, explains a valid radius, accepts a decimal comma and shows its prompts, options and RESTORECORNER texts in Danish. A typed command ends the repeating FILLET.
- The tab is marked unsaved when grid or snap spacing, units or other drawing settings change, and the mark clears when Undo or Redo return to the saved drawing or a browser download is confirmed.
- Remaining English help steps, LINE and ZOOM prompts and panel texts are translated, and translated texts no longer show raw HTML entities.
- The status bar stays on one line at 1280 px in every language.
- A horizontal mouse wheel or touchpad swipe no longer navigates the app back and reloads it.

## [1.0.0-beta.34] - 2026-12-22

### Fixed

- LIST shows the newest report in full, supports selection after it starts and cancels a pending grip placement. LIST and DWGCOMPARE messages are shown in Danish.
- The Array and Polar Array panel blocks empty fields and a 1×1 rectangular array, closes on the first Esc, keeps the polar centre controls and snap labels readable and translates its undo entries.
- PDFCLIP lets you pick a selectable underlay after it starts, explains locked underlays, tells clip targets apart, shows cropped boundaries, keeps undo and redo and shows its flow in Danish.
- The WIREREPORT wire list sits beside the live drawing, outlines the active wire, names wire terminals, shows properties for several selected wires and is shown in Danish.
- Distance, duplicate and save receipts and selection guidance appear in the app language, and file notices and results stay clear of the drawing and the command history.
- The relay coil symbol no longer carries a fixed "K1" text.
- Drawing units open from the status bar and Output, QuickCalc shows lengths with their unit and accepts unit suffixes, and UNITS explains that changing units does not scale the drawing.
- In narrower windows the top bar uses short labels and hides the Desk2D logo at 1280 px, and Home and Annotate tools fit across desktop widths with visible keyboard focus.

## [1.0.0-beta.33] - 2026-12-22

### Added

- Turkish (Türkçe) and Simplified Chinese (简体中文) app languages with the full interface and F1 Help. Choose them in Settings or with LANGUAGE. The command line waits for an active input method, such as Pinyin, to finish before Enter, Space and the arrow keys act.

### Fixed

- The DWG palette notice explains that DWG has 256 fixed colors and names the layers and the number of objects whose colors change, in the notice, the command history and batch summaries.
- Direct DWG export warns about a pending block edit, and a tab copy made during block editing explains that the pending edit is not included.
- Rejected drawing files are explained, drawing errors are dismissed when idle, and the report dialog opens in the app language after a failed open.
- A mouse drag from an empty spot in Power Edit picks (REVERSE, TCASE, BURST, SPLINEDIT and others) selects by Window or Crossing. Typing ALL in SUBTRACT keeps the base you picked first.
- DIMARC labels, the arc-length symbol and manual gaps stay clear and readable in the drawing, SVG, PDF, DXF and DWG, also after reopening.
- More Danish texts in block, DWG, DXF, export and feedback messages, and the top bar no longer clips at 1024 px.

## [1.0.0-beta.32] - 2026-12-21

### Fixed

- Saving or exporting a DWG while objects are hidden with HIDEOBJECTS or ISOLATEOBJECTS no longer leaves them out without notice. Desk2D stops first and lets you show all objects, continue with the visible objects only or keep everything in a .f2d file. The status bar shows how many objects are hidden and can show them all again.
- Saving or exporting a DXF copy warns before editable arrays are saved as separate objects. This also applies to Save All, batch export and package export.
- Sheet sets and their PDFs use the drawing layouts instead of geometry from the block editor. Sheet indexes and layout switches stay out of block editing and remain readable on dark layers.
- BOUNDARY shows the picked contour, reports closed and gap-bridged results, clears old gap hints and no longer adds a duplicate closing grip.
- MVIEW shows viewport scales, lets you choose the model centre, matches the preview to the paper and warns when viewport frames overlap.
- Danish messages for BOUNDARY, MVIEW and sheet set workflows.

## [1.0.0-beta.31] - 2026-12-21

### Fixed

- FILLET with radius 0 now reports a sharp corner without suggesting RESTORECORNER when no fillet arc is saved.

## [1.0.0-beta.30] - 2026-12-19

### Fixed

- The first click after resizing now uses the updated drawing view. This prevents a line, circle or grip from landing at the wrong point.
- Starting a command ends an active grip edit. ROTATE uses the typed angle, waits for a reference angle and previews the selected direction.

## [1.0.0-beta.29] - 2026-12-17

### Fixed

- Press Esc once to cancel Radius and clear its selection. You can then change a line’s length without accidentally changing its distance to the circle. The Length / distance prompt identifies a single line or the two objects you selected for a distance.

## [1.0.0-beta.28] - 2026-12-17

### Fixed
- Keep running snaps near the pointer on circles, arcs and donuts. Use 1× OSNAP to pick a center from the rim. Escape clears a pending override.
- Allow point placement through the on-canvas prompt and keep snap labels clear of dynamic input near the top edge.
- Highlight selected geometry and affected vertices during STRETCH and MSTRETCH.
- Protect selected geometry while clearing the command line. Escape finishes repeated copy and placement without leaving the copies selected.
- Choose polar centers and path curves directly on the canvas. Align and Divide are available on Home.
- Trim against a single chosen boundary when adjacent contours would otherwise leave short stubs.
- Preserve slot width on repeat, choose the offset layer, and place center marks on circular features inside blocks.
- Improve DXF annotation defaults, table sizing, room area calculations, clipped image tracing and Fit viewport clearance above drawing titles.
- Carry closed fold and engraving paths with nested parts, clarify preview placement and keep CAM actions within reach.

## [1.0.0-beta.27] - 2026-12-17

### Added
- Optional extended usage statistics in Quick Setup and Settings, including active time, repeat use and outcomes. Industry and purpose are optional, with a separate choice for industry milestones.

### Fixed
- Running OVERKILL on clean geometry no longer reports a rejected command. Empty CUTLIST and IMAGECLIP operations now show next steps.

## [1.0.0-beta.26] - 2026-12-16

### Added
- Interface and help translations for German, Spanish, French, Italian, Dutch, Polish, Portuguese, Swedish and Norwegian. Choose a language from the status bar or with LANGUAGE.
- Image and PDF excerpt review in experimental desktop AI Chat, separate client drafts and guided command demonstrations.

### Fixed
- Fixed the Danish external AI connection dialog, chat layout on smaller screens and zoom changes when reopening panels.
- Kept text undo separate from drawing undo and corrected keyboard selection of command suggestions.
- Matched polygon previews to the chosen edge, added POLY as an alias, and clarified side and point validation.
- Kept polyline segments visible outside the canvas and updated Close after Undo.

## [1.0.0-beta.25] - 2026-12-15

### Fixed

- In the Windows desktop app, Ctrl+S now saves simple edits in more DXF drawings, including files with tables or leaders. Desk2D preserves unchanged records, keeps a backup and checks the result before replacing the file. If it cannot safely preserve the drawing, use Save As to create a copy.

### Changed

- If Microsoft Store does not open, the download page offers a direct Windows installer. Choose English or Danish and use Just for me on a shared PC or Remote Desktop server if permitted.

## [1.0.0-beta.24] - 2026-12-15

### Added

- In the Windows desktop app, Ctrl+S saves a compatible DXF, R2000 DWG or F2D to its original location after checking the opened revision and reading back the proposed drawing. Use Ctrl+Shift+S to choose another name.
- File → Restore previous version opens a local backup in a separate tab. On overwrite, Desk2D keeps earlier versions under your user profile. Cleanup runs on save, with a 30-day window and a configurable space limit of 4 GiB by default.
- If another application changed the file or a backup fails, Desk2D stops the replacement. Use a new name when older formats, unsupported objects or incomplete imports could affect the result. Keep independent backups, especially for shared drawings.

## [1.0.0-beta.23] - 2026-12-15

### Fixed
- DWG export now splits curves over 20,000 vertices into connected pieces so all segments reopen in Desk2D.
- Keep Defpoints non-printing on export so AutoCAD accepts drawings even if this layer was marked printable.
- Fixed DWG files that AutoCAD could reject with 256 or more layers or block records. Hidden layers retain their colors and anonymous blocks keep their references.
- Fixed a DXF save issue that could prevent AutoCAD from opening drawings containing solid fills, including dimension arrows.
- Desk2D now keeps anonymous *X blocks and marks anonymous definitions correctly so AutoCAD can resolve their references.

## [1.0.0-beta.22] - 2026-12-14

### Changed
- In Automatic mode, Desk2D downloads updates in the background when Windows allows it. Click Update and restart or keep working to install when you close Desk2D. Windows may ask for permission. Unsaved changes and other running instances still block installation. Notify and manual modes keep installation under your control.
- After a confirmed Store update from Desk2D, a short message shows the new version and links to the release notes.

## [1.0.0-beta.21] - 2026-12-14

### Fixed
- Opening a large DXF now shows elapsed time and progress through reading, parsing, indexing and first display. File associations, File → Open and drag and drop check available memory where supported and ask before reading a DXF over 1 GiB. Files of 2 GiB or more are refused before allocation. Streamed desktop DXF saves now support files under 2 GiB. Other desktop formats retain the 1 GiB limit.
- Starting with this version, Update and restart requests a Windows restart of the Store app after installation. Install on close does not request a restart. Unsaved changes and other sessions still block installation.

### Changed
- Quick setup now returns on normal startup until explicitly hidden. Home → Welcome reopens it without replacing open drawings. The button pulses until setup is confirmed and respects reduced motion.

## [1.0.0-beta.20] - 2026-12-14

### Added
- Quick setup remembers the opening drawing, theme, language and units for new drawings. Revisit these choices in Settings. Opening a file directly takes priority.
- PowerScale on Home and Power Edit displays the measured distance and drawing units before you enter the true distance. Both POWERSCALE and CALIBRATE use the same preview.
- Pre-Export Check includes Clean & prepare with a preview, duplicate removal, overlap cleanup, optional same-layer line joining and one-step Undo. The MCP prepare_export mode previews by default.

### Fixed
- AREA retains the selected corners and explains how to continue when Enter is pressed too soon.
- Working Drawing now offers part selection and a path to Pre-Export Check when the sheet cannot be created. UNITS focuses the drawing units. Improved narrow-panel controls for spelling and section styles.

### Changed
- Desktop installations include local AI Chat under Settings → Show Preview / Experimental Features. Choose Save Settings to show the AI button. Chat uses your installed AI client. The Microsoft Store edition supports in-app chat without registering a permanent external connection.

## [1.0.0-beta.19] - 2026-12-13

### Added
- Check for Microsoft Store updates from the Store edition of Desk2D. Save open drawings before installing an available update.
- The Working Drawing assistant can suggest a style from up to ten examples, compare model revisions, check annotations and flag small features for detail views. Local templates support Danish or English title blocks, frame weights, notes, dimension layers, arrows, coordinate origins and drafting checks. The desktop agent exposes the same checks through `cad_check_drawing`.
- Smart Dimension on the Annotate ribbon previews editable overall dimensions, hole positions, grouped diameters, centre marks and verified horizontal or vertical symmetry axes for a single flat part.
- Working Drawing on the Annotate ribbon fits one part to a scaled sheet with a frame, title block, optional hole coordinates and a table of recognised slots, arcs and corner clips. Save local sheet profiles and use the same settings through the desktop agent. Folder jobs can export paired DXF and PDF files with a quality report.

### Changed
- Large drawing saves show progress and check for conflicting changes across tabs. Choose a DXF version per export. Windows download links open Microsoft Store directly and offer guidance if installation is blocked.
- The desktop MCP tool `cad_auto_dimension` now defaults to Smart Dimension in individual and batch jobs. Use `planOnly` to check the proposal and warnings before applying it. The tool works in model space with up to 50,000 expanded objects. Centre marks and symmetry axes can be disabled independently.

## [1.0.0-beta.16] - 2026-12-12

### Changed
- **Automatic updates are now the default, and they no longer depend on update statistics:**
  - New installs update automatically on every platform that can update itself (Windows installer, macOS, Linux AppImage and the online app). Updates download in the background and never restart over unsaved edits, an open drawing or another Desk2D window.
  - Automatic and 1-click updates work without anonymous update statistics. The statistics are now a separate checkbox (off by default) in the Update dialog and in Settings, and turning them on or off no longer changes how updates arrive.
  - The Update dialog has two choices, **Automatic (recommended)** and **Ask me first**, plus a manual download link. "Off (manual check only)" is still in Settings.
  - Existing preferences: if you had automatic updates turned off only because they needed statistics, Desk2D now uses Automatic. If you chose 1-click updates while statistics were on, or turned checks off, your choice is kept. You can change it in **Settings → App Updates**.
  - Microsoft Store and MSI installs keep updating through the Store or by download, as before.

### Added
- **Desktop: a downloaded update installs when you close Desk2D.** In automatic mode, an update that could not install right away (because a drawing was open) now installs in the background when you close Desk2D, without reopening it. The Update dialog says so.
- **The window title shows the active drawing and the Desk2D version**, e.g. `Example.dwg — Desk2D v1.0.0-beta.16`, with ` *` while the drawing has unsaved changes. The browser tab of the online app shows the same.

## [1.0.0-beta.15] - 2026-12-12

Publication was cancelled. These changes first shipped in beta.16.

### Fixed
- **Lower memory use when opening, editing and saving large DXF files:**
  - DXF import now streams the file in parts instead of holding the whole text and every group-code pair at once. On a 340 MB real-world DXF, peak memory while opening dropped from ~4.8 GB to ~1.4 GB and opening is about twice as fast.
  - Opening a DXF shows a progress banner with a **Cancel** button (Esc works from the moment the file is chosen, and a Cancel that lands just as reading finishes is still honoured; the banner switches to "Preparing … for display", without Cancel, before the final screen build, so the window never sits frozen showing a Cancel button that no longer works); very large blocks are read in short steps, so the window no longer freezes for seconds before the banner appears. If a drawing needs more memory than the app can use, the import stops with a clear message (close other drawings or restart, then try again) instead of a crashed window.
  - Closing a drawing tab now releases its memory right away; before, a closed drawing's scene index stayed cached, so opening and closing large files a few times ran out of memory. In the desktop app the memory of a closed large drawing is also reclaimed right away (and once more before an import would stop for lack of memory), so re-opening a huge file straight after closing one no longer fails with "too large".
  - Closed drawings are also released after a window resize, a docked-panel change, a "too large to open" message or **Close All**: a few memoized screen handlers kept the screen state from before the close (and with it every drawing open at that moment) alive. After an open was refused as too large, closing all drawings as the message advises left ~2.5 GB in use until restart, and the next large open could be refused again; now the memory is back (~30 MB) within a second in the desktop app.
  - Autosave of huge drawings is written in parts to IndexedDB, and the recovery check no longer loads every stored autosave into memory every 10 seconds (the main cause of the crash after the first edit).
  - Ctrl+A on hundreds of thousands of objects now takes well under a second (was about a minute).
  - Saving files over 32 MiB in the desktop app streams them to disk in 16 MiB parts (no base64 copy, written to a temp file and renamed only when complete), lifting the old 128 MiB save limit to 1 GiB. A ~700 MB DXF that crashed the desktop window on Ctrl+S now saves.
  - The DXF writer and `.f2d` serializer build the file in chunks kept outside the JavaScript heap (byte-identical output), for Ctrl+S, Save As and the tab menu alike. If a drawing is still too large to save in the chosen format, or the file would exceed 1 GiB, a clear message says so (inside the Save As dialog, which stays open so another format can be chosen) and nothing is changed, instead of a crash or a raw "Invalid string length" error. Save As and tab-menu saves now wait for the result: a cancelled or failed save no longer marks the drawing as saved.
  - Editing a huge drawing no longer doubles its memory: the scene index kept for the undo snapshot is dropped once cached indexes exceed a size budget (undo then rebuilds it; ordinary drawings keep fast undo), and the desktop app reclaims unused memory before a large save. A ~750 MB drawing that could not be saved in any format after one edit now saves.
  - A drawing restored from autosave keeps its original file name and format; before, a restored DXF became an untitled `.dwg` tab, and Ctrl+S then wrote a binary DWG.
  - A drawing that has been read but would leave too little memory to show it is refused with the same "too large" message (after the desktop app has tried to free memory), instead of risking the "Out of Memory" page while it is being displayed. A small (up to 32 MB), simple drawing is never refused this way just because other open drawings fill most of the memory (a small file whose nested block references expand to a huge scene still is).
  - Saves that finish after the drawing was edited, or after tabs were closed or reordered, now mark the right tab and only clear its unsaved mark if it was not edited meanwhile (zooming or panning during a long save no longer leaves it marked unsaved; renaming the drawing meanwhile keeps the new name and leaves it marked unsaved). A failed Save As that was already closed shows its error as a notice instead of only in the log, and a late Save As result no longer closes or writes into another dialog (or a Save As reopened for another tab). The drawing-tab menu's Save keeps the file name picked in the desktop Save dialog, as Ctrl+S does (only when it has a drawing extension), and Save As now also takes the name picked there; Save As then suggests the file name the tab was last opened or saved under instead of the drawing's original name.
  - A slow background autosave of a huge drawing (or the recovery copy rewritten after saving another tab) can no longer overwrite a newer recovery copy, or bring back one that was deleted after a save; recovery copies of one window are written in order (without making the last write on closing the window wait for a large earlier one to finish), and an autosave overtaken this way is retried (after a recovery copy scheduled by a save has been stored) so the latest edits still reach the recovery copy. The recovery copy rewritten after a save is also built in time slices and parts, never as one huge string, and a background autosave that started before the save no longer brings the just-saved drawing back as unsaved.
  - Two large imports running at once each keep their own progress banner and Cancel: when the first one finishes, the second one's banner (with its Cancel) comes back instead of disappearing, and Esc cancels the import whose banner is shown.
  - DXF files that end lines with a carriage return only (old Mac style) are read as fast as other DXF files; the streaming reader used to rescan the rest of each 4 MB part for every line (about a minute per part, with Cancel unresponsive).
  - A `.f2d` save or a recovery copy that would be too large for the app to open again (over ~500 million characters: it is read back as one piece of text) is refused like any other too-large save, instead of being written as a file that saves fine but never reopens; for autosave the log says once that the drawing (or the open drawings together) is too large for a recovery copy, and that any earlier recovery copy is older. Measured with a 300 MB synthetic DXF (~447 M characters, 1.1 M objects): its `.f2d` reopens in ~8 s and its recovery copy restores in 11–21 s, in the browser and on the desktop, with a peak heap of ~2.7 GB. A 340 MB real-world DXF (~300 M characters) is well within this.
  - In the desktop app, a streamed save whose page reloads or closes mid-save no longer leaves a temporary file behind (it is removed as soon as the page starts loading again), and a save that did not receive every byte it announced is discarded instead of replacing the file. Only real engine size limits are reported as "too large to save"; other errors keep their own message.

## [1.0.0-beta.14] - 2026-12-12

Publication was cancelled. These changes first shipped in beta.16.

### Fixed
- Windows Save and Save As start in the source folder of each dropped drawing. Desk2D waits for the file write before marking a drawing as saved.
- Overkill recognises matching polyline contours. CAD tools accept coordinate pairs and improve dimension placement.

### Changed
- The Windows x64 setup EXE includes the local AI assistant. The MSI, Store, portable ZIP, browser, macOS and Linux editions retain the standard build.
- Choose which open drawings share a chat. Paste screenshots without a caption, follow live progress, check for missing visual reviews and undo a turn. Confirm a folder path from a message for one request to work on copies.

### Added
- **Desktop AI assistant (Windows setup EXE)** adds Desk2D Only, Web and Full Agent access, one-turn permission choices, named drafting profiles, an opt-in reference library, clickable sources and guided ribbon, command bar and sample demonstrations.
- **Connect a local AI agent (experimental, builds with `VITE_ENABLE_MCP=true` / `VITE_ENABLE_AI=true` only):**
  - **AI Chat** (`AICHAT`) in the desktop side panel uses locally installed Codex, Claude Code and Antigravity clients. Share an open drawing with a connected agent using a one-time code. The panel supports image references, optional folder access, live CAD steps, Stop and Undo.
  - Desktop MCP adds command search, interactive hand-off, sheet nesting, separate DXF part exports, script previews and selection input.
  - The desktop app is its own MCP server: `desk2d --mcp` (no Node.js, port or token). The AI app starts Desk2D; the window opens on the first tool call so the user can watch, or stays hidden with `--silent`. `--workspace <folder>` and `--read-only` limit file access, and existing files are never replaced without `overwrite=true`.
  - New **Connect AI Agent…** entry in the File menu, **AI Agent** button on the Tools tab and `AICONNECT` command (aliases `MCP`, `MCPCONNECT`, `AGENT`): **Connect** adds Desk2D to Claude Code, Claude Desktop, Codex, Antigravity or Cursor with one click (also `desk2d --mcp-connect <claude|claude-desktop|codex|antigravity|cursor>`), by default without Claude Code, Codex or Antigravity asking before every step (`--ask-first` keeps the questions). Settings files are edited as text (comments, key order and unrelated settings stay byte-identical), backed up first, and a file Desk2D cannot edit safely is left untouched; failures carry a stable code and are shown in English or Danish. Every tool is annotated as read-only, drawing edit or file-writing, and one copyable message connects T3 Code, VS Code, Windsurf or another MCP app; includes ready-made example prompts, manual CLI/JSON/TOML snippets and a Help article.
  - Agent-readable setup guide [`docs/AI_AGENT_SETUP.md`](docs/AI_AGENT_SETUP.md): the copyable message points the AI app at it, so the agent can look up the current way to add Desk2D to its own app.
  - A visible Desk2D window now stays open as a normal window when the AI app disconnects; a hidden one closes by itself.
  - Long jobs survive the AI app's time limit: Connect writes `tool_timeout_sec = 600` for Codex (it gives up after 60 s otherwise), `cad_batch` returns after about 40 s (`maxSeconds`) with the arguments for the rest in `data.next`, and a request the AI app cancels stops after the current file (or never starts).
  - Safer settings edits: the Codex table is edited in place (your own keys, comments and sub-tables in it stay) and every edit is proven by parsing the result before anything is written; a lock file and a "did the file change meanwhile?" check stop two programs from overwriting each other; file permissions are kept; a failed Claude Code update puts the old entry back.
  - Safer files: the agent can no longer write `.json` files, a file written without `overwrite=true` is created atomically (never replaces a file that appeared meanwhile), and the window's drawing only counts as saved after a complete save (`.f2d`, or a `.dxf`/`.dwg` without simplifications), so a laser clean-up export or a simplified save keeps the recovery copy.
  - A folder job keeps equal file names from different sub-folders apart across its portions, a pause is not reported as a failure, a batch preview tab the user started working in is never replaced, and nothing more is started (and a folder job stops after its current file) when the AI app disconnects or cancels.
  - Claude Code: an update keeps the entry's environment variables, an entry with other settings of the user's own is left alone with a message, and a failed update says so when the old entry could not be put back. A settings file that is a symbolic link is edited where it lives. Remove says when the "without asking" rule could not be taken out.
  - The Connect dialog opens with the choices an existing connection was made with (hidden window, folder limit, asking first) instead of its defaults, and the folder limit sits with the other choices above the app list.
  - **Copy connection test** lets you check the actual window mode from a new chat. The dialog distinguishes saved settings from a failed check, waits for existing limits before offering setup text, requires a full folder path and adapts example requests to the folder and read-only choice. A failed window check now reports an error.
  - A **Read only** choice in the Connect dialog (and `--mcp-connect <app> --read-only`): the agent may open and look at files but not save or export any. **Update** never drops it without showing so: the dialog opens with the strictest choice of the connected apps, and a row that differs shows what that connection has now.
  - A hidden Desk2D window finishes the step it is working on when the AI app closes (up to two minutes) instead of stopping in the middle of a file; a folder job's preview tab opens in the background while the user works in another drawing; a folder too large to list completely is refused instead of being processed in part.
  - "Use this Desk2D" (an AI app whose entry points at another Desk2D installation) keeps that entry's limits, and the dialog takes the folder limit and "ask first" from the strictest connected app as well. A folder job with sub-folders no longer processes its own earlier results, refuses a folder with a part it may not read, and says at once when the connection is read-only. A file written without `overwrite=true` appears complete or not at all. A resource read shows the drawing as it is in the window now. A window that closes can only fail its own calls.
  - `cad_auto_dimension` also measures holes that lie inside blocks (moved, turned, scaled, nested) and warns about what it cannot measure (a missing block, circles stretched by unequal scale, also of a block inside a block) and about an existing hole callout whose count no longer fits the drawing (`2x ⌀10` with three holes). A folder job recognises its output folder however the path is written (`.`/`..`, relative to the folder limit), and says how many earlier results and file-system links it left out, in every portion's answer. Private files of an interrupted write are cleaned up.
  - An entry that is switched off in the AI app's own settings is no longer shown as "Connected ✓": the row says so and **Update** switches it on (`--mcp-connect-status` reports `"disabled": true`). While the folder limit typed in the dialog cannot be used, the dialog shows no message or lines to copy instead of ones without the limit. `cad_auto_dimension` also sees a hole callout that belongs to a block, reads its count however it is written (`(4x)`, `4 HOLES`, imported formatting codes) and no longer says "already has these dimensions" next to a count that does not fit; `4-<>` is read as a count and a "TYP" callout is left alone. The command lines offered for copying put a folder with characters such as `&`, `;` or `(` in quotes, and a folder limit is stored without a separator at its end. A folder job whose output folder is named through a folder link (junction) to a folder below the listed one no longer processes its own earlier results. A Desk2D window that is closed during the first request of a connection is reported as closed ("call the tool again") instead of as a failed start in a sandbox. Starting an AI app no longer opens a Desk2D window: a start-up question Desk2D does not know (Codex asks `server/discover` in every session) is answered at once instead of being passed to a new window.
  - New agent tools for whole-folder production work: `cad_list_files`, `cad_batch`, `cad_laser_cleanup` (the `LASERCLEAN` engine, cutter-ready DXF), `cad_auto_dimension` (overall size, grouped hole diameters, hole-position chains), `cad_close_drawing` and `cad_app_window` (show / hide the window while working).
  - See [`docs/AI_AGENT_CONNECT.md`](docs/AI_AGENT_CONNECT.md). The standard build keeps local AI disabled.

## [1.0.0-beta.13] - 2026-12-12

Publication was cancelled. These changes first shipped in beta.16.

### Added
- **F1 Help** now shows direct YouTube links with red play icons, tutorial titles and durations even when a guide is collapsed. Videos stay above the steps when the guide opens.
- **Contextual Feedback in tool dialogs (D2D-20261211-C98E74):** a small `⚑ Feedback` button in Nesting Studio, Split Parts, Batch File Studio (AI → Laser Studio, DXF Laser Cleanup, Engrave) and the DWG Compare result panel opens the feedback dialog on top of the tool, showing which tool it is about. The tool stays open with your work intact; the tool name is added to the report title and (privacy-safe, ID/label only) diagnostics. Inside the feedback dialog the tool name follows the dialog's language (e.g. "Feedback on Split Parts" also in Danish UI).
- **Feedback discard guard:** once you have typed a description, an email or added attachments, Esc, a backdrop click or ✕ in the feedback dialog (global and in-tool) ask "Discard your feedback?" with *Keep editing* focused (Esc keeps editing); Cancel still discards at once and an empty dialog closes immediately. While a report is being sent, Esc / backdrop / ✕ wait for the result, and focus then moves to *Back to …*.
- **Feedback returns focus to what opened it:** closing the global Feedback dialog (mouse or keyboard) puts focus back on its trigger — the ⚑ Feedback button or the command line (or the command line when the trigger is gone, e.g. opened from Help). When Feedback was opened or closed with the mouse, typed letters still go to the command line and Enter/Space still repeat the last command instead of re-clicking ⚑.
- **Split Parts studio:** Split Parts opens as a full-workspace studio — parts list, a zoomable/pannable map of the drawing (zoom to the part row you click, zoom to selected, fit all), a close-up of the selected part as drawn with its holes, merge/unmerge, and a resizable split between list and map.
- **Feedback attachments are clearer (D2D-20261211-4F76B5):** the feedback dialog groups the drawing as "Your drawing — 2 versions of the same drawing" (as it looks in Desk2D now, and the untouched original file you opened), offers each tab only its own original (also for Import PDF / Import AI), offers a file that failed to open as a separate opt-in attachment, and recognises the open drawing byte-for-byte when you attach it again instead of attaching it twice. The attachment section is in English and Danish.
- **AI → Laser Studio "Show changes" view:** the After preview now greys out unchanged geometry and highlights only what the cleanup changed (removed double cuts, closed gaps / joined segments, paths moved to SCORE/ENGRAVE, repaired or merged contours, bridge tabs, smoothed curves, remaining warnings), each with its own theme-aware colour, line style and symbol. A legend shows counts per category (click to hide/show), and every line in the change summary zooms Before and After to exactly where it happened (click again for the next spot). Changes are located once per processing run and capped per category, so large .ai files stay fast.

### Fixed
- **Windows default app & updates (D2D-20261211-569F8A, -E87B9C, -93C0E9):**
  - Desk2D now appears in Windows' "Choose a default app" for .dwg and .dxf on every install type: the Microsoft Store package declares .dwg/.dxf, and the MSI installer registers them like the .exe installer (Open with + Default apps, without taking over the default). The "Open CAD Files with Desk2D" dialog explains each step, opens the right Windows Settings page, shows per file type where it opens, and turns green by itself when you come back. An older Store version that cannot offer .dwg/.dxf says so and what to do.
  - Settings → App Updates: "Automatic" is no longer greyed out without a reason — Store installs explain that Microsoft Store updates Desk2D, and the installer versions ask right there about the anonymous update statistics that automatic updates need.
  - The update dialog for Store installs has one clear "Open Microsoft Store" action, readable What's new and consistent buttons.
- **Split Parts no longer shatters a perforated plate into hundreds of parts:**
  - Plate outlines drawn from loose LINE/ARC entities now close when a straight edge line overshoots a corner (a T-junction), so the plate stays one part with all its holes instead of every hole becoming its own part. The same repair applies to Nesting contour extraction. Only the overshoot itself is cut off (also in the split part files and their sizes), so bend, etch or hatch lines that end on an outline do not split the part, stray lines touching an overshoot are ignored, and lines on dimension/centre/hatch/text layers are never used for the repair. Known limits: an exploded dimension drawn on a cutting layer (e.g. layer 0) can still look like an overshooting outline, and two loose lines forming a small closed shape on an overshoot, several parts sharing one long overshooting line, or another line ending exactly at the T-corner, leave the outline open (shown as unused edges).
  - A stacked two-line label (e.g. quantity over material) placed between two parts now stays together on the part it sits closest to, within the text search distance. Separate labels (e.g. two part numbers, also when they share a line with a quantity or material, or labels that sit closer to their own parts than to each other), labels that would give a part a second name, material or thickness, and text inside blocks are left as they were.
  - Merging parts in Split Parts no longer moves another part's label: texts keep the part they had before the merge (the merged parts' texts go to the merged part), so a neighbouring flat bar no longer loses one line of its stacked label (and with it its quantity or thickness) to a larger merged plate. A label no part had (e.g. one centred between two fragments you merge) can still go to the merged part, and texts you assigned by hand still follow your choice.
  - Moving one label onto a part by hand no longer pushes that part's own stacked label to a neighbouring part.
- **Split Parts reports plate outlines that stop just short of closing, and closes them only when you ask:**
  - When the lines of an outline stop a small gap short of closing (at most 0.5 mm, e.g. a corner drawn without snapping), Split Parts now warns on that part ("Outline not closed (gap 0.20 mm) — 1 hole inside is exported as a separate part"), sums it up at the top ("1 part has an open outline"), and marks each gap on the map and in the close-up; **Show** zooms to it. Nothing is changed automatically.
  - **Close gap** on a part, or **Close all gaps** at the top, draws one straight LINE across exactly each reported gap, on the outline's layer. The holes then belong to the plate, the closing lines are part of the drawing and of the exported DXF, and **Undo** in Split Parts (or Ctrl+Z) takes them out again. Names, settings, merges and text links stay with the plate when the gap closes (a hole switched off never switches the plate off). Undo takes out the latest Close and puts back exactly the names, settings, merges and text links from just before it; if you changed any of them since, the notice says first that Undo reverts that too. Switching, saving (as a new preset or over an existing one), importing or deleting a profile preset is a new starting point: the dialog's Undo is then unavailable, shown disabled, and says so (the lines stay; Ctrl+Z in the drawing still removes them). In a loaded file the lines are added to that file only.
  - Gaps are never offered between side-by-side strokes, hatch or dashed lines, small open marks, lines on dimension/centre/hatch/text layers, or between strokes drawn inside an already closed plate. Where an etch or leader line ends near a gapped corner, only the gap of the outline is offered. Lines inside blocks are not checked.
- **Merging Split Parts counts holes correctly:** a part merged into another part that lies inside it now counts as one hole of the merged part (its own holes become islands), so the hole count always matches the exported DXF, and the merged area no longer counts that material twice.

## [1.0.0-beta.12] - 2026-12-11

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Microsoft Store `.msix` `0.99.12.0`, Portable ZIP, Universal macOS `.dmg`, Linux `.deb`/`.AppImage`) — delivering the **UX Wave 0–2 & Dockable Side Panels** workspace overhaul, graduating **Styles & Spell Check (`annotation_styles_qa`)** to Core UI, and launching the dedicated **`/trades/` & `/da/trades/`** showcase on `desk2d.com`.

### Added
- **Dockable Edge Side Panels (`feat/side-panel-dock-tabs`):**
  - Properties and Layers panels now support edge tabs, auto-hide pinning, left/right side swap, unified Esc routing, and responsive 1280px edge-rail ergonomics.
- **Modeless CAD ToolDock & Visual Studios (UX Waves 0, 1A, 1B, 1C & 2):**
  - Converted Array, QSelect, Trace, Text Styles (`STYLE`), Dimension Styles (`DIMSTYLE`), and Spell Check (`SPELL`) into modeless canvas-friendly workflows with live canvas highlights, `CommandOutcomeBar`, and accessible `ConfirmDialog`.
  - Added Hatch pattern thumbnails and automatic gap bridging, Layer States inside the Layers panel, live Plot PDF preview, Sheets overview cards, Compare flow cards, and CAM/Studio polish.
- **Graduated `annotation_styles_qa` (`STYLE`, `DIMSTYLE`, `SPELL`) to Core UI (`df1e6735`):**
  - Text/Dimension Styles and Spell Check are now active by default in the standard Ribbon and F1 Help Center.
- **Web App & `desk2d.com` Upgrades:**
  - Added a discreet web-only desktop app download nudge (72h cooldown) in `/app/`, plus `?notrack=1` / `DESK2D_NO_TELEMETRY=1` suppression for clean UI/UX testing.
  - Added dedicated `/trades/` & `/da/trades/` pages with lightbox previews, scroll-linked homepage navigation, above-the-fold Free 2D CAD / zero-subscription messaging, prominent topbar Download CTA, and plain-language Microsoft Store fallback UX.

## [1.0.0-beta.11] - 2026-12-09

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Microsoft Store `.msix` `0.99.11.0`, Portable ZIP, Universal macOS `.dmg`, Linux `.deb`/`.AppImage`) — graduating **Adobe Illustrator (`.ai`) & AI → Laser Studio** to Core UI, upgrading **Flexible DXF Engraving**, adding **native Microsoft Store MSIX update routing**, and launching the **searchable 38-video `/videos/` catalog**.

### Added
- **Adobe Illustrator (`.ai`) & AI → Laser Studio Graduated to Default Core UI (`33b0b2b9`):**
  - `AIIMPORT` and `AILASER` are now active by default in the standard Ribbon and offline F1 Help Center (no longer hidden behind Settings → Preview).
- **Flexible DXF Engraving (`d7a83406` / `db107e6f`):**
  - Added interactive click-to-place positioning, configurable placement rules, filename trimming, custom batch text lines, and a full-browser before/after & split-slider vector preview with synchronized zoom/pan.
- **Microsoft Store MSIX Detection & Store-Managed Updater (`ffcc265a`):**
  - Detects packaged Microsoft Store installs via Win32 `GetCurrentPackageFullName` and routes updates to a dedicated *"Updates managed by Microsoft Store"* UI with a 1-click **Open Microsoft Store ↗** button (preventing side-by-side unsigned NSIS `.exe` installs on Store machines).
- **Searchable `/videos/` & `/da/videos/` Catalog & Synchronized F1 Help (`561dc3e8`, `1582bb1c`):**
  - Published a searchable bilingual video library with all 38 video guides, curated 5 homepage highlights, and synced Pack 7–12 tutorial links across F1 Help, `/v/*`, and `/go/*`.

## [1.0.0-beta.10] - 2026-12-09

Hotfix release ensuring anonymous, ID-free daily usage summaries (`app_usage_summary`, Model 2A) reliably flush on real browser `pagehide` teardown and desktop window switching without delaying app close.

### Fixed
- **Synchronous `pagehide` Exit Flush (`src/libs/core/usageAnalytics.ts`):**
  - Removed `await navigator.locks.request(...)` from `mode: 'exit'` so `fetch(..., { keepalive: true })` is initiated synchronously inside `pagehide` before Chromium/WebView2/WebKit freezes or tears down the page context.
  - Always acquires the fast synchronous Lamport storage mutex in `mutateEnvelopeAtomically` so synchronous `exit` flushes and Web-Lock-guarded sibling writers remain mutually exclusive with zero double-counting or lost deltas.
  - Uses CORS-safelisted `Content-Type: text/plain;charset=UTF-8` on `mode: 'exit'` so packaged Tauri desktop origins (`http://tauri.localhost` → `https://desk2d.com/api/track`) skip the `OPTIONS` preflight roundtrip during teardown.
- **Desktop Active-Session & Blur Flushing (`src/libs/core/appUpdater.ts`):**
  - Added cooldown-gated 3-minute active-session background flushes (no-op when idle) and Tauri `window` `blur` background flushes so desktop users who close the app without minimizing still deliver aggregated feature usage summaries cleanly.

## [1.0.0-beta.9] - 2026-12-09

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, `.msix`, Portable ZIP, Universal macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — graduating **Regions, 2D Booleans & Curves** to the default Core UI, adding **Adobe Illustrator (`.ai`) import & AI-to-Laser Studio** in Preview, redesigning the **Update dialog**, and adding **ID-free daily usage summaries**.

### Added
- **Regions, 2D Booleans & Curves Graduated to Core UI (`regions_boolean_curves`):**
  - `REGION`, `UNION`, `SUBTRACT`, `INTERSECT`, `GRADIENT`, `SUPERHATCH`, `SKETCH`, `BLEND`, and `SPLINECV` are now active by default in the Ribbon and offline F1 Help Center, with hardened DXF-safe fill containment and tangent tolerances.
- **Adobe Illustrator (`.ai`) Import & AI-to-Laser Studio (Preview — `ai_laser_studio`):**
  - Added native `.ai` vector/OCG layer import (`AIIMPORT`) and `AILASER` Studio (opt-in via Settings → Preview) with exact DCEL/winding nested-hole handling, automatic 1/2-bridge island retention, thin-web QA, layer inspection/removal, and a full-browser synchronized vector before/after & split-slider preview.
- **Redesigned Update Dialog & Privacy-First Daily Usage Summaries (Model 2A / F-003):**
  - Redesigned `UpdateDialog` with 3 clear visual modes (`auto`, `notify`, `off`), keyboard-accessible radio navigation, and manual-save guardrails.
  - Added anonymous, cookie-free, ID-free daily active usage & feature workflow summaries (`usageAnalytics.ts` + `/api/track` allowlists) with immediate 1-click opt-out in Settings (zero IP storage, zero user/device IDs, zero drawing filenames).
- **Responsive Sticky/Rope Topbar Navigation on `desk2d.com`:**
  - Upgraded `desk2d.com` with WCAG 2.2 AA sticky/rope-transpose topbar navigation verified across Chromium & WebKit, plus new `/go/yt-*` campaign slugs.

### Changed
- **Architectural Wall Openings & Multilines (`WALLOPENING`, `MLINE`):**
  - Cut collinear cavity runs cleanly with exact segment-parameter spans, ignore distant worktops, and harden `MLINE` option/`WAIT_W` states.
- **Preview Annotation & GD&T Tools:**
  - Auto Space orders shorter dimensions inside longer ones to avoid crossing extension lines; Dim Break automatically detects crossings in selected or all visible dimensions with matching empty stroke gaps on canvas, SVG, and PDF.
  - GD&T feature-control frames can be assembled from symbol, tolerance, and datum menus with a live preview and multiple control rows before canvas placement.

## [1.0.0-beta.8] - 2026-12-08

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — graduating **7 major CAD toolsets** into the default Core UI alongside **customizable top-menu Ribbon tabs**.

### Added
- **7 Graduated CAD Toolsets Active by Default in Core UI (`featureRegistry.ts`):**
  1. **Power Edit & Drafting Utilities (`power_edit_tools`):** Advanced polyline/edit workflows directly in the default Ribbon.
  2. **Blocks, Attributes & XREF (`advanced_blocks_xref`):** Block editor (`BEDIT`), attributes, dynamic block tools, and external references (`XATTACH`/`XCLIP`).
  3. **DXF Filename Engraving (`dxf_engrave_filename`):** Batch and single-part filename/text engraving (`ENGRAVETEXT`) for laser & CNC parts.
  4. **Sheets, Publish, Packaging & View Drafting Aids (`sheets_publish_packaging`, `view_drafting_aids`):** Paper-space layouts (`LAYOUT`, `MVIEW`), multi-sheet `PUBLISH`, `SHEETSET`, `ETRANSMIT`, `LAYERSTATE`, `ISOPLANE`, and `VPORTS`.
  5. **Parametric Constraints (`parametric_constraints`):** Geometric & dimensional constraints (`GEOMCONSTRAINT`, `DCDISTANCE`, `PARAMETERS`, `AUTOCONSTRAINT`, `CONSTRAINTINFER`).
  6. **Compare, BOM & Quality Assurance (`compare_data_qa`):** Visual `DWGCOMPARE`, `COUNT`, `DATAEXTRACTION`, `TRACE`, `AUDIT`, `PREEXPORTAUDIT`, `SHAREVIEWER`, and `IMPORTREDLINES`.
  7. **Symbol Library (`symbol_library`):** Interactive `TOOLPALETTES`, architectural wall/room helpers (`WALLOPENING`, `ROOMTAG`), and electrical wiring tools (`WIRECONNECT`, `WIREREPORT`, `AUTOWIRENUM`).
- **Customizable Top-Menu Ribbon Tabs (`feat/customize-ribbon-tabs`):**
  - Users can toggle individual Ribbon tabs on or off to tailor the top menu to their workflow, persisted cleanly in preferences.
- **Website & YouTube Campaign Links:**
  - Added 14 new cookie-free `/go/yt-*` campaign redirects for the 7 new feature-group walkthrough videos and kept the simplified OS-aware 3-layer download UX on `desk2d.com`.

### Changed
- **Preview Feature Groups (opt-in via Settings → Preview):**
  - `split_parts` (`SPLITPARTS`) is now organized under Preview alongside `cam_nesting` (CNC/CAM), `automation_scripting` (LISP/Scripts/JS Macros), `regions_boolean_curves` (Regions/Booleans/Curves), `advanced_annotate_gdt` (Tables/GD&T), and `dxf_laser_cleanup` (DXF Laser Cleanup), all with hardened fill/tolerance/workflow fixes.

## [1.0.0-beta.7] - 2026-12-08

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — adding **Ctrl+V screenshot paste in Feedback**, **consent-gated anonymous update statistics**, and **free Windows MSIX/SignPath distribution & work-PC download UX**.

### Added
- **Direct Clipboard Screenshot Paste in Feedback (`FEEDBACK` & `desk2d.com/feedback/`):**
  - Paste screenshots directly with `Ctrl+V`, drag and drop image files, and inspect/remove live thumbnail previews before submitting in both the in-app `FeedbackDialog` and `website/src/assets/feedback.js` (EN/DA).
- **Consent-Gated Anonymous Update Statistics (`CHECKUPDATE`, `OPTIONS`, `/api/track`):**
  - Added privacy-first, cookie-free anonymous update telemetry (app version, runtime/OS, and Cloudflare country/region/timezone — zero IP storage, zero user/device IDs).
  - Automatic updates (`auto`) and 1-click in-app updates now require explicit opt-in to anonymous update statistics; manual updates via direct download links remain always available with zero telemetry.
  - Updated bilingual EN/DA cookie & privacy policy copy on `desk2d.com`.
- **Free Windows Distribution, MSIX Packaging & SignPath Readiness:**
  - Added Microsoft Store MSIX packaging script (`scripts/build-msix.ps1`, `src-tauri/msix/AppxManifest.xml.template`), SignPath Foundation policy (`docs/CODE_SIGNING_POLICY.md`), conditional release workflow signing hook, and Windows distribution guide (`docs/WINDOWS_DISTRIBUTION_FREE.md`).
  - Added clearer work-PC PWA & Windows SmartScreen guidance alongside direct cookie-free cross-platform `/dl/*` download links (Windows `.exe`/`.msi`/Portable ZIP, macOS `.dmg`, Linux `.AppImage`/`.deb`, `SHA256SUMS.txt`, GPL source) on `desk2d.com` (EN/DA).

## [1.0.0-beta.6] - 2026-12-08

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — introducing **1-Click In-App Auto-Updates** across all runtimes alongside batch DXF production tools.

### Added
- **In-App Version Check & 1-Click Auto-Updater (`CHECKUPDATE`, `OPTIONS`):**
  - Compact topbar update pill (`↑ vX.Y.Z` / progress / `↻ Restart`, hidden when up to date) with bilingual EN/DA update dialog, release notes, and CAD Save Gate to protect unsaved drawings before restart.
  - **Native Desktop (Tauri 2):** Ed25519-signed 1-click updates on Windows NSIS (`.exe`), macOS (`.app`), and Linux (`.AppImage`) backed by a signed rolling `updater-latest/latest.json` manifest, with automatic download-link fallback for MSI, `.deb`, Portable ZIP, and unsigned local builds.
  - **Windows NSIS/WiX Hardening:** Crash-safe transactional WAL swap (`COMMITTED` + SHA-256 verification), single-instance mutex serialization, and WiX/NSIS mutual-exclusion guard.
  - **Browser PWA & Portable ZIP:** Unified Service Worker update handoff (`DESK2D_SKIP_WAITING`) and zero-install PowerShell launcher update check, plus `notify` / `auto` / `off` update preference in `OPTIONS`.
- **Split Parts Studio (`SPLITPARTS`) & Batch DXF Production Tools (`LASERCLEAN`, `ENGRAVE`):**
  - Split multi-part drawings into individual DXF files, batch-clean DXF files for laser cutting, and batch-engrave filenames/text onto DXF parts.
- **In-App YouTube Video Guides (`F1` Help Center):**
  - Added quick-access multilingual YouTube tutorial links directly inside the offline F1 Help Center via cookie-free `desk2d.com/v/` redirects.
- **Top-Menu Graduation Discoverability Guardrails:**
  - Declarative `primaryCommands` / `ribbonTabs` derivation in `featureRegistry.ts` with automated Vitest + Suite 07/08 gates ensuring graduated features are always reachable in Core mode.

### Changed
- **Preview Feature Groups (gated behind Settings → Preview):** Comprehensive UX, accuracy, and stability upgrades across CNC/CAM, Blocks/Attributes/XREF, Regions/Booleans/Curves, Tables/GD&T/Fields/Styles, Power Edit, Sheets/Publish/Packaging, and LISP/Scripts/JS Macros.

### Removed
- Retired the experimental `FINGERJOINT` and `TABSLOT` commands. They did not produce configurable, matched parts ready for assembly.

## [1.0.0-beta.5] - 2026-12-06

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — graduating **2D Sheet Nesting Studio (`NEST`)** out of Preview into the default Core UI.

### Added
- **2D Sheet Nesting Studio Graduated to Core (`nesting_2d`):**
  - `NEST` is no longer gated behind Preview / Experimental Features — it is now available by default under **Output → 2D Nesting**, in CLI autocomplete, and in the offline **F1 Help Center**.
  - Added multi-file batch import (`.dxf`, `.dwg`, `.svg`, `.f2d`), an Excel-style parts spreadsheet (quantities, rotation steps, grain lock, priorities), background Web Worker true-shape nesting preserving internal holes, and clean per-sheet DXF export (with blind G-code export removed from Nesting Studio).
- **File Menu & Batch Multi-Tab Actions (`SAVEALL`, `EXPORTALLPDF`, `BATCHEXPORT`, `CLOSEALL`):**
  - Added a dedicated **File ▾ / Filer ▾** topbar menu and drawing-tab context menu with *Save As*, *Save All*, *Duplicate Tab*, *Rename Drawing*, *Close Others*, *Close All*, *All to PDF* (merged multi-page PDF or ZIP of PDFs via `EXPORTALLPDF`), and *Batch ZIP* export (`BATCHEXPORT` across DWG, DXF, F2D, SVG, or PDF).
- **Bidirectional Command Line ↔ Ribbon Learning Guidance (`commandHints.ts`, `commandLearningStore.ts`):**
  - Typing a command or alias in the Command Line highlights the corresponding Ribbon/QAT button (with an off-tab indicator dot when on another tab), and clicking a Ribbon tool displays a calm inline alias hint in the Command Line. Opt-out persisted in Settings (`OPTIONS`).
- **Expanded Command History Window (`F2` / `TEXTSCR` / `GRAPHSCR`):**
  - Added an AutoCAD-style toggleable expanded command history drawer (`F2`).
- **Ask before sending error reports:** after an unexpected error Desk2D offers to show and send a report; nothing is sent automatically.
- **Website & Cookie-free Redirects on `desk2d.com`:** `/dl/<target>` download links and `/go/<channel>` campaign links (302 to a same-site page, no cookies or identifiers), multilingual YouTube guides, consent-gated cookie policy, and updated Hero / `/features/` / comparison matrix reflecting graduated 2D Nesting.

### Fixed
- **Help (F1) and Status Bar only show released tools:** while Preview features are off, the Help Center no longer names Preview commands, Ribbon tabs or shortcuts (guides adapt or hide), and the Status Bar hides the `CONSTR` and `ISO` toggles unless the drawing already uses them.
- **Core CAD & Rendering Hardening:** Hardened autosave/BEDIT flows, spatial HATCH boundary detection, European decimal comma input, trackpad zoom smoothness, and UTM coordinate precision.

## [1.0.0-beta.4] - 2026-12-05

Unified Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit — introducing the Nordisk Designsystem (NDS) v2.0 visual identity across Desk2D.

### Added
- **Unified Brand & Logo System (NDS v2.0):**
  - Rolled out the new geometric chamfered **Desk2D** brand mark (with OSNAP diamond and dimension line) consistently across the CAD app chrome, PWA icons (`apple-touch-icon`, `192/512` standard & maskable), desktop app icons (`.ico`, `.icns`, PNG), and `desk2d.com`.
- **Nordisk Designsystem (NDS) App Skin (Dark & Light Themes):**
  - Refined the CAD workspace styling (`src/styles.css`) on NDS v2.0 surfaces, typography, crisp 1px hairlines, and high-contrast focus states — verified 5/5 PASS on strict WCAG AA 4.5:1 contrast in both Dark and Light themes (Test Lab Suite 07) and 5/5 PASS across all 7 Ribbon tabs (Test Lab Suite 08).
- **Scandinavian Editorial Website Redesign (`desk2d.com`):**
  - Rebuilt `desk2d.com` (EN `/` and DA `/da/`) on NDS v2.0 with automatic system Light/Dark parity (*Nordisk Dagslys* / *Nordisk Skumring*), zero cookies, strict CSP, and preserved single-source-of-truth `featureRegistry.ts` Preview badges and `/app/sw.js` uncached update headers.

## [1.0.0-beta.3] - 2026-12-05

Synchronized Web (`/app/`) and Cross-Platform Desktop release (`.exe`, `.msi`, Portable ZIP, macOS `.dmg`, Linux `.deb`/`.AppImage`) built from the exact same commit.

### Added
- **Safe PWA Service Worker Update Lifecycle & Live Deploy Verifier:**
  - Hardened `/app/sw.js` cache headers (`Cache-Control: no-cache, no-store, must-revalidate` + `CDN-Cache-Control: no-store`), upgraded SW cache namespace to `v4-*` with one-time auto-promotion from `v3-*`, and added a non-blocking DA/EN update banner (`src/libs/core/swUpdate.ts`) when unsaved work is open.
  - Added `npm run release:verify-live` (`website/tools/verify-live-deploy.mjs`) to verify 20 live deployment invariants after every production deploy.
- **Automatic Full-Homepage Feature-Maturity Sync (`website/build.mjs`):**
  - Automatically syncs Core vs. Preview command counts (`136` core / `+140` preview) and applies `Preview / Experimental` badges across hero, keycaps, trade tabs, cards, real-time videos, `/features/`, and comparison rows directly from `src/libs/core/featureRegistry.ts`, enforced in GitHub CI.
- **Dynamic Constraint Inference (Preview):**
  - Integrated live dynamic geometric/dimensional constraint inference into the interactive drawing workflow (opt-in via **Settings → Show Preview / Experimental Features**).

### Fixed
- **Packaged Desktop Feedback Routing:** In-app `FEEDBACK` submissions from packaged desktop builds now route cleanly to `https://desk2d.com/api/feedback` and automatically fall back to diagnostic ZIP export on non-JSON HTTP 200 responses.
- **Global Keyboard Autofill Guard:** Guarded the global `keydown` handler against synthetic browser autofill events with `undefined` `e.key`.
- **CI Test Stability:** Added CI-only timing margins for sub-second performance assertions in `src/libs/parametric/dynamicConstraints.test.ts` while keeping strict local thresholds.

## [1.0.0-beta.2] - 2026-12-04

Focused Core 2D Drafting milestone (Phase 1 of `ROADMAP.md`) with clean default UI, 1-click cross-platform native installers, competitor-gap tools, in-app feedback, Test Lab Suite 08 L3 verification, and automatic website feature-maturity sync.

### Added
- **Feature Maturity & Graduation Registry (`src/libs/core/featureRegistry.ts`, `docs/FEATURE_GRADUATION.md`):**
  - Default UI now opens into a clean, focused **Core 2D Drafting** workspace (Draw, Modify, Annotate, Basic Blocks, Layers, Properties, Inquiry, View, and `.dwg`/`.dxf`/`.f2d`/`.pdf`/`.svg` I/O + Plot).
  - Unverified or UI-in-polish advanced toolsets (Parametric, CAM/Nesting, Symbol Library, Dynamic Blocks/XREF, Regions/Booleans, Advanced Tables/GD&T, Scripting, Compare/QA, Power Edit, Sheet Sets) are soft-gated behind **Settings → Show Preview / Experimental Features** and graduate one group at a time once Test Lab L3 and owner sign-off pass.
  - Existing drawings containing preview entities always open, render, and round-trip cleanly regardless of toggle state.
- **Core Drafting & Interop Upgrades (GAP-01–GAP-15):**
  - 1:1 multi-sheet tiled/poster PDF printing with overlap & crop marks (`TILEDPLOT`), raster-to-vector image tracing (`IMAGETRACE`), PDF underlays & clipping (`PDFATTACH`, `PDFCLIP`), ISO standard parts & involute gears (`STDPART`, `GEAR`), ASCII coordinate point import (`IMPORTPOINTS`), and English/Danish UI chrome switching (`LANGUAGE`).
  - Preview additions: AutoCAD `.ctb`/`.stb` plot styles (`PLOTSTYLE`), multi-file Sheet Set Manager (`SHEETSET`), CSV/table Data Links (`DATALINK`), isometric projection (`ISOPROJECT`), and upgraded searchable Symbol Library with live previews, favorites & multi-insert.
- **In-App Bug/Feature Reporting & Diagnostics (`FEEDBACK`):**
  - Low-friction privacy-first in-app feedback dialog with optional diagnostics ZIP, drawing/screenshot opt-in, and native Cloudflare Email Sending notification worker (`website/workers/feedback-mailer/`).
- **Native 1-Click Installers (Windows, macOS & Linux) & Desktop Polish:**
  - Native Tauri 2 Windows **NSIS Setup `.exe`** and **WiX `.msi`**, macOS `.dmg`, and Linux `.deb`/`.AppImage` alongside the Click'n'Run Portable ZIP (`Desk2D.cmd` in root), plus DWG drag-and-drop and Windows file-association prompt.
- **Automatic Website Truth Sync, Branding Cleanup & Test Lab L3 Gate:**
  - `website/build.mjs` reads `src/libs/core/featureRegistry.ts` directly so `desk2d.com` feature cards and the comparison matrix automatically mark gated features as **Preview / Experimental** (`Eksperimentel`) until graduated.
  - Replaced legacy `Free2dCad` strings with `Desk2D` across user-visible UI, added Test Lab Suite 08 (L3 mouse-first CAD workflows) and expanded the empirical oracle gate to 17/17 mutants.

## [1.0.0-beta.1] - 2026-12-04

First public Beta release of Desk2D (`GPL-3.0-or-later`), available as both a zero-install local browser edition (`https://desk2d.com/app/`) and a portable Windows x64 package.

### Added
- **Public Beta Distribution & Website (`desk2d.com`):**
  - Zero-cookie, strict-CSP bilingual website (English `/` and Danish `/da/`) with feature catalog, interactive comparison table, changelog, and privacy-first `/feedback/` workflow.
  - Clean v1 browser edition published at `/app/` with channel-specific GPL-3.0-or-later corresponding source archive at `/app/source/` and standalone Windows x64 source archive alongside the portable ZIP.
  - Public open-source repository governance (`AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`, `LICENSES.md`).
- **CNC / Maker, Parametric, Trades & Review Toolset:**
  - Cut-file preparation (`GEOMDOCTOR`, `KERFCOMP`, `NEST`, `DOGBONE`, `FINGERJOINT`, `TABSLOT`, `CUTLIST`, `GCODEOUT`).
  - 2D geometric & dimensional constraints (`GEOMCONSTRAINT`, `DIMCONSTRAINT`, `PARAMETERS`, `DOFCHECK`) and visual Dynamic Block Editor (`DYNBLOCKEDITOR`).
  - Drafting & review tools (`MEASUREGEOM`, `COUNT`, `DWGCOMPARE`, `SHAREVIEWER`, `IMPORTREDLINES`, `WALLOPENING`, `ROOMTAG`, `WIRECONNECT`, `WORKSHEET`, `PLOT`, `PUBLISH`).
- **CAD Format Hardening & Test Lab:**
  - Hardened binary DWG (R9–R2018 / AC1004–AC1032), ASCII/Binary DXF, Inventor DXF blocks, SVG, and DWT parsing with CSP compliance and regression corpus tests.

## [1.0.0] - 2026-12-03

First public v1 release of the strictly 2D CAD drafting studio (clean v1 build without AI UI, GPL-3.0-or-later, Windows App + Web modes).

### Added
- **High-Performance 2D Scene Engine (`src/libs/core/spatialIndex.ts`):**
  - Zero-dependency STR-packed 2D `FlatBvh2D` spatial index over typed `Float64Array` bounds.
  - Zero-clone compiled block insert cache (`DocumentSceneIndex`) eliminating redundant `JSON.parse(JSON.stringify(...))` passes on nested blocks.
  - O(1) WeakMap layer lookup cache (`getLayerMap`) and cached polyline/ellipse/spline tessellation.
  - Style-batched Canvas2D `StrokeBatcher`, viewport frustum culling (Model Space & Paper Space viewports), sub-pixel LOD culling, and WeakMap hatch caching.
  - Dual-layer canvas architecture (`renderCadScene` + `renderCadOverlay`) with offscreen bitmap snapshot preview for 120 FPS interactive pan and wheel zoom on 140,000+ entity DWG drawings.
  - RAF-coalesced mouse input and imperative Status Bar coordinate updates (zero root React re-renders on mouse movement).
- **Searchable English Help Center (`F1` / `? Help`):**
  - 16 plain-English workflow guides, full command & alias reference with category filters, 24 keyboard & mouse shortcuts, instant multi-word AND search with live match counts, and one-click command execution (`Run`).
- **Asynchronous IndexedDB Autosave for Heavy Drawings:**
  - Automatically routes large drawings (4,000+ top-level entities or 12,000+ block entities) to idle asynchronous IndexedDB storage, preventing synchronous `localStorage` stalls and 5 MB quota failures while preserving per-window RDS crash recovery.
- **Clean v1 Production Build & v2 AI Feature Flag:**
  - Default `npm run build` compiles with `__FREE2DCAD_ENABLE_AI__ = false`, tree-shaking AI UI and `@agent` out of `dist/` (−155 kB).
  - `npm run build:ai` keeps the full v2 AI/MCP/Voice code buildable from the same repository.
- **Windows Desktop Experience & File Associations:**
  - Dedicated App Mode (`desktop/Desk2D-App.cmd`, port `42741`) and Browser Web Mode (`desktop/Desk2D-Web.cmd`, port `42740`) with automatic loopback idle shutdown.
  - Per-user Start Menu shortcut installer (`desktop/Install-StartMenu-Shortcuts.ps1`) and Windows Default App registration for `.dwg`, `.dxf`, `.f2d`, and `.dwt` (`desktop/Register-FileAssociations.ps1` + Settings UI).
  - `Ctrl+N` (App) / `Alt+N` (Web) / `NEW` blank drawing tabs with configurable Default New Drawing File Type (`DWG` / `DXF` / `F2D`).
- **Release Engineering & GPL v3.0 Compliance:**
  - Full official GNU GPL v3.0 text in `LICENSE`, automated Windows release packager (`scripts/package-v1-release.ps1`) with bundled `source/desk2d-source.zip`, third-party source provenance, SHA-256 checksums, and SemVer bump helper (`scripts/bump-version.mjs`).

### Fixed
- **Zoom Extents on Large Millimeter Layouts:** Lowered minimum camera zoom from `0.02`/`0.01` to `1e-5` (and raised max zoom to `10000`) so 400m × 160m factory layouts fit completely inside the viewport.
- **Deeply Nested Block Truncation:** Raised block recursion depth limit from `8` to `32` (`MAX_BLOCK_RECURSION_DEPTH`) across geometry bounds, hit-testing, OSNAP, and rendering.
- **Canvas Backing-Store Thrashing:** Stopped reallocating GPU canvas backing buffers on mouse move when viewport dimensions have not changed.
