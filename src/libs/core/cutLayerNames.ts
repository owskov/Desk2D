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
