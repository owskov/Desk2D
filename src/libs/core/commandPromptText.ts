import { trUi, tUi, UI_TRANSLATIONS, type AppLanguage } from './i18n';
import { HISTORY_CTX, writtenHistoryLine } from './historyMessage';
import { PROMPT_KEYS_REST, PROMPT_WORDS } from './commandPromptRest';

// UT bank-f-033-02 F9: the command-line prompt and the canvas banner stayed English in the languages without
// their own prompt texts, while the history line under them was translated. Each prompt here has a catalog key
// under `prompt.*` in all 13 languages. The engine keeps writing the English prompt; this only changes what is shown.
//
// A prompt is split into the command name, an optional mode such as (SER) or (2P), and the instruction. Numbers
// in the instruction become {v0}, {v1} … and every [option list] becomes {o0}, {o1} …, so command names, option
// keywords and values are copied unchanged into the translated text.
//
// LINE and PLINE prompts are handled on the text-error card tekstfejl-samlekort-01 (items 10 and 11) and are left out.
//
// oversaet-prompter-rest: the rest of the command prompts (commandPromptRest.ts) need two more kinds of value.
// {t0}, {t1} … is any text the engine fills in and that stays as written (a block, layer, file or font name, a unit).
// {w0}, {w1} … is an English word or phrase the engine fills in (a noun such as "splines"); it is shown with its
// own `prompt.word.*` key, or else with the history line part of the same English text. {d0} … is a default in angle
// brackets that starts with a letter, e.g. <No>. An [option list] shows each choice with the word on its button and
// the key to type, e.g. "[Odległość (D)]", like LINE and PLINE (#322), and a default shows the word on its button:
// what users type works as before.

