/**
 * Engrave studio (ENGRAVETEXT / ENGRAVEPLACE) texts in the UI language. Pure, so they can be tested without the studio.
 *
 * The planner (engraveText.ts), MCP and saved reports keep the English text. These helpers read the English
 * sentence back and build it again from `engrave::` catalog keys, with their own wording for 1 and for more than one.
 * Layer, file, font and preset names and the user's text are copied unchanged into the {placeholders}.
 */
import { trFmt, type AppLanguage } from '../core/i18n';
import { readerUnitsMessage } from '../dxf/unitsText';
import type { EngravePlacement, EngravePlan } from './engraveText';

export const ENGRAVE_CTX = 'engrave';

/** Every key used here (the catalogs hold each one as `engrave::<key>`). */
export const ENGRAVE_KEYS = new Set<string>();
const key = (k: string): string => {
  ENGRAVE_KEYS.add(k);
  return k;
};
const pair = (one: string, many: string) => [key(one), key(many)] as const;
type Pair = readonly [string, string];

/** An engrave studio catalog text with `{placeholders}` filled in. */
export function engraveText(k: string, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return trFmt(k, vars, lang, ENGRAVE_CTX);
}

function counted(n: number, [one, many]: Pair, lang: AppLanguage, vars: Record<string, string | number> = {}): string {
  return engraveText(n === 1 ? one : many, lang, { ...vars, count: n });
}

// ---- Studio title, columns, statuses and placement names ----

export const ENGRAVE_TITLE = key('Engrave File Name / Text');
export const ENGRAVE_SUBTITLE = key('Single-line text inside each part on its own layer & pen');
export const SIGN_EXAMPLE = key('Example');
export const SIGN_LIST = key('One text per part');
export const SIGN_ONE = key('Single text');
export const SIGN_HINT = key('Type a name in each row or paste one column. Click a part in the preview to edit its name. The arrows change the order.');
export const SIGN_COUNT = key('{n} lines for {count} parts. Nothing pasted.');
export const SIGN_MISSING = key('Enter text for parts {parts}.');
export const SIGN_HEIGHT = key('Common height (mm)');
export const SIGN_MAX = key('Largest fit');
export const SIGN_BAD = key('Does not fit on parts {parts}.');
export const SIGN_UP = key('Move part {n} up');
export const SIGN_DOWN = key('Move part {n} down');
export const COL_TEXT = key('Engrave text');
export const COL_TEXT_TITLE = key('The text that is engraved. Edit it for one file; ↺ goes back to the template.');
export const COL_SUB = key('Sub line (free text)');
export const COL_SUB_TITLE = key('Optional second line, e.g. material or order number');
export const COL_SUB_ARIA = key('Sub line');
export const COL_SUB_PLACEHOLDER = key('free text…');
export const COL_FIT = key('Fit · height');
export const COL_FIT_TITLE = key('Whether the text fits inside the part, and the engraved cap height');
export const APPLY_TO_DRAWING = key('Apply to Drawing');

const FIT_LABEL: Record<EngravePlan['status'], string> = {
  ok: key('Fits'),
  scaled: key('Shrunk'),
  manual: key('Moved'),
  'no-fit': key("Doesn't fit"),
  'no-contour': key('No contour'),
  empty: key('No text'),
  unsupported: key('Bad chars'),
  'unsupported-units': key('Unsupported units'),
  'layer-conflict': key('Layer clash'),
  'template-error': key('Template error'),
};

/** Short fit status shown in the Fit column and the details ("Shrunk", "Doesn't fit" …). */
export function engraveFitLabel(status: EngravePlan['status'], lang: AppLanguage): string {
  return engraveText(FIT_LABEL[status], lang);
}

const PLACEMENT_LABELS: Record<EngravePlacement, string> = {
  auto: key('Auto (best space)'),
  'top-left': key('Top-Left'),
  'top-center': key('Top-Center'),
  'top-right': key('Top-Right'),
  'middle-left': key('Middle-Left'),
  center: key('Center'),
  'middle-right': key('Middle-Right'),
  'bottom-left': key('Bottom-Left'),
  'bottom-center': key('Bottom-Center'),
  'bottom-right': key('Bottom-Right'),
};
export const ENGRAVE_PLACEMENTS = Object.keys(PLACEMENT_LABELS) as EngravePlacement[];
const PLACE_AT = key('Place at {position}');

