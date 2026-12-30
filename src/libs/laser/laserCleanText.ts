/**
 * Laser Clean texts in the UI language (pure, so it can be tested without the studio).
 *
 * The engine, MCP and the command history keep the English text. These helpers read it back and build the
 * same sentence from the `laserClean::` catalog keys, with its own wording for 1 and for more than one.
 */
import { trFmt, type AppLanguage } from '../core/i18n';
import { readerUnitsMessage } from '../dxf/unitsText';
import type { LaserCounts, LaserRuleSpec } from './laserCleanup';

export const LASER_CLEAN_CTX = 'laserClean';

/** Every key used here (the catalogs hold each one as `laserClean::<key>`). */
const KEYS = new Set<string>();
const key = (k: string): string => {
  KEYS.add(k);
  return k;
};

/** A Laser Clean catalog text with `{placeholders}` filled in. */
export function lcText(k: string, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return trFmt(k, vars, lang, LASER_CLEAN_CTX);
}

/** The singular text for 1, the plural text for every other count. */
export function lcCount(n: number, one: string, many: string, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return lcText(n === 1 ? one : many, lang, { ...vars, count: n });
}

// ---- Command history (LASERCLEAN command and the studio's profile buttons) ----

const H_OPENED = key('LASERCLEAN: Opened DXF Laser Cleanup — add files or review the current drawing, then Save.');
const H_SELECTED_ONE = key('LASERCLEAN: Cleaning 1 selected object — review before/after, then Apply or Save.');
const H_SELECTED_MANY = key('LASERCLEAN: Cleaning {count} selected objects — review before/after, then Apply or Save.');
const H_SAVED = key('LASERCLEAN: Saved profile "{name}".');
const H_DELETED = key('LASERCLEAN: Deleted profile "{name}".');

/** A LASERCLEAN history line (not the Apply summary) in `lang`, or null for any other line. */
export function laserCleanLogLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !line.startsWith('LASERCLEAN: ')) return null;
  if (line === 'LASERCLEAN: Opened DXF Laser Cleanup — add files or review the current drawing, then Save.') return lcText(H_OPENED, lang);
  let m = /^LASERCLEAN: Cleaning (\d+) selected object\(s\) — review before\/after, then Apply or Save\.$/.exec(line);
  if (m) return lcCount(Number(m[1]), H_SELECTED_ONE, H_SELECTED_MANY, lang);
  m = /^LASERCLEAN: (Saved|Deleted) profile "(.*)"\.$/s.exec(line);
  if (m) return lcText(m[1] === 'Saved' ? H_SAVED : H_DELETED, lang, { name: m[2] });
  return null;
}

// ---- Warnings and notes from cleanDocumentForLaser (shown in the studio) ----

type Rule = readonly [RegExp, (m: RegExpExecArray, lang: AppLanguage) => string];

const pair = (one: string, many: string) => [key(one), key(many)] as const;