/** English instruction template → catalog key. The English catalog value is the template itself. */
export const PROMPT_KEYS: ReadonlyArray<readonly [key: string, template: string]> = [
  // Shared select and pick steps (MOVE, COPY, ROTATE, SCALE, ARRAY, QDIM …)
  ['prompt.select.objects', 'Select objects (click to pick, Enter when done):'],
  ['prompt.select.more', '({v0} selected) Click more objects or press Enter to continue:'],
  ['prompt.select.picked', '{v0} object(s) selected — click more or press Enter:'],
  ['prompt.select.windowFirst', '(Window) Specify first corner:'],
  ['prompt.select.windowOpposite', '(Window) Specify opposite corner:'],
  ['prompt.select.crossingFirst', '(Crossing) Specify first corner:'],
  ['prompt.select.crossingOpposite', '(Crossing) Specify opposite corner:'],
  ['prompt.point.base', 'Specify base point:'],
  ['prompt.point.start', 'Specify start point:'],
  ['prompt.point.center', 'Specify center point:'],
  // MOVE, COPY
  ['prompt.move.second', 'Specify second point of displacement:'],
  ['prompt.copy.destination', 'Specify destination point (click multiple or Esc to finish):'],
  // ROTATE
  ['prompt.rotate.angle', 'Specify rotation angle or {o0}:'],
  ['prompt.rotate.copyAngle', '(Copy) Specify rotation angle or {o0}:'],
  ['prompt.rotate.refTwo', '{v0}/{v1} · Pick two reference points or type degrees + Enter'],
  ['prompt.rotate.refTwoLine', '{v0}/{v1} · Pick two reference points, Use line {v2}° or type degrees + Enter'],
  ['prompt.rotate.refSecond', '{v0}/{v1} · Pick second reference point or type degrees + Enter'],
  ['prompt.rotate.refDirection', '{v0}/{v1} · Ref {v2}° · Click direction or type absolute angle + Enter'],
  // SCALE
  ['prompt.scale.factor', 'Specify scale factor or {o0}:'],
  ['prompt.scale.copyFactor', '(Copy) Specify scale factor or {o0}:'],
  ['prompt.scale.refLength', '(Reference) Enter reference length:'],
  ['prompt.scale.refFirst', '(Reference) Pick first reference point or enter reference length:'],
  ['prompt.scale.refSecond', '(Reference) Pick second reference point or enter reference length:'],
  ['prompt.scale.newLength', '(Ref={v0}) Enter new length:'],
  ['prompt.scale.newLengthOrPoints', '(Ref={v0}) Enter new length, click from base point, or {o0}:'],
  ['prompt.scale.newPointsFirst', '(Ref={v0}) Pick first point of new length:'],
  ['prompt.scale.newPointsSecond', '(Ref={v0}) Pick second point of new length:'],
  // CIRCLE
  ['prompt.dimedit.pick', 'Pick an unlocked linear or aligned dimension:'],
  ['prompt.dimedit.angle', 'Enter the extension line angle or pick two points:'],
  ['prompt.circle.center', 'Specify center point or {o0}:'],
  ['prompt.circle.radius', 'Specify radius or {o0}:'],
  ['prompt.circle.diameter', 'Specify diameter of circle:'],
  ['prompt.circle.first', 'Specify first point on circle:'],
  ['prompt.circle.second', 'Specify second point on circle:'],
  ['prompt.circle.third', 'Specify third point on circle:'],
  ['prompt.circle.diameterEnd', 'Specify second endpoint of diameter:'],
  ['prompt.circle.tangentFirst', 'Select first tangent line or circle:'],
  ['prompt.circle.tangentSecond', 'Select second tangent line/circle:'],
  ['prompt.circle.ttrRadius', 'Enter radius and press Enter:'],
  // ARC
  ['prompt.arc.start', 'Specify start point or {o0}:'],
  ['prompt.arc.second', 'Specify second point on arc:'],
  ['prompt.arc.end', 'Specify end point of arc:'],
  ['prompt.arc.startOfArc', 'Specify start point of arc:'],
  ['prompt.arc.tangentEnd', 'Specify end point tangent to last line/arc:'],
  ['prompt.arc.radius', 'Enter radius (positive=minor, negative=major) or pick point:'],
  ['prompt.arc.angleSigned', 'Enter included angle in degrees (positive=CCW, negative=CW):'],
  ['prompt.arc.angleOrPoint', 'Enter included angle in degrees (or click angle point):'],
  ['prompt.arc.angle', 'Enter included angle in degrees:'],
  ['prompt.arc.direction', 'Specify tangent direction point from start:'],
  ['prompt.arc.chordSigned', 'Enter chord length (positive=minor, negative=major):'],
  ['prompt.arc.chord', 'Enter chord length:'],
  // RECTANG
  ['prompt.rectang.first', 'Specify first corner point or {o0}:'],
  ['prompt.rectang.opposite', 'Specify opposite corner or {o0}:'],
  ['prompt.rectang.chamfer', 'Specify chamfer distance for rectangles:'],
  ['prompt.rectang.fillet', 'Specify fillet radius for rectangles:'],
  ['prompt.rectang.rotation', 'Specify rotation angle (degrees):'],
  ['prompt.rectang.length', 'Specify length (width X):'],
  ['prompt.rectang.chamferFirst', '(Chamfer={v0}) Specify first corner point:'],
  ['prompt.rectang.filletFirst', '(Fillet={v0}) Specify first corner point:'],
  ['prompt.rectang.rotFirst', '(Rot={v0}°) Specify first corner point:'],
  ['prompt.rectang.rotOpposite', '(Rot={v0}°) Specify opposite corner or {o0}:'],
  ['prompt.rectang.height', '(Width={v0}) Specify height (Y):'],
  // TRIM, EXTEND
  ['prompt.trim.segment', 'Click trims right away (all objects are cutting edges, or type x,y) · {o0}:'],
  ['prompt.trim.boundary', 'Click the cutting boundary to use for the next cut (or type x,y):'],
  ['prompt.trim.edges', 'Selected boundaries: {v0}. Click the segment to trim (or type x,y):'],
  ['prompt.extend.edges', 'Selected boundaries: {v0}. Click near an open end (or type x,y):'],
  ['prompt.trim.oneCut', 'Click the segment to cut against this boundary only (or type x,y · Esc cancels):'],
  ['prompt.trim.atIntersections', 'Click object segment to trim at intersections (Esc/Enter to finish):'],
  ['prompt.extend.end', 'Click near an open end to extend right away (all objects are boundaries, or type x,y) · {o0}:'],
  ['prompt.extend.boundary', 'Click the boundary edge to extend to (or type x,y):'],
  ['prompt.extend.oneEdge', 'Click near an open end to extend to this boundary only (or type x,y · Esc cancels):'],
  // OFFSET. "Current" and "Source" are the option keywords of [Source/Current]; each layer choice has its own key.
  ['prompt.offset.preselected', 'Specify distance <{v0}> · Layer: Current {o0}:'],
  ['prompt.offset.preselectedSource', 'Specify distance <{v0}> · Layer: Source {o0}:'],
  ['prompt.offset.distance', 'Specify distance <{v0}> or click object · Layer: Current {o0}:'],
  ['prompt.offset.distanceSource', 'Specify distance <{v0}> or click object · Layer: Source {o0}:'],
  ['prompt.offset.selectOrDistance', '(Dist={v0}) Select object or enter distance · Layer: Current {o0}:'],
  ['prompt.offset.selectOrDistanceSource', '(Dist={v0}) Select object or enter distance · Layer: Source {o0}:'],
  ['prompt.offset.select', '(Dist={v0}) Select object to offset · Layer: Current:'],
  ['prompt.offset.selectSource', '(Dist={v0}) Select object to offset · Layer: Source:'],
  ['prompt.offset.side', '(Dist={v0}) Click side to offset:'],
  ['prompt.offset.next', '(Dist={v0}) Select next object to offset or type new distance · Layer: Current:'],
  ['prompt.offset.nextSource', '(Dist={v0}) Select next object to offset or type new distance · Layer: Source:'],
  ['prompt.offset.layer', 'Enter layer option for offset objects {o0} <{d0}>:'],
  // FILLET
  ['prompt.fillet.first', '(R={v0}) First line/arc/circle {o0}:'],
  ['prompt.fillet.second', '(R={v0}) Second line/arc/circle:'],
  ['prompt.fillet.radius', 'Enter fillet radius ({v0} or more) <{v1}>:'],
  ['prompt.fillet.polyline', '(Polyline R={v0}) Select polyline to round all corners:'],
  // FILLET / CHAMFER after a polyline edge as first pick (bank-f-049). "D1"/"D2" hold numbers, so they are {v0}/{v2}.
  ['prompt.fillet.secondEdge', '(R={v0}) Select second edge of the same polyline:'],
  ['prompt.chamfer.secondEdge', '(D{v0}={v1}, D{v2}={v3}) Select second edge of the same polyline:'],
  // ERASE
  ['prompt.erase.pick', 'Select objects to erase (Shift+click to remove, Enter to erase):'],
  ['prompt.erase.selectedOne', '{v0} object selected — press Enter to erase (Shift+click to remove):'],
  ['prompt.erase.selectedMany', '{v0} objects selected — press Enter to erase (Shift+click to remove):'],
  // DIM*
  ['prompt.dim.firstOrigin', 'Specify first extension line origin:'],
  ['prompt.dim.secondOrigin', 'Specify second extension line origin:'],
  ['prompt.dim.nextOrigin', 'Specify next extension line origin (Esc to finish):'],
  ['prompt.dim.lineLocation', 'Specify dimension line location:'],
  // DIMLINEAR measurement axis (maal-ucs-og-stabling-01)
  ['prompt.dim.lineLocationOr', 'Specify dimension line location or {o0}:'],
  ['prompt.dim.lineLocationHorizontal', '(Horizontal) Specify dimension line location:'],
  ['prompt.dim.lineLocationVertical', '(Vertical) Specify dimension line location:'],
  ['prompt.dim.lineAngle', 'Specify angle of dimension line <{v0}>:'],
  ['prompt.dim.lineLocationAngle', '(Angle={v0}°) Specify dimension line location:'],
  ['prompt.dim.labelLocation', 'Specify dimension label location:'],
  ['prompt.dim.textLocation', 'Specify dimension text location:'],
  ['prompt.dim.circleOrArc', 'Select circle or arc:'],
  ['prompt.dim.pickCircleOrArc', 'Pick a Circle or Arc:'],
  ['prompt.dim.angularPick', 'Select arc, line, or specify vertex {o0}:'],
  ['prompt.dim.vertex', 'Specify angle vertex point:'],
  ['prompt.dim.firstRay', 'Specify point on first ray:'],
  ['prompt.dim.secondRay', 'Specify point on second ray:'],
  ['prompt.dim.arcLocation', 'Specify dimension arc location:'],
  ['prompt.dim.arcSelect', 'Select arc to dimension arc length:'],
  ['prompt.dim.arcLengthLocation', 'Specify arc length dimension location:'],
  ['prompt.dim.feature', 'Specify feature location point:'],
  ['prompt.dim.leaderEnd', 'Specify leader endpoint (horizontal=Y, vertical=X):'],
  ['prompt.dim.jogCenter', 'Specify jogged override center location:'],
  ['prompt.dim.qdimSelect', 'Select the objects to dimension (holes, lines, edges) on the canvas (click, or W/C window), then press Enter:'],
  ['prompt.dim.qdimPlace', '({v0} objects · {v1} distinct X / {v2} distinct Y positions): Click where the dimension line goes {o0}:'],
  ['prompt.dim.breakPick', 'Automatically break crossings on all visible dimensions, or click a dimension line for a manual gap:'],
  ['prompt.dim.spaceSelect', 'Select {v0} or more parallel dimensions (the first one stays put) on the canvas (click, or W/C window), then press Enter:'],
  // MEASUREGEOM
  ['prompt.measuregeom.quick', '(Quick) Hover over geometry or click inside area {o0}:'],
  ['prompt.measuregeom.distFirst', '(Distance) Specify first point or {o0}:'],
  ['prompt.measuregeom.distSecond', '(Distance) Specify second point:'],
  ['prompt.measuregeom.radius', '(Radius) Select circle, arc or curved segment or {o0}:'],
  ['prompt.measuregeom.angle', '(Angle) Select line or arc or {o0}:'],
  ['prompt.measuregeom.angleSecondLine', '(Angle) Select second line:'],
  ['prompt.measuregeom.angleVertex', '(Angle) Specify angle vertex or {o0}:'],
  ['prompt.measuregeom.angleFirstRay', '(Angle) Specify first angle endpoint:'],
  ['prompt.measuregeom.angleSecondRay', '(Angle) Specify second angle endpoint:'],
  ['prompt.measuregeom.areaFirst', '(Area) Specify first corner point or {o0}:'],
  ['prompt.measuregeom.areaObject', '(Area) Select closed object or {o0}:'],
  ['prompt.measuregeom.areaNeedThree', '(Area {v0}/{v1}) Pick at least three corners:'],
  ['prompt.measuregeom.areaNext', '(Area {v0} pts) Specify next corner point (Enter to calculate):'],
];

