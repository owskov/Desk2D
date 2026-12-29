import { trUi, UI_TRANSLATIONS, formatUi, appLanguageTag, hasUiKey, type AppLanguage } from './i18n';
import { catalogPrompt } from './commandPromptText';
import { SOLID_SUMMARY, SVG_SKIPPED_LABELS, svgImportedTemplate, SVG_SUMMARY_NOT_IMPORTED, SVG_SUMMARY_TEXTS } from '../export/svgImportLabels';

// oversaet-rest-app-01: the history lines the app writes itself (App.tsx: save and export, share for review,
// redline import, purge, blocks, paste, PDF/xref import, autosave …), the PREEXPORTAUDIT dialog lines and the
// SMARTDIM notes UT R1 of bank-f-033-02 found. Lines the command files write (v3/v4/v5Commands …) belong to those
// files' own translation work and are not listed here. The app and the engine keep writing English, so scripts, MCP and tests read
// the same text; the line is translated when it is shown, also after a language change. Command names, keywords,
// numbers, units and names users gave (files, blocks, layers, layouts, authors) are copied unchanged into the
// {placeholders}. A count gets a singular and a plural key. Keys live under "app.history::" in every catalog.

const PREFIX = 'app.history::';
const one = (n: string, singular: string, plural: string) => (n === '1' ? singular : plural);
const NUM = '(-?\\d+(?:\\.\\d+)?)';
const CMD = '(-?[A-Z][A-Z0-9_]*)';

type Template = readonly [RegExp, string | ((m: RegExpExecArray) => string), readonly string[]];

/** Fixed lines, translated as a whole. */
const LINES: ReadonlySet<string> = new Set([
  'Click to place the top-left corner. Esc cancels.',
  'Check manual dimension text. It was left unchanged.',
  'This message will not be shown again on this device.',
  'Your choice could not be saved. The message is hidden until the next start.',
  // F5: share for review and import the reviewer's notes. "Nothing is uploaded" is a privacy promise.
  'SHAREVIEWER: Send the file to your client. They open it in any browser, draw or add notes, click "Save my comments" and send the .json file back — then use Import Markups (IMPORTREDLINES).',
  'IMPORTREDLINES: Open the drawing outside Block Editor, then try again.',
  'IMPORTREDLINES: The drawing changed before import. Open the intended drawing and try again.',
  'PREEXPORTAUDIT: A review trace is active. Exit it first to change the drawing.',
  'Drawing changed. Check the cleanup preview again.',
  // F6: View and Annotate (App.tsx and SMARTDIM).
  'MEASUREGEOM (Quick Measure): ON — hover cursor inside geometry for live distances.',
  'MEASUREGEOM (Quick Measure): ON.',
  'MEASUREGEOM (Quick Measure): OFF.',
  'Smart Dimension cancelled.',
  'Choose Apply, Pick part, Auto, From datum (Baseline), Chain or Cancel.',
  // F8: PURGE from the Ribbon.
  'PURGE: No unused layers or block definitions found.',
  'PURGE is not available inside Block Editor (BEDIT). Save or close the block first.',
  'TRACE mode active: click Exit Trace in the blue bar, then run PURGE on the base drawing.',
  // F4: save and export.
  'SAVEAS cancelled. The drawing was closed.',
  'SAVEAS cancelled. No drawing was chosen, so nothing was saved.',
  // pdf-import-side-01: where the calibration of an underlay is.
  'PDFATTACH: The underlay is at paper size (1:1). Calibrate Scale (CALIBRATE) gives it its true size from a known distance.',
  // App: AI agent, Trace, symbols, settings, blocks, paste, imports, autosave, layers.
  'AI agent ▸ Connected. This window shows what your AI app does in Desk2D — you can keep working in it.',
  'TRACE is not available inside Block Editor (BEDIT). Save or close the block first.',
  'SYMBOLS: Switch to Model Space to place symbols.',
  'SYMBOLS: Switch to Model Space before placing symbols on canvas.',
  'SYMBOLS: The symbol on the cursor now uses the new size (the tile shows its real size).',
  'TRACE mode active: exit Trace before placing new symbol block definitions.',
  'TRACE mode active: exit Trace before saving custom symbol palette folders.',
  // mine-blokke-vaek-01: My Blocks are kept on this computer.
  'TOOLPALETTES: My Blocks were not saved: there is no room left on this computer.',
  'TOOLPALETTES: My Blocks were not saved: this browser does not allow storing them.',
  'SYMBOLS: That block is no longer in My Blocks.',
  'Settings: Startup default-app prompt disabled (re-enable anytime in Settings).',
  'Settings: Startup default-app prompt enabled.',
  'TRACE mode active: exit Trace before editing block definitions (BEDIT).',
  'BEDIT: Already editing a block in this tab. Save or Close it first.',
  'BSAVE: Not currently in Block Editor (run BEDIT first).',
  'BSAVE: Exit active TRACE before saving block edits.',
  'BCLOSE: Not currently in Block Editor.',
  'BCLOSE: Kept editing.',
  'Tip: Open Tools -> Illustrator -> Laser (or type AILASER) to auto-close gaps, merge overlaps, add stencil bridges, fit smooth arcs & export laser-ready DXF/SVG.',
  'COPYCLIP: Block fields have unique names. Use Add Field to create another field.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to cut base geometry.',
  'PASTE: Paste cut block fields back into the Block Editor session they came from.',
  'PASTE: A field from this clipboard is already in the block. Each field name can appear once.',
  'TRACE mode active: cannot import new block definitions while in Trace. Exit Trace to paste external blocks.',
  // indsaet-med-punkt-01: PASTEORIG where the copy came from.
  'PASTEORIG: The copy is from this drawing and would land exactly on the originals. Press Ctrl+V and click where it goes.',
  // kopi-enheder-01: objects from a drawing without declared units are pasted or attached unchanged.
  'PASTE: Not scaled: the copied drawing does not declare its units.',
  'PASTE: Not scaled: this drawing does not declare its units.',
  'XATTACH: Not scaled: the attached drawing does not declare its units.',
  'XATTACH: Not scaled: this drawing does not declare its units.',
  // linjetype-skala-03: dashes that cannot keep their length in the target drawing's linetype rule.
  "PASTE: Dashed lines follow this drawing's own linetype lengths, so they can look different from the copied drawing.",
  "XATTACH: Dashed lines follow this drawing's own linetype lengths, so they can look different from the attached drawing.",
  'WIREREPORT: Click where the wire list table goes (top-left corner) · Esc = cancel.',
  'Opened Bug Report & Feature Request dialog.',
  // Connect AI Agent exists only in builds with MCP; the browser build must not carry its text (verify-release-frontend clean).
  ...((typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true) ? ['Opened Connect AI Agent. Check connection options for this edition.'] : []),
  'Autosave warning: the open drawings together are too large for a recovery copy on this device (it could not be restored), so the recovery copy was not updated and any earlier one is older — please save manually (SAVE / Ctrl+S, e.g. as DXF).',
  'Autosave warning: this drawing is too large for a recovery copy on this device (it could not be restored), so the recovery copy was not updated and any earlier one is older — please save manually (SAVE / Ctrl+S, e.g. as DXF).',
  'Autosave warning: Browser storage quota exceeded — existing recovery copies were preserved; please save manually (SAVE / Ctrl+S).',
  'Autosave warning: Browser storage unavailable — please save your drawing manually (SAVE / Ctrl+S).',
  'Storage is full: the recovery copy is kept until you save the restored drawings (Ctrl+S).',
  'Grip edit applied.',
  'TRACE mode active: exit Trace before adding layers to the base drawing.',
  'TRACE mode active: exit Trace before modifying base layer properties (lock/color/linetype).',
  'TRACE mode active: exit Trace before deleting layers from the base drawing.',
  'MVIEW: Placement ended on tab selection. Existing viewports are unchanged.',
  'UCS reset to World Coordinate System (WCS).',
  'Switched to Model Space to place the block copy.',
  'PLACETABLE: Switch to Model Space before placing a table.',
  'Switch to Model Space before picking objects.',
  'TRACE mode active: exit Trace before creating or redefining blocks (BLOCK).',
  'BLOCK: Select geometry without block fields. Use Add Field to define a field for the new block.',
  'INSERT: Switch to Model Space before inserting blocks.',
  'INSERT: Switch to Model Space before placing blocks on canvas.',
  'BLOCK: Switch to Model Space before selecting objects for a block.',
  'TRACE mode active: exit Trace before modifying block definitions (BEDIT).',
  'TRACE mode active: exit Trace before deleting block definitions (BEDIT).',
  'BEDIT: Save or close the active Block Editor canvas session before deleting blocks.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to run Find & Replace.',
  // UT r1: the short lines (one lowercase word or two).
  'SAVEALL cancelled.',
  'CLOSE cancelled.',
  'MTEXT placed.',
  'PLOT WINDOW: Cancelled — returned to the PDF dialog with your settings kept.',
  'PLOT WINDOW: Opposite corner must form a non-empty rectangle — click another corner.',
]);