const W_HOLES = pair(
  '1 hole circle on a thread/countersink layer kept (innermost circle = the hole to cut).',
  '{count} hole circles on a thread/countersink layer kept (innermost circle = the hole to cut).',
);
const W_DASHED = pair(
  '1 closed shape drawn with a dashed/centre linetype was removed — check it is not a part (Exceptions → Construction / Bend / Centre lines off).',
  '{count} closed shapes drawn with a dashed/centre linetype were removed — check they are not parts (Exceptions → Construction / Bend / Centre lines off).',
);
const W_THREAD = pair(
  '1 thread arc removed by geometry without a thread callout (M8, gevind…) at the hole — check in Before/After that it is not a slit to cut (Exceptions → Thread markings off).',
  '{count} thread arcs removed by geometry without a thread callout (M8, gevind…) at the hole — check in Before/After that they are not slits to cut (Exceptions → Thread markings off).',
);
const W_SINGLE = pair(
  '1 single line across a hole removed as a centre mark (no crossing partner) — check it is not a slit (Exceptions → Centre lines off).',
  '{count} single lines across a hole removed as centre marks (no crossing partner) — check they are not slits (Exceptions → Centre lines off).',
);
const W_CSK = pair(
  '1 countersink ring removed by geometry without a CSK callout nearby — check in Before/After that it is not a washer or ring to cut (Exceptions → Countersink off).',
  '{count} countersink rings removed by geometry without a CSK callout nearby — check in Before/After that they are not washers or rings to cut (Exceptions → Countersink off).',
);
const W_RESTORED = pair(
  '1 piece looked like a marking but is part of a closed cut contour — kept.',
  '{count} pieces looked like markings but are part of a closed cut contour — kept.',
);
const W_BLOCKS = pair(
  'Could not resolve 1 block reference path: {names}. Cut geometry may be missing. Restore the block definitions in the source drawing and reopen it.',
  'Could not resolve {count} block reference paths: {names}. Cut geometry may be missing. Restore the block definitions in the source drawing and reopen it.',
);
const W_OPEN = pair(
  '1 open contour — the laser path will not close (red dots in the preview).',
  '{count} open contours — the laser path will not close (red dots in the preview).',
);
const W_JUNCTION = pair(
  '1 path runs between T/X junctions (shared edges or lines crossing a part) — not a simple closed contour; check the preview.',
  '{count} paths run between T/X junctions (shared edges or lines crossing a part) — not simple closed contours; check the preview.',
);
const W_OVERLAP = pair(
  '1 overlapping line/arc — the laser would cut it twice.',
  '{count} overlapping lines/arcs — the laser would cut them twice.',
);
const W_UNSUPPORTED = pair(
  '1 unsupported object removed (e.g. an external reference or a multiline) — check the preview.',
  '{count} unsupported objects removed (e.g. external references, multilines) — check the preview.',
);
// From the DXF reader when a file is added.
const W_PLOT_OFF = key('Left out because Plot is off: {layers}');
const W_UNKNOWN_LAYER = pair(
  '1 layer with an unknown name is cut for now: {names}. Check it in Before/After and choose Cut, Engrave or Leave out at the layer.',
  '{count} layers with unknown names are cut for now: {names}. Check them in Before/After and choose Cut, Engrave or Leave out at the layer.',
);
const W_SKIPPED = pair('1 unsupported DXF object ({types}) was not read.', '{count} unsupported DXF objects ({types}) were not read.');
const W_NANO = pair(
  '1 sub-micron mismatch (≤ 0.0001 mm, e.g. a rounded arc angle) joined without a bridge segment — no near-zero segments for CAM.',
  '{count} sub-micron mismatches (≤ 0.0001 mm, e.g. rounded arc angles) joined without a bridge segment — no near-zero segments for CAM.',
);
const W_GAP = key('Closed gaps of up to {size} mm while joining.');
const W_TRIMMED = pair(
  '1 line or arc partly on top of another cut was cut back — each edge is cut once.',
  '{count} lines or arcs partly on top of another cut were cut back — each edge is cut once.',
);
const W_CURVES = pair(
  '1 ellipse/spline will be written as fine polylines (R12 has no ELLIPSE/SPLINE) — choose R2000 to keep it exact.',
  '{count} ellipses/splines will be written as fine polylines (R12 has no ELLIPSE/SPLINE) — choose R2000 to keep them exact.',
);
const W_TESSELLATED = pair(
  '1 polyline with arcs in a non-uniformly scaled block was converted to fine line segments — check the cut quality.',
  '{count} polylines with arcs in non-uniformly scaled blocks were converted to fine line segments — check the cut quality.',
);
const W_ELLIPSES = pair(
  '1 arc/circle in a non-uniformly scaled block became an exact ellipse.',
  '{count} arcs/circles in non-uniformly scaled blocks became exact ellipses.',
);
const W_WIDE = pair(
  '1 polyline has a line width — the laser output uses its centre line (width is not written).',
  '{count} polylines have a line width — the laser output uses their centre line (width is not written).',
);
const W_FROZEN = pair(
  '1 closed shape on switched-off/frozen layers ({layers}) was removed — check that no part layer is frozen (Exceptions → Construction off keeps it).',
  '{count} closed shapes on switched-off/frozen layers ({layers}) were removed — check that no part layer is frozen (Exceptions → Construction off keeps them).',
);
const W_UNWRITABLE = pair(
  '1 kept object ({types}) cannot be written to {format} and will be left out of the saved file.',
  '{count} kept objects ({types}) cannot be written to {format} and will be left out of the saved file.',
);
const W_UNWRITABLE_R2000 = pair(
  '1 kept object ({types}) cannot be written to {format} and will be left out of the saved file — choose R2000 to keep it.',
  '{count} kept objects ({types}) cannot be written to {format} and will be left out of the saved file — choose R2000 to keep them.',
);
const W_GEO_REMOVED = pair(
  '1 closed shape removed by geometry rules (frame, countersink…) — shown dashed in “Before”.',
  '{count} closed shapes removed by geometry rules (frame, countersink…) — shown dashed in “Before”.',
);
const W_UNCERTAIN = pair(
  '1 object on a bend layer is not a straight line — it may be a bend line or a cut. Choose which before you save or apply.',
  '{count} objects on a bend layer are not straight lines — they may be bend lines or cuts. Choose which before you save or apply.',
);
const W_BENDS_KEPT = pair('1 bend line kept on its own layer ({layers}) — not cut.', '{count} bend lines kept on their own layer ({layers}) — not cut.');
const W_ENGRAVE_KEPT = pair('1 engraving object kept on its own layer ({layers}) — not cut.', '{count} engraving objects kept on their own layer ({layers}) — not cut.');
const W_NOTES_KEPT = pair('1 bend note kept on the bend layer ({layers}) — not cut.', '{count} bend notes kept on the bend layer ({layers}) — not cut.');
const W_NOTES_REMOVED = pair('1 bend note removed — it is not in the file.', '{count} bend notes removed — they are not in the file.');
const W_RECOGNISED = key('Recognised by geometry: {items}.');
const W_THREAD_ARCS = pair('1 thread arc', '{count} thread arcs');
const W_CENTRE_LINES = pair('1 centre-mark line', '{count} centre-mark lines');