/** The English templates of all prompts, the 95 of F9 first. */
const ALL_PROMPT_KEYS: ReadonlyArray<readonly [key: string, template: string]> = [...PROMPT_KEYS, ...PROMPT_KEYS_REST];

/** Commands whose prompt words belong to another task (see the note at the top). */
const SKIPPED_COMMANDS: ReadonlySet<string> = new Set(['LINE', 'PLINE']);

const HEAD = /^(-?[A-Z][A-Z0-9_-]*)(: | )(.+)$/s;
// A mode the user chose, kept as typed: (SER), (2P), (TTR), (Continue), (Center-Start-End) … but not the
// parts that are translated words or carry a value: (Copy), (Reference), (Window), (Crossing), (Dist=5), (3 selected).
const MODE = /^\(([A-Za-z0-9]+(?:-[A-Za-z]+)*)\) (.+)$/s;
const WORD_QUALIFIERS: ReadonlySet<string> = new Set(['Copy', 'Reference', 'Window', 'Crossing', 'Horizontal', 'Vertical', 'Cylinder', 'Object', 'Quick', 'Distance', 'Radius', 'Angle', 'Area']);
const NUMBER = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g;
const SLOT = /\{([vowtd])(\d+)\}/g;
const DEFAULT = /<([A-Za-z][^<>]*)>/g;

