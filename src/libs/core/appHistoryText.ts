import { trUi, UI_TRANSLATIONS, formatUi, type AppLanguage } from './i18n';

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
  // The SMARTDIM notes that send the user back to pick the part (partDimensions, shown on their own line).
  'Select the part outline and its holes.',
  'Check the circular outline and select one complete part with its holes.',
  'Only holes selected. Add the part outline to measure its size and locate the holes.',
  'Incomplete outline or circle outside the part. Select one closed outline and its holes.',
  'Overlapping or nested holes. Check the circles and select only the holes in material.',
  'Separate outlines or gaps. Select one part or extend the edges to meet at the corners.',
  'Cannot verify holes. Pick a closed outline and its holes only. For gaps, extend the edges or close the polyline.',
  'A circle crosses the outline or lies outside the material. Select the part and its holes without frames or extra geometry.',
  // F8: PURGE from the Ribbon.
  'PURGE: No unused layers or block definitions found.',
  'PURGE is not available inside Block Editor (BEDIT). Save or close the block first.',
  'TRACE mode active: exit Trace before running PURGE on the base drawing.',
  // F4: save and export.
  'SAVEAS cancelled. The drawing was closed.',
  // App: AI agent, Trace, symbols, settings, blocks, paste, imports, autosave, layers.
  'AI agent ▸ Connected. This window shows what your AI app does in Desk2D — you can keep working in it.',
  'TRACE is not available inside Block Editor (BEDIT). Save or close the block first.',
  'SYMBOLS: Switch to Model Space to place symbols.',
  'SYMBOLS: Switch to Model Space before placing symbols on canvas.',
  'SYMBOLS: The symbol on the cursor now uses the new size (the tile shows its real size).',
  'TRACE mode active: exit Trace before placing new symbol block definitions.',
  'TRACE mode active: exit Trace before saving custom symbol palette folders.',
  'Settings: Startup default-app prompt disabled (re-enable anytime in Settings).',
  'Settings: Startup default-app prompt enabled.',
  'TRACE mode active: exit Trace before editing block definitions (BEDIT).',
  'BEDIT: Already editing a block in this tab. Save or Close it first.',
  'BSAVE: Not currently in Block Editor (run BEDIT first).',
  'BSAVE: Exit active TRACE before saving block edits.',
  'BCLOSE: Not currently in Block Editor.',
  'BCLOSE: Kept editing.',
  'Tip: Open Tools -> AI -> Laser (or type AILASER) to auto-close gaps, merge overlaps, add stencil bridges, fit smooth arcs & export laser-ready DXF/SVG.',
  'COPYCLIP: Block fields have unique names. Use Add Field to create another field.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to cut base geometry.',
  'PASTE: Paste cut block fields back into the Block Editor session they came from.',
  'PASTE: A field from this clipboard is already in the block. Each field name can appear once.',
  'TRACE mode active: cannot import new block definitions while in Trace. Exit Trace to paste external blocks.',
  'WIREREPORT: Click where the wire list table goes (top-left corner) · Esc = cancel.',
  'Opened Bug Report & Feature Request dialog.',
  'Opened Desk2D Software Update dialog and checked for updates.',
  'Opened Connect AI Agent. Check connection options for this edition.',
  'Autosave warning: the open drawings together are too large for a recovery copy on this device (it could not be restored), so the recovery copy was not updated and any earlier one is older — please save manually (SAVE / Ctrl+S, e.g. as DXF).',
  'Autosave warning: this drawing is too large for a recovery copy on this device (it could not be restored), so the recovery copy was not updated and any earlier one is older — please save manually (SAVE / Ctrl+S, e.g. as DXF).',
  'Autosave warning: Browser storage quota exceeded — existing recovery copies were preserved; please save manually (SAVE / Ctrl+S).',
  'Autosave warning: Browser storage unavailable — please save your drawing manually (SAVE / Ctrl+S).',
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
]);

