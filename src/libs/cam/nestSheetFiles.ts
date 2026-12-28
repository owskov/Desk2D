// Cutting files of a nest on several sheets: which sheets go into which file, and the message that says so.
// By default every sheet is written (one file per sheet); one file with all sheets, or a single sheet, is a choice
// the user makes on purpose. The message counts sheets, files and parts per file and names what is not in the
// files: other sheets, parts that did not fit, engraving text and bend lines (nesting-alle-plader-01).

import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import type { CadEntity } from '@core/index';
import { addLeftOutLayers, nestLayerName, type NestLeftOut } from './nestLeftOut';

/** `each`: every sheet, one file per sheet. `combined`: every sheet in one file. A number: that sheet only (0-based). */
export type NestExportScope = 'each' | 'combined' | number;

/** A scope that still names a sheet of this nest; anything else falls back to every sheet. */
export function normalizeNestExportScope(scope: NestExportScope, sheetCount: number): NestExportScope {
  if (typeof scope === 'number') return scope >= 0 && scope < sheetCount && sheetCount > 1 ? scope : 'each';
  return sheetCount > 1 ? scope : 'each';
}

/** The sheets each file holds, in order (0-based sheet numbers). */
/** File name part of one sheet (0-based) or of every sheet in one file: "sheet_2", "all_sheets". Nesting Studio and CNC / CAM Studio name their files alike. */
export function nestSheetSuffix(sheet: number | 'all'): string {
  return sheet === 'all' ? 'all_sheets' : `sheet_${sheet + 1}`;
}

/** The ZIP that holds one file per sheet: "<base>_sheets.zip". */
export function nestSheetsZipName(base: string): string {
  return `${base}_sheets.zip`;
}

export function nestExportFiles(scope: NestExportScope, sheetCount: number): number[][] {
  const s = normalizeNestExportScope(scope, sheetCount);
  const all = Array.from({ length: sheetCount }, (_, i) => i);
  if (typeof s === 'number') return [[s]];
  if (s === 'combined') return [all];
  return all.map((i) => [i]);
}

export interface NestSheetCount {
  /** Parts placed on the sheet. */
  parts: number;
  /** Text objects on those parts that the file does not hold. */
  textsLeft?: number;
  /** Open lines on those parts that the file does not hold. */
  linesLeft?: number;
  /** The same per layer (with dimensions and other notes), when known. */
  leftByLayer?: NestLeftOut['byLayer'];
}

const ctx = 'nestFiles';
const t = (text: string, lang: AppLanguage) => trUi(text, lang, ctx);
const f = (text: string, vars: Record<string, string | number>, lang: AppLanguage) => trFmt(text, vars, lang, ctx);

/** "sheet 1: 11, sheet 2: 1" */
export function nestSheetList(counts: readonly { sheet: number; parts: number }[], lang: AppLanguage): string {
  return counts.map((c) => f('sheet {n}: {count}', { n: c.sheet + 1, count: c.parts }, lang)).join(', ');
}

/**
 * "unplaced parts: 1, on the parts (texts on layer NOTES: 4, lines on layer CENTER: 2)" — empty when nothing is left out. Marking
 * that travels with the parts (engraving, bend lines) is in the files and never named here. A nest saved before the
 * layers were counted keeps its old words.
 */
export function nestLeftOutList(left: NestLeftOut, lang: AppLanguage): string {
  const items: string[] = [];
  if (left.unplaced > 0) items.push(f('unplaced parts: {count}', { count: left.unplaced }, lang));
  if (left.byLayer) {
    // Only what lies on the parts is counted, so the list says so: a drawing with 3 dimensions of which 1 crosses a
    // part says "on the parts (… MAAL: 1)", not a bare "MAAL: 1" (svg-skaerefil-lag-01 User Test).
    const onParts: string[] = [];
    for (const l of left.byLayer) {
      if (l.texts > 0) onParts.push(f('texts on layer {layer}: {count}', { layer: l.layer, count: l.texts }, lang));
      const lines = l.lines - (l.circles ?? 0);
      if (l.circles) onParts.push(f('circles on layer {layer}: {count}', { layer: l.layer, count: l.circles }, lang));
      if (lines > 0) onParts.push(f('lines on layer {layer}: {count}', { layer: l.layer, count: lines }, lang));
      if (l.other > 0) onParts.push(f('dimensions and other notes on layer {layer}: {count}', { layer: l.layer, count: l.other }, lang));
    }
    if (onParts.length > 0) items.push(f('on the parts ({list})', { list: onParts.join(', ') }, lang));
    return items.join(', ');
  }
  if (left.texts > 0) items.push(f('engraving texts: {count}', { count: left.texts }, lang));
  if (left.lines > 0) items.push(f('open lines (bend lines): {count}', { count: left.lines }, lang));
  return items.join(', ');
}