const EXACT = new Map<string, string>(
  [
    'The file contains no drawable objects.',
    'No cut geometry left — review the highlighted layers and clear Remove under “Batch layers”, or adjust the cleanup rules.',
    'No cut geometry left — every object matched a cleanup rule. Turn a rule off for this file (Exceptions) or add the part layer to “Keep layers”.',
    'Geometry rules are off in this profile — only layer/block names, types and linetypes were used.',
    // Set by the studio itself.
    'No units in file — assumed millimetres.',
    'Unit declaration corrected to millimetres for this file. Coordinates were used at their original values.',
  ].map((t) => [t, key(t)]),
);

const counted = (re: RegExp, [one, many]: readonly [string, string], vars: (m: RegExpExecArray) => Record<string, string> = () => ({})): Rule =>
  [re, (m, lang) => lcCount(Number(m[1]), one, many, lang, vars(m))];

const RULES: readonly Rule[] = [
  [/^Left out because Plot is off: (.+)$/s, (m, lang) => lcText(W_PLOT_OFF, lang, { layers: m[1] })],
  counted(/^(\d+) hole circle\(s\) on a thread\/countersink layer kept \(innermost circle = the hole to cut\)\.$/, W_HOLES),
  counted(/^(\d+) closed shape\(s\) drawn with a dashed\/centre linetype were removed — check they are not parts \(Exceptions → Construction \/ Bend \/ Centre lines off\)\.$/, W_DASHED),
  counted(/^(\d+) thread arc\(s\) removed by geometry without a thread callout \(M8, gevind…\) at the hole — check in Before\/After that they are not slits to cut \(Exceptions → Thread markings off\)\.$/, W_THREAD),
  counted(/^(\d+) single line\(s\) across a hole removed as centre marks \(no crossing partner\) — check they are not slits \(Exceptions → Centre lines off\)\.$/, W_SINGLE),
  counted(/^(\d+) countersink ring\(s\) removed by geometry without a CSK callout nearby — check in Before\/After that they are not washers or rings to cut \(Exceptions → Countersink off\)\.$/, W_CSK),
  counted(/^(\d+) piece\(s\) looked like markings but are part of a closed cut contour — kept\.$/, W_RESTORED),
  counted(/^Could not resolve (\d+) block reference path\(s\): (.*)\. Cut geometry may be missing\. Restore the block definitions in the source drawing and reopen it\.$/s, W_BLOCKS, (m) => ({ names: m[2] })),
  counted(/^(\d+) open contour\(s\) — the laser path will not close \(red dots in the preview\)\.$/, W_OPEN),
  counted(/^(\d+) path\(s\) run between T\/X junctions \(shared edges or lines crossing a part\) — not simple closed contours; check the preview\.$/, W_JUNCTION),
  counted(/^(\d+) overlapping line\(s\)\/arc\(s\) — the laser would cut twice\.$/, W_OVERLAP),
  counted(/^(\d+) unsupported object\(s\) removed \(e\.g\. external references, multilines\) — check the preview\.$/, W_UNSUPPORTED),
  counted(/^(\d+) unsupported DXF entity\(s\) \((.*)\) were not read\.$/s, W_SKIPPED, (m) => ({ types: m[2] })),
  counted(/^(\d+) layer\(s\) with an unknown name cut for now: (.*) — check in Before\/After and choose Cut, Engrave or Leave out at the layer\.$/s, W_UNKNOWN_LAYER, (m) => ({ names: m[2] })),
  counted(/^(\d+) sub-micron mismatch\(es\) \(≤ 0\.0001 mm, e\.g\. rounded arc angles\) joined without a bridge segment — no near-zero segments for CAM\.$/, W_NANO),
  [/^Closed gap\(s\) up to (\S+) mm while joining\.$/, (m, lang) => lcText(W_GAP, lang, { size: m[1] })],
  counted(/^(\d+) line\(s\)\/arc\(s\) partly on top of another cut were cut back — each edge is cut once\.$/, W_TRIMMED),
  counted(/^(\d+) ellipse\/spline\(s\) will be written as fine polylines \(R12 has no ELLIPSE\/SPLINE\) — choose R2000 to keep them exact\.$/, W_CURVES),
  counted(/^(\d+) polyline\(s\) with arcs in non-uniformly scaled block\(s\) were converted to fine line segments — check the cut quality\.$/, W_TESSELLATED),
  counted(/^(\d+) arc\/circle\(s\) in non-uniformly scaled block\(s\) became exact ellipses\.$/, W_ELLIPSES),
  counted(/^(\d+) polyline\(s\) have a line width — the laser output uses their centre line \(width is not written\)\.$/, W_WIDE),
  counted(/^(\d+) closed shape\(s\) on switched-off\/frozen layer\(s\) \((.*)\) were removed — check that no part layer is frozen \(Exceptions → Construction off keeps them\)\.$/s, W_FROZEN, (m) => ({ layers: m[2] })),
  [
    /^(\d+) kept object\(s\) \((.*)\) cannot be written to (\S+) and will be left out of the saved file( — choose R2000 to keep them)?\.$/s,
    (m, lang) => lcCount(Number(m[1]), ...(m[4] ? W_UNWRITABLE_R2000 : W_UNWRITABLE), lang, { types: m[2], format: m[3] }),
  ],
  counted(/^(\d+) object\(s\) on a bend layer are not straight lines — they may be bend lines or cuts\. Choose which before you save or apply\.$/, W_UNCERTAIN),
  counted(/^(\d+) bend line\(s\) kept on their own layer \((.*)\) — not cut\.$/s, W_BENDS_KEPT, (m) => ({ layers: m[2] })),
  counted(/^(\d+) engraving object\(s\) kept on their own layer \((.*)\) — not cut\.$/s, W_ENGRAVE_KEPT, (m) => ({ layers: m[2] })),
  counted(/^(\d+) bend note\(s\) kept on the bend layer \((.*)\) — not cut\.$/s, W_NOTES_KEPT, (m) => ({ layers: m[2] })),
  counted(/^(\d+) bend note\(s\) removed — they are not in the file\.$/, W_NOTES_REMOVED),
  counted(/^(\d+) closed shape\(s\) removed by geometry rules \(frame, countersink…\) — shown dashed in “Before”\.$/, W_GEO_REMOVED),
  [
    /^Recognised by geometry: (\d+) thread arc\(s\), (\d+) centre-mark line\(s\)\.$/,
    (m, lang) => {
      const items = [
        Number(m[1]) > 0 ? lcCount(Number(m[1]), ...W_THREAD_ARCS, lang) : '',
        Number(m[2]) > 0 ? lcCount(Number(m[2]), ...W_CENTRE_LINES, lang) : '',
      ].filter(Boolean);
      return lcText(W_RECOGNISED, lang, { items: items.join(', ') });
    },
  ],
];