export function engravePlacementLabel(pos: EngravePlacement, lang: AppLanguage): string {
  return engraveText(PLACEMENT_LABELS[pos], lang);
}
export function engravePlaceAtLabel(pos: EngravePlacement, lang: AppLanguage): string {
  return engraveText(PLACE_AT, lang, { position: engravePlacementLabel(pos, lang) });
}

// ---- Small dialog texts ----

export const PREVIEW_BEFORE = key('Before: {file}');
export const PREVIEW_AFTER = key('After: {file}');
export const PREVIEW_CLICK_DRAG = key('Click anywhere to place engraving, or drag to adjust');
export const PREVIEW_CLICK = key('Click anywhere to place engraving at this spot');
export const LOAD_PRESET = key('Load preset…');
export const NO_PRESETS = key('No saved presets');
export const MAX_RULES = key('Maximum 16 filename rules reached');
export const RULE_TRIM_LEFT = key('Trim left side of filename up to the Nth delimiter (from left or right)');
export const RULE_TRIM_RIGHT = key('Trim right side of filename from the Nth delimiter (from right or left)');
export const RULE_REPLACE = key('Find and replace text (or regex) inside the extracted filename');
export const RULE_TYPE = key('Rule {n} type');
export const RULE_OCCURRENCE = key('Rule {n} occurrence number');
export const RULE_DIRECTION = key('Rule {n} search direction');
export const RULE_DELIMITER = key('Rule {n} delimiter');
export const RULE_COUNT = key('Rule {n} character count');
export const RULE_FIND = key('Rule {n} find');
export const RULE_REPLACE_WITH = key('Rule {n} replace with');
export const RULE_UP = key('Move rule {n} up');
export const RULE_DOWN = key('Move rule {n} down');
export const RULE_REMOVE = key('Remove rule {n}');
export const EXAMPLE_TEXT_ERROR = key('Text: {error}');
export const EXAMPLE_SUB_ERROR = key('Sub line: {error}');
export const EXAMPLE_EXTRA_ERROR = key('Extra text: {error}');
export const REPLACES_IN_PART = key('Apply replaces the engraving inside this part.');
export const REPLACES_ROW = key('Apply replaces the engraving added by this row.');
export const KEEPS_EXISTING = key('Existing engraving is kept because there is no closed part boundary.');
export const ADDS_ANOTHER = key('Apply adds another engraving (Replace old engraving is off).');
const ALREADY_HAS = pair(
  '✓ The drawing already has 1 object on layer {layer} (shown in Before).',
  '✓ The drawing already has {count} objects on layer {layer} (shown in Before).',
);
export const FRAME_OUTER_QUESTION = key('The highlighted outer contour looks like a drawing frame. Which contour should be used?');
export const FRAME_INNER_NOTE = key("The text only fits inside a closed shape on layer {layer} — large, or around the part's holes, so it is treated as a cut-out.");

// ---- Save-blocker reasons (shown in tooltip, before-save summary and post-save banner) ----

export type EngraveBlockReasonKind =
  | 'lossy'
  | 'only-frames'
  | 'no-contour'
  | 'empty'
  | 'unsupported'
  | 'unsupported-units'
  | 'template-error'
  | 'layer-conflict-confirmable'
  | 'layer-conflict'
  | 'outer-frame'
  | 'frame-layer'
  | 'does-not-fit';

const BLOCK_REASON_KEYS: Record<EngraveBlockReasonKind, string> = {
  lossy: key('objects could not be read and would be missing — confirm in the details'),
  'only-frames': key('no part remains after excluding reference frames'),
  'no-contour': key('no closed contour — place it manually'),
  empty: key('no text'),
  unsupported: key('characters the font cannot draw — edit the text'),
  'unsupported-units': key('unsupported source units — open a corrected file with verified drawing units'),
  'template-error': key('template error — fix the template or type the text'),
  'layer-conflict-confirmable': key('closed shapes on layer {layer} could be cuts — confirm they are marks in the details, or pick another engraving layer'),
  'layer-conflict': key('cut geometry is on layer {layer} — pick another engraving layer'),
  'outer-frame': key('confirm whether the outer contour is a drawing frame or the part'),
  'frame-layer': key('the text is inside a closed shape on layer {layer} (a cut-out?) — confirm “Only a frame” in the details or move it'),
  'does-not-fit': key('text does not fit — move or shorten it'),
};

