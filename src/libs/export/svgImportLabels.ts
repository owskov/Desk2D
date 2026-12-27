// svg-import-kurver-01: the English names of what an SVG import leaves out, in the order they are reported.
// They are UI catalog keys: the import notice (SvgImportDialog) and the history line (appHistoryText) both show them
// in the UI language. No imports, so libs/core can use the list without pulling in the importer.

/** Same keys as SvgSkippedCounts in svgImporter.ts. */
export const SVG_SKIPPED_LABELS = [
  ['fills', 'Other fills'],
  ['backgrounds', 'Backgrounds'],
  ['glyphs', 'Letter shapes'],
  ['gradients', 'Gradients and patterns'],
  ['images', 'Images'],
  ['masks', 'Masks'],
  ['clipPaths', 'Clip paths'],
  ['textPaths', 'Text on a path'],
  ['foreignObjects', 'Embedded web content'],
  ['scripts', 'Scripts (never run)'],
  ['externalRefs', 'Links to other files (not loaded)'],
  ['invalidLengths', 'Objects with unreadable lengths'],
] as const;

export type SvgSkippedKey = (typeof SVG_SKIPPED_LABELS)[number][0];

/** The summary lines, as UI catalog keys. */
export function svgImportedTemplate(count: number): string {
  return count === 1
    ? 'SVG imported: {count} object, {width} × {height} mm.'
    : 'SVG imported: {count} objects, {width} × {height} mm.';
}
export const SVG_SUMMARY_NOT_IMPORTED = 'Not imported: {list}.';
export const SVG_SUMMARY_TEXTS = 'Texts as single-line text (font not kept): {count}.';

export const SOLID_SUMMARY = 'Solid fills imported: {count}.';
