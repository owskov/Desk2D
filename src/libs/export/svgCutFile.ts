// SVG for a cutter or plotter (svg-folie-uden-ark-01). A vinyl cutter, a plotter or a laser cuts every outline in
// the file: a white page rectangle becomes a cut, a margin moves the drawing, a dashed line is cut as dashes and a
// <text> is no cut at all. The file "for a cutter" holds the drawing's own outlines at true size and nothing else.

import {
  isEngravableText,
  isDrawingNoteLayer,
  isEntityVisible,
  resolveEntityLinetype,
  textToEngravingStrokes,
  type CadDocument,
  type CadEntity,
  type EngravableText,
} from '@core/index';
import { trFmt, type AppLanguage } from '@core/i18n';
import { notForCuttingItems, notForCuttingRule, type NestNotForCutting } from '@cam/nestExport';
import { isMarkLayerName } from '../laser/layerRoles';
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

// svg-skaerefil-maal-01 (V3): a cutter cuts every line in the file, so the file for a cutter leaves out what the
// shared rule of 2D Nesting, CNC and Laser Studio calls not for cutting (`notForCuttingRule`): dimensions with their
// arrows and text, leaders, tolerances, and what lies on DEFPOINTS, on a layer with Plot off or on a helper layer
// (centre lines, construction …). Marking layers (engrave, bend) and part layers such as 0 stay: lines there are never
// guessed at. Dashed or centre lines that stay are named instead, because the file cuts them as solid lines.

/** What the file for a cutter leaves out and what it keeps that may not be meant for cutting. */
export interface SvgCutPlan {
  /** The drawing for the file only; the drawing itself is not changed. */
  doc: CadDocument;
  /** Left out by the shared rule, counted per object as 2D Nesting counts them (block contents per insert). */
  left: NestNotForCutting;
  /** Visible dashed or centre lines that stay in the file (not on a marking layer): cut as solid lines. */
  dashed: number;
  /** Something was left out and nothing visible is left to cut. */
  nothingLeft: boolean;
}

const CURVE_TYPES: ReadonlySet<CadEntity['type']> = new Set([
  'line', 'polyline', 'arc', 'circle', 'ellipse', 'spline', 'ray', 'xline',
] as CadEntity['type'][]);

const leftTotal = (n: NestNotForCutting) => n.dimensions + n.helperLines + n.helperTexts;

/** The file for a cutter: the drawing without what is not for cutting, top level and inside blocks. */
export function svgCutDoc(doc: CadDocument): SvgCutPlan {
  const kindOf = notForCuttingRule(doc);
  const left: NestNotForCutting = { dimensions: 0, helperLines: 0, helperTexts: 0 };
  // Block contents: children on layer 0 follow the insert, so only their own type or their own helper layer counts.
  const blocks: CadDocument['blocks'] = {};
  const perInsert = new Map<string, NestNotForCutting>();
  let blocksChanged = false;
  const blockLeft = (name: string, depth: number): NestNotForCutting => {
    const hit = perInsert.get(name);
    if (hit) return hit;
    const out: NestNotForCutting = { dimensions: 0, helperLines: 0, helperTexts: 0 };
    perInsert.set(name, out);
    const block = doc.blocks?.[name];
    if (!block || depth > 8) return out;
    const kept: CadEntity[] = [];
    for (const c of block.entities) {
      const kind = isEntityVisible(c, doc) ? kindOf(c) : null;
      if (kind) {
        out[kind]++;
        continue;
      }
      kept.push(c);
      if (c.type === 'insert' && isEntityVisible(c, doc)) {
        const inner = blockLeft(c.blockName, depth + 1);
        out.dimensions += inner.dimensions;
        out.helperLines += inner.helperLines;
        out.helperTexts += inner.helperTexts;
      }
    }
    if (kept.length !== block.entities.length) {
      blocks[name] = { ...block, entities: kept };
      blocksChanged = true;
    }
    return out;
  };
  let dashed = 0;
  let visibleKept = 0;
  const entities: CadEntity[] = [];
  for (const e of doc.entities) {
    const visible = isEntityVisible(e, doc);
    const kind = visible ? kindOf(e) : null;
    if (kind) {
      left[kind]++;
      continue;
    }
    entities.push(e);
    if (!visible) continue;
    visibleKept++;
    if (e.type === 'insert') {
      const inner = blockLeft(e.blockName, 0);
      left.dimensions += inner.dimensions;
      left.helperLines += inner.helperLines;
      left.helperTexts += inner.helperTexts;
    } else if (CURVE_TYPES.has(e.type) && !isMarkLayerName(e.layer) && resolveEntityLinetype(e, doc) !== 'CONTINUOUS') {
      dashed++;
    }
  }
  const changed = entities.length !== doc.entities.length || blocksChanged;
  const fileDoc = changed
    ? { ...doc, entities, ...(blocksChanged ? { blocks: { ...doc.blocks, ...blocks } } : {}) }
    : doc;
  return { doc: fileDoc, left, dashed, nothingLeft: leftTotal(left) > 0 && visibleKept === 0 };
}

/**
 * What the Export SVG and Save As dialogs name under For a cutter or plotter, before the export: the text of the file
 * for a cutter (`svgTextInDrawing` after the left-out objects are gone), what is left out and the dashed lines kept.
 */
export function svgCutSummary(doc: CadDocument): { lines: number; kept: number; left: NestNotForCutting; dashed: number; nothingLeft: boolean } {
  const plan = svgCutDoc(doc);
  return { ...svgTextInDrawing(plan.doc), left: plan.left, dashed: plan.dashed, nothingLeft: plan.nothingLeft };
}

/** "Left out of the file because a cutter would cut them: 2 dimensions, 3 helper lines." or null. */
export function svgCutLeftOutText(left: NestNotForCutting | undefined, lang: AppLanguage): string | null {
  const items = notForCuttingItems(left, lang);
  if (items.length === 0) return null;
  return trFmt('Left out of the file because a cutter would cut them: {list}.', { list: items.join(', ') }, lang);
}

/** The dashed or centre lines that stay in the file and are cut as solid lines, or null. */
export function svgCutDashedText(dashed: number, lang: AppLanguage): string | null {
  if (dashed <= 0) return null;
  return dashed === 1
    ? trFmt('1 dashed or centre line stays in the file. A cutter cuts it as a solid line.', {}, lang)
    : trFmt('{v0} dashed or centre lines stay in the file. A cutter cuts them as solid lines.', { v0: dashed }, lang);
}

/** Said instead of writing an empty file for a cutter. */
export function svgCutNothingText(lang: AppLanguage): string {
  return trFmt('Nothing is left to cut: the drawing holds only dimensions and helper lines. Choose For viewing, or put the parts on a layer that is not a helper layer.', {}, lang);
}

/** Notice after an SVG for a cutter: the text that is still text in the file, or null when there is none. */
export function svgCutTextNotice(kept: number, lang: AppLanguage): string | null {
  if (kept <= 0) return null;
  return kept === 1
    ? trFmt('1 text object is text in the SVG file. A cutter does not cut it as letters.', {}, lang)
    : trFmt('{v0} text objects are text in the SVG file. A cutter does not cut them as letters.', { v0: kept }, lang);
}
