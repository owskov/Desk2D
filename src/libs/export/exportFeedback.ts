import {
  formatUi,
  isEntityVisible,
  tUi,
  type AppLanguage,
  type CadDocument,
  type LayoutConfig,
  type PlotAreaChoice,
} from '@core/index';
import type { SaveOrigin } from '@core/fileDownload';
import { sanitizeDrawingBaseName } from './batchFileOps';

const EXTERNAL_SOURCE_EXTS = new Set(['dwg', 'dxf', 'svg', 'pdf', 'ai']);

function fileExtension(name: string | null | undefined): string {
  if (!name) return '';
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}

function stripExtension(name: string): string {
  return name.trim().replace(/\.[a-z0-9]+$/i, '');
}

function isUnrenamedExternalSource(input: {
  docName?: string;
  openedFileName?: string | null;
  currentTabFileName?: string | null;
  userNamed?: boolean;
  hasOverrideDoc?: boolean;
  quickExport?: boolean;
}): boolean {
  if (!input.quickExport || input.hasOverrideDoc || input.userNamed) return false;
  const opened = input.openedFileName?.trim();
  if (!opened) return false;
  const openedExt = fileExtension(opened);
  if (!EXTERNAL_SOURCE_EXTS.has(openedExt)) return false;
  // Once the tab has been bound to a Desk2D .f2d project, quick export writes the project's own name.
  if (fileExtension(input.currentTabFileName) === 'f2d') return false;
  if (input.docName !== undefined) {
    const openedStem = stripExtension(opened).toLowerCase();
    if (input.docName.trim().toLowerCase() !== openedStem) return false;
  }
  return true;
}

export interface QuickExportNameInput {
  docName: string;
  ext: 'dwg' | 'dxf' | 'svg';
  openedFileName?: string | null;
  currentTabFileName?: string | null;
  userNamed?: boolean;
  hasOverrideDoc?: boolean;
  quickExport?: boolean;
}

/**
 * Suggests a distinguishable filename for File-menu / top-bar quick export of an opened external drawing
 * (e.g. a customer's DWG/DXF) so it is never confused with or overwritten onto the original.
 * Drawings created or named by the user, .f2d projects, overrides (_sheets), scripts, macros and MCP keep their exact name.
 */
export function suggestQuickExportFileName(input: QuickExportNameInput): string {
  const base = input.docName;
  if (!isUnrenamedExternalSource(input)) return `${base}.${input.ext}`;
  if (/_export$/i.test(base.trim())) return `${base}.${input.ext}`;
  return `${base}_export.${input.ext}`;
}

export interface QuickExportOriginInput {
  docName?: string;
  openedFileName?: string | null;
  currentTabFileName?: string | null;
  saveOriginId?: string;
  userNamed?: boolean;
  hasOverrideDoc?: boolean;
  quickExport?: boolean;
}

/**
 * Returns a copy-protected SaveOrigin for desktop quick exports of an opened external file
 * (starts the native Save dialog in the original folder and refuses overwriting existing drawings)
 * without setting `choose` or `handle` so browser downloads never gain an extra dialog.
 */
export function quickExportCopyOrigin(input: QuickExportOriginInput): SaveOrigin | undefined {
  if (!isUnrenamedExternalSource(input)) return undefined;
  return {
    ...(input.saveOriginId ? { id: input.saveOriginId } : {}),
    copy: true,
    protectExisting: true,
  };
}

export interface PdfTileGridLike {
  cols: number;
  rows: number;
  totalSheets: number;
  scale: number;
}

export interface PdfFileNameInput {
  docName: string;
  layout: Pick<LayoutConfig, 'id' | 'name' | 'paperSize' | 'orientation' | 'scale' | 'tiledPrint' | 'tileScale'> & {
    monochrome?: boolean;
  };
  plotArea?: PlotAreaChoice;
  tileGrid?: PdfTileGridLike | null;
  layoutCount?: number;
  activeSpace?: string;
  usedSignatures?: Map<string, string>;
}

function formatScaleNumber(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) return '1';
  const rounded = Math.round(scale * 1000) / 1000;
  return String(rounded);
}

function formatScaleTag(scale: number): string {
  return `1-${formatScaleNumber(scale).replace(/[^0-9.]/g, '-')}`;
}

