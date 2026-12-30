import {
  CadDocument,
  createDefaultLayouts,
  DefaultDrawingFormat,
  formatDrawingFileName,
  isoCutNotice,
  LayoutConfig,
  nothingToPrintText,
  PaperSizeName,
  resolveDrawingFileFormat,
  sheetLeftOutText,
  sheetPrintsNothing,
} from '@core/index';
import { serializeDrawingDwg } from './drawingDwg';
import { describeBlockMetaDropped, describeLayoutViewportReport } from '@dwg/r2000Writer';
import type { AppLanguage } from '@core/i18n';
import { findOwnTitleBlock, titleBlockIsDefault } from '@core/titleBlockDetect';
import { isPristineDefaultLayout, isUntouchedPublishSheet, resolveSheetTitle } from '@core/paperSheet';
import type { PlotChoiceFields } from '@core/plotChoices';
import { noteFileWrite } from '@core/savedDrawing';
import { inspectDxfExport, summarizeDxfExportSimplifications, writeDxf, writeDxfBlobAsync } from '@dxf/writer';
import { exportMultiDocumentPdf, PdfExportOptions, summarizePdfExportSimplifications } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, isLargeProject, serializeProject, serializeProjectBlob } from './projectIO';
import { exportDocumentToSvg, svgConstructionLinesNotice } from './svgExporter';
import {
  svgCutDashedText,
  svgCutDoc,
  svgCutLeftOutText,
  svgCutNothingText,
  svgCutTextNotice,
  svgDocWithTextAsLines,
  svgExportOptions,
  svgTextInDrawing,
  type SvgPurpose,
} from './svgCutFile';
import { exportTemplateDwt } from './templateIO';
import { MAX_DRAWING_ZIP_BYTES } from './drawingZip';
import { createZipArchive, zipArchiveSize } from './zipPackager';

export type SaveAsFormat = DefaultDrawingFormat | 'svg' | 'dwt';
export type BatchExportFormat = 'pdf-merged' | 'pdf-zip' | 'dwg-zip' | 'dxf-zip' | 'f2d-zip' | 'svg-zip';

export interface BatchTabSource {
  readonly tabId?: string;
  readonly doc: CadDocument;
  readonly sourceFileName?: string;
  readonly dirty?: boolean;
  /** Last completed PDF in this tab, for drawings without sheets only. */
  readonly modelOutput?: PlotChoiceFields;
  /**
   * The bytes of the file this tab was opened from, given only while the drawing is unchanged since it was
   * opened and keeps that file's name. Save All then copies them as they are instead of writing the drawing
   * again (an unchanged AC1009 DXF stays the same file, skabelon-indgange-01).
   */
  readonly unchangedBytes?: Uint8Array | null;
}

export interface SerializedDrawingFile {
  readonly arrayNotice?: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly format: SaveAsFormat;
  readonly notices: string[];
  /** Command-history lines that are not a loss, e.g. empty standard layers mapped to the DWG palette. */
  readonly info?: string[];
}

export interface SaveAllArtifact extends SerializedDrawingFile {
  readonly tabIndex: number;
  readonly format: DefaultDrawingFormat;
  /** The drawing had no changes: these are the bytes of the file it was opened from, not written again. */
  readonly unchanged?: boolean;
}

const DRAWING_MIME: Record<DefaultDrawingFormat, string> = {
  dwg: 'application/octet-stream',
  dxf: 'application/dxf',
  f2d: 'application/json',
};

export interface BatchPdfConfig {
  readonly paperSize: PaperSizeName;
  readonly orientation: 'landscape' | 'portrait';
  readonly monochrome: boolean;
  readonly includeTitleBlock: boolean;
  readonly includeSheetBorder?: boolean;
  readonly includeLayers: boolean;
  readonly pdfA: boolean;
  readonly useDocLayoutSettings: boolean;
  readonly includeAllLayouts: boolean;
  readonly archiveBaseName?: string;
  /** Language of Desk2D's title block labels */
  readonly lang?: AppLanguage;
}

/**
 * What Export All as PDF starts with: the result a user gets without ticking anything (pdf-alle-ark-01). Every sheet
 * the user set up is printed on its own paper; the paper here is for drawings without their own sheets.
 */