/** Marking copies of a nest (engraving, bend lines, markings), counted per layer as they go into the files. */
export function nestMarkingByLayer(entities: readonly CadEntity[]): Array<{ layer: string; count: number }> {
  const by = new Map<string, number>();
  for (const e of entities) {
    if (!e.nestCopy?.mark) continue;
    const layer = nestLayerName(e.layer);
    by.set(layer, (by.get(layer) ?? 0) + 1);
  }
  return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([layer, count]) => ({ layer, count }));
}

/** "marking on layer BEND: 4, marking on layer GRAVYR: 3": what follows the parts without being cut. */
export function nestMarkingList(entities: readonly CadEntity[], lang: AppLanguage): string {
  return nestMarkingByLayer(entities)
    .map((m) => f('marking on layer {layer}: {count}', { layer: m.layer, count: m.count }, lang))
    .join(', ');
}

/** The short note beside the export buttons when the nest has more than one sheet (empty for one sheet). */
export function nestExportScopeNote(scope: NestExportScope, sheets: readonly NestSheetCount[], lang: AppLanguage): string {
  if (sheets.length < 2) return '';
  const s = normalizeNestExportScope(scope, sheets.length);
  if (typeof s === 'number') {
    const missing = sheets.reduce((a, sh, i) => (i === s ? a : a + sh.parts), 0);
    return f('Only sheet {n} of {sheets} is exported. Parts not in the file: {count}.', { n: s + 1, sheets: sheets.length, count: missing }, lang);
  }
  return f('{sheets} sheets: the export holds all of them.', { sheets: sheets.length }, lang);
}

/** Label of the export button: names the sheets once there is more than one. */
export function nestExportButtonLabel(scope: NestExportScope, sheetCount: number, lang: AppLanguage): string {
  if (sheetCount < 2) return t('Export Sheet DXF', lang);
  const s = normalizeNestExportScope(scope, sheetCount);
  if (typeof s === 'number') return f('Export DXF (sheet {n} of {sheets})', { n: s + 1, sheets: sheetCount }, lang);
  return f(s === 'each' ? 'ZIP · all {sheets} sheets' : 'DXF · all {sheets} sheets', { sheets: sheetCount }, lang);
}

/** Choices of the export scope select (only shown for more than one sheet). */
export function nestExportScopeOptions(sheetCount: number, lang: AppLanguage): { value: string; label: string }[] {
  return [
    { value: 'each', label: f('All {sheets} sheets, one file per sheet (ZIP)', { sheets: sheetCount }, lang) },
    { value: 'combined', label: f('All {sheets} sheets in one file', { sheets: sheetCount }, lang) },
    ...Array.from({ length: sheetCount }, (_, i) => ({ value: `sheet-${i + 1}`, label: f('Only sheet {n}', { n: i + 1 }, lang) })),
  ];
}

export function nestExportScopeValue(scope: NestExportScope): string {
  return typeof scope === 'number' ? `sheet-${scope + 1}` : scope;
}

export function parseNestExportScope(value: string): NestExportScope {
  const m = /^sheet-(\d+)$/.exec(value);
  if (m) return Number(m[1]) - 1;
  return value === 'combined' ? 'combined' : 'each';
}

/**
 * The message after an export from Nesting Studio: sheets, files and parts per file, then what is not in the files.
 * `file` is the downloaded file (the ZIP when there is more than one).
 */
