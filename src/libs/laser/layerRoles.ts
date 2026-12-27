/**
 * Which role a layer or block name plays for laser cutting (cut, score, engrave or ignore). Shared by Laser Clean,
 * Laser Studio and the Pre-Export Check so they read layer names the same way. Kept free of heavy imports (no
 * DXF, no document index), because the Pre-Export Check loads it from the core library.
 */
import { hexToRgb } from '../core/colors';
import { CUT_WORDS, isDrawingNoteLayer, hasCutWord, hasHoleWord, tokenizeCadName } from '../core/cutLayerNames';
import { layerWordsOf, type LayerWordRole } from '../core/layerNameWords';

export type LayerRole = 'cut' | 'score' | 'engrave' | 'ignore';

// ---------------------------------------------------------------------------------------------
// Name dictionaries: text, dimension, bend, centre line and construction come from the shared 13-language list
// (core/layerNameWords.ts); title block, countersink, thread, hatch and hidden stay here (EN / DA / DE / SV / NO).
// ---------------------------------------------------------------------------------------------

export type NameCategory = 'titleblock' | 'text' | 'dimension' | 'bend' | 'centerline' | 'countersink' | 'thread' | 'hatch' | 'construction' | 'hidden';

/** The categories read from the shared word list. */
const SHARED_CATEGORIES = ['text', 'dimension', 'bend', 'centerline', 'construction'] as const satisfies readonly LayerWordRole[];

/**
 * Distinctive words: a layer/block name matches when any of its tokens is one of these
 * (`AM_7_DIM_ISO`, `TEKST-1`, `BUKKELINJER`, `Lineas_auxiliares`).
 */
const NAME_WORDS: Record<NameCategory, string[]> = {
  titleblock: ['title', 'titleblock', 'titel', 'tittel', 'tegningshoved', 'tegnhoved', 'schriftfeld', 'zeichnungsrahmen', 'formatramme', 'blankett', 'titelblok', 'titleblk', 'titelblock', 'drawingframe',
    // The other app languages, as the PDF title-block check reads them (core/titleBlockDetect.ts): ES, FR, IT, NL, SV.
    'cajetin', 'cartouche', 'cartiglio', 'titelfeld', 'titelveld', 'stempelveld', 'titelhoved', 'titlebox', 'namnruta'],
  text: layerWordsOf('text'),
  dimension: layerWordsOf('dimension'),
  bend: layerWordsOf('bend'),
  centerline: layerWordsOf('centerline'),
  countersink: ['csk', 'countersink', 'countersinks', 'countersunk', 'undersænk', 'undersaenk', 'undersænkning', 'undersaenkning', 'forsænk', 'forsaenk', 'forsænkning', 'forsaenkning', 'senkung', 'forsenkning', 'försänkning'],
  thread: ['thread', 'threads', 'gevind', 'gew', 'gewinde', 'cosmetic', 'gänga', 'gjenge'],
  hatch: ['hatch', 'hatching', 'skravering', 'skravur', 'schraffur'],
  construction: layerWordsOf('construction'),
  hidden: ['hidden', 'skjult', 'skjulte', 'verdeckt', 'phantom', 'dashed', 'stiplet', 'dold'],
};

/**
 * Ambiguous words that are also common part names (`DOOR_FRAME`, `CENTER_PLATE`, `RAMME_3MM`,
 * `GUIDE_BAR`): they only match when they are the WHOLE name, ignoring digits and paper sizes
 * (`FRAME`, `A3_RAMME`, `CENTER`, `AXIS`, `TAP`).
 */
const WHOLE_NAME_WORDS: Record<NameCategory, string[]> = {
  titleblock: ['frame', 'border', 'ramme', 'rahmen', 'tb', 'stamp', 'stempel'],
  text: layerWordsOf('text', ['whole']),
  dimension: layerWordsOf('dimension', ['whole']),
  bend: layerWordsOf('bend', ['whole']),
  centerline: layerWordsOf('centerline', ['whole']),
  countersink: ['senk', 'cbore', 'counterbore'],
  thread: ['tap', 'tapping'],
  hatch: ['fill'],
  construction: layerWordsOf('construction', ['whole']),
  hidden: [],
};