/** A Laser Clean warning or note in `lang`. The file reader's unit notes are translated too; any other text is returned unchanged. */
export function laserCleanMessage(text: string, lang: AppLanguage): string {
  if (lang === 'en') return text;
  const exact = EXACT.get(text);
  if (exact) return lcText(exact, lang);
  for (const [re, build] of RULES) {
    const m = re.exec(text);
    if (m) return build(m, lang);
  }
  return readerUnitsMessage(text, lang);
}

// ---- Studio texts ----

/** Errors and hints the studio itself writes. */
export const LC_STUDIO = {
  scope: key('Cleaning {picked} of {total} objects'),
  laserCopy: key('Laser DXF without unused blocks and layers'),
  saveCleaned: key('Save cleaned DXF ({format})'),
  plotFirst: key('Plot off? Allow the layer below the preview before using Keep layers or changing its role.'),
  title: key('DXF Laser Cleanup'),
  readError: key('Could not read file: {error}'),
  noDrawable: key('no drawable objects found — is this a valid ASCII/binary DXF or DWG? Re-export it from your CAD program, or remove it from the list.'),
  unitsHint: key('If the coordinates are already in millimetres, enable “Correct source units to mm” under Exceptions.'),
  correctUnits: key('Correct source units to mm'),
  correctUnitsHelp: key('For a wrong, unsupported declaration only. Verify the coordinates already represent millimetres. This does not convert geometry.'),
  layerHighlighted: key('Layer {name} highlighted in Before'),
  layerNoGeometry: key('Layer {name} has no previewable geometry'),
  layerNotUsed: key('This file does not use the selected layer.'),
  setToRemove: key('{count} set to remove'),
  removeLayer: key('Remove layer {name} from the batch'),
  beforeAria: key('Original drawing'),
  afterAria: key('Cleaned cut geometry'),
  cutObjects: pair('1 cut object:', '{count} cut objects:'),
  closed: pair('1 closed', '{count} closed'),
  open: pair('1 open', '{count} open'),
  joined: pair('1 segment joined', '{count} segments joined'),
  /** Kept bend lines, counted apart from the cut. */
  bendLines: pair('1 bend line, not cut (layer {layers})', '{count} bend lines, not cut (layer {layers})'),
  legendBend: key('bend line (not cut)'),
  engraveItems: pair('1 engraving object, not cut (layer {layers})', '{count} engraving objects, not cut (layer {layers})'),
  legendEngrave: key('engraving (not cut)'),
  uncertainQuestion: pair(
    '1 object on a bend layer is not a straight line. Is it a bend line or a cut?',
    '{count} objects on a bend layer are not straight lines. Are they bend lines or cuts?',
  ),
  uncertainHelp: key('They are highlighted in After. Bend lines go on their own layer and are not cut.'),
  uncertainBend: key('Bend lines — do not cut'),
  uncertainCut: key('Cut them'),
  uncertainBlocker: key('choose whether the objects on the bend layer are bend lines or cuts'),
  /** Notes for the press brake that go with the kept bend lines (laser-keep-felt-01). */
  notesChoice: key('Notes for bending'),
  /** The same counts as the engine's note lines (shown in the choice, also when the notes list is folded away). */
  notesKept: W_NOTES_KEPT,
  notesRemoved: W_NOTES_REMOVED,
  notesHelp: key('Direction, angle and radius for the press brake. They are never cut.'),
  notesKeep: key('Keep on the bend layer'),
  notesRemove: key('Remove notes'),
  removed: key('removed {count}:'),
  /** What happens to each layer, above the file list (laser-lagnavne-01). */
  planAria: key('What happens to each layer'),
  planCut: key('Cut: {layers}'),
  planEngrave: key('Engraved: {layers}'),
  planBend: key('Bend lines: {layers}'),
  planRemoved: key('Left out: {layers}'),
  allowPlotOff: key('Plot off. Allow in this file (cleanup rules still apply)'),
  planUnknown: key('{name}: unknown layer name, cut for now.'),
  /** Laser Studio: an unknown layer that its colour sends to engraving or scoring (ailaser-ukendt-lag-01). */
  planUnknownEngraved: key('{name}: unknown layer name, engraved for now.'),
  planUnknownScored: key('{name}: unknown layer name, scored for now.'),
  /** Laser Studio keeps a file out of Save and Apply until every unknown layer has a choice (ailaser-ukendt-lag-01 User Test R1). */
  unknownBlocker: key('choose Cut, Engrave or Leave out for {names}'),
  planMerged: key('The saved file puts all cut layers on {layer}. Apply to Drawing keeps their names.'),
  planRenamed: key('{name} is called {file} in the file.'),
  planChange: key('Change a layer'),
  planEngraveTextRemoved: pair(
    '1 text on an engraving layer is removed by the rule Texts & attributes.',
    '{count} texts on engraving layers are removed by the rule Texts & attributes.',
  ),
  planEngraveTextKept: pair('1 text on an engraving layer is engraved.', '{count} texts on engraving layers are engraved.'),
  planEngraveTextAria: key('Text on engraving layers'),
  planEngraveTextKeep: key('Engrave text'),
  planEngraveTextRemove: key('Remove text'),
  planRoleAria: key('What happens to layer {name}'),
  custom: key('your layer/colour rules'),
  unsupported: key('unsupported'),
  nothingRemoved: key('nothing removed'),
  /** After 2D Nesting (core-laserrens-01): what the open drawing's cutting file holds and leaves out. */
  nestCleaned: pair('Sheets only: 1 packed part is cleaned.', 'Sheets only: {count} packed parts are cleaned.'),
  nestLeftOut: key('Left out of the cutting file: {list}.'),
  nestLeftOriginals: pair('1 original part', '{count} original parts'),
  nestLeftFrames: pair('the frame and label of 1 sheet', 'the frames and labels of {count} sheets'),
  nestLeftRemnant: key('the remnant edge'),
  nestApplyNote: key('Apply to Drawing changes only the packed parts. The originals stay as they are.'),
  nestSelectionDoubled: pair(
    'Your selection holds 1 part twice: the original and its packed copy. Both are cut.',
    'Your selection holds {count} parts twice: the originals and their packed copies. Each is cut twice.',
  ),
  nestSelectionRemnant: key('Your selection holds the remnant the parts were nested on. Its edge is cut too.'),
  nestTagsMissing: key('This drawing has 2D Nesting sheets, but the file does not say which parts are the packed copies (DXF and DWG files do not keep that). Laser Clean cleans the whole drawing, so a part that is still next to its packed copy is cut twice. Select the parts on the sheets first, or open the drawing saved as .f2d.'),
  /** Column header, then its tooltip. */
  columns: {
    thumb: [key('After'), key('Cleaned result (zoomed to the part)')],
    kept: [key('Cut'), key('Cut objects kept (after joining)')],
    removed: [key('Removed'), key('Total objects removed')],
    open: [key('Open'), key('Open contours in the result (should be 0)')],
    titleblock: [key('Title'), ''],
    text: [key('Text'), ''],
    dimension: [key('Dim'), ''],
    bend: [key('Bend'), ''],
    countersink: [key('CSK'), ''],
    thread: [key('Thread'), ''],
    centerline: [key('CL'), ''],
    hatch: [key('Hatch'), ''],
    other: [key('Other'), key('Construction, duplicates, debris, custom rules, unsupported')],
  },
  profiles: {
    standard: key('Standard laser (all rules)'),
    'names-only': key('Conservative (names, types & linetypes only — no geometry guessing)'),
  } as Record<string, string>,
} as const;