interface Pattern {
  readonly key: string;
  readonly re: RegExp;
  readonly names: readonly string[];
  /** Length of the template without its slots. */
  readonly fixed: number;
}

interface Catalog {
  readonly exact: ReadonlyMap<string, string>;
  readonly patterns: readonly Pattern[];
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SLOT_RE: Readonly<Record<string, string>> = {
  v: '(-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)',
  o: '(\\[[^\\]]*\\])',
  t: '(.+?)',
  w: '(.+?)',
  d: '([A-Za-z][^<>]*)',
};

/** Templates without text slots are looked up as they are; the others become one pattern each (see the sort). */
function compile(entries: ReadonlyArray<readonly [string, string]>): Catalog {
  const exact = new Map<string, string>();
  const patterns: Pattern[] = [];
  for (const [key, template] of entries) {
    if (!/\{[twd]\d+\}/.test(template)) {
      exact.set(template, key);
      continue;
    }
    const names: string[] = [];
    let source = '';
    let last = 0;
    for (const m of template.matchAll(SLOT)) {
      source += escape(template.slice(last, m.index)) + SLOT_RE[m[1]];
      names.push(m[1] + m[2]);
      last = m.index! + m[0].length;
    }
    patterns.push({ key, re: new RegExp(`^${source}${escape(template.slice(last))}$`, 's'), names, fixed: template.replace(SLOT, '').length });
  }
  // The template with the most fixed text first, so "Click objects inside {t0} …" wins over the catch-all "Click {w0}:".
  patterns.sort((a, b) => b.fixed - a.fixed);
  return { exact, patterns };
}

let prompts: Catalog | null = null;
let words: Catalog | null = null;

/** The catalog key and values of one instruction, or null when no template fits. */
function lookup(rest: string, catalog: Catalog): { key: string; values: Record<string, string> } | null {
  const values: Record<string, string> = {};
  let numbers = 0;
  let options = 0;
  let defaults = 0;
  const template = rest.split(/(\[[^\]]*\])/).map((part, i) => {
    if (i % 2) {
      values[`o${options}`] = part;
      return `{o${options++}}`;
    }
    return part.split(DEFAULT).map((piece, j) => {
      if (j % 2) {
        values[`d${defaults}`] = piece;
        return `<{d${defaults++}}>`;
      }
      return piece.replace(NUMBER, (value) => {
        values[`v${numbers}`] = value;
        return `{v${numbers++}}`;
      });
    }).join('');
  }).join('');
  const key = catalog.exact.get(template);
  if (key) return { key, values };
  for (const pattern of catalog.patterns) {
    const m = pattern.re.exec(rest);
    if (!m) continue;
    const found: Record<string, string> = {};
    pattern.names.forEach((name, i) => { found[name] = m[i + 1]; });
    return { key: pattern.key, values: found };
  }
  return null;
}