const inside = (cat: (typeof SHARED_CATEGORIES)[number]): Array<[string, NameCategory]> => layerWordsOf(cat, ['inside']).map((w) => [w, cat]);

/** Long, distinctive words that also match inside compound names (`PLADE_BUKKELINJER2`). The first category wins. */
const SUBSTRING_WORDS: ReadonlyArray<[string, NameCategory]> = [
  ['titleblock', 'titleblock'], ['tegningshoved', 'titleblock'], ['schriftfeld', 'titleblock'], ['zeichnungsrahmen', 'titleblock'], ['formatramme', 'titleblock'],
  ...inside('dimension'),
  ...inside('bend'),
  ...inside('centerline'),
  ['countersink', 'countersink'], ['undersænk', 'countersink'], ['undersaenk', 'countersink'], ['forsænk', 'countersink'], ['forsaenk', 'countersink'],
  ['gewinde', 'thread'],
  ['skravering', 'hatch'], ['schraffur', 'hatch'],
  ...inside('construction'),
];


export const WORD_SETS: Record<NameCategory, Set<string>> = Object.fromEntries(
  (Object.keys(NAME_WORDS) as NameCategory[]).map((k) => [k, new Set(NAME_WORDS[k])]),
) as Record<NameCategory, Set<string>>;
const WHOLE_SETS: Record<NameCategory, Set<string>> = Object.fromEntries(
  (Object.keys(WHOLE_NAME_WORDS) as NameCategory[]).map((k) => [k, new Set(WHOLE_NAME_WORDS[k])]),
) as Record<NameCategory, Set<string>>;

/**
 * Reference layers Desk2D writes itself and never cuts: the sheet or remnant edge and the labels of a 2D Nesting
 * sheet DXF, and the revision clouds saved from DWG Compare (REVISION_CLOUDS).
 */
const NEST_REFERENCE_LAYERS: ReadonlySet<string> = new Set(['nest_sheet', 'nest_labels']);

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
  // The sheet edge and labels of a 2D Nesting sheet DXF and saved revision clouds: reference only, never cut.
  if (isDrawingNoteLayer(name) || NEST_REFERENCE_LAYERS.has(lower)) return 'construction';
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

/** Words for holes only (not the weak cut words such as CORTE): they win over the layer colour. */
const HOLE_ONLY_WORDS = new Set(layerWordsOf('hole'));
const SCORE_WORDS = new Set(['score', 'scoring', 'fold', 'crease', 'bend', 'buk', 'rids', 'mark', 'marking', 'etchline', 'kiss']);
const ENGRAVE_WORDS = new Set(layerWordsOf('engrave'));
/** Engraving words that also count inside a longer name (`LOGOGRAVERING`). */
const ENGRAVE_INSIDE = layerWordsOf('engrave', ['inside']);
const IGNORE_WORDS = new Set([
  'guide', 'guides', 'hjælp', 'hjaelp', 'ref', 'reference', 'template', 'artboard', 'frame', 'border', 'ramme',
  'title', 'notes', 'note', 'info', 'dim', 'dims', 'text', 'tekst', 'defpoints', 'hidden', 'draft', 'skitse', 'bg', 'background',
]);

