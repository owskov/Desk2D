// SVG for a cutter or plotter (svg-folie-uden-ark-01). A vinyl cutter, a plotter or a laser cuts every outline in
// the file: a white page rectangle becomes a cut, a margin moves the drawing, a dashed line is cut as dashes and a
// <text> is no cut at all. The file "for a cutter" holds the drawing's own outlines at true size and nothing else.

import {
  isEngravableText,
  isDrawingNoteLayer,
  isEntityVisible,
  textToEngravingStrokes,
  type CadDocument,
  type CadEntity,
  type EngravableText,
} from '@core/index';
import { trFmt, type AppLanguage } from '@core/i18n';
import { evaluateFieldText } from '@scripting/index';
import type { SvgExportOptions } from './svgExporter';

/** What the SVG is for: viewing (as before) or a cutter or plotter. */
export type SvgPurpose = 'view' | 'cut';

const SVG_PURPOSE_KEY = 'desk2d.svgPurpose';

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The purpose chosen last time (viewing until a choice is made). */
export function readSvgPurpose(): SvgPurpose {
  try {
    return storage()?.getItem(SVG_PURPOSE_KEY) === 'cut' ? 'cut' : 'view';
  } catch {
    return 'view';
  }
}

/** Remember the purpose for the next SVG. */
export function writeSvgPurpose(purpose: SvgPurpose): void {
  try {
    storage()?.setItem(SVG_PURPOSE_KEY, purpose);
  } catch {
    // Private mode or full storage: the choice still applies to this file.
  }
}

const SVG_TEXT_LINES_KEY = 'desk2d.svgTextToLines';

/** Whether the text was turned into lines in the last file for a cutter. */
export function readSvgTextToLines(): boolean {
  try {
    return storage()?.getItem(SVG_TEXT_LINES_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeSvgTextToLines(on: boolean): void {
  try {
    storage()?.setItem(SVG_TEXT_LINES_KEY, on ? '1' : '0');
  } catch {
    // As for the purpose: the choice still applies to this file.
  }
}

/** Packed parts after NEST: such a drawing is already written as a cutting file. */
const nested = (doc: CadDocument) => doc.entities.some((e) => e.nestCopy?.role === 'part');

/**
 * Export options for the purpose. Viewing is as before (after NEST a cutting file with its margin). For a cutter or
 * plotter: no page rectangle, no margin, no construction lines, every line solid and no fills.
 */
export function svgExportOptions(purpose: SvgPurpose, doc: CadDocument, cutOverride?: boolean): SvgExportOptions {
  if (purpose === 'cut') return { theme: 'light', background: false, constructionLines: false, cutFile: true, margin: false, solidMarks: true };
  const cutFile = cutOverride ?? nested(doc);
  return { theme: 'light', background: !cutFile, constructionLines: !cutFile, cutFile };
}

/** The text the file shows for a text object (fields resolved), as the SVG export writes it. */
function shownText(e: EngravableText, doc: CadDocument): string {
  return evaluateFieldText(e.type === 'arctext' ? e.text : e.fieldExpr || e.text, doc, e, { space: 'model' });
}

// Check before replacing text with new paths, which no longer carry the link to the illustration.
function includedInCut(e: CadEntity, doc: CadDocument): boolean {
  return !(doc.isoLinks?.length && e.isoLinkId) && !isDrawingNoteLayer(e.layer) && isEntityVisible(e, doc);
}

/** Whether an object other than TEXT, MTEXT and arc text writes text into the SVG (dimensions, tables, blocks …). */
function holdsOtherText(e: CadEntity, doc: CadDocument, depth = 0): boolean {
  if (depth > 8) return false;
  switch (e.type) {
    case 'dimension':
    case 'leader':
    case 'table':
    case 'tolerance':
      return true;
    case 'insert': {
      if (e.attributes && Object.values(e.attributes).some((v) => v.trim() !== '')) return true;
      const block = doc.blocks[e.blockName];
      return Boolean(block?.entities.some((c) => isEngravableText(c) || holdsOtherText(c, doc, depth + 1)));
    }
    case 'xref':
      return e.loaded ? e.entities.some((c) => isEngravableText(c) || holdsOtherText(c, doc, depth + 1)) : false;
    default:
      return false;
  }
}

/** Visible text in the drawing: `lines` can be turned into lines in the file, `kept` stays text. */
export function svgTextInDrawing(doc: CadDocument): { lines: number; kept: number } {
  let lines = 0;
  let kept = 0;
  for (const e of doc.entities) {
    if (!includedInCut(e, doc)) continue;
    if (isEngravableText(e)) {
      const text = shownText(e, doc);
      if (text.trim() === '') continue;
      if (textToEngravingStrokes(e, text, doc).strokes.length > 0) lines++;
      else kept++;
    } else if (holdsOtherText(e, doc)) kept++;
  }
  return { lines, kept };
}

/**
 * A copy of the drawing for the file only, its text turned into engraving strokes like Text to Lines (TXTEXP). The
 * drawing itself is not changed. `kept` counts the text that stays text (see `svgTextInDrawing`).
 */
export function svgDocWithTextAsLines(doc: CadDocument): { doc: CadDocument; converted: number; kept: number } {
  let converted = 0;
  const entities = doc.entities.flatMap((e): CadEntity[] => {
    if (!isEngravableText(e) || !includedInCut(e, doc)) return [e];
    const res = textToEngravingStrokes(e, shownText(e, doc), doc);
    if (res.strokes.length === 0) return [e];
    converted++;
    // The strokes keep the text's layer and look; a hidden-but-not-off state cannot apply to new objects.
    return res.strokes.map((s) => (e.visible === undefined ? s : { ...s, visible: e.visible }));
  });
  const kept = svgTextInDrawing({ ...doc, entities }).kept;
  return { doc: converted ? { ...doc, entities } : doc, converted, kept };
}

/** Notice after an SVG for a cutter: the text that is still text in the file, or null when there is none. */
export function svgCutTextNotice(kept: number, lang: AppLanguage): string | null {
  if (kept <= 0) return null;
  return kept === 1
    ? trFmt('1 text object is text in the SVG file. A cutter does not cut it as letters.', {}, lang)
    : trFmt('{v0} text objects are text in the SVG file. A cutter does not cut them as letters.', { v0: kept }, lang);
}
