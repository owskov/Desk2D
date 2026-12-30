import { trFmt, trUi, hasUiKey, type AppLanguage } from './i18n';
import { fill, NUM, type Template } from './runnerResultText';
import { LAYER_WITH_ARGUMENT_HINT, UNAVAILABLE_TEXT } from './commandWords';

// #308: the history lines left in English after #297. The engine and the app keep writing English, so scripts,
// MCP and tests read the same text; the line is translated when it is shown. Command names, the options and
// keywords the user types (ALL / L / P / W / C, ON/OFF in "use ON or OFF"), numbers and names users gave
// (files, layers, blocks, views, snapshots, entity types) are copied unchanged. Lines with a count get a
// singular and a plural key.

const one = (n: string, singular: string, plural: string) => (n === '1' ? singular : plural);
const re = (source: string, flags = '') => new RegExp(`^${source}$`, flags);
const CMD = '(-?[A-Z][A-Z0-9_]*)';

const LINES: ReadonlySet<string> = new Set([
  // Command runner.
  'Regenerating model... done.',
  'Layer Properties Manager opened.',
  'Properties Inspector opened.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to lock or unlock base layers.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.',
  'Radius must be > 0.',
  'Points must be distinct.',
  'Points are collinear — pick a non-collinear third point.',
  'Arc points are collinear.',
  'Object is on a locked layer.',
  'Cannot explode this entity type.',
  'All segments already undone.',
  'All polyline segments already undone.',
  'WIPEOUT frames set to ON.',
  // tekst-i-drejet-ucs-01: UCS options, TEXT height, PDMODE and PDSIZE on the command line.
  'UCS: There is no previous UCS.',
  'TEXT: The height must be greater than 0.',
  'PDMODE: Type a whole number from 0 to 100: 0 dot, 1 nothing, 2 +, 3 X, 4 short line. Add 32 for a circle and 64 for a square (34 = circle with +).',
  'PDSIZE: Type a number: 0 = 5% of the view, a negative number = percent of the view, a positive number = size in drawing units.',
  'WIPEOUT frames set to OFF.',
  'UCS reset to World (0, 0, 0°).',
  'UCS origin updated.',
  // bank-f-033-02: the short runner lines the sentence guard did not see (one lowercase word).
  'LINE closed.',
  'TEXT cancelled.',
  '-LAYER finished.',
  'MLINE created.',
  'WIPEOUT created.',
  'REVCLOUD created.',
  'DIMANGULAR: Select a second straight line.',
  'DIMANGULAR: Select a different second line.',
  'DIMANGULAR: The selected lines are parallel and do not form an angle.',
  // App: clipboard, erase, layers, tabs and views.
  'Command step undone.',
  'OOPS: Nothing recently erased in this drawing to restore.',
  'OOPS: Nothing recently erased in this Block Editor session.',
  'COPYCLIP: No objects selected.',
  'CUTCLIP: No unlocked objects selected.',
  'PASTE: Switch to Model Space to paste geometry.',
  'Clipboard is empty.',
  'LAYUNISO: Restored layers to pre-isolation state (preserving new layers).',
  'LAYUNISO: All layers turned On.',
  'All layers turned On and Thawed.',
  'SELECTALL: Switch to Model Space to select model geometry.',
  'CLOSE cancelled (drawing was not saved).',
  'CLOSEOTHERS: Only one tab is open.',
  'Close Saved Tabs: Only one tab is open.',
  'Close Saved Tabs: All open tabs have unsaved changes.',
  'VIEW: Restored saved camera view.',
  'VIEW: Deleted saved view.',
  // script-svar-01: the dash commands a script answers.
  'WBLOCK: For objects, click the "Model" tab and run the script again.',
  '-PURGE: Desk2D keeps no zero-length geometry, empty texts or orphaned data to purge.',
  '-PURGE: Desk2D purges only unused layers and blocks. Nothing else was purged.',
  'PLOT: Not plotted (Proceed with plot = No).',
  'MTEXT: No text was typed, so nothing was placed.',
  'UNITS: Desk2D shows lengths as decimals.',
  'UNITS: Desk2D measures angles in decimal degrees from east, counterclockwise.',
  'MSPACE: Switched to Model Space.',
  // Words for things Desk2D does not have: the closest thing that does the same (commandWords.ts).
  'DIMEDIT: Choose a direction different from the dimension line.',
  'DIMEDIT: Extension lines updated.',
  'ELLIPSE: Isocircle created.',
  ...Object.entries(UNAVAILABLE_TEXT).filter(([k]) => k !== 'notAvailable').map(([, line]) => line),
  LAYER_WITH_ARGUMENT_HINT,
]);