/** The role a laser colour gives (red / magenta = cut, blue = score, green = engrave), or null for any other colour. */
export function classifyColorRole(hex: string | undefined): LayerRole | null {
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
  if (isDrawingNoteLayer(layerName)) return 'ignore';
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
  // A word for holes (OTWORY, AGUJEROS, HULLER …) says the layer is cut, also when it is drawn green or blue: a hole
  // that is engraved or scored leaves the part without its hole (ailaser-ukendt-lag-01).
  if (cadCat === null && tokens.some((t) => HOLE_ONLY_WORDS.has(t))) return 'cut';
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

/**
 * Words of layer names that are no real name. `GENERIC_LAYER_WORDS`: an importer's default layer (`AI_Geometry`,
 * `PDF_Geometry`, `SVG_IMPORT`) or a group id an SVG writer made up (`g12`, `Group_3`, `_x3C_Group_x3E_`).
 * `DEFAULT_LAYER_WORDS`: the first layer a drawing program gives new artwork (`Layer 1`, `Lag 1`, `Ebene 1`, `Capa 1`),
 * which only counts as no name in .ai, SVG and PDF artwork: in a CAD drawing `LAG7` is a layer someone named.
 */
const GENERIC_LAYER_WORDS = new Set([
  'g', 'group', 'groups', 'gruppe', 'grupo', 'gruppo', 'groupe', 'groep', 'grupa', 'grup', 'path', 'paths', 'svg', 'xmlid', 'id',
  'ai', 'pdf', 'geometry', 'import', 'imported', 'default', 'untitled', 'copy', 'kopi', 'kopie', 'kopia', 'copia', 'copie', 'kopya',
]);
const DEFAULT_LAYER_WORDS = new Set([
  'layer', 'lag', 'lager', 'ebene', 'calque', 'capa', 'livello', 'camada', 'warstwa', 'katman', 'laag', '图层', '圖層', 'sublayer',
  // Default artwork names of drawing programs (Art, Artwork).
  'art', 'artwork',
]);

/**
 * True for a layer name that is no real name (see `GENERIC_LAYER_WORDS`): only numbers and generic words. With
 * `artwork` (an .ai, SVG or PDF file) a program's default layer name (`Layer 1`, `Lag 1`) counts too.
 */
export function isGenericLayerName(name: string | undefined, artwork = false): boolean {
  if (!name) return true;
  // Illustrator writes `<` and `>` in SVG ids as `_x3C_` and `_x3E_`.
  const tokens = tokenizeCadName(name.replace(/_x[0-9a-f]{2}_/gi, ' ')).filter((t) => !/^[0-9]+$/.test(t));
  return tokens.every((t) => GENERIC_LAYER_WORDS.has(t) || (artwork && DEFAULT_LAYER_WORDS.has(t)));
}

/**
 * A layer name Laser Clean and Laser Studio know: a word in it says what the layer holds (cut, hole, engraving,
 * bend, dimension, text, title block …), or it is layer 0 or no real name (`isGenericLayerName`). Anything else is
 * an unknown layer: the user is asked before it is cut or engraved (laser-lagnavne-01, ailaser-ukendt-lag-01).
 */
export function isLaserLayerNameKnown(name: string | undefined, artwork = false): boolean {
  if (!name || name === '0' || isGenericLayerName(name, artwork)) return true;
  return layerRoleByName(name).byName || isStrongTitleBlockName(name);
}

// ---------------------------------------------------------------------------------------------
// Bend notes and mark layers (laser-keep-felt-01)
// ---------------------------------------------------------------------------------------------

/** Words that make a text a note for the press brake (»BEND UP 90 R2«, »Buk 90 grader op«, »Biegen 90° nach oben«). */
const BEND_NOTE_WORDS = new Set([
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

const ENGRAVE_LAYER_EXTRA_WORDS = new Set(['score', 'scoring', 'crease', 'rids', 'marking', 'etchline', 'kiss']);

/** Compound title-block words that never name a part (TITLE_BLOCK, ISO_TITLEBLOCK, DIN_SCHRIFTFELD…). */
const STRONG_TITLE_COMPOUNDS = [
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
  return ENGRAVE_INSIDE.some((w) => lower.includes(w));
}

/**
 * Whether 2D Nesting asks what to do with a layer's objects on a part (Leave out / Keep as marking): 'never' for layer
 * 0, marking layers and layers whose name says cut; 'closed' (only closed shapes inside a part) for notes, dimensions,
 * centre lines and other layers whose name says what they are; 'always' for any other layer. Layers that hold a part
 * outline are never asked either; the caller knows those.
 */
export function nestLayerQuestion(layer: string): 'never' | 'closed' | 'always' {
  if (layer === '0' || isMarkLayerName(layer)) return 'never';
  const { role, byName } = layerRoleByName(layer);
  if (role === 'cut' && byName) return 'never';
  if (role !== 'cut' || classifyCadName(layer) !== null) return 'closed';
  return 'always';
}