export function engraveBlockReasonText(
  kind: EngraveBlockReasonKind,
  lang: AppLanguage,
  vars: Record<string, string | number> = {},
): string {
  return engraveText(BLOCK_REASON_KEYS[kind], lang, vars);
}
export const FRAME_OUTER_USED = key('✓ The outer contour is used as the part boundary.');
export const FRAME_SHAPE_USED = key('✓ The closed shape on layer {layer} is treated as a reference frame (this shape only).');
export const FRAME_FIND_INSIDE = key('Only a frame — find part inside');
export const FRAME_ENGRAVE_INSIDE = key('Only a frame — engrave inside');

export const OUTSIDE_PART = key('outside part / in hole');
// graveringsramme-konflikt-01: the pen follows the layer, the real height with its reason, and what Save writes.
export const PEN_FROM_LAYER = key('Layer colour');
export const PEN_FROM_LAYER_TITLE = key('An existing layer keeps its colour and the engraving takes it, so the layer has one colour in the laser program. Typing a pen number turns this off.');
export const HEIGHT_SHRUNK = key('No room for {wanted} mm here, so the text is {actual} mm.');
export const SAVED_AS_TEXT = key('Will be saved as text: TEXT with an SHX font.');
const SAVED_AS_LINES = pair('Will be saved as lines: 1 line, no TEXT.', 'Will be saved as lines: {count} lines, no TEXT.');

/** "Will be saved as lines: 42 lines, no TEXT." in the details, before Save. */
export function engraveSavedAsLinesText(count: number, lang: AppLanguage): string {
  return counted(count, SAVED_AS_LINES, lang);
}

export const OVERLAPS_EDGE = key('overlaps an edge/hole');
export const CLICK_TO_PLACE = key('· click or drag preview to place');
const HOLES_AVOIDED = pair('· 1 hole avoided', '· {count} holes avoided');

/** "· 3 holes avoided" in the details line. */
export function engraveHolesAvoidedText(count: number, lang: AppLanguage): string {
  return counted(count, HOLES_AVOIDED, lang);
}

/** "✓ The drawing already has N objects on layer X (shown in Before)." */
export function engraveAlreadyHasText(count: number, layer: string, lang: AppLanguage): string {
  return counted(count, ALREADY_HAS, lang, { layer });
}

// ---- Reader results in the studio ----

const COULD_NOT_READ_REASON = key('Could not read {file}: {error}');
const COULD_NOT_READ = key('Could not read {file}.');
const UNITS_ASSUMED = key('The file does not declare units — assumed {units}.');

export function engraveReadError(file: string, error: string | undefined, lang: AppLanguage): string {
  return error === undefined
    ? engraveText(COULD_NOT_READ, lang, { file })
    : engraveText(COULD_NOT_READ_REASON, lang, { file, error: readerUnitsMessage(error, lang) });
}

/** The English warning the studio adds when a DXF declares no units (kept English for reports). */
export function unitsAssumedWarning(units: string): string {
  return `The file does not declare units — assumed ${units}.`;
}

// ---- Planner warnings (engraveText.ts planEngraving) ----