const TEMPLATES: readonly Template[] = [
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
  [/^(DWGOUT|WBLOCK): Cancelled — (".*") has (\d+) hidden object\(s\)\.$/s,
    (m) => one(m[3], '{cmd}: Cancelled — {name} has 1 hidden object.', '{cmd}: Cancelled — {name} has {count} hidden objects.'), ['cmd', 'name', 'count']],
  [/^(EXPORTALLPDF|BATCHEXPORT): Exported (\d+) (sheet|drawing)\(s\) to (".*") \((\d+) bytes\)\.$/s,
    (m) => `{cmd}: Exported ${one(m[2], `1 ${m[3]}`, `{count} ${m[3]}s`)} to {file} ({bytes} bytes).`, ['cmd', 'count', '', 'file', 'bytes']],
  [/^Batch export error: (.*)$/s, 'Batch export error: {error}', ['error']],
  [/^Batch export notice: (.*)$/s, 'Batch export notice: {notice}', ['notice']],
  [/^PDF export notice: (.*)\.$/s, 'PDF export notice: {notice}.', ['notice']],
  [/^SAVEGIT: Saved deterministic Git-friendly (".*")\.$/s, 'SAVEGIT: Saved deterministic Git-friendly {file}.', ['file']],
  // App: symbols, settings, imports, blocks, paste, xrefs, PDF.
  [/^SYMBOLS: Cannot place (".*") inside (".*") \(circular block reference\)\.$/s, 'SYMBOLS: Cannot place {name} inside {block} (circular block reference).', ['name', 'block']],
  [/^SYMBOLS: Now placing (".*") — keep clicking on the canvas \(R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'SYMBOLS: Now placing {name} — keep clicking on the canvas (R rotate 90° · F flip · Esc/Enter done).', ['name']],
  [/^SYMBOLS: Click on the canvas to place (".*") \(live preview & OSNAP · R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'SYMBOLS: Click on the canvas to place {name} (live preview & OSNAP · R rotate 90° · F flip · Esc/Enter done).', ['name']],
  [/^Settings: Default new drawing file type set to (\.[a-z0-9]+ \([A-Z0-9]+\))\.$/, 'Settings: Default new drawing file type set to {format}.', ['format']],
  [/^Paper Space is active \((".*")\): IMAGEATTACH targets Model Space geometry\. Switch to Model Space \(click "Model" or type MSPACE\) first\.$/s,
    'Paper Space is active ({layout}): IMAGEATTACH targets Model Space geometry. Switch to Model Space (click "Model" or type MSPACE) first.', ['layout']],
  [/^Paper Space is active \((".*")\): (".*") targets Model Space geometry\. Switch to Model Space \(click "Model" or type MSPACE\) first\.$/s,
    'Paper Space is active ({layout}): {cmd} targets Model Space geometry. Switch to Model Space (click "Model" or type MSPACE) first.', ['layout', 'cmd']],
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
  [/^PDFATTACH: Attached live PDF underlay (".*") \((\d+) page\(s\), (\d+)×(\d+) mm\) with OSNAP enabled\. Use PDFCLIP to clip or switch pages\.$/s,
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
  [/^Pasted (\d+) object\(s\) into active Trace\.$/, (m) => one(m[1], 'Pasted 1 object into active Trace.', 'Pasted {count} objects into active Trace.'), ['count']],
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
  [/^Skipped dropped folder\(s\): (.*) — drop individual \.DWG, \.DXF, \.F2D, \.DWT, \.PDF, \.SVG, or image files\.$/s,
    'Skipped dropped folder(s): {names} — drop individual .DWG, .DXF, .F2D, .DWT, .PDF, .SVG, or image files.', ['names']],
  [/^TRACE: Exited active review trace\. New objects now draw on the base model\.(?: \(The unfinished ([A-Z0-9_-]+) was cancelled\.\))?$/,
    (m) => (m[1] ? 'TRACE: Exited active review trace. New objects now draw on the base model. (The unfinished {cmd} was cancelled.)'
      : 'TRACE: Exited active review trace. New objects now draw on the base model.'), ['cmd']],
  [/^BEDIT: Moved field (".*")\.$/s, 'BEDIT: Moved field {name}.', ['name']],
  [/^Dynamic Block grip updated on (\S+)\.$/, 'Dynamic Block grip updated on {id}.', ['id']],
  [/^TOOLPALETTES: Saved (\d+) drawing block\(s\) to (".*") \(My Blocks\)\.$/s,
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
  [/^BEDIT: Updated block definition (".*") \((\d+) entities\)\.$/s,
    (m) => one(m[2], 'BEDIT: Updated block definition {name} (1 entity).', 'BEDIT: Updated block definition {name} ({count} entities).'), ['name', 'count']],
  [/^BEDIT: Deleted block (".*") and (\d+) model insertion\(s\)\.$/s,
    (m) => one(m[2], 'BEDIT: Deleted block {name} and 1 model insertion.', 'BEDIT: Deleted block {name} and {count} model insertions.'), ['name', 'count']],
  [/^BEDIT: Cancelled deletion of block (".*")\.$/s, 'BEDIT: Cancelled deletion of block {name}.', ['name']],
];

function re(source: string, flags = ''): RegExp {
  return new RegExp(`^${source}$`, flags);
}

function lookup(key: string, lang: AppLanguage, values: Record<string, string> = {}): string | null {
  const full = PREFIX + key;
  if (!Object.prototype.hasOwnProperty.call(UI_TRANSLATIONS.en, full)) return null;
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
  return lookup(key, lang, { title: trUi(m[1], lang), count });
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

/** Translation of an app history line this file covers, or null when the line is not one of them. */
export function appHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  if (LINES.has(line)) return lookup(line, lang);
  return preExportFocus(line, lang) ?? placementLine(line, lang) ?? fill(line, lang);
}

/** Every catalog key this file uses (without the prefix), for the catalog test. */
export function appHistoryKeys(): string[] {
  return Object.keys(UI_TRANSLATIONS.en).filter((key) => key.startsWith(PREFIX)).map((key) => key.slice(PREFIX.length));
}