function sanitizeFilenameToken(raw: string): string {
  return sanitizeDrawingBaseName(raw, '')
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

function plotSignature(input: PdfFileNameInput): string {
  const { layout, plotArea, tileGrid } = input;
  const area = plotArea?.kind ?? 'extents';
  const box = plotArea?.kind === 'window'
    ? [Math.round(plotArea.box.minX), Math.round(plotArea.box.minY), Math.round(plotArea.box.maxX), Math.round(plotArea.box.maxY)]
    : undefined;
  const sel = plotArea?.kind === 'selection'
    ? [...plotArea.ids].sort().slice(0, 64)
    : undefined;
  return JSON.stringify({
    layoutId: layout.id,
    paper: layout.paperSize,
    orient: layout.orientation,
    scale: layout.scale,
    tiled: Boolean(layout.tiledPrint),
    tileScale: tileGrid?.scale ?? layout.tileScale ?? null,
    grid: tileGrid ? `${tileGrid.cols}x${tileGrid.rows}` : null,
    area,
    box,
    sel,
    mono: Boolean(layout.monochrome),
  });
}

/**
 * Builds a Windows-safe, descriptive PDF filename so two different prints from the same sheet
 * (e.g. tiled vs window vs selection vs different scales/orientations/areas) never collide.
 */
export function buildPlotPdfFileName(input: PdfFileNameInput): string {
  const { docName, layout, plotArea, tileGrid, layoutCount = 1, activeSpace, usedSignatures } = input;
  const parts: string[] = [docName, layout.paperSize];

  if (activeSpace && activeSpace !== 'model' && layoutCount > 1 && layout.name) {
    const sheetTok = sanitizeFilenameToken(layout.name);
    if (sheetTok && !docName.toLowerCase().includes(sheetTok.toLowerCase())) {
      parts.push(sheetTok);
    }
  }

  if (layout.orientation === 'portrait') {
    parts.push('portrait');
  }

  if (plotArea?.kind === 'window') {
    parts.push('window');
  } else if (plotArea?.kind === 'selection') {
    parts.push('selection');
  }

  if (layout.tiledPrint) {
    parts.push('tiled');
    if (tileGrid && tileGrid.cols > 0 && tileGrid.rows > 0) {
      parts.push(`${tileGrid.cols}x${tileGrid.rows}`);
    }
    const scaleNum = tileGrid?.scale ?? (layout.tileScale && layout.tileScale > 0 ? layout.tileScale : layout.scale > 0 ? layout.scale : 1);
    parts.push(formatScaleTag(scaleNum));
  } else if (layout.scale > 0) {
    parts.push(formatScaleTag(layout.scale));
  } else {
    parts.push('fit');
  }

  const stem = parts.filter(Boolean).join('_');
  const sig = plotSignature(input);
  let candidate = `${stem}.pdf`;

  if (usedSignatures) {
    let idx = 2;
    while (usedSignatures.has(candidate) && usedSignatures.get(candidate) !== sig) {
      candidate = `${stem}_${idx}.pdf`;
      idx += 1;
    }
    usedSignatures.set(candidate, sig);
  }

  return candidate;
}

export interface ExportFeedback {
  /** Single concise line naming file, format & version, and key facts. */
  summary: string;
  /** Optional raw English line for CLI history tests (when different from localized summary). */
  rawLogLine: string;
  /** Expandable long detail lines (hidden layer names, ACI color notes, simplification notices, warnings). */
  details: string[];
  /** CLI history lines with long details FIRST and the short summary LAST so it stays visible. */
  logLines: string[];
  tone: 'success' | 'warn';
}

const msg = (key: string, lang: AppLanguage, vars: Record<string, string | number> = {}) =>
  formatUi(tUi(key, lang), vars);

function formatLayerNameList(names: readonly string[], lang: AppLanguage, limit = 10): string {
  if (names.length <= limit) return names.join(', ');
  const shown = names.slice(0, limit).join(', ');
  return `${shown} (${msg('exportMsg.moreItems', lang, { n: names.length - limit })})`;
}

/** Layers currently hidden (off) or frozen in the drawing. */
export function hiddenLayerNames(doc: CadDocument): string[] {
  return doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.name);
}