const T_ERROR = key('Template error: {errors} — fix the template or type the text for this file.');
const T_LAYER_FROZEN = key('Engraving layer "{layer}" is frozen in this drawing — it is turned on in the result so the engraving shows and the machine does not ignore it. Pick another layer if it must stay off.');
const T_LAYER_OFF = key('Engraving layer "{layer}" is turned off in this drawing — it is turned on in the result so the engraving shows and the machine does not ignore it. Pick another layer if it must stay off.');
const T_FRAMES_EXCLUDED = key('Reference frame layers and individually confirmed contours stay in the DXF and are excluded from part detection.');
const T_UNITS = key('{reason} Open a corrected file with verified drawing units before engraving.');
const T_EMPTY = key('Nothing to engrave: the template gives an empty text. Type a text or change the template.');
const T_SHEET_FRAME = key('The outer contour on layer "{layer}" is sheet-sized and contains other contours. Choose whether it is a drawing frame or the engraved part.');
const T_ONLY_FRAMES = key('No closed part remains after excluding reference frames. Remove the frame setting if it includes the part or close its contour (JOIN / PEDIT).');
const T_CONFLICT = pair(
  '1 closed shape on layer "{layer}" ({kinds}) — framed in red in Before.',
  '{count} closed shapes on layer "{layer}" ({kinds}) — framed in red in Before.',
);
const T_CONFLICT_MARKS = key('They could be cut holes, and the engraving would share their layer. If they are marking dots, logos or old engraving, confirm “These are marks, not cuts”; if they are cuts, pick another engraving layer.');
const T_CONFLICT_CUTS = key('They include the part outline, a shape outside the part or a block, so they are treated as cut geometry — pick another engraving layer (or explode / move them).');
const T_CONFLICT_STALE = key('The earlier confirmation no longer matches (layer or shapes changed) — check again.');
const T_MARKS_KEPT = pair(
  '1 closed shape on layer "{layer}" kept as a mark (confirmed) — the text keeps clear of it.',
  '{count} closed shapes on layer "{layer}" kept as marks (confirmed) — the text keeps clear of them.',
);
const T_FRAMES_KEPT = pair(
  '1 frame on engraving layer "{layer}" is a mark, not a cut — the text keeps clear of it.',
  '{count} frames on engraving layer "{layer}" are marks, not cuts — the text keeps clear of them.',
);
/** "1 frame on engraving layer ENGRAVE is a mark, not a cut …" in the row details (graveringsramme-konflikt-01). */
export function engraveFramesKeptText(count: number, layer: string, lang: AppLanguage): string {
  return counted(count, T_FRAMES_KEPT, lang, { layer });
}
const T_PEN = key('Layer "{layer}" already exists with colour {colour}: the engraving objects get pen {pen} themselves, the layer keeps colour {colour}. If your CAM program reads the pen from the layer, choose pen {colour} or another layer.');
const T_LOOKALIKES = pair(
  '1 line on layer "{layer}" in this part looks like old engraving but lacks a Desk2D engraving mark, so it is kept. Check the After view and remove it in the drawing only if it is old engraving.',
  '{count} lines on layer "{layer}" in this part look like old engraving but lack a Desk2D engraving mark, so they are kept. Check the After view and remove them in the drawing only if they are old engraving.',
);
const T_PARTS_SELECTED = key('{count} closed parts found — text placed in the selected one.');
const T_PARTS_LARGEST = key('{count} closed parts found — text placed in the largest one.');
const T_FONT = key('Font "{font}" cannot draw: {chars} — edit the text (these characters would be missing on the part).');
const T_TOO_WIDE = key('Text is wider than the max width {width} even at the minimum height {min}. Shorten the text or raise the max width.');
const T_SPOT_MARGIN = key('Text at this spot is closer than the {margin} margin to an edge or hole, even at the minimum height {min}.');
const T_SPOT_OUTSIDE = key('This spot is outside the part (or inside a hole).');
const T_SHRUNK_SPOT = key('Text shrunk from {from} to {to} to keep the {margin} margin at this spot.');
const T_SPOT_CUTOUT = key('This spot is inside a closed shape on layer "{layer}" that is treated as a cut-out. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details.');
const T_NO_CONTOUR = key('No closed outer contour found — text placed at the drawing centre. Move it on the canvas or close the contour (JOIN / PEDIT).');
const T_ONLY_IN_FRAME = key('Text only fits inside a closed shape on layer "{layer}" (large, or around the part\'s holes) — it is treated as a cut-out. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details.');
const T_SHRUNK_FIT = key('Text shrunk from {from} to {to} to fit inside the part with a {margin} margin.');
const T_NO_FIT = key('Text does not fit inside the part even at the minimum height {min} with a {margin} margin. Shorten the text, lower the minimum height or margin, or click a free spot in the preview.');

// Conflict kinds (engraveText.ts buildRegion): "part outline 40×20", "circle Ø6", "2× closed polyline 10×10" …
const K_OUTLINE = key('part outline {size}');
const K_CIRCLE = key('circle Ø{size}');
const K_LETTER = key('closed letter-like shape {size}');
const K_LOOP = key('closed loop of lines {size}');
const K_SHAPE = key('closed shape {size}');
const K_TYPED = key('closed {type} {size}');
const K_IN_BLOCK = key('closed shape inside block {name}');

function conflictKind(kind: string, lang: AppLanguage): string {
  const times = /^(\d+)× (.+)$/s.exec(kind);
  if (times) return `${times[1]}× ${conflictKind(times[2], lang)}`;
  let m: RegExpExecArray | null;
  if ((m = /^part outline (\S+)$/.exec(kind))) return engraveText(K_OUTLINE, lang, { size: m[1] });
  if ((m = /^circle Ø(\S+)$/.exec(kind))) return engraveText(K_CIRCLE, lang, { size: m[1] });
  if ((m = /^closed letter-like shape (\S+)$/.exec(kind))) return engraveText(K_LETTER, lang, { size: m[1] });
  if ((m = /^closed loop of lines (\S+)$/.exec(kind))) return engraveText(K_LOOP, lang, { size: m[1] });
  if ((m = /^closed shape inside block (.+)$/s.exec(kind))) return engraveText(K_IN_BLOCK, lang, { name: m[1] });
  if ((m = /^closed shape (\S+)$/.exec(kind))) return engraveText(K_SHAPE, lang, { size: m[1] });
  if ((m = /^closed (\w+) (\S+)$/.exec(kind))) return engraveText(K_TYPED, lang, { type: m[1].toUpperCase(), size: m[2] });
  return kind;
}