export interface PromptTemplate {
  readonly key: string;
  readonly head: string;
  readonly mode: string | null;
  readonly values: Readonly<Record<string, string>>;
}

/** Splits an English prompt into its catalog key and values, or null when the prompt has no key. */
export function promptTemplate(prompt: string): PromptTemplate | null {
  const head = HEAD.exec(prompt);
  if (!head || SKIPPED_COMMANDS.has(head[1])) return null;
  let rest = head[3];
  let mode: string | null = null;
  const modeHit = MODE.exec(rest);
  if (modeHit && !WORD_QUALIFIERS.has(modeHit[1]) && !/^\d+$/.test(modeHit[1])) {
    mode = modeHit[1];
    rest = modeHit[2];
  }
  const hit = lookup(rest, prompts ??= compile(ALL_PROMPT_KEYS));
  return hit ? { key: hit.key, head: head[1] + head[2], mode, values: hit.values } : null;
}

/** A history line part with the same English text, e.g. "every corner" or "3 open outlines skipped …". */
function historyWord(word: string, lang: AppLanguage): string | null {
  const catalog = UI_TRANSLATIONS[lang];
  const own = catalog?.[`${HISTORY_CTX}::${word}`];
  if (typeof own === 'string' && own) return own;
  // A phrase the command wrote with historyWordText (e.g. the GEOMDOCTOR plan with its counts)
  const written = writtenHistoryLine(word, lang);
  if (written !== null) return written;
  const count = /-?\d+(?:\.\d+)?/.exec(word);
  if (!count) return null;
  const counted = catalog?.[`${HISTORY_CTX}::${word.replace(count[0], '{count}')}`];
  return typeof counted === 'string' && counted ? counted.replace(/\{count\}/g, count[0]) : null;
}

