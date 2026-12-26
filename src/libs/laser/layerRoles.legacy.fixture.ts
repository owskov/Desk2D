/**
 * Test fixture: the layer-name rules as they were before the shared 13-language word list (laser-lagnavne-01).
 * Only tests import it, to prove that every name the old rules knew gets the same answer from the new ones.
 * Do not change it.
 */
/* eslint-disable */
import { hexToRgb } from '../core/colors';

/** Split a layer/block name into lowercase tokens (handles `_`, `-`, spaces, digits and camelCase). */
export function tokenizeCadName(name: string): string[] {
  return name
    .replace(/([a-zæøå])([A-ZÆØÅ])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9æøåäöüß]+|(?<=[a-zæøåäöüß])(?=[0-9])|(?<=[0-9])(?=[a-zæøåäöüß])/)
    .filter(Boolean);
}

/** Tokens that mark a layer as cut geometry — they win over every marking word (`CUT_DIMENSIONED`). */
export const CUT_WORDS: ReadonlySet<string> = new Set(['cut', 'cutting', 'kontur', 'konturen', 'contour', 'contours', 'outline', 'outlines', 'laser', 'schnitt', 'skær', 'skaer', 'skaere', 'skære', 'profil', 'profile']);

/** True when a layer/block name carries an explicit cut word (CUT, KONTUR, LASER…). */
export function hasCutWord(name: string | undefined): boolean {
  return !!name && tokenizeCadName(name).some((t) => CUT_WORDS.has(t));
}

/**
 * Words for holes (HULLER, HOLES, BOHRUNG …), matched as whole name tokens, so »hul« never matches inside another word.
 * Weaker than `CUT_WORDS`: they only say "cut" when nothing else in the name says what the layer is (`HOLE_DIM` stays
 * a dimension, `HOLE_ENGRAVE` stays engraving). Read through `layerRoleByName`; Laser Clean's roles do not change.
 */
export const HOLE_WORDS: ReadonlySet<string> = new Set([
  'hole', 'holes', 'hul', 'huller', 'hullet', 'bohrung', 'bohrungen', 'trou', 'trous', 'gat', 'gaten',
  'agujero', 'agujeros', 'furo', 'furos', 'foro', 'fori', 'otwor', 'otwory', 'hål',
]);

/** True when a layer/block name carries a hole word as a whole token (HULLER, Holes_2, BOHRUNG). */
export function hasHoleWord(name: string | undefined): boolean {
  return !!name && tokenizeCadName(name).some((t) => HOLE_WORDS.has(t));
}

export type LayerRole = 'cut' | 'score' | 'engrave' | 'ignore';

// ---------------------------------------------------------------------------------------------
// Name dictionaries (EN / DA / DE / SV / NO)
// ---------------------------------------------------------------------------------------------

export type NameCategory = 'titleblock' | 'text' | 'dimension' | 'bend' | 'centerline' | 'countersink' | 'thread' | 'hatch' | 'construction' | 'hidden';

/**
 * Distinctive words: a layer/block name matches when any of its tokens is one of these
 * (`AM_7_DIM_ISO`, `TEKST-1`, `BUKKELINJER`).
 */
export const NAME_WORDS: Record<NameCategory, string[]> = {
  titleblock: ['title', 'titleblock', 'titel', 'tittel', 'tegningshoved', 'tegnhoved', 'schriftfeld', 'zeichnungsrahmen', 'formatramme', 'blankett', 'titelblok', 'titleblk', 'titelblock', 'drawingframe'],
  text: ['text', 'texts', 'txt', 'tekst', 'tekster', 'note', 'notes', 'anno', 'annotation', 'beschriftung', 'attrib', 'attribute', 'stykliste', 'bom'],
  dimension: ['dim', 'dims', 'dimension', 'dimensions', 'dimensioning', 'maal', 'mål', 'maalsaetning', 'målsætning', 'bemaal', 'bemål', 'bemaaling', 'bemåling', 'bemassung', 'bemaßung', 'gdt', 'leader', 'leaders'],
  bend: ['bend', 'bends', 'bendline', 'bendlines', 'buk', 'bukke', 'bukkelinje', 'bukkelinjer', 'bukning', 'foldline', 'foldlines', 'kantbuk', 'kantbukning', 'biegelinie', 'biegelinien', 'bockning', 'bendup', 'benddown', 'tangent', 'tangents'],
  centerline: ['centerline', 'centerlines', 'centreline', 'centrelines', 'midtlinje', 'midtlinjer', 'mittellinie', 'mittellinien', 'centermark', 'centermarks', 'centremark'],
  countersink: ['csk', 'countersink', 'countersinks', 'countersunk', 'undersænk', 'undersaenk', 'undersænkning', 'undersaenkning', 'forsænk', 'forsaenk', 'forsænkning', 'forsaenkning', 'senkung', 'forsenkning', 'försänkning'],
  thread: ['thread', 'threads', 'gevind', 'gew', 'gewinde', 'cosmetic', 'gänga', 'gjenge'],
  hatch: ['hatch', 'hatching', 'skravering', 'skravur', 'schraffur'],
  construction: ['construction', 'constr', 'hjælp', 'hjaelp', 'hjælpelinje', 'hjælpelinjer', 'hjaelpelinje', 'hjaelpelinjer', 'auxiliary', 'defpoints', 'viewport', 'vport', 'hilfslinie', 'hilfslinien', 'xref'],
  hidden: ['hidden', 'skjult', 'skjulte', 'verdeckt', 'phantom', 'dashed', 'stiplet', 'dold'],
};