// Template errors (engraveText.ts resolveTemplate / applyFilenameRules / regex checks).
const E_RULE = key('Filename rule {n}: {error}');
const E_UNKNOWN = key('Unknown token {token}');
const E_UNCLOSED = key('Unclosed "{" in template');
const E_TEMPLATE_LONG = key('Template output exceeded {max} characters');
const E_OUTPUT_LONG = key('output exceeded {max} characters');
const E_TOKEN = key('{token}: {error}');
const E_NEEDS_DELIM = key('|{name} needs a delimiter');
const E_COUNT_1 = key('|{name} count must be 1, 2, …');
const E_COUNT_0 = key('|{name} count must be 0, 1, 2, …');
const E_SLICE = key('|slice needs integer indices');
const E_PART = key('part index must be 1, 2, … or -1 for the last part');
const E_REGEX = key('invalid regular expression');
const E_REGEX_PATTERN = key('invalid regular expression "{pattern}"');
const E_REGEX_BACKSLASH = key('invalid regular expression (trailing backslash)');
const E_REGEX_RANGE = key('invalid regular expression (range out of order in character class)');
const E_REGEX_CLASS = key('invalid regular expression (unterminated character class)');
const E_UNICODE = key('unicode property escapes (\\p/\\P) are not supported in engraving regexes');
const E_CONTROL = key('control escapes (\\c) are not supported in engraving regexes');
const E_OCTAL = key('legacy octal escapes are not supported in engraving regexes');
const E_QUANT_BOUND = key('quantifier bound exceeds {max}');
const E_VAR_REPEATS = key('too many variable-length quantifiers (max {max})');
const E_OVERLAP = key('overlapping variable-length quantifiers are not allowed');
const E_OPTIONAL = key('too many optional quantifiers (max {max})');

const FIXED_ERRORS: ReadonlyMap<string, string> = new Map(
  [E_SLICE, E_PART, E_REGEX, E_REGEX_BACKSLASH, E_REGEX_RANGE, E_REGEX_CLASS, E_UNICODE, E_CONTROL, E_OCTAL, E_OVERLAP].map(
    (k) => [k, k] as const,
  ),
);

/** One template error (without the "Template error:" frame). */
export function engraveTemplateError(text: string, lang: AppLanguage): string {
  if (lang === 'en') return text;
  const fixed = FIXED_ERRORS.get(text);
  if (fixed) return engraveText(fixed, lang);
  if (text === 'Unclosed "{" in template') return engraveText(E_UNCLOSED, lang);
  let m: RegExpExecArray | null;
  if ((m = /^Filename rule (\d+): (.+)$/s.exec(text))) return engraveText(E_RULE, lang, { n: m[1], error: engraveTemplateError(m[2], lang) });
  if ((m = /^Unknown token (\{.*\})$/s.exec(text))) return engraveText(E_UNKNOWN, lang, { token: m[1] });
  if ((m = /^Template output exceeded (\d+) characters$/.exec(text))) return engraveText(E_TEMPLATE_LONG, lang, { max: m[1] });
  if ((m = /^output exceeded (\d+) characters$/.exec(text))) return engraveText(E_OUTPUT_LONG, lang, { max: m[1] });
  if ((m = /^\|(\w+) needs a delimiter$/.exec(text))) return engraveText(E_NEEDS_DELIM, lang, { name: m[1] });
  if ((m = /^\|(\w+) count must be 1, 2, …$/.exec(text))) return engraveText(E_COUNT_1, lang, { name: m[1] });
  if ((m = /^\|(\w+) count must be 0, 1, 2, …$/.exec(text))) return engraveText(E_COUNT_0, lang, { name: m[1] });
  if ((m = /^invalid regular expression "(.*)"$/s.exec(text))) return engraveText(E_REGEX_PATTERN, lang, { pattern: m[1] });
  if ((m = /^quantifier bound exceeds (\d+)$/.exec(text))) return engraveText(E_QUANT_BOUND, lang, { max: m[1] });
  if ((m = /^too many variable-length quantifiers \(max (\d+)\)$/.exec(text))) return engraveText(E_VAR_REPEATS, lang, { max: m[1] });
  if ((m = /^too many optional quantifiers \(max (\d+)\)$/.exec(text))) return engraveText(E_OPTIONAL, lang, { max: m[1] });
  // "{name|left:_:1}: |left needs a delimiter" — the token stays as typed, the reason is translated.
  if ((m = /^(\{[^}]*\}): (.+)$/s.exec(text))) return engraveText(E_TOKEN, lang, { token: m[1], error: engraveTemplateError(m[2], lang) });
  return text;
}