export const BATCH_PDF_DEFAULTS: Omit<BatchPdfConfig, 'archiveBaseName' | 'lang'> = {
  paperSize: 'A3',
  orientation: 'landscape',
  monochrome: false,
  includeTitleBlock: true,
  includeSheetBorder: true,
  includeLayers: true,
  pdfA: false,
  useDocLayoutSettings: false,
  includeAllLayouts: true,
};

export interface BatchExportResult {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mimeType: string;
  readonly count: number;
  readonly notices: string[];
  /** Per file in the archive, what its save left out or changed (the DWG question before a Batch export to DWG). */
  readonly files?: ReadonlyArray<{ fileName: string; notices: readonly string[] }>;
}

const textEncoder = new TextEncoder();

/** Strip forbidden filename characters and any trailing known CAD extension. */
export function sanitizeDrawingBaseName(rawName: string, fallback = 'Drawing1'): string {
  const cleaned = (rawName || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\.(dwg|dxf|f2d|dwt|svg|pdf|json|zip)$/i, '')
    .trim();
  return cleaned || fallback;
}

/** Generate case-insensitively unique filenames: ["a.dwg", "a_2.dwg", ...] */
export function deduplicateBatchFileNames(
  entries: ReadonlyArray<{ baseName: string; ext: string }>,
): string[] {
  const used = new Set<string>();
  return entries.map(({ baseName, ext }) => {
    const cleanBase = sanitizeDrawingBaseName(baseName, 'Drawing');
    const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
    let candidate = `${cleanBase}${cleanExt}`;
    for (let i = 2; used.has(candidate.toLowerCase()); i++) {
      candidate = `${cleanBase}_${i}${cleanExt}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** How an SVG file is written: for viewing (default) or for a cutter or plotter, its text as text or as lines. */
export interface SvgFileOptions {
  purpose?: SvgPurpose;
  textToLines?: boolean;
  /** Existing callers can override the automatic nesting mode when no purpose is specified. */
  cutFile?: boolean;
}

/**
 * The SVG file and its notices (Save As, Export SVG). After NEST a file for viewing is a cutting file as before: a
 * white page rectangle and construction lines would be cut. A file for a cutter names the text left as text.
 */
export function buildSvgFile(
  doc: CadDocument,
  options: SvgFileOptions,
  lang: AppLanguage,
): {
  svg: string;
  notices: string[];
  construction: string | null;
  text: string | null;
  omitIso: string | null;
  /** For a cutter: what was left out and the dashed lines that stay, for the notice after the export. */
  leftOut: string | null;
} {
  const purpose = options.purpose ?? 'view';
  // For a cutter: without what is not for cutting (svg-skaerefil-maal-01). Viewing is unchanged.
  const plan = purpose === 'cut' ? svgCutDoc(doc) : null;
  const cutDoc = plan?.doc ?? doc;
  const lines = purpose === 'cut' && options.textToLines ? svgDocWithTextAsLines(cutDoc) : null;
  const fileDoc = lines?.doc ?? cutDoc;
  const svgOptions = svgExportOptions(purpose, doc, options.purpose === undefined ? options.cutFile : undefined);
  const svg = exportDocumentToSvg(fileDoc, svgOptions);
  const construction = svgConstructionLinesNotice(doc, Boolean(svgOptions.cutFile), lang);
  let inFile = 0;
  if (purpose === 'cut') {
    const found = lines ? null : svgTextInDrawing(cutDoc);
    inFile = lines ? lines.kept : found!.lines + found!.kept;
  }
  const text = svgCutTextNotice(inFile, lang);
  const omitIso = svgOptions.cutFile && doc.isoLinks?.length ? isoCutNotice(lang) : null;
  const leftOut = (plan
    ? [plan.nothingLeft ? svgCutNothingText(lang) : null, svgCutLeftOutText(plan.left, lang), svgCutDashedText(plan.dashed, lang)]
    : []).filter((n): n is string => Boolean(n));
  return {
    svg,
    notices: [...leftOut, construction, text, omitIso].filter((n): n is string => Boolean(n)),
    construction,
    text,
    omitIso,
    leftOut: leftOut.length ? leftOut.join(' ') : null,
  };
}

/** Serialize a single CAD document into any supported Desk2D save/export format. */
export function serializeDrawingForFormat(
  doc: CadDocument,
  format: SaveAsFormat,
  customBaseName?: string,
  lang: AppLanguage = 'en',
  /**
   * SVG only. `purpose` 'cut' writes the file for a cutter or plotter (see `svgExportOptions`); `textToLines` turns
   * its text into strokes in the file only. Without a purpose the file is for viewing (after NEST a cutting file).
   */
  options: SvgFileOptions = {},
): SerializedDrawingFile {
  const baseName = sanitizeDrawingBaseName(customBaseName ?? doc.name, 'Drawing1');
  if (format === 'dwg') {
    const dwgDoc = baseName !== doc.name ? { ...doc, name: baseName } : doc;
    const { bytes, notices, info } = serializeDrawingDwg(dwgDoc);
    return {
      fileName: `${baseName}.dwg`,
      bytes,
      mimeType: 'application/octet-stream',
      format: 'dwg',
      notices,
      info,
    };
  }
  if (format === 'dxf') {
    const dxfDoc = baseName !== doc.name ? { ...doc, name: baseName } : doc;
    const dxf = writeDxf(dxfDoc, { xrefsAsBlocks: true });
    const { notes: notices, info, arrayNotice } = inspectDxfExport(dxfDoc, lang);
    return {
      fileName: `${baseName}.dxf`,
      bytes: textEncoder.encode(dxf),
      arrayNotice,
      mimeType: 'application/dxf',
      format: 'dxf',
      notices,
      info,
    };
  }
  if (format === 'svg') {
    const { svg, notices } = buildSvgFile(doc, options, lang);
    return {
      fileName: `${baseName}.svg`,
      bytes: textEncoder.encode(svg),
      mimeType: 'image/svg+xml',
      format: 'svg',
      notices,
    };
  }
  if (format === 'dwt') {
    const templateDoc = baseName !== doc.name ? { ...doc, name: baseName } : doc;
    const report = exportTemplateDwt(templateDoc);
    const notices = [
      describeLayoutViewportReport(report.layoutViewports),
      describeBlockMetaDropped(report.blockMetaDropped),
      report.skipped ? `${report.skipped} objects were omitted.` : '',
      Object.keys(report.simplified).length ? `Written as basic geometry: ${Object.keys(report.simplified).join(', ')}.` : '',
    ];
    return {
      fileName: `${baseName}.dwt`,
      bytes: report.bytes,
      mimeType: 'application/octet-stream',
      format: 'dwt',
      notices: notices.filter(Boolean),
    };
  }
  const f2dDoc = baseName !== doc.name ? { ...doc, name: baseName } : doc;
  // Very large drawings are written compact: indented JSON can exceed the engine's maximum string length.
  const json = serializeProject(f2dDoc, isLargeProject(f2dDoc));
  return {
    fileName: `${baseName}.f2d`,
    bytes: textEncoder.encode(json),
    mimeType: 'application/json',
    format: 'f2d',
    notices: [],
  };
}

/** A saved drawing file held as a Blob (see `serializeDrawingBlobForFormat`). */
export interface SerializedDrawingBlob {
  readonly fileName: string;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly format: SaveAsFormat;
  readonly notices: string[];
  /** See `SerializedDrawingFile.info`. */
  readonly info?: string[];
}

/**
 * Same files as `serializeDrawingForFormat`, as a Blob. DXF and .f2d are written in parts that leave the
 * JS heap as they are made, so very large drawings save without one giant string (which can exceed the
 * engine's string limit or the memory the app can use). `isMemoryExhausted` stops a save that would run
 * out of memory with `SaveTooLargeError`; nothing is written then.
 */
export async function serializeDrawingBlobForFormat(
  doc: CadDocument,
  format: SaveAsFormat,
  customBaseName?: string,
  opts: { isMemoryExhausted?: () => boolean; lang?: AppLanguage; svg?: SvgFileOptions } = {},
): Promise<SerializedDrawingBlob> {
  const baseName = sanitizeDrawingBaseName(customBaseName ?? doc.name, 'Drawing1');
  const named = baseName !== doc.name ? { ...doc, name: baseName } : doc;
  if (format === 'dxf') {
    const { notes, info } = inspectDxfExport(named, opts.lang);
    return {
      fileName: `${baseName}.dxf`,
      blob: await writeDxfBlobAsync(named, { isMemoryExhausted: opts.isMemoryExhausted, xrefsAsBlocks: true }),
      mimeType: 'application/dxf',
      format: 'dxf',
      notices: notes,
      info,
    };
  }
  if (format === 'f2d') {
    return {
      fileName: `${baseName}.f2d`,
      blob: await serializeProjectBlob(named, { isMemoryExhausted: opts.isMemoryExhausted }),
      mimeType: 'application/json',
      format: 'f2d',
      notices: [],
    };
  }
  const file = serializeDrawingForFormat(doc, format, customBaseName, opts.lang, opts.svg);
  return {
    fileName: file.fileName,
    blob: new Blob([file.bytes as unknown as BlobPart], { type: file.mimeType }),
    mimeType: file.mimeType,
    format: file.format,
    notices: file.notices,
    info: file.info,
  };
}

/** Build serialized files for Save All across open tabs with guaranteed unique filenames. */
export function buildSaveAllArtifacts(
  tabs: ReadonlyArray<BatchTabSource>,
  defaultFormat: DefaultDrawingFormat,
  options?: { onlyDirty?: boolean; lang?: AppLanguage },
): SaveAllArtifact[] {
  const onlyDirty = Boolean(options?.onlyDirty);
  const selected: Array<{ tab: BatchTabSource; tabIndex: number; format: DefaultDrawingFormat }> = [];
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    if (onlyDirty && !tab.dirty) continue;
    const format = resolveDrawingFileFormat(tab.sourceFileName, defaultFormat);
    selected.push({ tab, tabIndex: i, format });
  }
  if (selected.length === 0) return [];

  const uniqueNames = deduplicateBatchFileNames(
    selected.map(({ tab, format }) => ({
      baseName: formatDrawingFileName(tab.doc.name, format),
      ext: format,
    })),
  );

  return selected.map(({ tab, tabIndex, format }, idx) => {
    // Only a file already in the format it is saved as (a .dxf stays .dxf); an opened PDF or SVG is written as a drawing.
    if (tab.unchangedBytes && !tab.dirty && tab.sourceFileName?.toLowerCase().endsWith(`.${format}`)) {
      return {
        fileName: uniqueNames[idx], bytes: tab.unchangedBytes, mimeType: DRAWING_MIME[format],
        format, notices: [], info: [], tabIndex, unchanged: true,
      };
    }
    const serialized = serializeDrawingForFormat(tab.doc, format, undefined, options?.lang);
    return {
      ...serialized,
      format,
      fileName: uniqueNames[idx],
      tabIndex,
    };
  });
}

/**
 * Save All (dwg-moenster-advarsel-01): the DWG files that lose something, for one question before anything is written
 * (`dwgLossQuestionFiles`). `ask` leaves out the drawings that are not asked about: unchanged, or already answered.
 */
export function saveAllDwgLossFiles(
  artifacts: ReadonlyArray<SaveAllArtifact>,
  ask: (tabIndex: number) => boolean,
): Array<{ fileName: string; notices: readonly string[]; tabIndex: number }> {
  return artifacts
    .filter((a) => a.format === 'dwg' && a.notices.length > 0 && ask(a.tabIndex))
    .map((a) => ({ fileName: a.fileName, notices: a.notices, tabIndex: a.tabIndex }));
}

/** The Save All files plus a .f2d of each drawing in `tabIndexes` saved as DWG, with names unique in the save. */
export function withSaveAllF2dCopies(
  artifacts: ReadonlyArray<SaveAllArtifact>,
  tabs: ReadonlyArray<BatchTabSource>,
  tabIndexes: ReadonlySet<number>,
): SaveAllArtifact[] {
  const used = new Set(artifacts.map((a) => a.fileName.toLowerCase()));
  const copies: SaveAllArtifact[] = [];
  for (const a of artifacts) {
    if (a.format !== 'dwg' || !tabIndexes.has(a.tabIndex)) continue;
    const base = a.fileName.replace(/\.dwg$/i, '');
    let fileName = `${base}.f2d`;
    for (let i = 2; used.has(fileName.toLowerCase()); i++) fileName = `${base}_${i}.f2d`;
    used.add(fileName.toLowerCase());
    copies.push({ ...serializeDrawingForFormat(tabs[a.tabIndex].doc, 'f2d'), fileName, format: 'f2d', tabIndex: a.tabIndex });
  }
  return [...artifacts, ...copies];
}

/** Save All would make a ZIP larger than Desk2D opens again (MAX_DRAWING_ZIP_BYTES); nothing was built or written. */
export class SaveAllZipTooLargeError extends Error {
  constructor(readonly zipBytes: number, readonly count: number) {
    super(`SAVEALL: The ZIP of ${count} drawings would be ${zipBytes} bytes, more than ${MAX_DRAWING_ZIP_BYTES} bytes.`);
    this.name = 'SaveAllZipTooLargeError';
  }
}

/** Byte size of the Save All ZIP of these drawings; throws `SaveAllZipTooLargeError` if Desk2D could not open it again. */
export function checkSaveAllZipSize(artifacts: ReadonlyArray<Pick<SaveAllArtifact, 'fileName' | 'bytes'>>): number {
  const size = zipArchiveSize(artifacts.map((a) => ({ name: a.fileName, size: a.bytes.length })));
  if (size > MAX_DRAWING_ZIP_BYTES) throw new SaveAllZipTooLargeError(size, artifacts.length);
  return size;
}

/**
 * Package multiple Save All artifacts into a single PKZIP archive. The drawings are stored, not compressed, so a ZIP
 * larger than Desk2D opens again is refused before it is built (headers and names counted).
 */
export function buildSaveAllZip(
  artifacts: ReadonlyArray<SaveAllArtifact>,
  archiveBaseName = 'Desk2D_All_Drawings',
): BatchExportResult {
  if (artifacts.length === 0) {
    throw new Error('SAVEALL: No drawings to save.');
  }
  checkSaveAllZipSize(artifacts);
  const zipBytes = createZipArchive(
    artifacts.map((a) => ({ name: a.fileName, data: a.bytes })),
  );
  const notices: string[] = [];
  for (const a of artifacts) {
    if (a.notices.length > 0) {
      notices.push(`${a.fileName}: ${a.notices.join('; ')}`);
    }
  }
  return {
    bytes: zipBytes,
    fileName: `${sanitizeDrawingBaseName(archiveBaseName, 'Desk2D_All_Drawings')}.zip`,
    mimeType: 'application/zip',
    count: artifacts.length,
    notices,
  };
}

/**
 * The sheets of one drawing that Export All as PDF prints, before the chosen settings are applied, and how many of its
 * sheets are left out because nobody has set them up (Desk2D's untouched "Layout 1" and "Layout 2": nothing drawn on
 * them, default settings, so they would only print the model again). Same rule as Publish PDF (`defaultPublishLayouts`).
 * A drawing without sheets, or with only untouched ones, prints one page of the model.
 */
function batchSheetsOf(doc: CadDocument, includeAllLayouts: boolean): { sheets: LayoutConfig[]; untouchedLeftOut: number } {
  const layouts = doc.layouts ?? [];
  if (layouts.length === 0) return { sheets: [createDefaultLayouts(doc.settings.units)[0]], untouchedLeftOut: 0 };
  const active = layouts.find((l) => l.id === doc.activeSpace);
  if (!includeAllLayouts) return { sheets: [active ?? layouts[0]], untouchedLeftOut: 0 };
  const own = layouts.filter((l) => !isUntouchedPublishSheet(l));
  const sheets = own.length > 0 ? own : [active ?? layouts[0]];
  return { sheets, untouchedLeftOut: layouts.length - sheets.length };
}

/** How many sheets of one drawing Export All as PDF prints (the dialog's line for that drawing). */
export function batchPdfSheetCount(doc: CadDocument, includeAllLayouts: boolean): number {
  return batchSheetsOf(doc, includeAllLayouts).sheets.length;
}

/** True when every sheet Batch Export would print is empty (all objects on Plot-off, hidden or frozen layers). */
export function batchPdfPrintsNothing(tabs: ReadonlyArray<Pick<BatchTabSource, 'doc'>>, includeAllLayouts: boolean): boolean {
  let sheets = 0;
  for (const { doc } of tabs) {
    for (const layout of batchSheetsOf(doc, includeAllLayouts).sheets) {
      sheets++;
      if (!sheetPrintsNothing(doc, layout)) return false;
    }
  }
  return sheets > 0;
}

function resolveBatchSheet(tab: BatchTabSource, layout: LayoutConfig, config: BatchPdfConfig): LayoutConfig {
  const doc = tab.doc;
  const remembered = doc.layouts.length ? undefined : tab.modelOutput;
  const base: LayoutConfig = remembered ? { ...layout, ...remembered } : layout;
  const title = resolveSheetTitle(base, doc.name);
  // Desk2D's title block only by default (no sheets, an untouched auto sheet): the last explicit choice, else off on a
  // drawing that has its own. The same rule as the PDF dialog and Publish PDF.
  const tbDefault = titleBlockIsDefault(doc, layout);
  const chosenTitleBlock = remembered?.showTitleBlock;
  const ownTitleOff = tbDefault && chosenTitleBlock === undefined && findOwnTitleBlock(doc, layout).status === 'found';
  const titleBlock = chosenTitleBlock ?? (!ownTitleOff && base.showTitleBlock !== false);
  if (config.useDocLayoutSettings) {
    return {
      ...base,
      showTitleBlock: titleBlock,
      title,
      includeLayers: config.includeLayers || Boolean(base.includeLayers),
      pdfA: config.pdfA || Boolean(base.pdfA),
      tiledPrint: false,
    };
  }
  // A sheet the user set up keeps its paper size and orientation (forcing another would cut its content off or turn it
  // on its side), and so does a drawing whose PDF dialog was used. The chosen paper is for the rest: Model space and
  // Desk2D's untouched auto sheets.
  const ownPaper = Boolean(remembered) || ((doc.layouts?.length ?? 0) > 0 && !isPristineDefaultLayout(layout));
  return {
    ...base,
    paperSize: ownPaper ? base.paperSize : config.paperSize,
    orientation: ownPaper ? base.orientation : config.orientation,
    monochrome: config.monochrome,
    // Off for all, or each sheet's own choice (a sheet with its own title block stays without Desk2D's).
    showTitleBlock: config.includeTitleBlock && titleBlock,
    showSheetBorder: config.includeSheetBorder === false ? false : base.showSheetBorder,
    includeLayers: config.includeLayers,
    pdfA: config.pdfA,
    title,
    tiledPrint: false,
  };
}

export interface BatchPdfPage {
  readonly doc: CadDocument;
  readonly layout: LayoutConfig;
  readonly baseName: string;
}

/** What Export All as PDF will write: the dialog shows this, and the export writes exactly these pages. */
export interface BatchPdfPlan {
  readonly pages: readonly BatchPdfPage[];
  /** Desk2D's untouched default sheets left out (nothing drawn or set up on them). */
  readonly untouchedLeftOut: number;
  /** Sheets left out because nothing on them prints (every object on a Plot-off, hidden or frozen layer). */
  readonly emptyLeftOut: readonly string[];
  /** Pages in black and white when the others are in colour; 0 when every page prints the same way. */
  readonly mixedMonochromePages: number;
}

export function planBatchPdf(tabs: ReadonlyArray<BatchTabSource>, config: BatchPdfConfig): BatchPdfPlan {
  const pages: BatchPdfPage[] = [];
  const emptyLeftOut: string[] = [];
  let untouchedLeftOut = 0;
  for (const tab of tabs) {
    const { sheets, untouchedLeftOut: untouched } = batchSheetsOf(tab.doc, config.includeAllLayouts);
    untouchedLeftOut += untouched;
    sheets.forEach((sheet) => {
      const layout = resolveBatchSheet(tab, sheet, config);
      const baseName =
        sheets.length > 1
          ? `${sanitizeDrawingBaseName(tab.doc.name)}_${sanitizeDrawingBaseName(layout.name, 'Sheet')}`
          : sanitizeDrawingBaseName(tab.doc.name);
      // An empty page helps nobody: leave the sheet out and say so.
      if (sheetPrintsNothing(tab.doc, layout)) emptyLeftOut.push(baseName);
      else pages.push({ doc: tab.doc, layout, baseName });
    });
  }
  const bw = pages.filter((p) => p.layout.monochrome).length;
  return { pages, untouchedLeftOut, emptyLeftOut, mixedMonochromePages: bw > 0 && bw < pages.length ? bw : 0 };
}

/** The page count the dialog shows: the pages of the PDF. */
export function batchPdfPageCount(tabs: ReadonlyArray<BatchTabSource>, config: BatchPdfConfig): number {
  return planBatchPdf(tabs, config).pages.length;
}

/**
 * Batch export multiple open drawings to Vector PDF:
 * - `'merged'`: a single multi-page PDF combining every selected tab/sheet.
 * - `'zip'`: one individual PDF per selected tab/sheet bundled in a `.zip` archive.
 */
export function buildBatchPdfExport(
  tabs: ReadonlyArray<BatchTabSource>,
  mode: 'merged' | 'zip',
  config: BatchPdfConfig,
): BatchExportResult {
  if (tabs.length === 0) {
    throw new Error('EXPORTALLPDF: Select at least one open drawing to export.');
  }
  const plan = planBatchPdf(tabs, config);
  const sheets = plan.pages;
  const notices: string[] = plan.emptyLeftOut.map((name) => sheetLeftOutText(name, config.lang ?? 'en'));
  for (const tab of tabs) {
    const docNotices = summarizePdfExportSimplifications(tab.doc);
    if (docNotices.length > 0) {
      notices.push(`${tab.doc.name}: ${docNotices.join('; ')}`);
    }
  }

  if (sheets.length === 0) throw new Error(nothingToPrintText(config.lang ?? 'en'));

  const pdfOptions: PdfExportOptions = {
    includeLayers: config.includeLayers,
    pdfA: config.pdfA,
    title: config.archiveBaseName || 'Desk2D Batch PDF',
    lang: config.lang,
  };

  if (mode === 'merged') {
    const bytes = exportMultiDocumentPdf(
      sheets.map((s) => ({ doc: s.doc, layout: s.layout })),
      pdfOptions,
    );
    const outBase = sanitizeDrawingBaseName(config.archiveBaseName || 'Desk2D_All_Drawings', 'Desk2D_All_Drawings');
    return {
      bytes,
      fileName: `${outBase}.pdf`,
      mimeType: 'application/pdf',
      count: sheets.length,
      notices,
    };
  }

  const fileNames = deduplicateBatchFileNames(
    sheets.map((s) => ({ baseName: s.baseName, ext: 'pdf' })),
  );
  const files = sheets.map((s, idx) => ({
    name: fileNames[idx],
    data: exportDocumentToPdf(s.doc, s.layout, {
      includeLayers: config.includeLayers,
      pdfA: config.pdfA,
      lang: config.lang,
    }),
  }));
  const zipBytes = createZipArchive(files);
  const outBase = sanitizeDrawingBaseName(config.archiveBaseName || 'Desk2D_All_PDFs', 'Desk2D_All_PDFs');
  return {
    bytes: zipBytes,
    fileName: `${outBase}.zip`,
    mimeType: 'application/zip',
    count: sheets.length,
    notices,
  };
}

/** Batch export multiple open drawings to DWG, DXF, F2D, or SVG inside a single ZIP archive. */
export function buildBatchFormatZip(
  tabs: ReadonlyArray<BatchTabSource>,
  format: 'dwg' | 'dxf' | 'f2d' | 'svg',
  archiveBaseName?: string,
  lang: AppLanguage = 'en',
  /** DWG and DXF: also put each drawing's .f2d in the archive, which keeps everything the file cannot (dwg-xref-tab-01, dxf-xref-tab-01). */
  options: { alsoF2d?: boolean } = {},
): BatchExportResult {
  if (tabs.length === 0) {
    throw new Error(`BATCHEXPORT: Select at least one open drawing to export as .${format}.`);
  }
  const uniqueNames = deduplicateBatchFileNames(
    tabs.map((t) => ({ baseName: t.doc.name, ext: format })),
  );
  const files: Array<{ name: string; data: Uint8Array }> = [];
  const notices: string[] = [];
  const perFile: Array<{ fileName: string; notices: readonly string[] }> = [];
  const withF2d = options.alsoF2d && (format === 'dwg' || format === 'dxf');
  const f2dNames = withF2d ? deduplicateBatchFileNames(tabs.map((t) => ({ baseName: t.doc.name, ext: 'f2d' }))) : [];

  for (let i = 0; i < tabs.length; i++) {
    const serialized = serializeDrawingForFormat(tabs[i].doc, format, undefined, lang);
    files.push({ name: uniqueNames[i], data: serialized.bytes });
    perFile.push({ fileName: uniqueNames[i], notices: serialized.notices });
    if (serialized.notices.length > 0) {
      notices.push(`${uniqueNames[i]}: ${serialized.notices.join('; ')}`);
    }
    if (withF2d) files.push({ name: f2dNames[i], data: serializeDrawingForFormat(tabs[i].doc, 'f2d', undefined, lang).bytes });
  }

  const zipBytes = createZipArchive(files);
  const defaultZipBase = `Desk2D_All_${format.toUpperCase()}`;
  return {
    bytes: zipBytes,
    fileName: `${sanitizeDrawingBaseName(archiveBaseName || defaultZipBase, defaultZipBase)}.zip`,
    mimeType: 'application/zip',
    count: tabs.length,
    notices,
    files: perFile,
  };
}

/** Create an independent cloned CadDocument for "Duplicate Tab" with a collision-free copy name. */
export function cloneDocumentForDuplicateTab(
  doc: CadDocument,
  existingNames: ReadonlyArray<string>,
  suffix: 'Copy' | 'Kopi' = 'Copy',
): CadDocument {
  const existingLower = new Set(existingNames.map((n) => sanitizeDrawingBaseName(n).toLowerCase()));
  const base = sanitizeDrawingBaseName(doc.name, 'Drawing1').replace(/\s+\((?:Copy|Kopi)(?:\s+\d+)?\)$/i, '');
  let candidate = `${base} (${suffix})`;
  for (let i = 2; existingLower.has(candidate.toLowerCase()); i++) {
    candidate = `${base} (${suffix} ${i})`;
  }
  const cloned = deserializeProject(serializeProject(doc));
  return {
    ...cloned,
    name: candidate,
    modifiedAt: new Date().toISOString(),
  };
}

/** Minimal File System Access API directory handle typing for "Save All to Folder…". */
export interface BrowserDirectoryHandle {
  name?: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{
    getFile?(): Promise<File>;
    createWritable(): Promise<{
      write(data: Uint8Array | Blob | string): Promise<void>;
      close(): Promise<void>;
      abort?(): Promise<void>;
    }>;
  }>;
}

export function supportsSaveToDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as Record<string, unknown>).showDirectoryPicker === 'function';
}

/** Write Save All artifacts directly into a user-selected folder via File System Access API. */
export async function writeArtifactsToDirectory(
  dirHandle: BrowserDirectoryHandle,
  artifacts: ReadonlyArray<SerializedDrawingFile>,
): Promise<number> {
  // The folder picker approved a directory, not overwriting any of its existing files.
  for (const artifact of artifacts) {
    try {
      await dirHandle.getFileHandle(artifact.fileName, { create: false });
    } catch (error) {
      if ((error as Error).name === 'NotFoundError') continue;
      throw error;
    }
    throw new Error(artifact.fileName + ' already exists. Choose an empty folder.');
  }
  let written = 0;
  for (const artifact of artifacts) {
    const fileHandle = await dirHandle.getFileHandle(artifact.fileName, { create: true });
    if (fileHandle.getFile && (await fileHandle.getFile()).size) throw new Error(artifact.fileName + ' changed. Save stopped.');
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(new Blob([artifact.bytes as unknown as BlobPart], { type: artifact.mimeType }));
      if (fileHandle.getFile && (await fileHandle.getFile()).size) throw new Error(artifact.fileName + ' changed. Save stopped.');
      await writable.close();
      noteFileWrite(artifact.fileName);
    } catch (err) {
      await writable.abort?.().catch(() => undefined);
      throw err;
    }
    written += 1;
  }
  return written;
}