/**
 * Ambiguous words that are also common part names (`DOOR_FRAME`, `CENTER_PLATE`, `RAMME_3MM`,
 * `GUIDE_BAR`): they only match when they are the WHOLE name, ignoring digits and paper sizes
 * (`FRAME`, `A3_RAMME`, `CENTER`, `AXIS`, `TAP`).
 */
export const WHOLE_NAME_WORDS: Record<NameCategory, string[]> = {
  titleblock: ['frame', 'border', 'ramme', 'rahmen', 'tb', 'stamp', 'stempel'],
  text: ['label', 'labels'],
  dimension: ['mass', 'masse', 'measure', 'tol', 'tolerance'],
  bend: ['fold', 'folds', 'biege', 'bock'],
  centerline: ['center', 'centre', 'cl', 'axis', 'axes', 'akse', 'akser', 'midt', 'mitte', 'centrum', 'centers', 'centres'],
  countersink: ['senk', 'cbore', 'counterbore'],
  thread: ['tap', 'tapping'],
  hatch: ['fill'],
  construction: ['const', 'aux', 'ref', 'reference', 'guide', 'guides', 'help'],
  hidden: [],
};

/** Long, distinctive words that also match inside compound names (`PLADE_BUKKELINJER2`). */
export const SUBSTRING_WORDS: ReadonlyArray<[string, NameCategory]> = [
  ['titleblock', 'titleblock'], ['tegningshoved', 'titleblock'], ['schriftfeld', 'titleblock'], ['zeichnungsrahmen', 'titleblock'], ['formatramme', 'titleblock'],
  ['dimension', 'dimension'], ['maalsaetning', 'dimension'], ['målsætning', 'dimension'], ['bemaaling', 'dimension'], ['bemassung', 'dimension'], ['bemaßung', 'dimension'],
  ['bukkelinje', 'bend'], ['bendline', 'bend'], ['foldline', 'bend'], ['biegelinie', 'bend'],
  ['centerline', 'centerline'], ['centreline', 'centerline'], ['midtlinje', 'centerline'], ['mittellinie', 'centerline'],
  ['countersink', 'countersink'], ['undersænk', 'countersink'], ['undersaenk', 'countersink'], ['forsænk', 'countersink'], ['forsaenk', 'countersink'],
  ['gewinde', 'thread'],
  ['skravering', 'hatch'], ['schraffur', 'hatch'],
  ['hjælpelinje', 'construction'], ['hjaelpelinje', 'construction'], ['hilfslinie', 'construction'], ['defpoints', 'construction'], ['construction', 'construction'],
];


export const WORD_SETS: Record<NameCategory, Set<string>> = Object.fromEntries(
  (Object.keys(NAME_WORDS) as NameCategory[]).map((k) => [k, new Set(NAME_WORDS[k])]),
) as Record<NameCategory, Set<string>>;
const WHOLE_SETS: Record<NameCategory, Set<string>> = Object.fromEntries(
  (Object.keys(WHOLE_NAME_WORDS) as NameCategory[]).map((k) => [k, new Set(WHOLE_NAME_WORDS[k])]),
) as Record<NameCategory, Set<string>>;

const NAME_ORDER: readonly NameCategory[] = ['titleblock', 'dimension', 'text', 'bend', 'countersink', 'thread', 'centerline', 'hatch', 'construction', 'hidden'];


/**
 * Which semantic category a layer/block name belongs to (null = looks like cut geometry).
 * `wholeNameOnly` (used for BLOCK names, which are often part names such as `BOM_ARM` or
 * `TITLE_PLATE`): only a name that consists of a single marking word matches (`TITLEBLOCK`, `A3_RAMME`).
 */
