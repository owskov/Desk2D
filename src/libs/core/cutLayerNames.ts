import { CJK_LAYER_WORDS, canonicalCadToken, layerWordsOf } from './layerNameWords';

/** The layer saved change clouds go on. Reference only: never cut (see `isRevisionCloudLayer`). */
export const REVISION_CLOUD_LAYER = 'REVISION_CLOUDS';

/** Whether a layer holds saved revision clouds: never part of a cutting file (nesting, CAM, laser, cut SVG). */
export function isRevisionCloudLayer(name: string | undefined): boolean {
  return typeof name === 'string' && name.toUpperCase() === REVISION_CLOUD_LAYER;
}

export const CUT_LIST_LAYER = 'CUTLIST-NOTES';

/** Drawing notes stay printable, but their DXF lines must never become toolpaths. */
export function isDrawingNoteLayer(name: string | undefined): boolean {
  return isRevisionCloudLayer(name) || name?.toUpperCase() === CUT_LIST_LAYER;
}

/** A Chinese run split into the listed words it holds (`切割层` → 切割, 层); other characters stay together. */
function splitCjk(token: string): string[] {
  if (!/\p{Script=Han}/u.test(token)) return [token];
  const out: string[] = [];
  let rest = '';
  for (let i = 0; i < token.length; ) {
    const hit = CJK_LAYER_WORDS.find((w) => token.startsWith(w, i));
    if (hit) {
      if (rest) out.push(rest);
      rest = '';
      out.push(hit);
      i += hit.length;
    } else {
      rest += token[i];
      i += 1;
    }
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Split a layer/block name into lowercase tokens (handles `_`, `-`, spaces, digits and camelCase), in the form the
 * shared word list compares (`canonicalCadToken`: accents dropped, so KESİM, CIĘCIE and GRAVAÇÃO are read too).
 */
export function tokenizeCadName(name: string): string[] {
  return name
    .replace(/([a-zæøå])([A-ZÆØÅ])/g, '$1 $2')
    .replace(/((?![a-zäöüßæøå])\p{Ll})(\p{Lu})|(\p{Ll})((?![A-ZÄÖÜÆØÅ])\p{Lu})/gu, (_m, a, b, c, d) => `${a ?? c} ${b ?? d}`)
    .toLowerCase()
    .split(/[^\p{L}\p{M}0-9]+|(?<=[\p{L}\p{M}])(?=[0-9])|(?<=[0-9])(?=\p{L})/u)
    .filter(Boolean)
    .map(canonicalCadToken)
    .flatMap(splitCjk);
}

/** Tokens that mark a layer as cut geometry — they win over every marking word (`CUT_DIMENSIONED`). */
export const CUT_WORDS: ReadonlySet<string> = new Set(layerWordsOf('cut'));

/** True when a layer/block name carries an explicit cut word (CUT, KONTUR, LASER, SNIJDEN, 切割…). */
export function hasCutWord(name: string | undefined): boolean {
  return !!name && tokenizeCadName(name).some((t) => CUT_WORDS.has(t));
}

/**
 * Words for holes (HULLER, HOLES, BOHRUNG, DELIK …), matched as whole name tokens, so »hul« never matches inside another
 * word, and the cut words that also name a section view (CORTE, COUPE, SNIT). Weaker than `CUT_WORDS`: they only say
 * "cut" when nothing else in the name says what the layer is (`HOLE_DIM` stays a dimension, `HOLE_ENGRAVE` stays
 * engraving). Read through `layerRoleByName`; Laser Clean's roles do not change.
 */
export const HOLE_WORDS: ReadonlySet<string> = new Set([...layerWordsOf('hole'), ...layerWordsOf('cut', ['weak'])]);

/** True when a layer/block name carries a hole word as a whole token (HULLER, Holes_2, BOHRUNG, CORTE). */
export function hasHoleWord(name: string | undefined): boolean {
  return !!name && tokenizeCadName(name).some((t) => HOLE_WORDS.has(t));
}