/** The SMARTDIM notes (partDimensions): a line of their own, or several after "Smart Dimension: ". */
const NOTES: readonly string[] = [
  'Select the part outline and its holes.',
  'Check the circular outline and select one complete part with its holes.',
  'Only holes selected. Add the part outline to measure its size and locate the holes.',
  'Incomplete outline or circle outside the part. Select one closed outline and its holes.',
  'Overlapping or nested holes. Check the circles and select only the holes in material.',
  'Separate outlines or gaps. Select one part or extend the edges to meet at the corners.',
  'Cannot verify holes. Pick a closed outline and its holes only. For gaps, extend the edges or close the polyline.',
  'A circle crosses the outline or lies outside the material. Select the part and its holes without frames or extra geometry.',
  'Switch to Model and select one part to dimension.',
  'Replace existing dimensions is unavailable with a partial selection.',
  'Open a single part in a separate drawing for Smart Dimension.',
  'Draw or open a part first. Make sure its layers are visible and printable.',
  'No visible geometry (lines, polylines, circles, arcs) to dimension.',
  'The geometry has no measurable size.',
  'Round part. Locate holes from the centre manually. Position dimensions were omitted.',
  'Duplicate or nearly coincident circles counted once. Check overlaps with OVERKILL.',
  'Missing horizontal or vertical reference edges. Overall and position dimensions omitted. Align straight edges with the axes or dimension curved ends manually.',
  'Duplicate or overlapping edges counted once. Check them with OVERKILL.',
  'Open lines or unsupported details were not dimensioned. Check the part before use.',
  'Steps, notches or radii in the outline were not dimensioned. Add these dimensions manually.',
  'Open outline detected. Check the edges before using these dimensions.',
  'New sheet dimensions use actual sizes without inherited scale factors, rounding increments or tolerances. Confirm the specifications.',
  'Skipped the X position chain: the holes are too close together for readable dimensions at this text height.',
  'Skipped the Y position chain: the holes are too close together for readable dimensions at this text height.',
  'Check that existing and selected hole groups do not overlap before using these counts.',
  'Partly selected. Counts and positions cover the selection only. Include the outline and all holes to verify symmetry.',
  'Duplicate edges or circles counted once. Check overlaps with OVERKILL.',
  'Hidden or non-printing dimensions were preserved. Check which measurements will appear on the sheet.',
  'The other dimensions are already in the drawing.',
  'The drawing already has these dimensions — nothing added.',
  'Nothing to add.',
  // The tip after the notes when the dimensions are already there.
  'Nothing added.',
  'To change method, undo Smart Dimension first (Ctrl+Z if it was your last edit).',
];

/** The SMARTDIM notes with a name or a count in them. Written without ^ and $: they are also read inside a line. */
const NOTE_TEMPLATES: readonly Template[] = [
  [/Block (".*?") has no definition in this drawing \(or refers to itself\): what it contains could not be measured\./s,
    'Block {name} has no definition in this drawing (or refers to itself): what it contains could not be measured.', ['name']],
  [/Block (".*?"): (\d+) circle\(s\) are stretched to ovals by unequal X\/Y scale \(of this block reference or of one inside it\) and got no hole dimension\./s,
    (m) => one(m[2], 'Block {name}: 1 circle is stretched to an oval by unequal X/Y scale (of this block reference or of one inside it) and got no hole dimension.',
      'Block {name}: {count} circles are stretched to ovals by unequal X/Y scale (of this block reference or of one inside it) and got no hole dimension.'), ['name', 'count']],
  [/(\d+) internal or disconnected contours? (?:was|were) not dimensioned\. Check the outline\./,
    (m) => one(m[1], '1 internal or disconnected contour was not dimensioned. Check the outline.',
      '{count} internal or disconnected contours were not dimensioned. Check the outline.'), ['count']],
  [/Skipped the ([XY]) position chain: (\d+) distinct hole positions would be unreadable\./,
    'Skipped the {axis} position chain: {count} distinct hole positions would be unreadable.', ['axis', 'count']],
  [/Missing ([XY]) hole positions\. Use a hole table or dimension a smaller selection\./, 'Missing {axis} hole positions. Use a hole table or dimension a smaller selection.', ['axis']],
  [/Different hole diameters round to (\S+?)\. Increase precision and verify the callouts\./,
    'Different hole diameters round to {value}. Increase precision and verify the callouts.', ['value']],
  [/Cannot verify the hole count for (⌀\S+?)\. Check the existing dimension text or referenced note\. The label was preserved\./,
    'Cannot verify the hole count for {diameter}. Check the existing dimension text or referenced note. The label was preserved.', ['diameter']],
  [/Overlapping hole counts possible for (⌀\S+?)\. No new diameter label added\. Select the complete part and check existing counts\./,
    'Overlapping hole counts possible for {diameter}. No new diameter label added. Select the complete part and check existing counts.', ['diameter']],
  [/Partly selected\. Up to (\d+) holes? omitted\. Check which circles belong to the part\./,
    (m) => one(m[1], 'Partly selected. Up to 1 hole omitted. Check which circles belong to the part.',
      'Partly selected. Up to {count} holes omitted. Check which circles belong to the part.'), ['count']],
  [/Dimension style precision set to (\d+) decimal places\./,
    (m) => one(m[1], 'Dimension style precision set to 1 decimal place.', 'Dimension style precision set to {count} decimal places.'), ['count']],
];