/**
 * An English word or phrase the engine put into a prompt, in `lang`: its `prompt.word.*` key, else the history line
 * part with the same text. A list ("a, b") is shown part by part. Anything else stays as written.
 */
export function promptWord(word: string, lang: AppLanguage): string {
  return lang === 'en' ? word : translatedWord(word, lang) ?? word;
}

/** The word in `lang`, or null when neither the word list, a history text nor a button has it. */
function translatedWord(word: string, lang: AppLanguage): string | null {
  const hit = lookup(word, words ??= compile(PROMPT_WORDS));
  if (hit) return fill(tUi(hit.key, lang), hit.values, lang);
  const part = historyWord(word, lang) ?? buttonWord(word, lang);
  if (part !== null) return part;
  const separator = [', ', ' + '].find((sep) => word.includes(sep));
  if (!separator) return null;
  const parts = word.split(separator).map((p) => translatedWord(p, lang));
  return parts.every((p) => p !== null) ? parts.join(separator) : null;
}

/**
 * The {wN} words of a prompt that have no translation in `lang`. The prompt then shows them in English inside the
 * translated text; the coverage test uses this so a catch-all template such as "Click {w0}:" cannot hide a new prompt.
 */
export function untranslatedPromptWords(prompt: string, lang: AppLanguage): string[] {
  const hit = lang === 'en' ? null : promptTemplate(prompt);
  return hit ? Object.entries(hit.values).filter(([name, value]) => name[0] === 'w' && translatedWord(value, lang) === null).map(([, value]) => value) : [];
}

/** The word on an option button with the same English label, e.g. "Radial" (as commandOptionLabel shows it). */
function buttonWord(word: string, lang: AppLanguage): string | null {
  const shown = trUi(word, lang, 'option');
  return shown !== word ? shown : null;
}

function fill(text: string, values: Readonly<Record<string, string>>, lang: AppLanguage, options?: (list: string) => string): string {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name];
    if (value === undefined) return match;
    if (name[0] === 'w') return promptWord(value, lang);
    if ((name[0] === 'o' || name[0] === 'd') && options) return options(value);
    return value;
  });
}

/**
 * The prompt in the UI language from the `prompt.*` catalog keys, or null when the prompt has no key.
 * `options` shows an [option list] in the UI language; without it the list stays as the engine wrote it.
 */
export function catalogPrompt(prompt: string, lang: AppLanguage, options?: (list: string) => string): string | null {
  if (lang === 'en') return null;
  const hit = promptTemplate(prompt);
  return hit ? `${hit.head}${hit.mode ? `(${hit.mode}) ` : ''}${fill(tUi(hit.key, lang), hit.values, lang, options)}` : null;
}

const catalogs = new WeakMap<ReadonlyArray<readonly [string, string]>, Catalog>();

/** A text from one of the template lists (e.g. the toast keys) in `lang`, or null when no template fits. */
export function catalogTemplateText(text: string, entries: ReadonlyArray<readonly [string, string]>, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  let catalog = catalogs.get(entries);
  if (!catalog) catalogs.set(entries, catalog = compile(entries));
  const hit = lookup(text, catalog);
  return hit ? fill(tUi(hit.key, lang), hit.values, lang) : null;
}