type Rule = readonly [RegExp, (m: RegExpExecArray, lang: AppLanguage) => string];

const LEN = String.raw`(-?\d+(?:\.\d+)? [a-z]+)`;
const re = (source: string, flags = 's') => new RegExp(`^${source}$`, flags);

const RULES: readonly Rule[] = [
  [/^Template error: (.+) — fix the template or type the text for this file\.$/s,
    (m, l) => engraveText(T_ERROR, l, { errors: m[1].split('; ').map((e) => engraveTemplateError(e, l)).join('; ') })],
  [/^Engraving layer "(.*)" is (frozen|turned off) in this drawing — it is turned on in the result so the engraving shows and the machine does not ignore it\. Pick another layer if it must stay off\.$/s,
    (m, l) => engraveText(m[2] === 'frozen' ? T_LAYER_FROZEN : T_LAYER_OFF, l, { layer: m[1] })],
  [/^(.+) Open a corrected file with verified drawing units before engraving\.$/s,
    (m, l) => engraveText(T_UNITS, l, { reason: readerUnitsMessage(m[1], l) })],
  [/^The outer contour on layer "(.*)" is sheet-sized and contains other contours\. Choose whether it is a drawing frame or the engraved part\.$/s,
    (m, l) => engraveText(T_SHEET_FRAME, l, { layer: m[1] })],
  [/^(\d+) closed shape\(s\) on layer "(.*)" \((.*)\) — framed in red in Before\. (They could be cut holes.+?layer\.|They include the part outline.+?move them\)\.)( The earlier confirmation no longer matches \(layer or shapes changed\) — check again\.)?$/s,
    (m, l) => {
      const head = counted(Number(m[1]), T_CONFLICT, l, { layer: m[2], kinds: m[3].split(', ').map((k) => conflictKind(k, l)).join(', ') });
      const body = engraveText(m[4].startsWith('They could') ? T_CONFLICT_MARKS : T_CONFLICT_CUTS, l);
      return [head, body, ...(m[5] ? [engraveText(T_CONFLICT_STALE, l)] : [])].join(l === 'zh' ? '' : ' ');
    }],
  [/^(\d+) closed shape\(s\) on layer "(.*)" kept as marks \(confirmed\) — the text keeps clear of them\.$/s,
    (m, l) => counted(Number(m[1]), T_MARKS_KEPT, l, { layer: m[2] })],
  [/^Layer "(.*)" already exists with colour (\d+): the engraving objects get pen (\d+) themselves, the layer keeps colour \2\. If your CAM program reads the pen from the layer, choose pen \2 or another layer\.$/s,
    (m, l) => engraveText(T_PEN, l, { layer: m[1], colour: m[2], pen: m[3] })],
  [/^(\d+) line\(s\) on layer "(.*)" in this part look like old engraving but lack a Desk2D engraving mark, so they are kept\. Check the After view and remove them in the drawing only if they are old engraving\.$/s,
    (m, l) => counted(Number(m[1]), T_LOOKALIKES, l, { layer: m[2] })],
  [/^(\d+) closed parts found — text placed in the (selected|largest) one\.$/,
    (m, l) => engraveText(m[2] === 'selected' ? T_PARTS_SELECTED : T_PARTS_LARGEST, l, { count: m[1] })],
  [/^Font "(.*)" cannot draw: (.*) — edit the text \(these characters would be missing on the part\)\.$/s,
    (m, l) => engraveText(T_FONT, l, { font: m[1], chars: m[2] })],
  [re(`Text is wider than the max width ${LEN} even at the minimum height ${LEN}\\. Shorten the text or raise the max width\\.`),
    (m, l) => engraveText(T_TOO_WIDE, l, { width: m[1], min: m[2] })],
  [re(`Text at this spot is closer than the ${LEN} margin to an edge or hole, even at the minimum height ${LEN}\\.`),
    (m, l) => engraveText(T_SPOT_MARGIN, l, { margin: m[1], min: m[2] })],
  [re(`Text shrunk from ${LEN} to ${LEN} to keep the ${LEN} margin at this spot\\.`),
    (m, l) => engraveText(T_SHRUNK_SPOT, l, { from: m[1], to: m[2], margin: m[3] })],
  [/^This spot is inside a closed shape on layer "(.*)" that is treated as a cut-out\. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details\.$/s,
    (m, l) => engraveText(T_SPOT_CUTOUT, l, { layer: m[1] })],
  [/^Text only fits inside a closed shape on layer "(.*)" \(large, or around the part's holes\) — it is treated as a cut-out\. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details\.$/s,
    (m, l) => engraveText(T_ONLY_IN_FRAME, l, { layer: m[1] })],
  [re(`Text shrunk from ${LEN} to ${LEN} to fit inside the part with a ${LEN} margin\\.`),
    (m, l) => engraveText(T_SHRUNK_FIT, l, { from: m[1], to: m[2], margin: m[3] })],
  [re(`Text does not fit inside the part even at the minimum height ${LEN} with a ${LEN} margin\\. Shorten the text, lower the minimum height or margin, or click a free spot in the preview\\.`),
    (m, l) => engraveText(T_NO_FIT, l, { min: m[1], margin: m[2] })],
  [/^Could not read (.+?): (.+)$/s, (m, l) => engraveReadError(m[1], m[2], l)],
  [/^Could not read (.+)\.$/s, (m, l) => engraveReadError(m[1], undefined, l)],
  [/^The file does not declare units — assumed (\S+)\.$/, (m, l) => engraveText(UNITS_ASSUMED, l, { units: m[1] })],
];