export function classifyCadName(name: string | undefined, wholeNameOnly = false): NameCategory | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  if (lower === '0') return null;
  const tokens = tokenizeCadName(name);
  if (tokens.some((t) => CUT_WORDS.has(t))) return null;
  // Core = tokens without numbers and paper sizes ("A3_RAMME" → ["ramme"]). Other single letters
  // stay: `H_FRAME`, `U_FOLD` and `T_STAMP` are part names, not a frame / fold / stamp layer.
  const core: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^[0-9]+$/.test(t)) continue;
    if (t === 'a' && /^[0-5]$/.test(tokens[i + 1] ?? '')) continue; // tokenizer splits "A3" → a, 3
    core.push(t);
  }
  if (wholeNameOnly) {
    if (core.length !== 1) return null;
    for (const cat of NAME_ORDER) if (WORD_SETS[cat].has(core[0]) || WHOLE_SETS[cat].has(core[0])) return cat;
    return null;
  }
  for (const cat of NAME_ORDER) {
    if (tokens.some((t) => WORD_SETS[cat].has(t))) return cat;
    if (core.length === 1 && WHOLE_SETS[cat].has(core[0])) return cat;
  }
  for (const [w, cat] of SUBSTRING_WORDS) if (lower.includes(w)) return cat;
  return null;
}

export const SCORE_WORDS = new Set(['score', 'scoring', 'fold', 'crease', 'bend', 'buk', 'rids', 'mark', 'marking', 'etchline', 'kiss']);
export const ENGRAVE_WORDS = new Set(['engrave', 'engraving', 'etch', 'etching', 'raster', 'graver', 'gravering', 'fill', 'fills']);
export const IGNORE_WORDS = new Set([
  'guide', 'guides', 'hjælp', 'hjaelp', 'ref', 'reference', 'template', 'artboard', 'frame', 'border', 'ramme',
  'title', 'notes', 'note', 'info', 'dim', 'dims', 'text', 'tekst', 'defpoints', 'hidden', 'draft', 'skitse', 'bg', 'background',
]);

function classifyColorRole(hex: string | undefined): LayerRole | null {
  if (!hex || hex === 'BYLAYER') return null;
  const [r, g, b] = hexToRgb(hex);
  // Pure/vivid red -> CUT (industry standard across Epilog, Trotec, LightBurn, Illustrator laser templates)
  if (r >= 200 && g <= 80 && b <= 80) return 'cut';
  // Pure/vivid blue -> SCORE
  if (b >= 180 && r <= 90 && g <= 130) return 'score';
  // Pure/vivid green -> ENGRAVE
  if (g >= 150 && r <= 90 && b <= 90) return 'engrave';
  // Magenta (CutContour) -> CUT
  if (r >= 190 && b >= 190 && g <= 90) return 'cut';
  return null;
}

export function classifyLayerAutoRole(
  layerName: string,
  visible: boolean,
  dominantColor: string | undefined,
  textOnly: boolean,
  options: { ignoreHiddenLayers?: boolean; ignoreTextAndAnnotations?: boolean; ignoreMarkLayers?: boolean },
): LayerRole {
  if (!visible && options.ignoreHiddenLayers) return 'ignore';
  if (textOnly && options.ignoreTextAndAnnotations) return 'ignore';
  const markRole = (r: 'score' | 'engrave'): LayerRole => (options.ignoreMarkLayers ? 'ignore' : r);
  if (hasCutWord(layerName)) return 'cut';
  const tokens = tokenizeCadName(layerName);
  if (tokens.some((t) => SCORE_WORDS.has(t))) return markRole('score');
  if (tokens.some((t) => ENGRAVE_WORDS.has(t))) return markRole('engrave');
  if (tokens.some((t) => IGNORE_WORDS.has(t))) return 'ignore';
  const cadCat = classifyCadName(layerName);
  if (cadCat === 'bend') return markRole('score');
  if (cadCat === 'titleblock' || cadCat === 'dimension' || cadCat === 'text' || cadCat === 'construction' || cadCat === 'centerline') {
    return 'ignore';
  }
  const colRole = classifyColorRole(dominantColor);
  if (colRole) {
    if (colRole === 'score' || colRole === 'engrave') return markRole(colRole);
    return colRole;
  }
  return 'cut';
}