const TEMPLATES: readonly Template[] = [
  [/^Opening in your browser: (.+)$/, 'Opening in your browser: {url}', ['url']],
  // F5 first: the privacy line (App.tsx).
  [/^SHAREVIEWER: Saved (".*") on this computer \(nothing is uploaded\)\.$/s, 'SHAREVIEWER: Saved {file} on this computer (nothing is uploaded).', ['file']],
  [/^IMPORTREDLINES: Could not import (".*"): (.*)$/s, 'IMPORTREDLINES: Could not import {file}: {error}', ['file', 'error']],
  [/^IMPORTREDLINES: Imported (\d+) comments? from (.*) into (".*")\. Find it in View › Review Trace\.$/s,
    (m) => one(m[1], 'IMPORTREDLINES: Imported 1 comment from {author} into {name}. Find it in View › Review Trace.',
      'IMPORTREDLINES: Imported {count} comments from {author} into {name}. Find it in View › Review Trace.'), ['count', 'author', 'name']],
  [/^IMPORTREDLINES: Skipped (\d+) empty or damaged comments?\.$/,
    (m) => one(m[1], 'IMPORTREDLINES: Skipped 1 empty or damaged comment.', 'IMPORTREDLINES: Skipped {count} empty or damaged comments.'), ['count']],
  [/^IMPORTREDLINES: Not imported — (".*") belongs to another drawing\.$/s, 'IMPORTREDLINES: Not imported — {file} belongs to another drawing.', ['file']],
  [/^IMPORTREDLINES: Not imported — (".*") belongs to (".*")\.$/s, 'IMPORTREDLINES: Not imported — {file} belongs to {drawing}.', ['file', 'drawing']],
  [/^IMPORTREDLINES: Could not read (".*")\. Choose the \.json file saved from the review page\.$/s,
    'IMPORTREDLINES: Could not read {file}. Choose the .json file saved from the review page.', ['file']],
  [/^PREEXPORTAUDIT: (.+) Ctrl\+Z to undo\.$/s, 'PREEXPORTAUDIT: {summary} Ctrl+Z to undo.', ['summary']],
  // F6.
  [/^Smart Dimension: (\d+) dimensions?\. Check references and other features\. Ctrl\+Z undoes\.$/,
    (m) => `Smart Dimension: ${one(m[1], '1 dimension', '{count} dimensions')}. Check references and other features. Ctrl+Z undoes.`,
    ['count']],
  [/^Smart Dimension: (\d+) dimensions?, (\d+) centre lines?\. Check references and other features\. Ctrl\+Z undoes\.$/,
    (m) => `Smart Dimension: ${one(m[1], '1 dimension', '{count} dimensions')}, ${one(m[2], '1 centre line', '{lines} centre lines')}. Check references and other features. Ctrl+Z undoes.`,
    ['count', 'lines']],
  // F8.
  [/^PURGE: Found (\d+) unused layer\(s\) and (\d+) unused block\(s\) — review in panel\.$/,
    (m) => `PURGE: Found ${one(m[1], '1 unused layer', '{layers} unused layers')} and ${one(m[2], '1 unused block', '{blocks} unused blocks')} — review in panel.`,
    ['layers', 'blocks']],
  // F4: save and export. File names stay as written, in their own quotes.
  [/^Download started for (“.+”|".+")\.$/s, 'Download started for {file}.', ['file']],
  [/^Saved DWG (".+") \(AC1015, (\d+) bytes\)\.$/s, 'Saved DWG {file} (AC1015, {bytes} bytes).', ['file', 'bytes']],
  [/^Saved DXF (".+")\.$/s, 'Saved DXF {file}.', ['file']],
  [/^Saved project (".+")\.$/s, 'Saved project {file}.', ['file']],
  [/^Exported ASCII DXF (".+") \((\d+) entit(?:y|ies), (\d+) layers?\)\.$/s,
    (m) => `Exported ASCII DXF {file} (${one(m[2], '1 entity', '{count} entities')}, ${one(m[3], '1 layer', '{layers} layers')}).`, ['file', 'count', 'layers']],
  [/^Exported ASCII DXF (".+") \((DXF [A-Z0-9]+)\) — (.+)\.$/s, 'Exported ASCII DXF {file} ({format}) — {facts}.', ['file', 'format', 'facts']],
  [/^Exported ASCII DXF (".+") \((DXF [A-Z0-9]+)\)\.$/s, 'Exported ASCII DXF {file} ({format}).', ['file', 'format']],
  [/^Exported Vector SVG (".+")\.$/s, 'Exported Vector SVG {file}.', ['file']],
  [/^Exported viewport snapshot (".+")\.$/s, 'Exported viewport snapshot {file}.', ['file']],
  [/^Exported (".+") \((\d+) bytes\)\.$/s, 'Exported {file} ({bytes} bytes).', ['file', 'bytes']],
  [/^Exported (".+")\.$/s, 'Exported {file}.', ['file']],
  [/^Exported DWG copy · (.+)$/s, 'Exported DWG copy · {file}', ['file']],
  [/^DWG omits (\d+) hidden object\(s\)\.$/, (m) => one(m[1], 'DWG omits 1 hidden object.', 'DWG omits {count} hidden objects.'), ['count']],
  [/^SAVEAS: Saved (".+") \((\d+) bytes\)\.$/s, 'SAVEAS: Saved {file} ({bytes} bytes).', ['file', 'bytes']],
  [/^SAVEAS: Download started for (".+") \((\d+) bytes\)\.$/s, 'SAVEAS: Download started for {file} ({bytes} bytes).', ['file', 'bytes']],
  [/^SAVEALL: Saved (.+)$/s, 'SAVEALL: Saved {destination}', ['destination']],
  [/^SAVEALL: Download started for (.+)$/s, 'SAVEALL: Download started for {destination}', ['destination']],
  [/^Save error \((.+?)\): (.*)$/s, 'Save error ({file}): {error}', ['file', 'error']],
  [/^(DWGOUT|WBLOCK): Cancelled — (".*") has (\d+) hidden objects?(?:\(s\))?\.$/s,
    (m) => one(m[3], '{cmd}: Cancelled — {name} has 1 hidden object.', '{cmd}: Cancelled — {name} has {count} hidden objects.'), ['cmd', 'name', 'count']],
  [/^(EXPORTALLPDF|BATCHEXPORT): Exported (\d+) (sheet|drawing)(?:s|\(s\))? to (".*") \((\d+) bytes\)\.$/s,
    (m) => `{cmd}: Exported ${one(m[2], `1 ${m[3]}`, `{count} ${m[3]}s`)} to {file} ({bytes} bytes).`, ['cmd', 'count', '', 'file', 'bytes']],
  [/^Batch export error: (.*)$/s, 'Batch export error: {error}', ['error']],
  [/^Batch export notice: (.*)$/s, 'Batch export notice: {notice}', ['notice']],
  [/^PDF export notice: (.*)\.$/s, 'PDF export notice: {notice}.', ['notice']],
  [/^PLOT WINDOW: Area set \(([^×]+) × ([^ ]+) ([^)]+)\)\.$/, 'PLOT WINDOW: Area set ({width} × {height} {units}).', ['width', 'height', 'units']],
  [/^SAVEGIT: Saved deterministic Git-friendly (".*")\.$/s, 'SAVEGIT: Saved deterministic Git-friendly {file}.', ['file']],
  // App: symbols, settings, imports, blocks, paste, xrefs, PDF.
  [/^SYMBOLS: Cannot place (".*") inside (".*") \(circular block reference\)\.$/s, 'SYMBOLS: Cannot place {name} inside {block} (circular block reference).', ['name', 'block']],
  [/^SYMBOLS: Now placing (".*") — keep clicking on the canvas \(R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'SYMBOLS: Now placing {name} — keep clicking on the canvas (R rotate 90° · F flip · Esc/Enter done).', ['name']],
  [/^SYMBOLS: Click on the canvas to place (".*") \(live preview & OSNAP · R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'SYMBOLS: Click on the canvas to place {name} (live preview & OSNAP · R rotate 90° · F flip · Esc/Enter done).', ['name']],
  [/^Settings: Default new drawing file type set to (\.[a-z0-9]+ \([A-Z0-9]+\))\.$/, 'Settings: Default new drawing file type set to {format}.', ['format']],
  [/^Paper Space is active \((".*")\): IMAGEATTACH targets Model Space geometry\. Switch to Model Space \(click "Model"\) first\.$/s,
    'Paper Space is active ({layout}): IMAGEATTACH targets Model Space geometry. Switch to Model Space (click "Model") first.', ['layout']],
  [/^Paper Space is active \((".*")\): (".*") targets Model Space geometry\. Switch to Model Space \(click "Model"\) first\.$/s,
    'Paper Space is active ({layout}): {cmd} targets Model Space geometry. Switch to Model Space (click "Model") first.', ['layout', 'cmd']],
  [/^IMAGEATTACH error: Could not decode image (".*")\.$/s, 'IMAGEATTACH error: Could not decode image {file}.', ['file']],
  [/^RENAMEDWG: Renamed drawing to (".*")\.$/s, 'RENAMEDWG: Renamed drawing to {name}.', ['name']],
  [/^DUPLICATETAB: The copy excludes the unsaved edit of block (".*")\. Save the block \(BSAVE\), then duplicate again\.$/s,
    'DUPLICATETAB: The copy excludes the unsaved edit of block {name}. Save the block (BSAVE), then duplicate again.', ['name']],
  [/^BSAVE: Cannot save block (".*") because it contains a circular block reference\.$/s,
    'BSAVE: Cannot save block {name} because it contains a circular block reference.', ['name']],
  [/^BSAVE: Saved (\d+) objects?(?: and (\d+) fields?)? to (".*")\. All inserts updated\.$/s,
    (m) => `BSAVE: Saved ${one(m[1], '1 object', '{count} objects')}${m[2] ? ` and ${one(m[2], '1 field', '{fields} fields')}` : ''} to {name}. All inserts updated.`,
    ['count', 'fields', 'name']],
  [/^BCLOSE: Block (".*") has unsaved changes — choose Discard, Keep Editing or Save Block in the green Block Editor bar\.$/s,
    'BCLOSE: Block {name} has unsaved changes — choose Discard, Keep Editing or Save Block in the green Block Editor bar.', ['name']],
  [/^BCLOSE: Cancelled geometry edit for block (".*")\.$/s, 'BCLOSE: Cancelled geometry edit for block {name}.', ['name']],
  [/^PDFIMPORT: Extracting vector paths & text from (".*")\.\.\.$/s, 'PDFIMPORT: Extracting vector paths & text from {file}...', ['file']],
  [/^AIIMPORT: Extracting vector paths, curves & layers from (".*")\.\.\.$/s, 'AIIMPORT: Extracting vector paths, curves & layers from {file}...', ['file']],
  [/^PDFATTACH: Parsing (".*") for live PDF underlay\.\.\.$/s, 'PDFATTACH: Parsing {file} for live PDF underlay...', ['file']],
  [/^PDFATTACH: Attached live PDF underlay (".*") \((\d+) pages?(?:\(s\))?, (\d+)×(\d+) mm\) with OSNAP enabled\. Use PDFCLIP to clip or switch pages\.$/s,
    (m) => one(m[2], 'PDFATTACH: Attached live PDF underlay {file} (1 page, {width}×{height} mm) with OSNAP enabled. Use PDFCLIP to clip or switch pages.',
      'PDFATTACH: Attached live PDF underlay {file} ({count} pages, {width}×{height} mm) with OSNAP enabled. Use PDFCLIP to clip or switch pages.'),
    ['file', 'count', 'width', 'height']],
  [/^PowerTrim \((EXTEND|TRIM)\): (Extended|Trimmed) (\d+) segment\(s\) in one undoable stroke\.$/,
    (m) => `PowerTrim ({mode}): ${m[2]} ${one(m[3], '1 segment', '{count} segments')} in one undoable stroke.`, ['mode', '', 'count']],
  [/^XREF: (".*") finished loading after you switched drawing — nothing was attached\. Run XATTACH again in this drawing\.$/s,
    'XREF: {file} finished loading after you switched drawing — nothing was attached. Run XATTACH again in this drawing.', ['file']],
  [/^XATTACH: (".*") loaded, but a layout is active now — click the "Model" tab and run XATTACH again\.$/s,
    'XATTACH: {file} loaded, but a layout is active now — click the "Model" tab and run XATTACH again.', ['file']],
  [/^XATTACH: (".*") loaded, but another command was started meanwhile — run XATTACH again to place it\.$/s,
    'XATTACH: {file} loaded, but another command was started meanwhile — run XATTACH again to place it.', ['file']],
  [/^PASTE: Cannot paste objects referencing (".*") inside its own Block Editor \(circular reference\)\.$/s,
    'PASTE: Cannot paste objects referencing {name} inside its own Block Editor (circular reference).', ['name']],
  [/^Pasted (\d+) objects?(?:\(s\))? into active Trace\.$/, (m) => one(m[1], 'Pasted 1 object into active Trace.', 'Pasted {count} objects into active Trace.'), ['count']],
  [re(`${CMD}: Could not bridge gap — close the outline manually\\.`), '{cmd}: Could not bridge gap — close the outline manually.', ['cmd']],
  [re(`${CMD}: Filled area using one-shot ${NUM} (\\S+) gap tolerance \\(permanent HPGAPTOL unchanged\\)\\.`),
    '{cmd}: Filled area using one-shot {gap} {unit} gap tolerance (permanent HPGAPTOL unchanged).', ['cmd', 'gap', 'unit']],
  [/^([A-Z0-9_:-]+) runs ([A-Z0-9_-]+), a LISP command that is not loaded in this drawing\. Load it in Tools → LISP \(or tick "Load in every drawing" there\)\.$/,
    '{cmd} runs {lisp}, a LISP command that is not loaded in this drawing. Load it in Tools → LISP (or tick "Load in every drawing" there).', ['cmd', 'lisp']],
  [re(`${CMD} is not available inside Block Editor \\(BEDIT\\) — save or close the block first\\.`),
    '{cmd} is not available inside Block Editor (BEDIT) — save or close the block first.', ['cmd']],
  [/^Warning: (".*") — The (DXF|DWG) declares its units as (.+) \(\$INSUNITS (-?\d+)\), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet\. Laser Cleanup asks you to resolve the unit declaration\.$/s,
    'Warning: {file} — The {format} declares its units as {unit} ($INSUNITS {code}), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet. Laser Cleanup asks you to resolve the unit declaration.',
    ['file', 'format', 'unit', 'code']],
  [re(`BLOCK: Base point set to \\(${NUM}, ${NUM}\\)\\.`), 'BLOCK: Base point set to ({x}, {y}).', ['x', 'y']],
  [re(`MTEXT: Placement point set to \\(${NUM}, ${NUM}\\)\\.`), 'MTEXT: Placement point set to ({x}, {y}).', ['x', 'y']],
  [re(`\\*Cancel\\* ${CMD} — the review trace changed, so the unfinished command was ended\\.`, 's'),
    '*Cancel* {cmd} — the review trace changed, so the unfinished command was ended.', ['cmd']],
  [re(`\\*Cancel transparent ${CMD}\\* — Resuming ${CMD}: (.*)`, 's'), '*Cancel transparent {cmd}* — Resuming {resumed}: {prompt}', ['cmd', 'resumed', 'prompt']],
  [/^Error opening (".*"): (.*) \(Type FEEDBACK or click ⚑ Feedback to report with diagnostics\.\)$/s,
    'Error opening {file}: {error} (Type FEEDBACK or click ⚑ Feedback to report with diagnostics.)', ['file', 'error']],
  [/^Restore Autosave failed: (.*)$/s, 'Restore Autosave failed: {error}', ['error']],
  // gendan-besked-01: restoring from the start card (the Swedish K3 finding showed these in English).
  [/^Restored autosaved drawing (".*") \((\d+) objects?\)\.$/s,
    (m) => one(m[2], 'Restored autosaved drawing {name} (1 object).', 'Restored autosaved drawing {name} ({count} objects).'), ['name', 'count']],
  [/^Restored (\d+) autosaved drawings \((.*)\)\.$/s, 'Restored {count} autosaved drawings ({names}).', ['count', 'names']],
  [/^Skipped (\d+) damaged drawings? inside the recovery copy\.$/,
    (m) => one(m[1], 'Skipped 1 damaged drawing inside the recovery copy.', 'Skipped {count} damaged drawings inside the recovery copy.'), ['count']],
  [/^(\d+) more unsaved drawings? (?:is|are) waiting: open the list with the button in the tab bar\.$/,
    (m) => one(m[1], '1 more unsaved drawing is waiting: open the list with the button in the tab bar.',
      '{count} more unsaved drawings are waiting: open the list with the button in the tab bar.'), ['count']],
  [/^Restore Autosave: (".*") is damaged and cannot be opened; it was kept\.$/s,
    'Restore Autosave: {name} is damaged and cannot be opened; it was kept.', ['name']],
  [/^Restore Autosave: discarded the unsaved drawing (".*")\.$/s, 'Restore Autosave: discarded the unsaved drawing {name}.', ['name']],
  [/^Skipped dropped folder\(s\): (.*) — drop individual \.DWG, \.DXF, \.F2D, \.DWT, \.PDF, \.SVG, or image files\.$/s,
    'Skipped dropped folder(s): {names} — drop individual .DWG, .DXF, .F2D, .DWT, .PDF, .SVG, or image files.', ['names']],
  [/^TRACE: Exited active review trace\. New objects now draw on the base model\.(?: \(The unfinished ([A-Z0-9_-]+) was cancelled\.\))?$/,
    (m) => (m[1] ? 'TRACE: Exited active review trace. New objects now draw on the base model. (The unfinished {cmd} was cancelled.)'
      : 'TRACE: Exited active review trace. New objects now draw on the base model.'), ['cmd']],
  [/^BEDIT: Moved field (".*")\.$/s, 'BEDIT: Moved field {name}.', ['name']],
  [/^Dynamic Block grip updated on (\S+)\.$/, 'Dynamic Block grip updated on {id}.', ['id']],
  [/^TOOLPALETTES: Saved (\d+) drawing blocks? to My Blocks on this computer\.$/,
    (m) => one(m[1], 'TOOLPALETTES: Saved 1 drawing block to My Blocks on this computer.', 'TOOLPALETTES: Saved {count} drawing blocks to My Blocks on this computer.'), ['count']],
  [/^TOOLPALETTES: Saved (\d+) drawing blocks?(?:\(s\))? to (".*") \(My Blocks\)\.$/s,
    (m) => one(m[1], 'TOOLPALETTES: Saved 1 drawing block to {name} (My Blocks).', 'TOOLPALETTES: Saved {count} drawing blocks to {name} (My Blocks).'), ['count', 'name']],
  [re(`${CMD}: Click on the drawing to place \\(OSNAP active, Esc to cancel\\)\\.`), '{cmd}: Click on the drawing to place (OSNAP active, Esc to cancel).', ['cmd']],
  [/^BLOCK: Cannot redefine (".*") while editing it in BEDIT \(circular reference\)\.$/s, 'BLOCK: Cannot redefine {name} while editing it in BEDIT (circular reference).', ['name']],
  [/^BLOCK: Cannot define (".*") because selected objects already reference (".*") \(circular block reference\)\.$/s,
    'BLOCK: Cannot define {name} because selected objects already reference {ref} (circular block reference).', ['name', 'ref']],
  [/^BLOCK: Cancelled redefinition of existing block (".*")\.$/s, 'BLOCK: Cancelled redefinition of existing block {name}.', ['name']],
  [/^INSERT: Cannot insert block (".*") inside (".*") \(circular block reference\)\.$/s, 'INSERT: Cannot insert block {name} inside {block} (circular block reference).', ['name', 'block']],
  [re(`INSERT: Placed block (".*") at \\(${NUM}, ${NUM}\\)\\.`, 's'), 'INSERT: Placed block {name} at ({x}, {y}).', ['name', 'x', 'y']],
  [/^PLACEBLOCK: Click on the canvas to place (".*") \(R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'PLACEBLOCK: Click on the canvas to place {name} (R rotate 90° · F flip · Esc/Enter done).', ['name']],
  [/^BEDIT: Block (".*") already exists\. Choose a unique name to avoid overwriting it\.$/s, 'BEDIT: Block {name} already exists. Choose a unique name to avoid overwriting it.', ['name']],
  [/^BEDIT: Cannot save (".*") because it contains a circular block reference\.$/s, 'BEDIT: Cannot save {name} because it contains a circular block reference.', ['name']],
  [/^BEDIT: Updated block definition (".*") \((\d+) entit(?:y|ies)\)\.$/s,
    (m) => one(m[2], 'BEDIT: Updated block definition {name} (1 entity).', 'BEDIT: Updated block definition {name} ({count} entities).'), ['name', 'count']],
  [/^BEDIT: Deleted block (".*") and (\d+) model insertions?(?:\(s\))?\.$/s,
    (m) => one(m[2], 'BEDIT: Deleted block {name} and 1 model insertion.', 'BEDIT: Deleted block {name} and {count} model insertions.'), ['name', 'count']],
  [/^BEDIT: Cancelled deletion of block (".*")\.$/s, 'BEDIT: Cancelled deletion of block {name}.', ['name']],  // UT r1: the short App.tsx lines. An error or warning text from a reader is passed on as written.
  [/^(SAVEAS|WBLOCK|PDFIMPORT|AIIMPORT|PDFATTACH|XREF|SVGIMPORT) error: (.*)$/s, '{cmd} error: {error}', ['cmd', 'error']],
  [/^(AIIMPORT|SVGIMPORT) warning: (.*)$/s, '{cmd} warning: {warning}', ['cmd', 'warning']],
  [/^SAVEAS cancelled \((".*")\)\.$/s, 'SAVEAS cancelled ({file}).', ['file']],
  [/^XREF: Reloaded (".*") \((\d+) objects\)\.$/s,
    (m) => one(m[2], 'XREF: Reloaded {file} (1 object).', 'XREF: Reloaded {file} ({count} objects).'), ['file', 'count']],
  [/^XATTACH: Loaded (".*?") \((\d+) objects\)\. (.*)$/s,
    (m) => one(m[2], 'XATTACH: Loaded {file} (1 object). {prompt}', 'XATTACH: Loaded {file} ({count} objects). {prompt}'), ['file', 'count', 'prompt']],
  [/^Copied (\d+) objects?(?:\(s\))? to clipboard\.$/, (m) => one(m[1], 'Copied 1 object to clipboard.', 'Copied {count} objects to clipboard.'), ['count']],
  [/^Cut (\d+) objects?(?:\(s\))? to clipboard\.$/, (m) => one(m[1], 'Cut 1 object to clipboard.', 'Cut {count} objects to clipboard.'), ['count']],
  [/^Pasted (\d+) objects?(?:\(s\))?\.$/, (m) => one(m[1], 'Pasted 1 object.', 'Pasted {count} objects.'), ['count']],
  [/^CAD LISP c:(\S+) finished\.$/, 'CAD LISP c:{name} finished.', ['name']],
  [re(`${CMD}: Finished — starting ${CMD}\\.`), '{cmd}: Finished — starting {next}.', ['cmd', 'next']],
  [/^PLACEBLOCK: Done \((\d+) placed\)\.$/, 'PLACEBLOCK: Done ({count} placed).', ['count']],
  [re(`PLACEBLOCK: Done \\((\\d+) placed\\) — starting ${CMD}\\.`), 'PLACEBLOCK: Done ({count} placed) — starting {cmd}.', ['count', 'cmd']],
  [/^SVGIMPORT: Imported (".*") \((\d+) entit(?:y|ies), (\d+) layers?\)\.$/s,
    (m) => `SVGIMPORT: Imported {file} (${one(m[2], '1 entity', '{count} entities')}, ${one(m[3], '1 layer', '{layers} layers')}).`, ['file', 'count', 'layers']],
  [/^SVGIMPORT: (".*") was not imported \(cancelled\)\.$/s, 'SVGIMPORT: {file} was not imported (cancelled).', ['file']],
  // pdf-import-side-01: the page and scale window before PDFIMPORT, and the line that says what was used.
  [/^PDFIMPORT: (".*") was not imported \(cancelled\)\.$/s, 'PDFIMPORT: {file} was not imported (cancelled).', ['file']],
  [/^PDFIMPORT: Nothing to import from (".*") \(the chosen pages have no lines or text\)\.$/s,
    'PDFIMPORT: Nothing to import from {file} (the chosen pages have no lines or text).', ['file']],
  [/^PDFIMPORT: Used page (\d+) of (\d+) at (1:[\d.,]+) \(([a-z]+)\)\. Check a known length with DIST; Calibrate Scale \(CALIBRATE\) corrects it\.$/,
    'PDFIMPORT: Used page {page} of {count} at {scale} ({units}). Check a known length with DIST; Calibrate Scale (CALIBRATE) corrects it.',
    ['page', 'count', 'scale', 'units']],
  [/^PDFIMPORT: Used (\d+) pages side by side at (1:[\d.,]+) \(([a-z]+)\)\. Check a known length with DIST; Calibrate Scale \(CALIBRATE\) corrects it\.$/,
    'PDFIMPORT: Used {count} pages side by side at {scale} ({units}). Check a known length with DIST; Calibrate Scale (CALIBRATE) corrects it.',
    ['count', 'scale', 'units']],
  [/^Opening (".*") was cancelled\.$/s, 'Opening {file} was cancelled.', ['file']],
  [/^BLOCK (".*") defined \((\d+) entit(?:y|ies)\)\.$/s,
    (m) => one(m[2], 'BLOCK {name} defined (1 entity).', 'BLOCK {name} defined ({count} entities).'), ['name', 'count']],
  // insert-feltvaerdier-01: fields placed before the block (free ATTDEF) became its fields.
  [/^BLOCK: (\d+) fields? placed before the block became its fields?\. INSERT asks for (?:its|their) values?\.$/,
    (m) => one(m[1], 'BLOCK: 1 field placed before the block became its field. INSERT asks for its value.',
      'BLOCK: {count} fields placed before the block became its fields. INSERT asks for their values.'), ['count']],
  [/^FIND: Replaced (\d+) occurrences?(?:\(s\))? of (".*") with (".*")\.$/s,
    (m) => one(m[1], 'FIND: Replaced 1 occurrence of {query} with {replacement}.', 'FIND: Replaced {count} occurrences of {query} with {replacement}.'),
    ['count', 'query', 'replacement']],
  // find-erstat-alt-01: Find & Replace never changes a locked layer and says so. {layers} are the layer names.
  [/^FIND: (\d+) on locked layers not changed \((.*)\)\. Unlock the layer in the Layers panel and replace again\.$/s,
    'FIND: {count} on locked layers not changed ({layers}). Unlock the layer in the Layers panel and replace again.', ['count', 'layers']],
  // find-erstat-rest-01: text the drawing does not show, left out by the user.
  [/^FIND: (\d+) not visible \(layer off or frozen, or hidden\) not changed \((.*)\)\.$/s,
    'FIND: {count} not visible (layer off or frozen, or hidden) not changed ({layers}).', ['count', 'layers']],
  // hulantal-foraeldet-01: one-click hole diameter callout added from the outcome banner.
  [/^SMARTDIM: Added 1 diameter dimension \(Ø([^)]+)\)\.$/, 'SMARTDIM: Added 1 diameter dimension (Ø{dia}).', ['dia']],
  [/^SMARTDIM: Added (\d+) diameter dimensions\.$/, 'SMARTDIM: Added {count} diameter dimensions.', ['count']],
];

function re(source: string, flags = ''): RegExp {
  return new RegExp(`^${source}$`, flags);
}

function lookup(key: string, lang: AppLanguage, values: Record<string, string> = {}): string | null {
  const full = PREFIX + key;
  if (!hasUiKey(full, lang)) return null;
  const hit = trUi(full, lang);
  return hit === full ? null : formatUi(hit, values);
}

function fill(line: string, lang: AppLanguage): string | null {
  for (const [pattern, template, names] of TEMPLATES) {
    const m = pattern.exec(line);
    if (!m) continue;
    const key = typeof template === 'string' ? template : template(m);
    const values: Record<string, string> = {};
    names.forEach((name, i) => { if (name && m[i + 1] !== undefined) values[name] = m[i + 1]; });
    // A reason the app knows (the redline import errors) is shown in the UI language too.
    if (values.error !== undefined) values.error = lookup(values.error, lang) ?? values.error;
    // The XATTACH line ends with the placement prompt, in the UI language like the prompt itself (oversaet-prompter-rest).
    if (values.prompt !== undefined) values.prompt = catalogPrompt(values.prompt, lang) ?? values.prompt;
    return lookup(key, lang, values);
  }
  return null;
}

/** "PREEXPORTAUDIT: <check>: selected 2 object(s)." / "…: zoomed to 3 place(s)." The check title is UI text. */
function preExportFocus(line: string, lang: AppLanguage): string | null {
  const m = /^PREEXPORTAUDIT: (.+): (selected (\d+) object\(s\)|zoomed to (\d+) place\(s\))\.$/s.exec(line);
  if (!m) return null;
  const count = m[3] ?? m[4];
  const key = m[3] !== undefined
    ? one(count, 'PREEXPORTAUDIT: {title}: selected 1 object.', 'PREEXPORTAUDIT: {title}: selected {count} objects.')
    : one(count, 'PREEXPORTAUDIT: {title}: zoomed to 1 place.', 'PREEXPORTAUDIT: {title}: zoomed to {count} places.');
  return lookup(key, lang, { title: lookup(m[1], lang) ?? trUi(m[1], lang), count });
}

/** What a placement dialog places (TABLE, DATALINK, TOLERANCE, FIELD), as the dialogs name it. */
function placedNoun(noun: string, lang: AppLanguage): string | null {
  if (noun === 'objects' || noun === 'object' || noun === 'GD&T frame') return lookup(noun, lang);
  const table = /^(linked )?table \((\d+)×(\d+)\)$/.exec(noun);
  if (table) return lookup(table[1] ? 'linked table ({rows}×{cols})' : 'table ({rows}×{cols})', lang, { rows: table[2], cols: table[3] });
  const field = /^field (".*")$/s.exec(noun);
  return field ? lookup('field {name}', lang, { name: field[1] }) : null;
}

/** "TRACE mode active: exit Trace before placing <noun>." and "<CMD>: Switch to the Model tab to place the <noun>, …". */
function placementLine(line: string, lang: AppLanguage): string | null {
  let m = /^TRACE mode active: exit Trace before placing (.+)\.$/s.exec(line);
  let noun = m && placedNoun(m[1], lang);
  if (m && noun !== null) return lookup('TRACE mode active: exit Trace before placing {noun}.', lang, { noun });
  m = /^([A-Z][A-Z0-9_]*): Switch to the Model tab to place the (.+), then open the dialog again \(your values are kept\)\.$/s.exec(line);
  noun = m && placedNoun(m[2], lang);
  return m && noun !== null
    ? lookup('{cmd}: Switch to the Model tab to place the {noun}, then open the dialog again (your values are kept).', lang, { cmd: m[1], noun })
    : null;
}

/** "1 page" / "3 pages": a count in an import summary, as its own key. */
function counted(n: string, singular: string, plural: string, lang: AppLanguage): string | null {
  return lookup(one(n, singular, plural), lang, { count: n });
}

/**
 * "PDFIMPORT: Imported "a.pdf" (2 page(s), 40 vectors, 3 texts).", "PDFIMPORT: Joined 248 text pieces into 47 texts."
 * and the AIIMPORT summary with its curves and layers.
 */
function importSummary(line: string, lang: AppLanguage): string | null {
  let m = /^PDFIMPORT: Imported (".*") \((\d+) pages?(?:\(s\))?, (\d+) vectors?, (\d+) texts?\)\.$/s.exec(line);
  if (m) {
    const pages = counted(m[2], '1 page', '{count} pages', lang);
    const vectors = counted(m[3], '1 vector', '{count} vectors', lang);
    const texts = counted(m[4], '1 text', '{count} texts', lang);
    return pages && vectors && texts ? lookup('PDFIMPORT: Imported {file} ({pages}, {vectors}, {texts}).', lang, { file: m[1], pages, vectors, texts }) : null;
  }
  m = /^PDFIMPORT: Joined (\d+) text pieces into (\d+) texts?\.$/.exec(line);
  if (m) {
    const pieces = lookup('{count} text pieces', lang, { count: m[1] });
    const texts = counted(m[2], '1 text', '{count} texts', lang);
    return pieces && texts ? lookup('PDFIMPORT: Joined {pieces} into {texts}.', lang, { pieces, texts }) : null;
  }
  m = /^AIIMPORT: Imported (".*?") \[(PDF-compatible \.ai|Legacy PostScript \.ai)\] \((\d+) artboards?(?:\(s\))?, (\d+) vectors?(?: \(([^()]*)\))?, (\d+) texts?(?: — (\d+) layers?(?:\(s\))?: (.*))?\)\.$/s.exec(line);
  if (!m) return null;
  const curves = m[5] === undefined ? '' : m[5].split(', ').map((part) => {
    const c = /^(\d+) (circle|arc|spline)s?$/.exec(part);
    return c && counted(c[1], `1 ${c[2]}`, `{count} ${c[2]}s`, lang);
  });
  if (Array.isArray(curves) && curves.some((part) => part === null)) return null;
  const parts = [
    lookup(m[2], lang),
    counted(m[3], '1 artboard', '{count} artboards', lang),
    counted(m[4], '1 vector', '{count} vectors', lang),
    counted(m[6], '1 text', '{count} texts', lang),
    m[7] === undefined ? '' : counted(m[7], '1 layer', '{count} layers', lang),
  ];
  if (parts.some((part) => part === null)) return null;
  const [format, artboards, vectors, texts, layers] = parts as string[];
  const summary = lookup('AIIMPORT: Imported {file} [{format}] ({artboards}, {vectors}{curves}, {texts}{layers}).', lang, {
    file: m[1], format, artboards, vectors, texts,
    curves: Array.isArray(curves) ? ` (${curves.join(', ')})` : '',
    layers: m[7] === undefined ? '' : ` — ${layers}: ${m[8]}`,
  });
  return summary;
}

/** A UI catalog key (no history prefix) in the UI language, or null when the catalog does not have it. */
function uiText(key: string, lang: AppLanguage, values: Record<string, string> = {}): string | null {
  if (!hasUiKey(key, lang)) return null;
  return formatUi(trUi(key, lang), values);
}

const SVG_LABELS: ReadonlySet<string> = new Set(['Fills (outline kept)', ...SVG_SKIPPED_LABELS.map(([, label]) => label)]);

/** svg-import-kurver-01: the SVG import summary lines (svgImportSummary), with the import notice's own keys. */
function svgSummaryLine(line: string, lang: AppLanguage): string | null {
  const mark = new Intl.NumberFormat(appLanguageTag(lang)).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
  let m = /^Solid fills imported: (\d+)\.$/.exec(line);
  if (m) return uiText(SOLID_SUMMARY, lang, { count: m[1] });
  m = /^SVG imported: (\d+) objects?, (\d+(?:\.\d+)?) × (\d+(?:\.\d+)?) mm\.$/.exec(line);
  if (m) return uiText(svgImportedTemplate(Number(m[1])), lang, { count: m[1], width: m[2].replace('.', mark), height: m[3].replace('.', mark) });
  m = /^Texts as single-line text \(font not kept\): (\d+)\.$/.exec(line);
  if (m) return uiText(SVG_SUMMARY_TEXTS, lang, { count: m[1] });
  m = /^Not imported: (.+)\.$/s.exec(line);
  if (!m) return null;
  const items = m[1].split(', ').map((item) => {
    const part = /^(.+): (\d+)$/.exec(item);
    return part && SVG_LABELS.has(part[1]) ? `${uiText(part[1], lang) ?? part[1]}: ${part[2]}` : null;
  });
  return items.every((item) => item !== null) ? uiText(SVG_SUMMARY_NOT_IMPORTED, lang, { list: items.join(', ') }) : null;
}

const UNIT_WORDS = '(millimeters|centimeters|meters|inches|feet)';
const UNIT_SCALE_LINE = new RegExp(`^(PASTE|XATTACH): Scaled (1/)?(\\d+(?:\\.\\d+)?): ${UNIT_WORDS} to ${UNIT_WORDS}\\.$`);

/** kopi-enheder-01: "PASTE: Scaled 1/25.4: millimeters to inches." with the unit names and decimal mark of the UI language. */
function unitScaleLine(line: string, lang: AppLanguage): string | null {
  const m = UNIT_SCALE_LINE.exec(line);
  if (!m) return null;
  const from = lookup(m[4], lang);
  const to = lookup(m[5], lang);
  if (from === null || to === null) return null;
  const mark = new Intl.NumberFormat(appLanguageTag(lang)).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
  return lookup('{cmd}: Scaled {factor}: {from} to {to}.', lang, { cmd: m[1], factor: (m[2] ?? '') + m[3].replace('.', mark), from, to });
}

const NOTE_PATTERNS = NOTE_TEMPLATES.map(([pattern, template, names]) =>
  [new RegExp(`^(?:${pattern.source})(?= |$)`, pattern.flags), template, names] as const);

/** One SMARTDIM note, or several in a row (joined with a space), from the start of text. */
function notesLine(text: string, lang: AppLanguage): string | null {
  const out: string[] = [];
  let rest = text;
  while (rest) {
    let hit: [number, string] | null = null;
    const fixed = NOTES.find((note) => rest.startsWith(note) && (rest.length === note.length || rest[note.length] === ' '));
    if (fixed !== undefined) {
      const shown = lookup(fixed, lang);
      if (shown !== null) hit = [fixed.length, shown];
    } else {
      for (const [pattern, template, names] of NOTE_PATTERNS) {
        const m = pattern.exec(rest);
        if (!m) continue;
        const values: Record<string, string> = {};
        names.forEach((name, i) => { if (name && m[i + 1] !== undefined) values[name] = m[i + 1]; });
        const shown = lookup(typeof template === 'string' ? template : template(m), lang, values);
        if (shown !== null) hit = [m[0].length, shown];
        break;
      }
    }
    if (!hit) return null;
    out.push(hit[1]);
    rest = rest.slice(hit[0]).replace(/^ /, '');
  }
  return out.join(' ');
}

/** "Smart Dimension: <notes>" and a note on its own line. */
function smartDimLine(line: string, lang: AppLanguage): string | null {
  const m = /^Smart Dimension: (.+)$/s.exec(line);
  if (!m) return notesLine(line, lang);
  const notes = notesLine(m[1], lang);
  return notes === null ? null : lookup('Smart Dimension: {notes}', lang, { notes });
}

/** Translation of an app history line this file covers, or null when the line is not one of them. */
export function appHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  if (LINES.has(line)) return lookup(line, lang);
  return preExportFocus(line, lang) ?? placementLine(line, lang) ?? fill(line, lang) ?? importSummary(line, lang) ?? unitScaleLine(line, lang) ?? svgSummaryLine(line, lang) ?? smartDimLine(line, lang);
}

/** Every catalog key this file uses (without the prefix), for the catalog test. */
export function appHistoryKeys(): string[] {
  return Object.keys(UI_TRANSLATIONS.en).filter((key) => key.startsWith(PREFIX)).map((key) => key.slice(PREFIX.length));
}