/** Hidden/frozen layers that actually contain at least one entity (omitted in SVG/PDF). */
export function hiddenLayerNamesWithEntities(doc: CadDocument): string[] {
  const hiddenSet = new Set(hiddenLayerNames(doc).map((n) => n.toLowerCase()));
  if (!hiddenSet.size) return [];
  const used = new Set<string>();
  for (const e of doc.entities) {
    const key = e.layer.toLowerCase();
    if (hiddenSet.has(key) && !isEntityVisible(e, doc)) used.add(e.layer);
  }
  return doc.layers.filter((l) => used.has(l.name) || [...used].some((u) => u.toLowerCase() === l.name.toLowerCase())).map((l) => l.name);
}

function cleanDetails(lines: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function buildDwgExportFeedback(input: {
  fileName: string;
  doc: CadDocument;
  version?: string;
  detailLines: readonly string[];
  warn?: boolean;
  lang: AppLanguage;
}): ExportFeedback {
  const { fileName, doc, detailLines, warn = false, lang } = input;
  const version = input.version ?? 'DWG R2000 (AC1015)';
  const offLayers = hiddenLayerNames(doc);
  const facts: string[] = [];
  const extraDetails: string[] = [];

  if (offLayers.length > 0) {
    facts.push(msg(offLayers.length === 1 ? 'exportMsg.hiddenLayersOff.one' : 'exportMsg.hiddenLayersOff.many', lang, { n: offLayers.length }));
    extraDetails.push(msg('exportMsg.hiddenLayersOffDetail', lang, { names: formatLayerNameList(offLayers, lang) }));
  }

  const details = cleanDetails([...extraDetails, ...detailLines]);
  const summary = facts.length
    ? msg('exportMsg.summaryWithFacts', lang, { file: fileName, format: version, facts: facts.join(', ') })
    : msg('exportMsg.summary', lang, { file: fileName, format: version });

  return {
    summary,
    rawLogLine: summary,
    details,
    logLines: [...details, summary],
    tone: warn ? 'warn' : 'success',
  };
}

export function buildDxfExportFeedback(input: {
  fileName: string;
  doc: CadDocument;
  version?: string;
  detailLines: readonly string[];
  warn?: boolean;
  lang: AppLanguage;
}): ExportFeedback {
  const { fileName, doc, detailLines, warn = false, lang } = input;
  const dxfVer = input.version ?? 'AC1015';
  const format = dxfVer.startsWith('DXF ') ? dxfVer : `DXF ${dxfVer}`;
  const offLayers = hiddenLayerNames(doc);
  const facts: string[] = [];
  const extraDetails: string[] = [];

  if (offLayers.length > 0) {
    facts.push(msg(offLayers.length === 1 ? 'exportMsg.hiddenLayersOff.one' : 'exportMsg.hiddenLayersOff.many', lang, { n: offLayers.length }));
    extraDetails.push(msg('exportMsg.hiddenLayersOffDetail', lang, { names: formatLayerNameList(offLayers, lang) }));
  }

  const details = cleanDetails([...extraDetails, ...detailLines]);
  const factsText = facts.join(', ');
  const summary = factsText
    ? msg('exportMsg.summaryWithFacts', lang, { file: fileName, format, facts: factsText })
    : msg('exportMsg.summary', lang, { file: fileName, format });
  // Preserve the canonical `Exported ASCII DXF "..."` prefix in raw CLI logs (translated by appHistoryText.ts).
  const rawLogLine = factsText
    ? `Exported ASCII DXF "${fileName}" (${format}) — ${factsText}.`
    : `Exported ASCII DXF "${fileName}" (${format}).`;

  return {
    summary,
    rawLogLine,
    details,
    logLines: [...details, rawLogLine],
    tone: warn ? 'warn' : 'success',
  };
}

export function buildSvgExportFeedback(input: {
  fileName: string;
  doc: CadDocument;
  cutFile: boolean;
  detailLines: readonly string[];
  warn?: boolean;
  lang: AppLanguage;
}): ExportFeedback {
  const { fileName, doc, cutFile, detailLines, warn = false, lang } = input;
  const format = 'SVG 1.1';
  const omittedLayers = hiddenLayerNamesWithEntities(doc);
  const facts: string[] = [];
  const extraDetails: string[] = [];

  if (cutFile) {
    facts.push(msg('exportMsg.svgCutFile', lang));
  }
  if (omittedLayers.length > 0) {
    facts.push(msg(omittedLayers.length === 1 ? 'exportMsg.hiddenLayersOmitted.one' : 'exportMsg.hiddenLayersOmitted.many', lang, { n: omittedLayers.length }));
    extraDetails.push(msg('exportMsg.hiddenLayersOmittedDetail', lang, { names: formatLayerNameList(omittedLayers, lang) }));
  }

  const details = cleanDetails([...extraDetails, ...detailLines]);
  const summary = facts.length
    ? msg('exportMsg.summaryWithFacts', lang, { file: fileName, format, facts: facts.join(', ') })
    : msg('exportMsg.summary', lang, { file: fileName, format });

  return {
    summary,
    rawLogLine: summary,
    details,
    logLines: [...details, summary],
    tone: warn ? 'warn' : 'success',
  };
}

export function buildPdfExportFeedback(input: {
  fileName: string;
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'scale' | 'tiledPrint' | 'tileScale' | 'pdfA'>;
  plotArea?: PlotAreaChoice;
  tileGrid?: PdfTileGridLike | null;
  doc?: CadDocument;
  detailLines: readonly string[];
  warn?: boolean;
  lang: AppLanguage;
}): ExportFeedback {
  const { fileName, layout, plotArea, tileGrid, doc, detailLines, warn = false, lang } = input;
  const format = layout.pdfA ? 'PDF/A-1b' : 'PDF 1.4';
  const facts: string[] = [];
  const extraDetails: string[] = [];

  if (layout.tiledPrint && tileGrid) {
    const sheetFact = msg(tileGrid.totalSheets === 1 ? 'exportMsg.pdfTiled.one' : 'exportMsg.pdfTiled.many', lang, {
      n: tileGrid.totalSheets,
      scale: formatScaleNumber(tileGrid.scale),
      cols: tileGrid.cols,
      rows: tileGrid.rows,
      paper: layout.paperSize,
    });
    facts.push(sheetFact);
  } else {
    const orient = msg(layout.orientation === 'portrait' ? 'exportMsg.pdfOrientation.portrait' : 'exportMsg.pdfOrientation.landscape', lang);
    const scaleText = layout.scale > 0 ? `1:${formatScaleNumber(layout.scale)}` : msg('exportMsg.pdfFit', lang);
    facts.push(`${layout.paperSize} ${orient}, ${scaleText}`);
  }

  if (plotArea?.kind === 'window') {
    facts.push(msg('exportMsg.pdfArea.window', lang));
  } else if (plotArea?.kind === 'selection') {
    facts.push(msg('exportMsg.pdfArea.selection', lang));
  }

  if (doc) {
    const omittedLayers = hiddenLayerNamesWithEntities(doc);
    if (omittedLayers.length > 0) {
      extraDetails.push(msg('exportMsg.hiddenLayersOmittedDetail', lang, { names: formatLayerNameList(omittedLayers, lang) }));
    }
  }

  const details = cleanDetails([...extraDetails, ...detailLines]);
  const summary = msg('exportMsg.summaryWithFacts', lang, { file: fileName, format, facts: facts.join(', ') });

  return {
    summary,
    rawLogLine: summary,
    details,
    logLines: [...details, summary],
    tone: warn ? 'warn' : 'success',
  };
}

export function buildGcodeExportFeedback(input: {
  fileName: string;
  post: string;
  unitLabel: string;
  pathCount: number;
  passCount: number;
  sheetCount: number;
  skippedCount: number;
  detailLines: readonly string[];
  lang: AppLanguage;
}): ExportFeedback {
  const { fileName, post, unitLabel, pathCount, passCount, sheetCount, skippedCount, detailLines, lang } = input;
  const format = `G-code ${post}, ${unitLabel}`;
  const facts: string[] = [];

  if (sheetCount > 1) {
    facts.push(msg('exportMsg.gcodeSheets.many', lang, { n: sheetCount }));
  }
  facts.push(msg(pathCount === 1 ? 'exportMsg.gcodePaths.one' : 'exportMsg.gcodePaths.many', lang, { n: pathCount }));
  if (sheetCount <= 1) {
    facts.push(msg(passCount === 1 ? 'exportMsg.gcodePasses.one' : 'exportMsg.gcodePasses.many', lang, { n: passCount }));
  }
  if (skippedCount > 0) {
    facts.push(msg(skippedCount === 1 ? 'exportMsg.gcodeSkipped.one' : 'exportMsg.gcodeSkipped.many', lang, { n: skippedCount }));
  }

  const details = cleanDetails(detailLines);
  const summary = msg('exportMsg.summaryWithFacts', lang, { file: fileName, format, facts: facts.join(', ') });

  return {
    summary,
    rawLogLine: summary,
    details,
    logLines: [...details, summary],
    tone: skippedCount > 0 ? 'warn' : 'success',
  };
}

/** Clear Save As dialog notice when saving an .f2d drawing as DXF: tab binding + what DXF cannot keep. */
export function buildSaveAsDxfDialogNotice(input: {
  currentTabFileName: string;
  targetFileName: string;
  renameTab: boolean;
  lang: AppLanguage;
}): string {
  const { currentTabFileName, targetFileName, renameTab, lang } = input;
  return msg(renameTab ? 'exportMsg.saveAsDxf.dialogSwitch' : 'exportMsg.saveAsDxf.dialogCopy', lang, {
    current: currentTabFileName,
    file: targetFileName,
  });
}

export function buildSaveAsFeedback(input: {
  fileName: string;
  format: 'dwg' | 'dxf' | 'f2d' | 'svg' | 'dwt';
  version: string;
  sourceWasF2d: boolean;
  previousTabFileName: string;
  tabBoundToNewFile: boolean;
  doc: CadDocument;
  detailLines: readonly string[];
  warn?: boolean;
  lang: AppLanguage;
}): ExportFeedback {
  const { fileName, format, version, sourceWasF2d, previousTabFileName, tabBoundToNewFile, doc, detailLines, warn = false, lang } = input;
  const facts: string[] = [];
  const extraDetails: string[] = [];

  if (format === 'dwg' || format === 'dxf') {
    const offLayers = hiddenLayerNames(doc);
    if (offLayers.length > 0) {
      facts.push(msg(offLayers.length === 1 ? 'exportMsg.hiddenLayersOff.one' : 'exportMsg.hiddenLayersOff.many', lang, { n: offLayers.length }));
      extraDetails.push(msg('exportMsg.hiddenLayersOffDetail', lang, { names: formatLayerNameList(offLayers, lang) }));
    }
  } else if (format === 'svg') {
    const omittedLayers = hiddenLayerNamesWithEntities(doc);
    if (omittedLayers.length > 0) {
      facts.push(msg(omittedLayers.length === 1 ? 'exportMsg.hiddenLayersOmitted.one' : 'exportMsg.hiddenLayersOmitted.many', lang, { n: omittedLayers.length }));
      extraDetails.push(msg('exportMsg.hiddenLayersOmittedDetail', lang, { names: formatLayerNameList(omittedLayers, lang) }));
    }
  }

  if (sourceWasF2d && format === 'dxf') {
    facts.push(
      tabBoundToNewFile
        ? msg('exportMsg.saveAsDxf.tabNowBound', lang, { file: fileName })
        : msg('exportMsg.saveAsDxf.tabStays', lang, { current: previousTabFileName }),
    );
    facts.push(msg('exportMsg.saveAsDxf.cannotSaveShort', lang));
    extraDetails.unshift(
      tabBoundToNewFile
        ? msg('exportMsg.saveAsDxf.detailBound', lang, { file: fileName })
        : msg('exportMsg.saveAsDxf.detailStays', lang, { current: previousTabFileName }),
    );
  }

  const details = cleanDetails([...extraDetails, ...detailLines]);
  const summary = facts.length
    ? msg('exportMsg.savedSummaryWithFacts', lang, { file: fileName, format: version, facts: facts.join(' · ') })
    : msg('exportMsg.savedSummary', lang, { file: fileName, format: version });

  return {
    summary,
    rawLogLine: summary,
    details,
    logLines: [...details, summary],
    tone: warn ? 'warn' : 'success',
  };
}