/**
 * The role a layer plays by its NAME alone, with the same words as `classifyLayerAutoRole` (no colour, nothing hidden,
 * marking layers kept). `byName` is false when nothing in the name decided it and the role is only the default cut.
 * 2D Nesting reads layers this way, so it can never disagree with Laser Studio about what is engraving or a bend line.
 */
export function layerRoleByName(layerName: string): { role: LayerRole; byName: boolean } {
  const role = classifyLayerAutoRole(layerName, true, undefined, false, {});
  if (role !== 'cut') return { role, byName: true };
  // A hole word (HULLER, HOLES) says cut too, but only when no other word in the name says what the layer is.
  return { role, byName: hasCutWord(layerName) || (classifyCadName(layerName) === null && hasHoleWord(layerName)) };
}

// ---------------------------------------------------------------------------------------------
// Bend notes and mark layers (laser-keep-felt-01)
// ---------------------------------------------------------------------------------------------

/** Words that make a text a note for the press brake (»BEND UP 90 R2«, »Buk 90 grader op«, »Biegen 90° nach oben«). */
export const BEND_NOTE_WORDS = new Set([
  'bend', 'bends', 'bendup', 'benddown', 'buk', 'bukke', 'bukkes', 'bukket', 'bukning', 'kantbuk', 'kantbukning',
  'bøj', 'bøjes', 'bøjning', 'fold', 'folds', 'biege', 'biegen', 'biegung', 'bockning', 'bocka', 'bock', 'bøy', 'bøying',
]);

/**
 * A text that tells the operator how to bend: a bend word and a number (the angle or radius). »Bend relief« or a
 * part label is not one.
 */
export function isBendNoteText(text: string | undefined): boolean {
  if (!text || !/\d/.test(text)) return false;
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((t) => BEND_NOTE_WORDS.has(t));
}

/**
 * A layer that marks instead of cuts: a bend, fold, score or engrave layer (BEND, Buk, SCORE, GRAVERING …). A cut word
 * in the name wins (`CUT_BEND` is cut). Cutting files may draw these dashed; everything else in them is cut.
 */
export function isMarkLayerName(name: string | undefined): boolean {
  if (!name || hasCutWord(name)) return false;
  const tokens = tokenizeCadName(name);
  if (tokens.some((t) => SCORE_WORDS.has(t) || ENGRAVE_WORDS.has(t))) return true;
  return classifyCadName(name) === 'bend';
}

export const ENGRAVE_LAYER_EXTRA_WORDS = new Set(['score', 'scoring', 'crease', 'rids', 'marking', 'etchline', 'kiss']);

/** Compound title-block words that never name a part (TITLE_BLOCK, ISO_TITLEBLOCK, DIN_SCHRIFTFELD…). */
export const STRONG_TITLE_COMPOUNDS = [
  'titleblock', 'titelblock', 'titelblok', 'schriftfeld', 'tegningshoved',
  'zeichnungsrahmen', 'formatramme', 'drawingframe',
];

/**
 * A block or layer name that is unmistakably a title block (TITLEBLOCK, TITLE_BLOCK, TEGNINGSHOVED,
 * SCHRIFTFELD, TITLE…, not the ambiguous FRAME/RAMME/TITLE_PLATE). Shared by Laser Clean and Split Parts.
 */
export function isStrongTitleBlockName(name: string | undefined): boolean {
  if (!name || hasCutWord(name)) return false;
  if (classifyCadName(name, true) === 'titleblock' && tokenizeCadName(name).some((t) => WORD_SETS.titleblock.has(t))) return true;
  const squashed = name.toLowerCase().replace(/[^a-z0-9æøåäöüß]/g, '');
  return STRONG_TITLE_COMPOUNDS.some((w) => squashed.includes(w));
}

/**
 * A layer explicitly named for engraving, etching, scoring or marking (ENGRAVE, GRAVERING, ETCH, SCORE, RIDS,
 * MARKING, RASTER …), using the same dictionaries as `classifyLayerAutoRole`. Cut words (`CUT_ENGRAVE`) and
 * categories with their own Laser Clean rules (bend, hatch, dimension, title block, text, centre line, construction)
 * stay handled by their own rules.
 */
export function isEngraveLayerName(name: string | undefined): boolean {
  if (!name || hasCutWord(name)) return false;
  if (classifyCadName(name, false) !== null) return false;
  const tokens = tokenizeCadName(name);
  if (tokens.some((t) => ENGRAVE_WORDS.has(t) || ENGRAVE_LAYER_EXTRA_WORDS.has(t))) return true;
  const lower = name.toLowerCase();
  return lower.includes('gravering') || lower.includes('engraving') || lower.includes('engrave');
}