const FIXED_WARNINGS: ReadonlyMap<string, string> = new Map(
  [T_FRAMES_EXCLUDED, T_EMPTY, T_ONLY_FRAMES, T_SPOT_OUTSIDE, T_NO_CONTOUR].map((k) => [k, k] as const),
);

/** A planner, reader or studio warning in `lang`. Unknown text (e.g. a DXF reader note) is returned as written. */
export function engraveWarning(text: string, lang: AppLanguage): string {
  if (lang === 'en' || !text) return text;
  const fixed = FIXED_WARNINGS.get(text);
  if (fixed) return engraveText(fixed, lang);
  for (const [pattern, build] of RULES) {
    const m = pattern.exec(text);
    if (m) return build(m, lang);
  }
  return readerUnitsMessage(text, lang);
}

// ---- Command history (the studio's ENGRAVETEXT lines; ENGRAVEPLACE's own lines are not part of the studio) ----

const H_LOADED = key('ENGRAVETEXT: Loaded preset "{name}".');
const H_SAVED = key('ENGRAVETEXT: Saved preset "{name}".');
const H_FRAME_LAYER = key('ENGRAVETEXT: Layer {layer} treated as reference frames in all files (Settings → Frame layers).');
const H_NOT_APPLIED = key('ENGRAVETEXT: Not applied — {reason}');
const H_NOT_APPLIED_FIT = key('ENGRAVETEXT: Not applied — the text does not fit with the current settings.');
const H_ENGRAVED = key('ENGRAVETEXT: Engraved "{text}" on layer {layer} (pen {pen}). Ctrl+Z undoes it.');
const H_MODEL = key('ENGRAVETEXT: Switch to Model Space first (engraving text is placed on the part in Model Space).');
const H_OPENED_SEL = pair(
  'ENGRAVETEXT: Engrave studio opened for the 1 selected object — add more files for a batch.',
  'ENGRAVETEXT: Engrave studio opened for the {count} selected objects — add more files for a batch.',
);
const H_OPENED = key('ENGRAVETEXT: Engrave studio opened for the open drawing — add files (or a folder) for a batch.');