export function nestSheetFilesMessage(args: {
  scope: NestExportScope;
  sheets: readonly NestSheetCount[];
  unplaced: number;
  file: string;
  format: string;
  remnant?: boolean;
  /** Remnant: whether its outline is in the file (on NEST_SHEET, never cut). */
  remnantOutline?: boolean;
  lang: AppLanguage;
}): string {
  const { sheets, file, format, lang } = args;
  const n = sheets.length;
  const s = normalizeNestExportScope(args.scope, n);
  const files = nestExportFiles(s, n);
  const inFiles = new Set(files.flat());
  const vars = { sheets: n, files: files.length, fmt: format, file };
  const out: string[] = [];
  if (args.remnant && n === 1) {
    out.push(f('Exported the remnant as {fmt} file “{file}”.', vars, lang));
    if (args.remnantOutline !== undefined) {
      out.push(t(args.remnantOutline ? 'The remnant outline is in the file on layer NEST_SHEET, which is not cut.' : 'The remnant outline is not in the file.', lang));
    }
  }
  else if (n === 1) out.push(f('Exported 1 sheet as {fmt} file “{file}”.', vars, lang));
  else if (typeof s === 'number') out.push(f('Exported only sheet {n} of {sheets}, as {fmt} file “{file}”.', { ...vars, n: s + 1 }, lang));
  else if (s === 'combined') out.push(f('Exported {sheets} sheets in 1 {fmt} file “{file}”.', vars, lang));
  else out.push(f('Exported {sheets} sheets as {files} {fmt} files in “{file}”.', vars, lang));

  const counts = [...inFiles].map((i) => ({ sheet: i, parts: sheets[i].parts }));
  const total = counts.reduce((a, c) => a + c.parts, 0);
  if (files.length > 1) out.push(f('Parts per file: {list}.', { list: nestSheetList(counts, lang) }, lang));
  else if (counts.length > 1) out.push(f('Parts in the file: {count} ({list}).', { count: total, list: nestSheetList(counts, lang) }, lang));
  else out.push(f('Parts in the file: {count}.', { count: total }, lang));

  const left: NestLeftOut = { unplaced: args.unplaced, texts: 0, lines: 0 };
  for (const i of inFiles) {
    left.texts += sheets[i].textsLeft ?? 0;
    left.lines += sheets[i].linesLeft ?? 0;
    if (sheets[i].leftByLayer) left.byLayer = addLeftOutLayers(left.byLayer ?? [], sheets[i].leftByLayer);
  }
  const others = sheets.map((sh, i) => ({ sheet: i, parts: sh.parts })).filter((c) => !inFiles.has(c.sheet));
  const items = [
    ...(others.length ? [f('other sheets ({list})', { list: nestSheetList(others, lang) }, lang)] : []),
    ...(nestLeftOutList(left, lang) ? [nestLeftOutList(left, lang)] : []),
  ];
  if (items.length === 0) out.push(t('Nothing else was left out.', lang));
  else out.push(f(files.length > 1 ? 'Not in the files: {list}.' : 'Not in the file: {list}.', { list: items.join(', ') }, lang));
  return out.join(' ');
}

/** "Not in the file: {list}." in the words of the 2D Nesting DXF message. */
export function nestNotInFileText(list: string, lang: AppLanguage): string {
  return f('Not in the file: {list}.', { list }, lang);
}

/** "2 sheets: sheet 1: 11, sheet 2: 1." and what is not on them, for the notice after Apply and the sheets-only logs. */
export function nestSheetsSummary(
  counts: readonly { sheet: number; parts: number }[],
  left: NestLeftOut,
  lang: AppLanguage,
  where: 'sheets' | 'file',
): string {
  if (counts.length === 0) return '';
  const list = nestSheetList(counts, lang);
  const head = counts.length === 1 ? f('1 sheet: {list}.', { list }, lang) : f('{sheets} sheets: {list}.', { sheets: counts.length, list }, lang);
  const leftList = nestLeftOutList(left, lang);
  if (!leftList) return head;
  const tail = where === 'file'
    ? f('Not in the file: {list}.', { list: leftList }, lang)
    : f(counts.length === 1 ? 'Not on the sheet: {list}.' : 'Not on the sheets: {list}.', { list: leftList }, lang);
  return `${head} ${tail}`;
}