const TEMPLATES: readonly Template[] = [
  // The select step every modify command shares ("<CMD>: …", written as `${state.name}: …`).
  [re(`${CMD}: (\\d+) object\\(s\\) selected\\.`), (m) => one(m[2], '{cmd}: 1 object selected.', '{cmd}: {count} objects selected.'), ['cmd', 'count']],
  [re(`${CMD}: No object at click point\\. Click object or press Enter when done\\.`),
    '{cmd}: No object at click point. Click object or press Enter when done.', ['cmd']],
  [re(`${CMD}: Object is on a locked layer\\.`), '{cmd}: Object is on a locked layer.', ['cmd']],
  [re(`${CMD}: Click a line, polyline, circle, arc, ellipse, or spline\\.`), '{cmd}: Click a line, polyline, circle, arc, ellipse, or spline.', ['cmd']],
  [re(`${CMD}: Click a Circle or Arc\\.`), '{cmd}: Click a Circle or Arc.', ['cmd']],
  [re(`${CMD}: That polyline segment is straight\\. Click a circle, an arc or a curved segment\\.`),
    '{cmd}: That polyline segment is straight. Click a circle, an arc or a curved segment.', ['cmd']],
  [re(`${CMD}: That region edge is straight\\. Click a round hole, a curved edge or a rounded corner, or use DIMLINEAR\\.`),
    '{cmd}: That region edge is straight. Click a round hole, a curved edge or a rounded corner, or use DIMLINEAR.', ['cmd']],
  [re(`${CMD}: You clicked inside the region, not on a curved edge\\. Click directly on the rim of a round hole, a curved outer edge or a rounded corner\\.`),
    '{cmd}: You clicked inside the region, not on a curved edge. Click directly on the rim of a round hole, a curved outer edge or a rounded corner.', ['cmd']],
  [re(`${CMD}: That curve is not circular \\(e\\.g\\. an ellipse, spline or stretched edge\\)\\. Click a circle, circular arc or round hole, or measure it with DIMLINEAR\\.`),
    '{cmd}: That curve is not circular (e.g. an ellipse, spline or stretched edge). Click a circle, circular arc or round hole, or measure it with DIMLINEAR.', ['cmd']],
  [re(`${CMD}: A straight line has no radius or diameter\\. Click a circle, arc, round hole or rounded corner, or use DIMLINEAR\\.`),
    '{cmd}: A straight line has no radius or diameter. Click a circle, arc, round hole or rounded corner, or use DIMLINEAR.', ['cmd']],
  // udvikling-opstart-01: SMARTDIM's own select step keeps the wording of smartDimDisplay for more than 1 object.
  [re(`(?!SMARTDIM: Selected all (?!1 ))${CMD}: Selected all (\\d+) unlocked visible object\\(s\\)\\. (Press Enter to continue|Choose Done or press Enter)\\.`),
    (m) => `{cmd}: ${one(m[2], 'Selected the only unlocked visible object.', 'Selected all {count} unlocked visible objects.')} ${m[3]}.`, ['cmd', 'count']],
  [re(`${CMD}: No unlocked visible objects in drawing\\.`), '{cmd}: No unlocked visible objects in drawing.', ['cmd']],
  [re(`${CMD}: Added last object \\(([^()]+)\\)\\.`), '{cmd}: Added last object ({type}).', ['cmd', 'type']],
  [re(`${CMD}: (\\d+) object\\(s\\) in previous selection\\.`),
    (m) => one(m[2], '{cmd}: 1 object in previous selection.', '{cmd}: {count} objects in previous selection.'), ['cmd', 'count']],
  [re(`${CMD}: (\\d+) object\\(s\\) picked\\.`), (m) => one(m[2], '{cmd}: 1 object picked.', '{cmd}: {count} objects picked.'), ['cmd', 'count']],
  [re(`${CMD}: Nothing picked — using the whole drawing\\.`), '{cmd}: Nothing picked — using the whole drawing.', ['cmd']],
  [re(`${CMD}: Cancelled \\(select at least (\\d+) objects?\\)\\.`),
    (m) => one(m[2], '{cmd}: Cancelled (select at least 1 object).', '{cmd}: Cancelled (select at least {count} objects).'), ['cmd', 'count']],
  [re(`${CMD}: Click objects, type x,y / ALL / L / P / W / C, then press Enter\\.`),
    '{cmd}: Click objects, type x,y / ALL / L / P / W / C, then press Enter.', ['cmd']],
  [re(`${CMD}: No unlocked visible objects found\\.`), '{cmd}: No unlocked visible objects found.', ['cmd']],
  [re(`${CMD}: No blocks defined in drawing yet\\.`), '{cmd}: No blocks defined in drawing yet.', ['cmd']],
  [re(`${CMD}: Block (".*") not found\\.`, 's'), '{cmd}: Block {name} not found.', ['cmd', 'name']],
  [re(`${CMD}: Placed (\\d+) aligned (".*") block\\(s\\)\\.`, 's'),
    (m) => one(m[2], '{cmd}: Placed 1 aligned {name} block.', '{cmd}: Placed {count} aligned {name} blocks.'), ['cmd', 'count', 'name']],
  [re(`${CMD}: Placed (\\d+) point node\\(s\\)\\.`), (m) => one(m[2], '{cmd}: Placed 1 point node.', '{cmd}: Placed {count} point nodes.'), ['cmd', 'count']],
  [re(`${CMD}: Create a Linear or Aligned dimension first\\.`), '{cmd}: Create a Linear or Aligned dimension first.', ['cmd']],
  [re(`${CMD}: (Locked|Unlocked) layer (".*")\\.`, 's'), (m) => `{cmd}: ${m[2]} layer {name}.`, ['cmd', '', 'name']],
  [re(`${CMD}: Undid last step\\.`), '{cmd}: Undid last step.', ['cmd']],
  [re(`${CMD}: Nothing to undo in this command\\. Press Esc to exit\\.`), '{cmd}: Nothing to undo in this command. Press Esc to exit.', ['cmd']],
  [re(`${CMD}: First pick cleared\\.`), '{cmd}: First pick cleared.', ['cmd']],
  [re(`${CMD}: Base point cleared\\.`), '{cmd}: Base point cleared.', ['cmd']],
  [re(`${CMD}: Returned to object selection\\.`), '{cmd}: Returned to object selection.', ['cmd']],
  // fortryd-alle-01: in-command step-undo messages and Esc completion summaries.
  [re(`${CMD}: Point modifier cleared\\.`), '{cmd}: Point modifier cleared.', ['cmd']],
  [re(`${CMD}: Last picked object removed\\.`), '{cmd}: Last picked object removed.', ['cmd']],
  [re(`${CMD}: Last selection step undone\\.`), '{cmd}: Last selection step undone.', ['cmd']],
  [re(`${CMD}: Selection change undone\\.`), '{cmd}: Selection change undone.', ['cmd']],
  [re(`${CMD}: First corner cleared\\.`), '{cmd}: First corner cleared.', ['cmd']],
  [re(`${CMD}: First mirror point cleared\\.`), '{cmd}: First mirror point cleared.', ['cmd']],
  [re(`${CMD}: Second mirror point cleared\\.`), '{cmd}: Second mirror point cleared.', ['cmd']],
  [re(`${CMD}: Returned to rotation angle\\.`), '{cmd}: Returned to rotation angle.', ['cmd']],
  [re(`${CMD}: First reference point cleared\\.`), '{cmd}: First reference point cleared.', ['cmd']],
  [re(`${CMD}: Reference angle cleared\\.`), '{cmd}: Reference angle cleared.', ['cmd']],
  [re(`${CMD}: Copy mode cleared\\.`), '{cmd}: Copy mode cleared.', ['cmd']],
  [re(`${CMD}: Stretch window cleared\\.`), '{cmd}: Stretch window cleared.', ['cmd']],
  [re(`${CMD}: First break point cleared\\.`), '{cmd}: First break point cleared.', ['cmd']],
  [re(`${CMD}: Selected object cleared\\.`), '{cmd}: Selected object cleared.', ['cmd']],
  [re(`${CMD}: Returned to second break point\\.`), '{cmd}: Returned to second break point.', ['cmd']],
  [re(`${CMD}: First distance cleared\\.`), '{cmd}: First distance cleared.', ['cmd']],
  [re(`${CMD}: Array type cleared\\.`), '{cmd}: Array type cleared.', ['cmd']],
  [re(`${CMD}: Row count cleared\\.`), '{cmd}: Row count cleared.', ['cmd']],
  [re(`${CMD}: Column count cleared\\.`), '{cmd}: Column count cleared.', ['cmd']],
  [re(`${CMD}: Row distance cleared\\.`), '{cmd}: Row distance cleared.', ['cmd']],
  [re(`${CMD}: Center point cleared\\.`), '{cmd}: Center point cleared.', ['cmd']],
  [re(`${CMD}: Item count cleared\\.`), '{cmd}: Item count cleared.', ['cmd']],
  [re(`${CMD}: Fill angle cleared\\.`), '{cmd}: Fill angle cleared.', ['cmd']],
  [re(`${CMD}: Path curve cleared\\.`), '{cmd}: Path curve cleared.', ['cmd']],
  [re(`${CMD}: Array method cleared\\.`), '{cmd}: Array method cleared.', ['cmd']],
  [re(`${CMD}: Spacing value cleared\\.`), '{cmd}: Spacing value cleared.', ['cmd']],
  [re(`${CMD}: Number of sides cleared\\.`), '{cmd}: Number of sides cleared.', ['cmd']],
  [re(`${CMD}: Diameter cleared\\.`), '{cmd}: Diameter cleared.', ['cmd']],
  [re(`${CMD}: First point cleared\\.`), '{cmd}: First point cleared.', ['cmd']],
  [re(`${CMD}: Second point cleared\\.`), '{cmd}: Second point cleared.', ['cmd']],
  [re(`${CMD}: Last point cleared\\.`), '{cmd}: Last point cleared.', ['cmd']],
  [re(`${CMD}: Text height cleared\\.`), '{cmd}: Text height cleared.', ['cmd']],
  [re(`${CMD}: Text rotation cleared\\.`), '{cmd}: Text rotation cleared.', ['cmd']],
  [re(`${CMD}: Returned to leader points\\.`), '{cmd}: Returned to leader points.', ['cmd']],
  [re(`${CMD}: Option cleared\\.`), '{cmd}: Option cleared.', ['cmd']],
  [re(`${CMD}: Undid last fillet\\.`), '{cmd}: Undid last fillet.', ['cmd']],
  [re(`${CMD}: Undid last chamfer\\.`), '{cmd}: Undid last chamfer.', ['cmd']],
  [re(`${CMD}: Undid last offset\\.`), '{cmd}: Undid last offset.', ['cmd']],
  [re(`${CMD}: Undid last copy\\.`), '{cmd}: Undid last copy.', ['cmd']],
  [re(`${CMD}: Undid last trim\\.`), '{cmd}: Undid last trim.', ['cmd']],
  [re(`${CMD}: Undid last extend\\.`), '{cmd}: Undid last extend.', ['cmd']],
  [re(`${CMD}: Undid last length change\\.`), '{cmd}: Undid last length change.', ['cmd']],
  [re(`${CMD}: Undid last dimension\\.`), '{cmd}: Undid last dimension.', ['cmd']],
  [re(`${CMD}: Undid last hatch\\.`), '{cmd}: Undid last hatch.', ['cmd']],
  [re(`${CMD}: Undid last point\\.`), '{cmd}: Undid last point.', ['cmd']],
  [re(`${CMD}: Done \\((\\d+) segments? drawn\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 segment drawn).', '{cmd}: Done ({count} segments drawn).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) objects? erased\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 object erased).', '{cmd}: Done ({count} objects erased).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) corners? rounded\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 corner rounded).', '{cmd}: Done ({count} corners rounded).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) corners? chamfered\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 corner chamfered).', '{cmd}: Done ({count} corners chamfered).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) offsets? created\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 offset created).', '{cmd}: Done ({count} offsets created).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) (?:copy|copies) placed\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 copy placed).', '{cmd}: Done ({count} copies placed).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) cuts? made\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 cut made).', '{cmd}: Done ({count} cuts made).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) objects? extended\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 object extended).', '{cmd}: Done ({count} objects extended).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) changes? made\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 change made).', '{cmd}: Done ({count} changes made).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) dimensions? created\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 dimension created).', '{cmd}: Done ({count} dimensions created).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) fills? created\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 fill created).', '{cmd}: Done ({count} fills created).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) points? placed\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 point placed).', '{cmd}: Done ({count} points placed).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) center marks? placed\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 center mark placed).', '{cmd}: Done ({count} center marks placed).'), ['cmd', 'count']],
  [re(`${CMD}: Done \\((\\d+) steps? completed\\)\\.`), (m) => one(m[2], '{cmd}: Done (1 step completed).', '{cmd}: Done ({count} steps completed).'), ['cmd', 'count']],
  // Other command runner lines.
  [re(`Invalid input (".*") for ${CMD} \\(use ON or OFF\\)\\.`, 's'), 'Invalid input {input} for {cmd} (use ON or OFF).', ['input', 'cmd']],
  [/^Unknown toggle command (".*")\.$/s, 'Unknown toggle command {name}.', ['name']],
  [/^(['_.-]*[A-Z][A-Z0-9_]*) is not available in Desk2D\.$/, UNAVAILABLE_TEXT.notAvailable, ['name']],
  [/^Unknown command (".*")\. Type HELP for all commands\.$/s, 'Unknown command {name}. Type HELP for all commands.', ['name']],
  [/^Unknown command (".*")\. Type HELP for all 155\+ commands\.$/s, 'Unknown command {name}. Type HELP for all 155+ commands.', ['name']],
  [/^Unknown command (".*")\. Did you mean:$/s, 'Unknown command {name}. Did you mean:', ['name']],
  [/^Unknown command (".*")\. Did you mean: (.+)\?$/s, 'Unknown command {name}. Did you mean: {suggestions}?', ['name', 'suggestions']],
  [re(`(.+) placed at \\(${NUM}, ${NUM}\\) — Ctrl\\+Z to undo\\.`, 's'), '{name} placed at ({x}, {y}) — Ctrl+Z to undo.', ['name', 'x', 'y']],
  [re(`M2P first point: \\(${NUM}, ${NUM}\\)`), 'M2P first point: ({x}, {y})', ['x', 'y']],
  [re(`FROM base point: \\(${NUM}, ${NUM}\\)`), 'FROM base point: ({x}, {y})', ['x', 'y']],
  [re(`XLINE placed at \\(${NUM}, ${NUM}\\)\\.`), 'XLINE placed at ({x}, {y}).', ['x', 'y']],
  [/^Exploded into (\d+) objects\.$/, (m) => one(m[1], 'Exploded into 1 object.', 'Exploded into {count} objects.'), ['count']],
  [re(`AREA \\(Region, (\\d+) boundary loop\\(s\\)\\): Area = ${NUM} (\\S*)² \\| Perimeter = ${NUM} (\\S*)`),
    (m) => one(m[1], 'AREA (Region, 1 boundary loop): Area = {area} {unit}² | Perimeter = {perimeter} {unit}',
      'AREA (Region, {count} boundary loops): Area = {area} {unit}² | Perimeter = {perimeter} {unit}'), ['count', 'area', 'unit', 'perimeter']],
  [re(`UCS set to origin \\(${NUM}, ${NUM}\\), rotation ${NUM}°\\.`), 'UCS set to origin ({x}, {y}), rotation {angle}°.', ['x', 'y', 'angle']],
  [re(`UCS origin moved to \\(${NUM}, ${NUM}\\)\\.`), 'UCS origin moved to ({x}, {y}).', ['x', 'y']],
  [re(`UCS rotated to ${NUM}°\\.`), 'UCS rotated to {angle}°.', ['angle']],
  [re(`UCS: "(.+)" is not available, because Desk2D draws in 2D\\. Use Z \\(turn\\), O \\(origin\\), P \\(previous\\), W \\(world\\) or A \\(angle\\), or click a new origin\\.`, 's'),
    'UCS: "{option}" is not available, because Desk2D draws in 2D. Use Z (turn), O (origin), P (previous), W (world) or A (angle), or click a new origin.', ['option']],
  [re(`PDMODE set to ${NUM}\\.`), 'PDMODE set to {value}.', ['value']],
  [re(`PDSIZE set to ${NUM}\\.`), 'PDSIZE set to {value}.', ['value']],
  [/^Invalid input: layer name (".*") contains forbidden DXF characters\.$/s, 'Invalid input: layer name {name} contains forbidden DXF characters.', ['name']],
  [/^Invalid input (".*") for -LAYER color\.$/s, 'Invalid input {input} for -LAYER color.', ['input']],
  [/^Invalid input (".*"): specify corner coordinate \(x,y\)\.$/s, 'Invalid input {input}: specify corner coordinate (x,y).', ['input']],
  [/^SPLINE created \((\d+) fit points\)\.$/, 'SPLINE created ({count} fit points).', ['count']],
  // broek-indtastning-01: which number a length such as 6-3/4 became (lengthReadingLine).
  [re(`([-+]?\\d+-\\d+/\\d+) was read as (\\d+) and (\\d+/\\d+) = ${NUM}\\. For \\2 minus \\3, type \\(\\2\\)-\\3\\.`),
    '{raw} was read as {whole} and {frac} = {value}. For {whole} minus {frac}, type ({whole})-{frac}.', ['raw', 'whole', 'frac', 'value']],
  [re(`([-+]?\\d+ +\\d+/\\d+) was read as (\\d+) and (\\d+/\\d+) = ${NUM}\\.`),
    '{raw} was read as {whole} and {frac} = {value}.', ['raw', 'whole', 'frac', 'value']],
  [re(`([-+]?\\d+-\\d+/\\d+) was calculated as (\\d+) minus (\\d+/\\d+) = ${NUM}\\. For \\2 and \\3, type \\2\\+\\3\\.`),
    '{raw} was calculated as {whole} minus {frac} = {value}. For {whole} and {frac}, type {whole}+{frac}.', ['raw', 'whole', 'frac', 'value']],
  // vinkel-broek-og-valg-01: <45 typed as an angle lock, and the bare number typed after it (angleInput.ts).
  [/^Invalid input (".*"): there is no angle lock with <\. Type the length and the angle together, for example @10<(.+)\.$/s,
    'Invalid input {input}: there is no angle lock with <. Type the length and the angle together, for example @10<{angle}.', ['input', 'angle']],
  [/^(.+?) was not used as a length toward the cursor, because there is no angle lock with <(.+)\. Type @\1<\2\.$/s,
    '{value} was not used as a length toward the cursor, because there is no angle lock with <{angle}. Type @{value}<{angle}.', ['value', 'angle']],
  // broek-mellemrum-01: feet/inch marks and invalid spaced fractions in inch/foot drawings (lengthFractions.ts).
  [/^Invalid input (".*")\. Check the length\. 16", 1', 1'4"\.$/s,
    "Invalid input {input}. Check the length. 16\", 1', 1'4\".", ['input']],
  [/^Invalid input (".*"): a space only joins a whole number and a proper fraction \(e\.g\. 14-1\/2\)\. Type (.+) for a sum\.$/s,
    'Invalid input {input}: a space only joins a whole number and a proper fraction (e.g. 14-1/2). Type {sum} for a sum.', ['input', 'sum']],
  [/^Invalid input (".*"): for a fraction type 14-1\/2 with a hyphen, or press Enter after each number\.$/s,
    'Invalid input {input}: for a fraction type 14-1/2 with a hyphen, or press Enter after each number.', ['input']],
  // bank-f-033-02: the drawing results. The command, its mode in parentheses (2P, TTR, SER …) and the sizes
  // (R=…, Ø=…, rx=…) stay as written.
  [/^(CIRCLE|ARC)( \([A-Za-z0-9]+\)|) created \(((?:R|Ø)=[^()]*)\)\.$/, (m) => `${m[1]}{mode} created ({size}).`, ['', 'mode', 'size']],
  [/^ELLIPSE created \(([Rr]x=[^()]*)\)\.$/, 'ELLIPSE created ({size}).', ['size']],
  [re(`POLYGON created \\((\\d+) sides, R=${NUM}\\)\\.`), 'POLYGON created ({count} sides, R={radius}).', ['count', 'radius']],
  [re(`POLYGON \\(Edge\\) created \\((\\d+) sides, edge=${NUM}\\)\\.`), 'POLYGON (Edge) created ({count} sides, edge={length}).', ['count', 'length']],
  [/^PLINE (created|closed) \((\d+) vertices\)\.$/, (m) => `PLINE ${m[1]} ({count} vertices).`, ['', 'count']],
  [/^(DIMANGULAR|DIMARC|DIMORDINATE|DIMRADIUS|DIMDIAMETER) created\.$/, '{cmd} created.', ['cmd']],
  [/^Selected (\d+) objects\.$/, (m) => one(m[1], 'Selected 1 object.', 'Selected {count} objects.'), ['count']],
  [/^LEADER created: (".*")\.$/s, 'LEADER created: {text}.', ['text']],
  [/^TEXT created: (".*") (\[.*\])\.$/s, 'TEXT created: {text} {style}.', ['text', 'style']],
  [/^TEXT created: (".*")\.$/s, 'TEXT created: {text}.', ['text']],
  // App: clipboard, erase, layers, tabs, views and opening a drawing.
  [/^Save cancelled \((".*")\)\.$/s, 'Save cancelled ({file}).', ['file']],
  [/^OOPS: Restored (\d+) erased object\(s\)(?: and (\d+) constraint\(s\))?\.$/,
    (m) => `OOPS: Restored ${one(m[1], '1 erased object', '{count} erased objects')}${m[2] ? ` and ${one(m[2], '1 constraint', '{constraints} constraints')}` : ''}.`,
    ['count', 'constraints']],
  [/^CLOSEALL: Closed (\d+) drawing tabs?(?:\(s\))?\.$/, (m) => one(m[1], 'CLOSEALL: Closed 1 drawing tab.', 'CLOSEALL: Closed {count} drawing tabs.'), ['count']],
  [/^CLOSEOTHERS: Closed (\d+) other tabs?(?:\(s\))?, kept (".*")\.$/s,
    (m) => one(m[1], 'CLOSEOTHERS: Closed 1 other tab, kept {name}.', 'CLOSEOTHERS: Closed {count} other tabs, kept {name}.'), ['count', 'name']],
  [/^Closed (\d+) saved tabs?(?:\(s\))?\.$/, (m) => one(m[1], 'Closed 1 saved tab.', 'Closed {count} saved tabs.'), ['count']],
  [/^Current layer set to (".*")\.$/s, 'Current layer set to {name}.', ['name']],
  [/^LAYERSTATE: (Saved|Restored|Deleted) snapshot (".*")\.$/s, (m) => `LAYERSTATE: ${m[1]} snapshot {name}.`, ['', 'name']],
  [/^Deleted layer (".*") \(all entities moved to layer 0\)\.$/s, 'Deleted layer {name} (all entities moved to layer 0).', ['name']],
  [/^Deleted layer (".*") \(all entities moved to layer 0\)\. Current layer is now 0\.$/s,
    'Deleted layer {name} (all entities moved to layer 0). Current layer is now 0.', ['name']],
  [/^Isolated layer (".*")\. \(Use LAYUNISO to restore\.\)$/s, 'Isolated layer {name}. (Use LAYUNISO to restore.)', ['name']],
  [/^VIEW: Saved named view (".*")\.$/s, 'VIEW: Saved named view {name}.', ['name']],
  // script-svar-01: the dash commands a script answers, and -HATCH P's scale and angle.
  [re(`Invalid input (".*") for ${CMD}: the selected objects already use (".*") \\(circular block reference\\)\\.`, 's'),
    'Invalid input {input} for {cmd}: the selected objects already use {name} (circular block reference).', ['input', 'cmd', 'name']],
  [re(`Invalid input "" for ${CMD}: Select objects \\(no objects were selected\\)\\.`), 'Invalid input "" for {cmd}: Select objects (no objects were selected).', ['cmd']],
  [/^VIEW: Restored view (".*")\.$/s, 'VIEW: Restored view {name}.', ['name']],
  [/^VIEW: Deleted (".*")\.$/s, 'VIEW: Deleted {names}.', ['names']],
  [re(`DIMSTYLE: (".*") — text height ${NUM}, arrow size ${NUM}, (\\d+) decimals, scale ${NUM}\\.`, 's'),
    'DIMSTYLE: {name} — text height {height}, arrow size {arrow}, {digits} decimals, scale {scale}.', ['name', 'height', 'arrow', 'digits', 'scale']],
  [/^DIMSTYLE: (".*") was not changed\.$/s, 'DIMSTYLE: {name} was not changed.', ['name']],
  [/^DIMSTYLE: Current dimension style: (".*")\.$/s, 'DIMSTYLE: Current dimension style: {name}.', ['name']],
  [/^DIMSTYLE: Saved the current settings as (".*"), now the current dimension style\.$/s,
    'DIMSTYLE: Saved the current settings as {name}, now the current dimension style.', ['name']],
  [/^UNITS: (\d+) decimal places?\.$/, (m) => one(m[1], 'UNITS: 1 decimal place.', 'UNITS: {count} decimal places.'), ['count']],
  [/^STYLE: (".*") is now the current text style\.$/s, 'STYLE: {name} is now the current text style.', ['name']],
  [re(`HATCH: Pattern scale set to ${NUM}\\.`), 'HATCH: Pattern scale set to {value}.', ['value']],
  [re(`HATCH: Pattern angle set to ${NUM}°\\.`), 'HATCH: Pattern angle set to {value}°.', ['value']],
  [/^Invalid input (".*") for HATCH: the scale must be greater than 0\.$/s, 'Invalid input {input} for HATCH: the scale must be greater than 0.', ['input']],
  [/^UNGROUP: Ungrouped (".*")\.$/s, 'UNGROUP: Ungrouped {name}.', ['name']],
  [/^GROUP: Grouped (\d+) objects? as (".*")\.$/s, (m) => one(m[1], 'GROUP: Grouped 1 object as {name}.', 'GROUP: Grouped {count} objects as {name}.'), ['count', 'name']],
  [/^BLOCK (".*") redefined \((\d+) entit(?:y|ies)\)\.$/s, (m) => one(m[2], 'BLOCK {name} redefined (1 entity).', 'BLOCK {name} redefined ({count} entities).'), ['name', 'count']],
  [/^FIND: No matches found for (".*")\.$/s, 'FIND: No matches found for {text}.', ['text']],
  [/^Decoding binary (DWG|DWT) (".*")\.\.\.$/s, (m) => `Decoding binary ${m[1]} {file}...`, ['', 'file']],
  [/^Opened drawing (".*")\.$/s, 'Opened drawing {file}.', ['file']],
  [/^Warning: DWG (".*") recovered with DWG reader warning\/error (.+) — drawing may be incomplete\.$/s,
    'Warning: DWG {file} recovered with DWG reader warning/error {code} — drawing may be incomplete.', ['file', 'code']],
];

/** Translation of a history line #308 covers, or null when the line is not one of them. */
export function historyRestLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  if (LINES.has(line)) return trUi(line, lang, 'log');
  return fill(line, TEMPLATES, lang);
}

// The import details in brackets on the "Opened" line, e.g. " [AC1015, 2 blocks]" or
// " [1 blocks, 3 skipped unsupported (MESH, 3DSOLID)]". The DWG version, entity types and error codes stay.
const DETAIL_TEMPLATES: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => string, readonly string[]]> = [
  [/^(\d+) blocks?$/, (m) => one(m[1], '1 block', '{count} blocks'), ['count']],
  [/^(\d+) paper space$/, (m) => one(m[1], '1 paper space', '{count} paper space'), ['count']],
  [/^(\d+) skipped unsupported \((.*)\)$/s, (m) => one(m[1], '1 skipped unsupported ({types})', '{count} skipped unsupported ({types})'), ['count', 'types']],
  [/^(\d+) skipped non-2D\/proxy$/, (m) => one(m[1], '1 skipped non-2D/proxy', '{count} skipped non-2D/proxy'), ['count']],
  [/^partial recovery error (.+)$/s, () => 'partial recovery error {code}', ['code']],
  [/^Binary DWG (\S+) detected inside \.dxf$/, () => 'Binary DWG {version} detected inside .dxf', ['version']],
  [/^Binary DWT (\S+)$/, () => 'Binary DWT {version}', ['version']],
  [/^(Desk2D template \.f2dt|Template \.dwt|Vector SVG)$/, (m) => m[1], []],
];

/** Split "a, b (c, d), e" on the commas outside parentheses. */
function detailParts(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === ',' && text[i + 1] === ' ') {
      parts.push(text.slice(start, i));
      start = i + 2;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function detailPart(part: string, lang: AppLanguage): string {
  for (const [pattern, keyOf, names] of DETAIL_TEMPLATES) {
    const m = pattern.exec(part);
    if (!m) continue;
    const key = keyOf(m);
    if (!hasUiKey(`opened::${key}`, lang)) return part;
    const values: Record<string, string> = {};
    names.forEach((name, i) => { values[name] = m[i + 1]; });
    return trFmt(key, values, lang, 'opened');
  }
  return part;
}

/** The bracketed details of the "Opened" line in the UI language. Unknown parts stay as written. */
export function openedDetails(details: string, lang: AppLanguage): string {
  if (lang === 'en') return details;
  const m = /^ \[(.*)\]$/s.exec(details);
  if (!m) return details;
  return ` [${detailParts(m[1]).map((part) => detailPart(part, lang)).join(', ')}]`;
}