/** The role buttons of a layer (own context: »Cut« here is a verb, not the column header). */
export const LASER_LAYER_ROLE_CTX = 'laserLayerRole';
export const LASER_LAYER_ROLE_TEXT = { cut: 'Cut', engrave: 'Engrave', remove: 'Leave out' } as const;

/** A role button's label in `lang`. */
export function laserLayerRoleText(role: keyof typeof LASER_LAYER_ROLE_TEXT, lang: AppLanguage): string {
  return trFmt(LASER_LAYER_ROLE_TEXT[role], {}, lang, LASER_LAYER_ROLE_CTX);
}

/** The rule's label and description in `lang`. */
export function laserRuleText(r: { label: string; description: string }, lang: AppLanguage): { label: string; description: string } {
  return { label: lcText(r.label, lang), description: lcText(r.description, lang) };
}

/** "titelblok og ramme 1, tekst og attributter 2" — the removed categories with their counts. */
export function laserCountsSummary(counts: LaserCounts, rules: readonly LaserRuleSpec[], lang: AppLanguage): string {
  // German nouns keep their capital; Chinese has no case.
  const lower = (s: string) => (lang === 'de' ? s : s.toLocaleLowerCase(lang));
  const parts: string[] = [];
  for (const r of rules) if (counts[r.id] > 0) parts.push(`${lower(lcText(r.label, lang))} ${counts[r.id]}`);
  if (counts.custom > 0) parts.push(`${lcText(LC_STUDIO.custom, lang)} ${counts.custom}`);
  if (counts.unsupported > 0) parts.push(`${lcText(LC_STUDIO.unsupported, lang)} ${counts.unsupported}`);
  return parts.join(', ') || lcText(LC_STUDIO.nothingRemoved, lang);
}

// ---- Apply summary pieces (laserCleanSummary.ts) ----

export const LC_SUMMARY = {
  joined: pair('Joined 1 segment into contours.', 'Joined {count} segments into contours.'),
  bridged: pair('Closed 1 gap with a bridge line.', 'Closed {count} gaps with bridge lines.'),
  left: key('Left in the drawing: {items}.'),
  open: pair('1 open contour', '{count} open contours'),
  overlaps: pair('1 overlapping line/arc', '{count} overlapping lines/arcs'),
  bends: pair('Kept 1 bend line on its own layer — not cut.', 'Kept {count} bend lines on their own layer — not cut.'),
} as const;

/** Every catalog key of this module plus the rule labels and descriptions, without the `laserClean::` prefix. */
export function laserCleanTextKeys(rules: readonly { label: string; description: string }[]): string[] {
  return [...new Set([...KEYS, ...rules.flatMap((r) => [r.label, r.description])])];
}