// tekstfejl-samlekort-2: the canvas placement after the studio (ENGRAVE). The text, layer, pen and point stay as written.
const P_LOST = key('ENGRAVE: Placement data lost — open ENGRAVETEXT again.');
const P_CANCELLED = key('ENGRAVE: Cancelled.');
const P_CANCELLED_NONE = key('ENGRAVE: Cancelled — nothing was added.');
const P_HOW = key('ENGRAVE: Click inside the part, type R to rotate +90°, a number for the angle, or Esc to cancel.');
const P_NOT_PLACED = key('ENGRAVE: Not placed at {at} — {reason} Click a spot where the box is green, type R to rotate, or Esc to cancel.');
const P_PLACED = key('ENGRAVE: Placed "{text}" on layer {layer} (pen {pen}) at {at}, rot {deg}°. Ctrl+Z undoes it.');
const P_PLACED_SHRUNK = key('ENGRAVE: Placed "{text}" on layer {layer} (pen {pen}) at {at}, rot {deg}° (shrunk to keep the margin). Ctrl+Z undoes it.');

function isKnownWarning(text: string): boolean {
  return FIXED_WARNINGS.has(text) || RULES.some(([pattern]) => pattern.test(text));
}

/** Several planner warnings joined by spaces (as the history shows them): each known sentence is translated. */
export function engraveWarnings(text: string, lang: AppLanguage): string {
  if (lang === 'en' || isKnownWarning(text)) return engraveWarning(text, lang);
  const parts: string[] = [];
  let rest = text;
  while (rest) {
    // The longest known warning at the start (a warning can itself contain ". ").
    let cut = -1;
    for (let i = rest.indexOf('. '); i >= 0; i = rest.indexOf('. ', i + 1)) {
      if (isKnownWarning(rest.slice(0, i + 1))) cut = i + 1;
    }
    if (cut < 0) {
      parts.push(rest);
      break;
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut + 1);
  }
  return parts.map((w) => engraveWarning(w, lang)).join(lang === 'zh' ? '' : ' ');
}

const HISTORY: readonly Rule[] = [
  [/^ENGRAVETEXT: (Loaded|Saved) preset "(.*)"\.$/s,
    (m, l) => engraveText(m[1] === 'Loaded' ? H_LOADED : H_SAVED, l, { name: m[2] })],
  [/^ENGRAVETEXT: Layer (.+) treated as reference frames in all files \(Settings → Frame layers\)\.$/s,
    (m, l) => engraveText(H_FRAME_LAYER, l, { layer: m[1] })],
  [/^ENGRAVETEXT: Not applied — the text does not fit with the current settings\.$/, (_m, l) => engraveText(H_NOT_APPLIED_FIT, l)],
  [/^ENGRAVETEXT: Not applied — (.+)$/s, (m, l) => engraveText(H_NOT_APPLIED, l, { reason: engraveWarnings(m[1], l) })],
  [/^ENGRAVETEXT: Engraved "(.*)" on layer (.+) \(pen (\d+)\)\. Ctrl\+Z undoes it\.$/s,
    (m, l) => engraveText(H_ENGRAVED, l, { text: m[1], layer: m[2], pen: m[3] })],
  [/^ENGRAVETEXT: Engrave studio opened for the (\d+) selected objects?(?:\(s\))? — add more files for a batch\.$/,
    (m, l) => counted(Number(m[1]), H_OPENED_SEL, l)],
  [/^ENGRAVE: Not placed at (\(.*?\)) — (.*) Click a spot where the box is green, type R to rotate, or Esc to cancel\.$/s,
    (m, l) => engraveText(P_NOT_PLACED, l, { at: m[1], reason: engraveWarnings(m[2], l) })],
  [/^ENGRAVE: Placed "(.*)" on layer (.+) \(pen (\d+)\) at (\(.*?\)), rot (-?\d+(?:\.\d+)?)°( \(shrunk to keep the margin\))?\. Ctrl\+Z undoes it\.$/s,
    (m, l) => engraveText(m[6] ? P_PLACED_SHRUNK : P_PLACED, l, { text: m[1], layer: m[2], pen: m[3], at: m[4], deg: m[5] })],
];

const FIXED_HISTORY: ReadonlyMap<string, string> = new Map(
  [H_MODEL, H_OPENED, P_LOST, P_CANCELLED, P_CANCELLED_NONE, P_HOW].map((k) => [k, k] as const),
);

/** An ENGRAVETEXT history line in `lang`, or null for any other line. */
export function engraveHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !(line.startsWith('ENGRAVETEXT: ') || line.startsWith('ENGRAVE: '))) return null;
  const fixed = FIXED_HISTORY.get(line);
  if (fixed) return engraveText(fixed, lang);
  for (const [pattern, build] of HISTORY) {
    const m = pattern.exec(line);
    if (m) return build(m, lang);
  }
  return null;
}
