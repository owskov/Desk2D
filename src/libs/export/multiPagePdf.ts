import { paperBlockChild, forPaper } from '@core/paperHeight';
import {
  angleBetweenPoints,
  BBox,
  bboxCenter,
  bboxFromArc,
  bboxFromPoints,
  bboxSize,
  bboxUnion,
  clipSegmentToPolygons,
  computeMLineOutlines,
  decomposePolyline,
  emptyBBox,
  generateCustomPatSegments,
  generateHatchSegments,
  isBBoxValid,
  matBlockTransform,
  Point2D,
  polarPoint,
  sampleArc,
  sampleEllipse,
  sampleEllipticalArc,
} from '@geom/index';
import { evaluateFieldText, type FieldEvalContext } from '@scripting/index';
import {
  arctextGlyphs,
  buildSheetPlotColorContext,
  CadDocument,
  CadEntity,
  computeDimensionGeometry,
  dimensionDisplayGeometry,
  dimensionInspectionFrame,
  dimensionJogLine,
  openJogGap,
  dimensionStrokeBreaks,
  dimensionStrokeSegments,
  sampleDimensionStrokes,
  computeDimensionTextPos,
  dimensionLinePieces,
  computeDimensionTicks,
  wallSegments,
  createDefaultLayouts,
  constructionLinesOf,
  insertAttributeSlots,
  constructionLineStarts,
  effectiveLeaderTextHeight,
  effectiveTextHeight,
  resolveLeaderTextStyle,
  entityBBox,
  entityMatchesBox,
  GdtSymbol,
  gdtSymbolPrimitives,
  getPdfUnderlayFrameCorners,
  getLayer,
  getPdfUnderlayPageSize,
  isAdaptiveColor7,
  resolvePlotEntityColorAndWeight,
  resolvePlotInlineTextColor,
  resolvePlotGradientPaint,
  resolvePlotSectionFillPaint,
  resolvePlotEntityAlpha,
  regionFillPaint,
  SheetPlotColorContext,
  type InlineTextColor,
  getPdfUnderlayWorldEntities,
  getToleranceDisplayRows,
  hexToRgb,
  isEntityPlotted,
  isEntityVisible,
  joggedDimensionSegments,
  layoutToleranceCell,
  parseToleranceCellTokens,
  paperPointSizeMm,
  plotPointSettings,
  modelPlotExtents,
  pointMarkBBox,
  plotPointMarkSizeMm,
  pointMarkerReach,
  pointMarkerShape,
  POINT_DOT_MM,
  POINT_MARK_MIN_MM,
  LayoutConfig,
  lowerLayerSet,
  layoutStrokeTextSegments,
  entityLinetypeDashes,
  entityLinetypeFactor,
  linetypeUnitLength,
  linetypesFollowPrintScale,
  mtextLineBaselines,
  NamedPlotStyleEntry,
  PAPER_SIZES_MM,
  PaperSizeName,
  PaperViewport,
  parseRichMText,
  PlotAreaChoice,
  PlotStyleEntry,
  plotExtents,
  resolvePlotArea,
  resolveDimStyle,
  resolveDynamicInsertEntities,
  xrefChildDoc,
  xrefChildFrozen,
  viewportDocument,
  resolveEntityColor,
  resolveEntityLinetype,
  resolveEntityLineweight,
  sampleSplineEntity,
  tableCellInset,
  transformEntityByMatrix,
  wrapDimLabel,
  leaderTextPlacement,
} from '@core/index';
import { activeCjkPdfCollector, cjkPdfCid, cjkPdfFontObjects, loadCjkPdfFont, withCjkPdfCollector } from './cjkPdfFont';
import { printedNestPartName, truncateTextByWidth } from '@cam/nestSheetTitle';
import {
  CJK_PDF_FACE_EM,
  HELVETICA_CAP_EM,
  MTEXT_STACK_BAR,
  MTEXT_STACK_BOTTOM,
  MTEXT_STACK_CAP,
  MTEXT_STACK_TOP,
  SYMBOL_CAP_EM,
  TABLE_TITLE_ROW,
  TABLE_TITLE_SCALE,
  TEXT_LINE_PITCH,
  mtextLinePitch,
  tableTextBaseline,
} from '@core/textMetrics';

/** Greek and symbols (PDF Symbol font) are drawn larger so their capitals match Helvetica's. */
const SYMBOL_RUN_SCALE = HELVETICA_CAP_EM / SYMBOL_CAP_EM;
/** Chinese, Japanese and Korean are drawn so their characters are as tall as the Latin capitals. */
const CJK_RUN_SCALE = HELVETICA_CAP_EM / CJK_PDF_FACE_EM;
import {
  autoLayoutNameForPaper,
  drawingBaseName,
  clearDemoTitleFields,
  computeViewportModelTransform,
  fitPlotViewport,
  normalizeViewportTwistRad,
  resolveSheetTitle,
  sheetHasOwnTitleArea,
  docUnitToMm,
  titleBlockLabels,
  titleBlockTexts,
  titleBlockColumns,
  viewportModelCullBounds,
  viewportPrintsBorder,
} from '@core/paperSheet';
import { trUi, type AppLanguage } from '@core/i18n';
import { formatDrawingScale } from '@core/drawingScale';
import {
  classifyCjkPdfFont,
  classifyUax9CodePoint,
  CONSOLAS_PER_CAP,
  COURIER_PER_CAP,
  decodeImageDataUrlForPdf,
  decomposeAccentedGreek,
  decomposeLatinDiacritic,
  describeUnsupportedPdfScript,
  encodePdfUtf16BeHex,
  GEORGIA_CAP_EM,
  georgiaAdvanceEm,
  getArabicStrokeGlyph,
  getNonSpacingMarkStrokes,
  getRtlPunctStrokeGlyph,
  getTinyScaleAsciiStrokeGlyph,
  getUax9BracketAndMirrorMaps,
  getVectorStrokeGlyph,
  helveticaAdvanceEm,
  isArabicDualConnecting,
  isArabicRightConnecting,
  isNonSpacingOverlayMark,
  isRtlChar,
  isZeroWidthFormatChar,
  PDF_SYMBOL_MAP,
  pdfBaseFontName,
  pdfFontAdvanceEm,
  pdfFontCapEm,
  PdfDecodedImage,
  timesAdvanceEm,
  Uax9BidiClass,
} from './pdfUnicodeAndImages';

/**
 * PUBLISH: multi-sheet Vector PDF 1.4 generator — ZERO external dependencies!
 * One page per layout, with MVIEW paper space viewports, paper space entities,
 * engineering Title Block and .ctb plot style (pen) mapping.
 */

const MM_TO_PT = 72 / 25.4;
const MARGIN_PT = 10 * MM_TO_PT;
const TITLE_BLOCK_PT = 22 * MM_TO_PT;

// ---------- PLOT STYLES ----------

function normalizeHex(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r, g, b);
}

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('');
}

function luma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Map an object color / lineweight (mm) through a .ctb plot style table.
 * `monochrome` forces black ink (screening still applies); a pen marked grayscale prints gray. Object colors that are
 * near-white plot dark on paper, like AutoCAD color 7.
 */
export function resolveCtbStyle(
  color: string,
  lineweight: number,
  ctbTable?: PlotStyleEntry[],
  monochrome = false,
): { color: string; lineweight: number } {
  const source = normalizeHex(color);
  const entry = ctbTable?.find((e) => normalizeHex(e.sourceColor) === source);

  let out = source;
  if (entry && entry.outputColor.toUpperCase() !== 'OBJECT') {
    out = normalizeHex(entry.outputColor);
  } else if (luma(source) > 215) {
    out = '#111827';
  }
  if (monochrome) out = '#000000';
  if (entry?.grayscale && !monochrome) {
    const l = luma(out);
    out = rgbToHex(l, l, l);
  }

  if (entry) {
    const screen = Math.min(100, Math.max(0, entry.screening)) / 100;
    if (screen < 1) {
      const [r, g, b] = hexToRgb(out);
      out = rgbToHex(255 - (255 - r) * screen, 255 - (255 - g) * screen, 255 - (255 - b) * screen);
    }
  }

  return {
    color: out,
    lineweight: entry && entry.lineweightMm >= 0 ? entry.lineweightMm : lineweight,
  };
}

interface PlotContext extends SheetPlotColorContext {
  doc: CadDocument;
}

function plotContext(doc: CadDocument, layout: LayoutConfig): PlotContext {
  return {
    doc,
    ...buildSheetPlotColorContext(doc, layout),
  };
}

export function resolveStbStyle(
  color: string,
  lineweight: number,
  namedStyleName: string | undefined,
  stbTable?: NamedPlotStyleEntry[],
  monochrome = false,
): { color: string; lineweight: number; matched: boolean } {
  const source = normalizeHex(color);
  const entry = namedStyleName
    ? stbTable?.find((s) => s.name.toLowerCase() === namedStyleName.toLowerCase())
    : undefined;
  let out = source;
  if (entry && entry.outputColor.toUpperCase() !== 'OBJECT') {
    out = normalizeHex(entry.outputColor);
  } else if (luma(source) > 215) {
    out = '#111827';
  }
  if (monochrome) out = '#000000';
  if (entry?.grayscale && !monochrome) {
    const l = luma(out);
    out = rgbToHex(l, l, l);
  }
  if (entry) {
    const screen = Math.min(100, Math.max(0, entry.screening)) / 100;
    if (screen < 1) {
      const [r, g, b] = hexToRgb(out);
      out = rgbToHex(255 - (255 - r) * screen, 255 - (255 - g) * screen, 255 - (255 - b) * screen);
    }
  }
  return {
    color: out,
    lineweight: entry && entry.lineweightMm >= 0 ? entry.lineweightMm : lineweight,
    matched: Boolean(entry),
  };
}

// ---------- PDF PRIMITIVES ----------

function n(v: number): string {
  return Number.isFinite(v) ? Number(v.toFixed(3)).toString() : '0';
}

/** Characters outside Latin-1 that exist in WinAnsiEncoding */
const WIN_ANSI: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89,
  'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

function winAnsiCodeOf(ch: string): number | null {
  if (WIN_ANSI[ch] !== undefined) return WIN_ANSI[ch];
  const cp = ch.codePointAt(0)!;
  if (cp >= 0x20 && cp <= 0x7e) return cp;
  if (cp >= 0xa0 && cp <= 0xff) return cp;
  return null;
}

function pdfEscapeSingleByte(code: number): string {
  if (code === 0x5c || code === 0x28 || code === 0x29) return `\\${String.fromCharCode(code)}`;
  if (code >= 0x20 && code <= 0x7e) return String.fromCharCode(code);
  return `\\${code.toString(8).padStart(3, '0')}`;
}

/** ASCII-only PDF literal string content (WinAnsiEncoding via octal escapes) */
function pdfEscapeWinAnsi(str: string): string {
  let out = '';
  for (const ch of str) {
    const code = winAnsiCodeOf(ch);
    if (code !== null) out += pdfEscapeSingleByte(code);
  }
  return out;
}

function winAnsiAdvanceEm(str: string, bold = false): number {
  return helveticaAdvanceEm(str, bold);
}

const LIGATURE_EXPANSIONS: Record<string, string> = {
  'ﬁ': 'fi',
  'ﬂ': 'fl',
  'ﬀ': 'ff',
  'ﬃ': 'ffi',
  'ﬄ': 'ffl',
  'ﬅ': 'st',
  'ﬆ': 'st',
};

function isCombiningMark(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    isNonSpacingOverlayMark(cp)
  );
}

/** Group base codepoints with any immediately following combining marks (Latin, Greek, Hebrew niqqud, Arabic harakat, Indic combining matras/virama/pulli). */
function splitGraphemeClusters(str: string): string[] {
  const cps = Array.from(str.replace(/\t/g, '    '));
  const clusters: string[] = [];
  for (const ch of cps) {
    if (isCombiningMark(ch) && clusters.length > 0 && !/^\s$/.test(clusters[clusters.length - 1]) && !isZeroWidthFormatChar(clusters[clusters.length - 1])) {
      clusters[clusters.length - 1] += ch;
    } else {
      clusters.push(ch);
    }
  }
  return clusters;
}

/** Split two-part Bengali/Tamil dependent vowels into `[preBaseChar, postBaseChar]` for visual shaping (matching NFD canonically!). */
const INDIC_SPLIT_VOWELS: Record<number, readonly [string, string]> = {
  0x09cb: ['\u09c7', '\u09be'], // Bengali ো = ে + া
  0x09cc: ['\u09c7', '\u09d7'], // Bengali ৌ = ে + ৗ
  0x0bca: ['\u0bc6', '\u0bbe'], // Tamil ொ = ெ + ா
  0x0bcb: ['\u0bc7', '\u0bbe'], // Tamil ோ = ே + ா
  0x0bcc: ['\u0bc6', '\u0bd7'], // Tamil ௌ = ெ + ௗ (canonical NFD match!)
};

/** Measure exact visual advance width in em units for any Unicode string rendered by `textOp`. */
export function measurePdfTextEm(text: string, bold = false): number {
  const visibleClusters = splitGraphemeClusters(text).filter((cl) => !(cl.length === 1 && isZeroWidthFormatChar(cl)));
  let total = 0;
  for (let i = 0; i < visibleClusters.length; i++) {
    const cl = visibleClusters[i];
    const cps = Array.from(cl);
    const baseCh = cps[0] ?? '';
    const baseCp = baseCh.codePointAt(0) ?? 0;
    if (INDIC_SPLIT_VOWELS[baseCp]) {
      const [preV, postV] = INDIC_SPLIT_VOWELS[baseCp];
      total += (getVectorStrokeGlyph(preV)?.w ?? 0.35) + (getVectorStrokeGlyph(postV)?.w ?? 0.25);
      continue;
    }
    if (cl.length === 1 && winAnsiCodeOf(cl) !== null) {
      total += helveticaAdvanceEm(cl, bold);
    } else if (LIGATURE_EXPANSIONS[cl]) {
      total += helveticaAdvanceEm(LIGATURE_EXPANSIONS[cl], bold);
    } else if (PDF_SYMBOL_MAP[cl]) {
      total += PDF_SYMBOL_MAP[cl].width * SYMBOL_RUN_SCALE;
    } else {
      const grk = decomposeAccentedGreek(cl) ?? (cl.length > 1 ? decomposeAccentedGreek(cl.normalize('NFC')) : null);
      if (grk && PDF_SYMBOL_MAP[grk.base]) {
        total += PDF_SYMBOL_MAP[grk.base].width * SYMBOL_RUN_SCALE;
      } else {
        if (baseCp >= 0x0600 && baseCp <= 0x06ff) {
          // Use stripped base letters of adjacent clusters so combining harakat never disturb Arabic contextual joining width!
          const prevBase = i > 0 ? (Array.from(visibleClusters[i - 1])[0] ?? '') : '';
          const nextBase = i + 1 < visibleClusters.length ? (Array.from(visibleClusters[i + 1])[0] ?? '') : '';
          const connectRight = prevBase !== '' && isArabicDualConnecting(prevBase) && isArabicRightConnecting(baseCh);
          const connectLeft = nextBase !== '' && isArabicDualConnecting(baseCh) && isArabicRightConnecting(nextBase);
          const ag = getArabicStrokeGlyph(baseCh, connectRight, connectLeft);
          total += ag ? ag.w : 0.48;
          continue;
        }
        const g = getVectorStrokeGlyph(baseCh);
        if (g) {
          total += g.w;
        } else if (classifyCjkPdfFont(baseCh, cl)) {
          total += CJK_RUN_SCALE;
        } else {
          const diac = decomposeLatinDiacritic(cl, (c) => helveticaAdvanceEm(c, bold));
          if (diac) total += helveticaAdvanceEm(diac.base, bold);
          else total += 0.6;
        }
      }
    }
  }
  return total;
}

// ---------- GENUINE UAX #9 BIDIRECTIONAL ALGORITHM (Unicode 17.0.0: P2/P3, BD9/BD13, X1-X10, W1-W7, N0/BD16, N1-N2, I1-I2, L1, L2, L4) ----------

type Uax9Class = Uax9BidiClass;

const { open: BIDI_PAIR_OPEN, close: BIDI_PAIR_CLOSE, mirror: BIDI_MIRROR_GLYPH } = getUax9BracketAndMirrorMaps();

function bidiBracketMatches(expectedClose: string, closeCh: string): boolean {
  if (expectedClose === closeCh) return true;
  // Canonical equivalence between U+2329/U+232A and U+3008/U+3009 per UAX #9 BD16
  return (expectedClose === '\u232a' && closeCh === '\u3009') || (expectedClose === '\u3009' && closeCh === '\u232a');
}

function classifyUax9Cluster(cl: string): Uax9Class {
  if (!cl) return 'BN';
  const ch = Array.from(cl)[0] ?? '';
  const cp = ch.codePointAt(0) ?? 0;
  return classifyUax9CodePoint(cp);
}

function findFirstStrongDir(types: readonly Uax9Class[], start: number, end: number): 0 | 1 {
  let isolateDepth = 0;
  for (let i = start; i < end; i++) {
    const t = types[i];
    if (t === 'LRI' || t === 'RLI' || t === 'FSI') {
      isolateDepth++;
      continue;
    }
    if (t === 'PDI') {
      if (isolateDepth > 0) isolateDepth--;
      continue;
    }
    if (isolateDepth > 0) continue;
    if (t === 'L') return 0;
    if (t === 'R' || t === 'AL') return 1;
  }
  return 0;
}

export function resolveUax9Bidi(
  clusters: readonly string[],
  forcedBaseLevel?: 0 | 1,
): {
  baseLevel: 0 | 1;
  levels: number[];
  mirrored: Array<string | undefined>;
  visualOrder: number[];
} {
  const n = clusters.length;
  const origTypes: Uax9Class[] = clusters.map(classifyUax9Cluster);

  // P2 / P3: Paragraph embedding level from first strong character outside isolates (or explicit override)
  const baseLevel: 0 | 1 = forcedBaseLevel !== undefined ? forcedBaseLevel : findFirstStrongDir(origTypes, 0, n);

  // BD9: Precompute matching PDI for each isolate initiator (LRI/RLI/FSI) and vice versa
  const matchingPdi: number[] = new Array(n).fill(-1);
  const matchingInitiator: number[] = new Array(n).fill(-1);
  const isoStack: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = origTypes[i];
    if (t === 'LRI' || t === 'RLI' || t === 'FSI') {
      isoStack.push(i);
    } else if (t === 'PDI' && isoStack.length > 0) {
      const initIdx = isoStack.pop()!;
      matchingPdi[initIdx] = i;
      matchingInitiator[i] = initIdx;
    }
  }

  // X1 - X8: Explicit Directional Embeddings, Overrides & Isolates (max depth 125)
  const MAX_BIDI_DEPTH = 125;
  interface DirStackEntry {
    level: number;
    override: 'N' | 'L' | 'R';
    isolate: boolean;
  }
  const dirStack: DirStackEntry[] = [{ level: baseLevel, override: 'N', isolate: false }];
  let overflowIsolateCount = 0;
  let overflowEmbeddingCount = 0;
  let validIsolateCount = 0;

  const explicitLevels: number[] = new Array(n).fill(baseLevel);
  const types: Uax9Class[] = [...origTypes];
  const removedByX9: boolean[] = new Array(n).fill(false);

  for (let i = 0; i < n; i++) {
    const t = origTypes[i];
    const cur = dirStack[dirStack.length - 1];
    if (t === 'RLE' || t === 'LRE' || t === 'RLO' || t === 'LRO') {
      explicitLevels[i] = cur.level;
      types[i] = 'BN';
      removedByX9[i] = true;
      const isRtl = t === 'RLE' || t === 'RLO';
      const nextLvl = isRtl ? ((cur.level + 1) | 1) : ((cur.level + 2) & ~1);
      if (nextLvl <= MAX_BIDI_DEPTH && overflowIsolateCount === 0 && overflowEmbeddingCount === 0) {
        dirStack.push({
          level: nextLvl,
          override: t === 'RLO' ? 'R' : t === 'LRO' ? 'L' : 'N',
          isolate: false,
        });
      } else if (overflowIsolateCount === 0) {
        overflowEmbeddingCount++;
      }
      continue;
    }
    if (t === 'PDF') {
      if (overflowIsolateCount > 0) {
        // Ignore inside overflow isolate
      } else if (overflowEmbeddingCount > 0) {
        overflowEmbeddingCount--;
      } else if (!cur.isolate && dirStack.length >= 2) {
        dirStack.pop();
      }
      explicitLevels[i] = dirStack[dirStack.length - 1].level;
      types[i] = 'BN';
      removedByX9[i] = true;
      continue;
    }
    if (t === 'B') {
      // UAX #9 X8: paragraph separator terminates all open embeddings, overrides, and isolates!
      dirStack.length = 1;
      overflowIsolateCount = 0;
      overflowEmbeddingCount = 0;
      validIsolateCount = 0;
      explicitLevels[i] = baseLevel;
      continue;
    }
    if (t === 'BN') {
      explicitLevels[i] = cur.level;
      removedByX9[i] = true;
      continue;
    }
    if (t === 'RLI' || t === 'LRI' || t === 'FSI') {
      explicitLevels[i] = cur.level;
      if (cur.override !== 'N') types[i] = cur.override;
      let isRtl = t === 'RLI';
      if (t === 'FSI') {
        const endIdx = matchingPdi[i] !== -1 ? matchingPdi[i] : n;
        isRtl = findFirstStrongDir(origTypes, i + 1, endIdx) === 1;
      }
      const nextLvl = isRtl ? ((cur.level + 1) | 1) : ((cur.level + 2) & ~1);
      if (nextLvl <= MAX_BIDI_DEPTH && overflowIsolateCount === 0 && overflowEmbeddingCount === 0) {
        validIsolateCount++;
        dirStack.push({ level: nextLvl, override: 'N', isolate: true });
      } else {
        overflowIsolateCount++;
      }
      continue;
    }
    if (t === 'PDI') {
      if (overflowIsolateCount > 0) {
        overflowIsolateCount--;
      } else if (validIsolateCount > 0) {
        overflowEmbeddingCount = 0;
        while (dirStack.length > 1 && !dirStack[dirStack.length - 1].isolate) {
          dirStack.pop();
        }
        if (dirStack.length > 1) dirStack.pop();
        validIsolateCount--;
      }
      const poppedCur = dirStack[dirStack.length - 1];
      explicitLevels[i] = poppedCur.level;
      if (poppedCur.override !== 'N') types[i] = poppedCur.override;
      continue;
    }
    explicitLevels[i] = cur.level;
    if (cur.override !== 'N') {
      types[i] = cur.override;
    }
  }

  // X9 / BD7 / BD13 / X10: Build maximal level runs over non-X9-removed chars, then chain into Isolating Run Sequences!
  const active: number[] = [];
  const posInActive = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!removedByX9[i]) {
      posInActive[i] = active.length;
      active.push(i);
    }
  }

  interface LevelRun {
    level: number;
    indices: number[];
  }
  const levelRuns: LevelRun[] = [];
  const runByFirstChar = new Map<number, number>();
  for (let a = 0; a < active.length; ) {
    const runLevel = explicitLevels[active[a]];
    const runIndices: number[] = [active[a]];
    let b = a + 1;
    while (b < active.length && explicitLevels[active[b]] === runLevel) {
      runIndices.push(active[b]);
      b++;
    }
    runByFirstChar.set(runIndices[0], levelRuns.length);
    levelRuns.push({ level: runLevel, indices: runIndices });
    a = b;
  }

  const isIsoInit = (t: Uax9Class) => t === 'LRI' || t === 'RLI' || t === 'FSI';
  const isNi = (t: Uax9Class) => t === 'B' || t === 'S' || t === 'WS' || t === 'ON' || t === 'LRI' || t === 'RLI' || t === 'FSI' || t === 'PDI';
  const strongForN = (t: Uax9Class): 'L' | 'R' | null => {
    if (t === 'L') return 'L';
    if (t === 'R' || t === 'EN' || t === 'AN') return 'R';
    return null;
  };

  const levels: number[] = [...explicitLevels];

  for (let rIdx = 0; rIdx < levelRuns.length; rIdx++) {
    const firstChar = levelRuns[rIdx].indices[0];
    if (origTypes[firstChar] === 'PDI' && matchingInitiator[firstChar] !== -1) {
      // Belongs to an earlier isolating run sequence started by its matching initiator
      continue;
    }
    const seqIndices: number[] = [...levelRuns[rIdx].indices];
    let curRun = levelRuns[rIdx];
    while (true) {
      const lastChar = curRun.indices[curRun.indices.length - 1];
      if (isIsoInit(origTypes[lastChar]) && matchingPdi[lastChar] !== -1) {
        const nextRunIdx = runByFirstChar.get(matchingPdi[lastChar]);
        if (nextRunIdx !== undefined && levelRuns[nextRunIdx].level === curRun.level) {
          curRun = levelRuns[nextRunIdx];
          seqIndices.push(...curRun.indices);
          continue;
        }
      }
      break;
    }

    const m = seqIndices.length;
    const seqLevel = explicitLevels[seqIndices[0]];
    const firstActPos = posInActive[seqIndices[0]];
    const prevLvl = firstActPos > 0 ? explicitLevels[active[firstActPos - 1]] : baseLevel;
    const seqLast = seqIndices[m - 1];
    const lastActPos = posInActive[seqLast];
    const nextLvl =
      isIsoInit(origTypes[seqLast]) && matchingPdi[seqLast] === -1
        ? baseLevel
        : lastActPos + 1 < active.length
          ? explicitLevels[active[lastActPos + 1]]
          : baseLevel;
    const sos: 'L' | 'R' = (Math.max(prevLvl, seqLevel) & 1) === 1 ? 'R' : 'L';
    const eos: 'L' | 'R' = (Math.max(nextLvl, seqLevel) & 1) === 1 ? 'R' : 'L';
    const eDir: 'L' | 'R' = (seqLevel & 1) === 1 ? 'R' : 'L';
    const oDir: 'L' | 'R' = (seqLevel & 1) === 1 ? 'L' : 'R';

    // W1: NSM adopts preceding character's type (or ON after isolate initiator/PDI, or sos at start)
    for (let p = 0; p < m; p++) {
      const idx = seqIndices[p];
      if (types[idx] !== 'NSM') continue;
      if (p === 0) {
        types[idx] = sos;
      } else {
        const prevIdx = seqIndices[p - 1];
        const prevType = types[prevIdx];
        if (isIsoInit(prevType) || prevType === 'PDI') {
          types[idx] = 'ON';
        } else {
          types[idx] = prevType;
        }
      }
    }
    // W2: EN becomes AN when preceded by strong AL
    let lastStrongW2: 'L' | 'R' | 'AL' = sos;
    for (let p = 0; p < m; p++) {
      const idx = seqIndices[p];
      if (types[idx] === 'L' || types[idx] === 'R' || types[idx] === 'AL') {
        lastStrongW2 = types[idx] as 'L' | 'R' | 'AL';
      } else if (types[idx] === 'EN' && lastStrongW2 === 'AL') {
        types[idx] = 'AN';
      }
    }
    // W3: AL becomes R
    for (let p = 0; p < m; p++) {
      const idx = seqIndices[p];
      if (types[idx] === 'AL') types[idx] = 'R';
    }
    // W4: Single ES between EN..EN -> EN; single CS between EN..EN -> EN or AN..AN -> AN
    for (let p = 1; p < m - 1; p++) {
      const idx = seqIndices[p];
      const pType = types[seqIndices[p - 1]];
      const nType = types[seqIndices[p + 1]];
      if (types[idx] === 'ES' && pType === 'EN' && nType === 'EN') {
        types[idx] = 'EN';
      } else if (types[idx] === 'CS') {
        if (pType === 'EN' && nType === 'EN') types[idx] = 'EN';
        else if (pType === 'AN' && nType === 'AN') types[idx] = 'AN';
      }
    }
    // W5: Sequence of ET adjacent to EN -> EN
    for (let p = 0; p < m; p++) {
      if (types[seqIndices[p]] !== 'ET') continue;
      let q = p;
      while (q < m && types[seqIndices[q]] === 'ET') q++;
      const adjEn = (p > 0 && types[seqIndices[p - 1]] === 'EN') || (q < m && types[seqIndices[q]] === 'EN');
      if (adjEn) {
        for (let k = p; k < q; k++) types[seqIndices[k]] = 'EN';
      }
      p = q - 1;
    }
    // W6: Remaining ES, ET, CS -> ON
    for (let p = 0; p < m; p++) {
      const idx = seqIndices[p];
      if (types[idx] === 'ES' || types[idx] === 'ET' || types[idx] === 'CS') types[idx] = 'ON';
    }
    // W7: EN preceded by strong L (or sos=L) -> L
    let lastStrongW7: 'L' | 'R' = sos;
    for (let p = 0; p < m; p++) {
      const idx = seqIndices[p];
      if (types[idx] === 'L' || types[idx] === 'R') {
        lastStrongW7 = types[idx] as 'L' | 'R';
      } else if (types[idx] === 'EN' && lastStrongW7 === 'L') {
        types[idx] = 'L';
      }
    }

    // N0 (BD16): Paired bracket resolution within isolating run sequence (with canonical U+2329/U+3008 equivalence)
    const bStack: Array<{ seqPos: number; expectedClose: string }> = [];
    const pairs: Array<[number, number]> = [];
    for (let p = 0; p < m; p++) {
      const idx = seqIndices[p];
      if (types[idx] !== 'ON') continue;
      const ch = clusters[idx];
      if (BIDI_PAIR_OPEN[ch]) {
        if (bStack.length >= 63) break;
        bStack.push({ seqPos: p, expectedClose: BIDI_PAIR_OPEN[ch] });
      } else if (BIDI_PAIR_CLOSE[ch]) {
        for (let s = bStack.length - 1; s >= 0; s--) {
          if (bidiBracketMatches(bStack[s].expectedClose, ch)) {
            pairs.push([bStack[s].seqPos, p]);
            bStack.length = s;
            break;
          }
        }
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    for (const [openPos, closePos] of pairs) {
      let foundE = false;
      let foundO = false;
      for (let k = openPos + 1; k < closePos; k++) {
        const s = strongForN(types[seqIndices[k]]);
        if (s === eDir) { foundE = true; break; }
        if (s === oDir) foundO = true;
      }
      let resolvedDir: 'L' | 'R' | null = null;
      if (foundE) {
        resolvedDir = eDir;
      } else if (foundO) {
        let ctxDir: 'L' | 'R' = sos;
        for (let q = openPos - 1; q >= 0; q--) {
          const s = strongForN(types[seqIndices[q]]);
          if (s) { ctxDir = s; break; }
        }
        resolvedDir = ctxDir;
      }
      if (resolvedDir) {
        types[seqIndices[openPos]] = resolvedDir;
        types[seqIndices[closePos]] = resolvedDir;
        for (const bp of [openPos, closePos]) {
          for (let q = bp + 1; q < m && origTypes[seqIndices[q]] === 'NSM'; q++) {
            types[seqIndices[q]] = resolvedDir;
          }
        }
      }
    }

    // N1 / N2: Resolve remaining neutral/isolate runs (WS, ON, LRI, RLI, FSI, PDI)
    for (let p = 0; p < m; p++) {
      if (!isNi(types[seqIndices[p]])) continue;
      let q = p;
      while (q < m && isNi(types[seqIndices[q]])) q++;
      let prevS: 'L' | 'R' = sos;
      for (let k = p - 1; k >= 0; k--) {
        const s = strongForN(types[seqIndices[k]]);
        if (s) { prevS = s; break; }
      }
      let nextS: 'L' | 'R' = eos;
      for (let k = q; k < m; k++) {
        const s = strongForN(types[seqIndices[k]]);
        if (s) { nextS = s; break; }
      }
      const fill: 'L' | 'R' = prevS === nextS ? prevS : eDir;
      for (let k = p; k < q; k++) types[seqIndices[k]] = fill;
      p = q - 1;
    }

    // I1 / I2: Implicit embedding levels relative to seqLevel
    const seqIsEven = (seqLevel & 1) === 0;
    for (let p = 0; p < m; p++) {
      const idx = seqIndices[p];
      const t = types[idx];
      if (seqIsEven) {
        if (t === 'R') levels[idx] = seqLevel + 1;
        else if (t === 'EN' || t === 'AN') levels[idx] = seqLevel + 2;
        else levels[idx] = seqLevel;
      } else {
        if (t === 'L' || t === 'EN' || t === 'AN') levels[idx] = seqLevel + 1;
        else levels[idx] = seqLevel;
      }
    }
  }

  // L1: Reset segment/paragraph separators (S/B) and any preceding WS/isolates/X9-removed chars, plus trailing end-of-line sequence, to baseLevel
  const isL1Resettable = (ot: Uax9Class) =>
    ot === 'WS' || ot === 'BN' ||
    ot === 'LRE' || ot === 'RLE' || ot === 'LRO' || ot === 'RLO' || ot === 'PDF' ||
    ot === 'LRI' || ot === 'RLI' || ot === 'FSI' || ot === 'PDI';
  for (let i = 0; i < n; i++) {
    if (origTypes[i] === 'S' || origTypes[i] === 'B') {
      levels[i] = baseLevel;
      for (let j = i - 1; j >= 0 && isL1Resettable(origTypes[j]); j--) {
        levels[j] = baseLevel;
      }
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    if (isL1Resettable(origTypes[i])) {
      levels[i] = baseLevel;
    } else {
      break;
    }
  }

  // L2: Visual reordering across all non-X9-removed characters (keeping RLM/LRM/ALM/isolates during L2 so boundaries never collapse!)
  const visualOrder: number[] = [...active];
  if (visualOrder.length > 1) {
    let maxLevel = 0;
    for (const idx of visualOrder) {
      if (levels[idx] > maxLevel) maxLevel = levels[idx];
    }
    for (let lvl = maxLevel; lvl >= 1; lvl--) {
      let sIdx = 0;
      while (sIdx < visualOrder.length) {
        if (levels[visualOrder[sIdx]] < lvl) {
          sIdx++;
          continue;
        }
        let eIdx = sIdx;
        while (eIdx < visualOrder.length && levels[visualOrder[eIdx]] >= lvl) eIdx++;
        for (let a = sIdx, b = eIdx - 1; a < b; a++, b--) {
          const tmp = visualOrder[a];
          visualOrder[a] = visualOrder[b];
          visualOrder[b] = tmp;
        }
        sIdx = eIdx;
      }
    }
  }

  // L4: Mirror paired brackets/inequalities at odd embedding levels
  const mirrored: Array<string | undefined> = clusters.map((cl, i) =>
    (levels[i] & 1) === 1 && BIDI_MIRROR_GLYPH[cl] ? BIDI_MIRROR_GLYPH[cl] : undefined,
  );

  return { baseLevel, levels, mirrored, visualOrder };
}

function colorOps(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  const s = `${n(r / 255)} ${n(g / 255)} ${n(b / 255)}`;
  return `${s} RG ${s} rg`;
}

function pathOps(pts: readonly Point2D[]): string {
  return pts.map((p, i) => `${n(p.x)} ${n(p.y)} ${i === 0 ? 'm' : 'l'}`).join(' ');
}

/** Split the actual plotted chords so a PDF reader importing paths without
 * clipping support cannot restore the line through the DIMARC text. */
function outsideArcLabel(points: Point2D[], box: Point2D[]): Point2D[][] {
  const paths: Point2D[][] = [];
  let path = [points[0]];
  const distinct = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y) > 1e-6;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const [inside] = clipSegmentToPolygons(a, b, [box]);
    if (!inside) {
      path.push(b);
      continue;
    }
    if (distinct(a, inside.p1)) path.push(inside.p1);
    if (path.length > 1) paths.push(path);
    path = distinct(inside.p2, b) ? [inside.p2, b] : [b];
  }
  if (path.length > 1) paths.push(path);
  return paths;
}

function textOp(
  rawText: string,
  x: number,
  y: number,
  fontPt: number,
  bold = false,
  rotRad = 0,
  widthFactor = 1,
  obliqueDeg = 0,
  frame?: { widthPt: number; align: 'left' | 'center' | 'right' },
  fontFamily: 'sans' | 'serif' | 'mono' = 'sans',
  italic = false,
  fontResource?: string,
): string {
  if (!rawText) return '';
  const text = rawText.replace(/\t/g, '    ');
  const c = Math.cos(rotRad);
  const s = Math.sin(rotRad);
  let wf = Number.isFinite(widthFactor) && widthFactor > 0 ? widthFactor : 1;
  const sh = Math.abs(obliqueDeg) > 1e-3 ? Math.tan((Math.max(-85, Math.min(85, obliqueDeg)) * Math.PI) / 180) : 0;
  // Compose rotation R(rotRad) * shear([1, sh; 0, 1]) in PDF user space (Y-up):
  // [a b c d e f] = [c, s, c*sh - s, s*sh + c, x, y]
  const mC = c * sh - s;
  const mD = s * sh + c;
  const baseFont = fontResource ?? (bold ? 'F2' : 'F1');
  const advFn = (ch: string) => pdfFontAdvanceEm(ch, fontFamily, bold, italic);
  const fitToFrame = (advanceEm: number) => {
    if (!frame || frame.widthPt <= 0 || advanceEm <= 0) return;
    const advancePt = advanceEm * fontPt;
    wf = Math.min(wf, frame.widthPt / advancePt);
    const offset = frame.align === 'center' ? -advancePt * wf / 2 : frame.align === 'right' ? -advancePt * wf : 0;
    x += offset * c;
    y += offset * s;
  };

  // Fast path: pure WinAnsi string (no combining marks, no non-WinAnsi chars) -> single clean Type1 BT..ET block
  let allWinAnsi = true;
  for (const ch of text) {
    if (winAnsiCodeOf(ch) === null) {
      allWinAnsi = false;
      break;
    }
  }
  if (allWinAnsi) {
    if (frame) fitToFrame(pdfFontAdvanceEm(text, fontFamily, bold, italic));
    const squeeze = Math.abs(wf - 1) > 1e-3;
    return (
      `BT /${baseFont} ${n(fontPt)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
      `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(x)} ${n(y)} Tm (${pdfEscapeWinAnsi(text)}) Tj ${squeeze ? '100 Tz ' : ''}ET`
    );
  }

  // Full Unicode path (zero '?' replacement, zero PDFium drops, zero overlap!):
  // - WinAnsi runs -> Helvetica (/F1 or /F2) with exact Adobe AFM advance widths
  // - Greek / math / arrows -> PDF Standard Symbol (/F3), per-char /ActualText so MuPDF & PDFium match 100%
  // - Accented Modern Greek -> Symbol (/F3) base + vector tonos/dialytika overlays + /ActualText
  // - Cyrillic, Hebrew (RTL), Arabic (RTL + contextual joins), Thai (all 44 distinct consonants),
  //   Devanagari, Armenian, Georgian, CAD/GD&T symbols, distinct emoji -> vector strokes + scaled 3 Tr (.) anchor + /ActualText
  // - Extended Latin diacritics (Ł, ą, ě, ğ, ő, ț, ệ…) & ligatures (ﬁ…) -> WinAnsi base + vector overlays + /ActualText
  // - CJK -> local-word-scoped Adobe CIDFont (/F4 MS-Gothic Japan1, /F5 STSong-Light GB1, /F6 MalgunGothic Korea1) + /ActualText
  type RunKind = 'winansi' | 'symbol' | 'greek-diacritic' | 'stroke' | 'cjk' | 'diacritic';
  interface Run {
    kind: RunKind;
    raw: string;
    clusters?: string[];
    visualOverride?: string;
    mapped?: string;
    symbolCodes?: number[];
    symbolWidth?: number;
    cjkFont?: 'F4' | 'F5' | 'F6';
    overlays?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
    diacParts?: Array<{ kind: 'plain'; text: string } | { kind: 'diac'; raw: string; base: string }>;
    isRtl?: boolean;
    bidiLevel: number;
    lastOrigIdx: number;
  }

  const allClusters = splitGraphemeClusters(text);
  const hasAnyRtl = allClusters.some((cl) => {
    const ch = Array.from(cl)[0] ?? '';
    const cp = ch.codePointAt(0) ?? 0;
    const cls = classifyUax9CodePoint(cp);
    return (
      cls === 'R' ||
      cls === 'AL' ||
      cls === 'AN' ||
      cls === 'RLE' ||
      cls === 'RLO' ||
      cls === 'RLI' ||
      cls === 'LRE' ||
      cls === 'LRO' ||
      cls === 'LRI' ||
      cls === 'FSI'
    );
  });

  // Resolve full UAX #9 BiDi levels, L2 visual order & L4 mirroring BEFORE stripping invisible BiDi controls (ALM/RLM/LRM/isolates)!
  const bidiRes = hasAnyRtl ? resolveUax9Bidi(allClusters) : null;
  const orderedIndices: number[] = bidiRes ? bidiRes.visualOrder : allClusters.map((_, i) => i);

  interface VisCluster {
    cl: string;
    level: number;
    mirrored?: string;
    origIdx: number;
  }
  const visClusters: VisCluster[] = [];
  for (const idx of orderedIndices) {
    const cl = allClusters[idx];
    if (cl.length === 1 && isZeroWidthFormatChar(cl)) continue;
    visClusters.push({
      cl,
      level: bidiRes ? bidiRes.levels[idx] : 0,
      mirrored: bidiRes?.mirrored[idx],
      origIdx: idx,
    });
  }
  if (visClusters.length === 0) return '';

  // Precompute contiguous CJK token around each cluster so mixed strings like `简体中文 … ひらがな`
  // keep `简体中文` on `/F5` (GB1) and `ひらがな` on `/F4` (Japan1), while `日本語の図面` stays `/F4`!
  const isCjkCluster = (cl: string) => cl.length === 1 && classifyCjkPdfFont(cl, '') !== null;
  const cjkLocalTokens: string[] = new Array(visClusters.length).fill('');
  for (let i = 0; i < visClusters.length; ) {
    if (!isCjkCluster(visClusters[i].cl)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < visClusters.length && isCjkCluster(visClusters[j].cl)) j++;
    const token = visClusters.slice(i, j).map((v) => v.cl).join('');
    for (let k = i; k < j; k++) cjkLocalTokens[k] = token;
    i = j;
  }

  const isNonRtlStrokeCluster = (cl: string): boolean => {
    const baseCh = Array.from(cl)[0] ?? '';
    if (cl.length === 1 && (winAnsiCodeOf(cl) !== null || LIGATURE_EXPANSIONS[cl] || PDF_SYMBOL_MAP[cl] || decomposeAccentedGreek(cl))) {
      return false;
    }
    return getVectorStrokeGlyph(baseCh) !== null && !isRtlChar(baseCh);
  };

  const runs: Run[] = [];
  const pushRun = (
    kind: RunKind,
    raw: string,
    bidiLevel: number,
    origIdx: number,
    extra?: {
      visualOverride?: string;
      mapped?: string;
      symbolCode?: number;
      symbolWidth?: number;
      cjkFont?: 'F4' | 'F5' | 'F6';
      overlays?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
      isRtl?: boolean;
      noMerge?: boolean;
    },
  ) => {
    const prev = runs[runs.length - 1];
    const isOddLevel = (bidiLevel & 1) === 1;
    const contiguousLtr = !hasAnyRtl || origIdx === (prev?.lastOrigIdx ?? -2) + 1;
    const contiguousRtl = origIdx === (prev?.lastOrigIdx ?? -2) - 1;
    const paintedWinAnsi = kind === 'winansi' ? (extra?.visualOverride ?? raw) : raw;
    const canMerge =
      !extra?.noMerge &&
      prev &&
      prev.kind === kind &&
      kind !== 'diacritic' &&
      kind !== 'greek-diacritic' &&
      // visClusters is already in exact visual left-to-right order with L4 mirroring applied,
      // so adjacent WinAnsi glyphs (e.g. `A321B`, `CBA`, `(ABC-123)`) can merge cleanly into one multi-char Tj!
      (kind === 'winansi'
        ? true
        : !extra?.visualOverride &&
          !prev.visualOverride &&
          prev.bidiLevel === bidiLevel &&
          (kind !== 'cjk' || (!isOddLevel && prev.cjkFont === extra?.cjkFont && contiguousLtr)) &&
          (kind !== 'symbol' || (!isOddLevel && contiguousLtr)) &&
          (kind !== 'stroke' ||
            (Boolean(prev.isRtl) === Boolean(extra?.isRtl) &&
              (extra?.isRtl ? contiguousRtl : contiguousLtr))));
    if (canMerge) {
      prev.raw += kind === 'winansi' ? paintedWinAnsi : raw;
      if (prev.clusters) prev.clusters.push(raw);
      if (extra?.mapped !== undefined) prev.mapped = (prev.mapped ?? '') + extra.mapped;
      if (kind === 'symbol' && extra?.symbolCode !== undefined) {
        prev.symbolCodes = [...(prev.symbolCodes ?? []), extra.symbolCode];
        prev.symbolWidth = (prev.symbolWidth ?? 0) + (extra.symbolWidth ?? 0);
      }
      prev.lastOrigIdx = origIdx;
    } else {
      runs.push({
        kind,
        raw: kind === 'winansi' ? paintedWinAnsi : raw,
        ...(kind === 'stroke' ? { clusters: [raw] } : {}),
        ...(kind !== 'winansi' && extra?.visualOverride ? { visualOverride: extra.visualOverride } : {}),
        ...(extra?.mapped !== undefined ? { mapped: extra.mapped } : {}),
        ...(kind === 'symbol' && extra?.symbolCode !== undefined
          ? { symbolCodes: [extra.symbolCode], symbolWidth: extra.symbolWidth ?? 0 }
          : {}),
        ...(extra?.cjkFont ? { cjkFont: extra.cjkFont } : {}),
        ...(extra?.overlays ? { overlays: extra.overlays } : {}),
        ...(extra?.isRtl !== undefined ? { isRtl: extra.isRtl } : {}),
        bidiLevel,
        lastOrigIdx: origIdx,
      });
    }
  };

  // Detect whether an odd-level punctuation/space cluster sits adjacent to an odd-level RTL stroke cluster
  // (e.g. `שלום!`, `(אבג)`, `(نص)`, `אבג, דהו.`, `‹אבג›`) so the entire RTL phrase stays one unified stroke run!
  const isOddRtlStrokeAt = (idx: number, lvl: number): boolean => {
    if (idx < 0 || idx >= visClusters.length) return false;
    const vc = visClusters[idx];
    if (vc.level !== lvl || (vc.level & 1) !== 1) return false;
    const ch0 = Array.from(vc.cl)[0] ?? '';
    return isRtlChar(ch0);
  };
  const touchesOddRtlStroke = (idx: number, lvl: number): boolean => {
    if ((lvl & 1) !== 1) return false;
    // Do NOT steal a bracket/paren that directly wraps an adjacent even-level LTR WinAnsi run (e.g. `אבג (ABC-123)`!)
    const curCh = visClusters[idx].cl;
    if (BIDI_PAIR_OPEN[curCh] || BIDI_PAIR_CLOSE[curCh]) {
      const leftAdj = idx > 0 ? visClusters[idx - 1] : null;
      const rightAdj = idx + 1 < visClusters.length ? visClusters[idx + 1] : null;
      const isEvenWinAnsi = (v: VisCluster | null) =>
        Boolean(v && (v.level & 1) === 0 && v.cl.length === 1 && winAnsiCodeOf(v.cl) !== null && v.cl !== ' ');
      if (isEvenWinAnsi(leftAdj) || isEvenWinAnsi(rightAdj)) return false;
    }
    // Scan left & right across contiguous same-level punctuation/spaces to see if anchored to an RTL stroke run
    for (let k = idx - 1; k >= 0 && visClusters[k].level === lvl; k--) {
      if (isOddRtlStrokeAt(k, lvl)) return true;
      const c0 = visClusters[k].cl;
      if (c0 !== ' ' && !getRtlPunctStrokeGlyph(c0)) break;
    }
    for (let k = idx + 1; k < visClusters.length && visClusters[k].level === lvl; k++) {
      if (isOddRtlStrokeAt(k, lvl)) return true;
      const c0 = visClusters[k].cl;
      if (c0 !== ' ' && !getRtlPunctStrokeGlyph(c0)) break;
    }
    return false;
  };

  for (let i = 0; i < visClusters.length; i++) {
    const { cl, level, mirrored, origIdx } = visClusters[i];
    const baseCh = Array.from(cl)[0] ?? '';
    const isOddLevel = (level & 1) === 1;
    // Keep inter-word spaces inside contiguous same-level stroke / symbol runs so PDFium never splits tiny runs!
    if (cl === ' ') {
      const prevRun = runs[runs.length - 1];
      let nextIdx = i + 1;
      while (nextIdx < visClusters.length && visClusters[nextIdx].cl === ' ') nextIdx++;
      if (prevRun?.kind === 'stroke' && prevRun.bidiLevel === level) {
        const nextCl = nextIdx < visClusters.length ? visClusters[nextIdx] : null;
        if (prevRun.isRtl && isOddLevel && nextCl && nextCl.level === level && (isRtlChar(Array.from(nextCl.cl)[0] ?? '') || (Boolean(getRtlPunctStrokeGlyph(nextCl.cl)) && touchesOddRtlStroke(nextIdx, level)))) {
          pushRun('stroke', cl, level, origIdx, { isRtl: true });
          continue;
        }
        if (
          !hasAnyRtl &&
          !prevRun.isRtl &&
          nextCl &&
          (isNonRtlStrokeCluster(nextCl.cl) ||
            Boolean(LIGATURE_EXPANSIONS[nextCl.cl]) ||
            Boolean(PDF_SYMBOL_MAP[nextCl.cl]))
        ) {
          pushRun('stroke', cl, level, origIdx, { isRtl: false });
          continue;
        }
      }
      if (
        prevRun?.kind === 'symbol' &&
        !isOddLevel &&
        prevRun.bidiLevel === level &&
        nextIdx < visClusters.length &&
        visClusters[nextIdx].level === level &&
        visClusters[nextIdx].cl.length === 1 &&
        Boolean(PDF_SYMBOL_MAP[visClusters[nextIdx].cl])
      ) {
        pushRun('symbol', ' ', level, origIdx, { symbolCode: 0x20, symbolWidth: 0.25 });
        continue;
      }
      pushRun('winansi', cl, level, origIdx);
      continue;
    }
    if (cl.length === 1 && winAnsiCodeOf(cl) !== null) {
      // Absorb odd-level RTL-attached punctuation (`!`, `.`, `,`, `(`, `)`, `‹`, `›`...) into the RTL stroke run
      // so `שלום!`, `(אבג)`, `אבג, דהו.` emit as one unified run (eliminating PDFium 1-char row merges!).
      if (isOddLevel && getRtlPunctStrokeGlyph(cl) && touchesOddRtlStroke(i, level)) {
        pushRun('stroke', cl, level, origIdx, { isRtl: true });
        continue;
      }
      const visualCh = mirrored && winAnsiCodeOf(mirrored) !== null ? mirrored : undefined;
      pushRun('winansi', cl, level, origIdx, {
        ...(visualCh ? { visualOverride: visualCh } : {}),
      });
    } else if (LIGATURE_EXPANSIONS[cl]) {
      pushRun('diacritic', cl, level, origIdx, { mapped: LIGATURE_EXPANSIONS[cl], overlays: [] });
    } else if (cl.length === 1 && PDF_SYMBOL_MAP[cl]) {
      const symCh = mirrored && PDF_SYMBOL_MAP[mirrored] ? mirrored : cl;
      const entry = PDF_SYMBOL_MAP[symCh] ?? PDF_SYMBOL_MAP[cl];
      pushRun('symbol', cl, level, origIdx, {
        symbolCode: entry.code,
        symbolWidth: entry.width,
        ...(mirrored && symCh !== cl ? { visualOverride: symCh, noMerge: true } : {}),
      });
    } else {
      const grk = decomposeAccentedGreek(cl) ?? (cl.length > 1 ? decomposeAccentedGreek(cl.normalize('NFC')) : null);
      if (grk) {
        pushRun('greek-diacritic', cl, level, origIdx, { mapped: grk.base, overlays: grk.overlays });
      } else if (getVectorStrokeGlyph(baseCh) || INDIC_SPLIT_VOWELS[baseCh.codePointAt(0) ?? 0]) {
        // Strictly honor UAX #9 resolved level so LRO over Hebrew/Arabic renders LTR!
        const rtl = isOddLevel;
        const prevRun = runs[runs.length - 1];
        if (!hasAnyRtl && !rtl && prevRun?.kind === 'winansi' && /^ +$/.test(prevRun.raw)) {
          runs.pop();
          pushRun('stroke', prevRun.raw, level, prevRun.lastOrigIdx, { isRtl: false });
          pushRun('stroke', cl, level, origIdx, { isRtl: false });
        } else {
          pushRun('stroke', cl, level, origIdx, { isRtl: rtl });
        }
      } else if (cl.length === 1 && classifyCjkPdfFont(cl, cjkLocalTokens[i])) {
        const cjkFont = classifyCjkPdfFont(cl, cjkLocalTokens[i])!;
        const cjkMirr = mirrored && classifyCjkPdfFont(mirrored, cjkLocalTokens[i]) ? mirrored : undefined;
        pushRun('cjk', cl, level, origIdx, {
          cjkFont,
          ...(cjkMirr && cjkMirr !== cl ? { visualOverride: cjkMirr, noMerge: true } : {}),
          ...(isOddLevel ? { noMerge: true } : {}),
        });
      } else {
        const diac = decomposeLatinDiacritic(cl, advFn);
        if (diac && Array.from(diac.base).every((bch) => winAnsiCodeOf(bch) !== null)) {
          pushRun('diacritic', cl, level, origIdx, { mapped: diac.base, overlays: diac.overlays });
        } else {
          // Last-resort clean vector glyph + realistic-scale 3 Tr anchor + /ActualText
          pushRun('stroke', cl, level, origIdx, { isRtl: isOddLevel });
        }
      }
    }
  }

  // Precompute stroke glyphs & exact advance width for each run:
  // - Devanagari/Bengali/Tamil pre-base matra reordering across full consonant+virama conjuncts (`स्थिति` -> `ि` before `स्थ`!)
  // - Bengali/Tamil two-part split vowels (`ো`, `ৌ`, `ொ`, `ோ`, `ௌ`)
  // - Zero-advance combining mark overlays (Hebrew niqqud, Arabic harakat, Devanagari/Bengali combining matras, Tamil pulli `்`, Thai marks!)
  // - Contextual Arabic joining using logical base letters (ignoring harakat!)
  interface StrokePlan {
    drawOrder: ReadonlyArray<{ w: number; s: ReadonlyArray<ReadonlyArray<readonly [number, number]>> }>;
    logicalText: string;
    width: number;
  }
  const isIndicConsonant = (cp: number): boolean =>
    (cp >= 0x0915 && cp <= 0x0939) ||
    (cp >= 0x0995 && cp <= 0x09b9) ||
    (cp >= 0x09dc && cp <= 0x09df) ||
    (cp >= 0x0b95 && cp <= 0x0bb9);
  const isIndicVirama = (cp: number): boolean => cp === 0x094d || cp === 0x09cd || cp === 0x0bcd;
  const isIndicPreBaseVowel = (cp: number): boolean =>
    cp === 0x093f || cp === 0x09bf || cp === 0x09c7 || cp === 0x09c8 || cp === 0x0bc6 || cp === 0x0bc7 || cp === 0x0bc8;

  const findIndicClusterStart = (arr: readonly string[], beforeIdx: number): number => {
    let start = beforeIdx - 1;
    if (start < 0) return beforeIdx;
    const prevBaseCp = arr[start].codePointAt(0) ?? 0;
    if (!isIndicConsonant(prevBaseCp)) return beforeIdx;
    // Walk back over preceding `Consonant + Virama` conjuncts (e.g. `स्` + `थ` before `ि` in `स्थिति`!)
    while (start > 0) {
      const prevCl = Array.from(arr[start - 1]);
      const pBase = prevCl[0]?.codePointAt(0) ?? 0;
      const pLast = prevCl[prevCl.length - 1]?.codePointAt(0) ?? 0;
      if (isIndicConsonant(pBase) && isIndicVirama(pLast)) {
        start--;
      } else {
        break;
      }
    }
    return start;
  };

  // Merge contiguous even-level WinAnsi + Latin-diacritic runs into ONE single BT object with inline
  // per-diacritic `/Span << /ActualText >> BDC (base) Tj EMC` (preserving 100% verbatim extraction in BOTH
  // MuPDF 1.28.2 — zero multi-char cursor duplication — AND PDFium 153 — zero row splits!).
  {
    const mergedRuns: Run[] = [];
    for (let i = 0; i < runs.length; ) {
      const r = runs[i];
      if ((r.kind === 'winansi' && !r.visualOverride && (r.bidiLevel & 1) === 0) || (r.kind === 'diacritic' && (r.bidiLevel & 1) === 0)) {
        let j = i;
        let hasDiac = false;
        while (
          j < runs.length &&
          runs[j].bidiLevel === r.bidiLevel &&
          ((runs[j].kind === 'winansi' && !runs[j].visualOverride) || runs[j].kind === 'diacritic')
        ) {
          if (runs[j].kind === 'diacritic') hasDiac = true;
          j++;
        }
        if (hasDiac && j - i > 1) {
          let rawCombined = '';
          let mappedCombined = '';
          const shiftedOverlays: Array<ReadonlyArray<readonly [number, number]>> = [];
          const diacParts: Array<{ kind: 'plain'; text: string } | { kind: 'diac'; raw: string; base: string }> = [];
          let xShift = 0;
          for (let k = i; k < j; k++) {
            const sub = runs[k];
            const baseSub = sub.kind === 'diacritic' ? (sub.mapped ?? sub.raw) : sub.raw;
            rawCombined += sub.raw;
            mappedCombined += baseSub;
            if (sub.kind === 'diacritic') {
              diacParts.push({ kind: 'diac', raw: sub.raw, base: baseSub });
              if (sub.overlays) {
                for (const poly of sub.overlays) {
                  shiftedOverlays.push(poly.map(([px, py]) => [Number((px + xShift).toFixed(3)), py] as const));
                }
              }
            } else {
              const prevPart = diacParts[diacParts.length - 1];
              if (prevPart && prevPart.kind === 'plain') prevPart.text += sub.raw;
              else diacParts.push({ kind: 'plain', text: sub.raw });
            }
            xShift += winAnsiAdvanceEm(baseSub, bold);
          }
          mergedRuns.push({
            kind: 'diacritic',
            raw: rawCombined,
            mapped: mappedCombined,
            overlays: shiftedOverlays,
            diacParts,
            bidiLevel: r.bidiLevel,
            lastOrigIdx: runs[j - 1].lastOrigIdx,
          });
          i = j;
          continue;
        }
      }
      mergedRuns.push(r);
      i++;
    }
    runs.length = 0;
    runs.push(...mergedRuns);
  }

  const strokePlans: Array<StrokePlan | null> = runs.map((run) => {
    if (run.kind !== 'stroke') return null;
    // For RTL stroke runs built in visual left-to-right order, restore logical cluster order for Arabic joining & /ActualText!
    const rawClusters = run.isRtl
      ? [...(run.clusters ?? splitGraphemeClusters(run.raw))].reverse()
      : (run.clusters ?? splitGraphemeClusters(run.raw));
    const logicalText = rawClusters.join('');
    const shapedClusters: string[] = [];
    for (let k = 0; k < rawClusters.length; k++) {
      const cl = rawClusters[k];
      const clCps = Array.from(cl);
      const baseCp = clCps[0]?.codePointAt(0) ?? 0;
      const trailingMarks = clCps.slice(1).join('');
      const splitPair = INDIC_SPLIT_VOWELS[baseCp];
      if (splitPair) {
        const [preV, postV] = splitPair;
        const insertAt = findIndicClusterStart(shapedClusters, shapedClusters.length);
        shapedClusters.splice(insertAt, 0, preV);
        shapedClusters.push(postV + trailingMarks);
        continue;
      }
      if (isIndicPreBaseVowel(baseCp) && shapedClusters.length > 0) {
        const insertAt = findIndicClusterStart(shapedClusters, shapedClusters.length);
        if (insertAt < shapedClusters.length) {
          shapedClusters.splice(insertAt, 0, clCps[0]);
          if (trailingMarks) {
            shapedClusters[shapedClusters.length - 1] += trailingMarks;
          }
          continue;
        }
      }
      shapedClusters.push(cl);
    }

    const glyphEntries = shapedClusters.map((cl, idx) => {
      if (cl === ' ') return { w: 0.278, s: [] as ReadonlyArray<ReadonlyArray<readonly [number, number]>> };
      const cps = Array.from(cl);
      const baseCh = cps[0] ?? '';
      const baseCp = baseCh.codePointAt(0) ?? 0;
      let baseGlyph: { w: number; s: ReadonlyArray<ReadonlyArray<readonly [number, number]>> } | null = null;
      if (baseCp >= 0x0600 && baseCp <= 0x06ff) {
        const prevBase = idx > 0 ? (Array.from(shapedClusters[idx - 1])[0] ?? '') : '';
        const nextBase = idx + 1 < shapedClusters.length ? (Array.from(shapedClusters[idx + 1])[0] ?? '') : '';
        const connectRight = prevBase !== '' && isArabicDualConnecting(prevBase) && isArabicRightConnecting(baseCh);
        const connectLeft = nextBase !== '' && isArabicDualConnecting(baseCh) && isArabicRightConnecting(nextBase);
        baseGlyph = getArabicStrokeGlyph(baseCh, connectRight, connectLeft);
      }
      if (!baseGlyph && run.isRtl && cl.length === 1) {
        const visualPunct = BIDI_MIRROR_GLYPH[baseCh] ?? baseCh;
        baseGlyph = getRtlPunctStrokeGlyph(visualPunct);
      }
      if (!baseGlyph) {
        baseGlyph =
          getVectorStrokeGlyph(baseCh) ?? {
            w: 0.60,
            s: [[[0.08, 0.04], [0.52, 0.04], [0.52, 0.68], [0.08, 0.68], [0.08, 0.04]]] as const,
          };
      }
      if (cps.length === 1) return baseGlyph;
      // Attach zero-advance combining mark strokes cleanly onto base glyph, with vertical tier stacking for Thai tone marks
      // and descender clearance under ญ (U+0E0D) / ฐ (U+0E10)!
      const mergedStrokes: Array<ReadonlyArray<readonly [number, number]>> = [...baseGlyph.s];
      const nextClusterBase = idx + 1 < shapedClusters.length ? (shapedClusters[idx + 1].codePointAt(0) ?? 0) : 0;
      let hasAboveThaiTier1 = nextClusterBase === 0x0e33; // ำ places its nikhahit ring on tier 1 above this base consonant!
      const hasThaiLowDescender = baseCp === 0x0e0d || baseCp === 0x0e0e || baseCp === 0x0e0f || baseCp === 0x0e10;
      for (let mi = 1; mi < cps.length; mi++) {
        const mcp = cps[mi].codePointAt(0) ?? 0;
        const isThaiTone = mcp >= 0x0e48 && mcp <= 0x0e4c;
        const isThaiAboveTier1 = mcp === 0x0e31 || (mcp >= 0x0e34 && mcp <= 0x0e37) || mcp === 0x0e47 || mcp === 0x0e4d || mcp === 0x0e4e;
        const isThaiBelowMark = mcp >= 0x0e38 && mcp <= 0x0e3a;
        const rawOverlay = getNonSpacingMarkStrokes(mcp, baseGlyph.w);
        if (isThaiTone && hasAboveThaiTier1) {
          // Lift Thai tone mark onto tier 2 cleanly above tier-1 vowel / ำ nikhahit (e.g. น้ำ, ที่, เครื่อง, นี้!)
          const yLift = 0.22;
          mergedStrokes.push(...rawOverlay.map((poly) => poly.map(([px, py]) => [px, Number((py + yLift).toFixed(3))] as const)));
        } else if (isThaiBelowMark && hasThaiLowDescender) {
          // Shift Thai below-vowels clearly below ญ/ฎ/ฏ/ฐ descender tails (white clearance even in bold)
          const yDrop = -0.25;
          mergedStrokes.push(...rawOverlay.map((poly) => poly.map(([px, py]) => [px, Number((py + yDrop).toFixed(3))] as const)));
        } else if (rawOverlay.length > 0) {
          mergedStrokes.push(...rawOverlay);
        }
        if (isThaiAboveTier1) hasAboveThaiTier1 = true;
      }
      return { w: baseGlyph.w, s: mergedStrokes };
    });
    const drawOrder = run.isRtl ? [...glyphEntries].reverse() : glyphEntries;
    const width = drawOrder.reduce((acc, g) => acc + g.w, 0);
    return { drawOrder, logicalText, width };
  });

  const runWidths: number[] = runs.map((run, idx) => {
    if (run.kind === 'winansi') return winAnsiAdvanceEm(run.visualOverride ?? run.raw, bold);
    if (run.kind === 'diacritic') return winAnsiAdvanceEm(run.mapped ?? run.raw, bold);
    if (run.kind === 'symbol') return (run.symbolWidth ?? PDF_SYMBOL_MAP[run.visualOverride ?? run.raw]?.width ?? 0) * SYMBOL_RUN_SCALE;
    if (run.kind === 'greek-diacritic') return (PDF_SYMBOL_MAP[run.mapped ?? 'α']?.width ?? 0) * SYMBOL_RUN_SCALE;
    if (run.kind === 'stroke') return strokePlans[idx]?.width ?? 0;
    return Array.from(run.raw).length * CJK_RUN_SCALE;
  });

  // Runs are already in exact UAX #9 L2 visual left-to-right order -> strictly increasing X offsets!
  // Emitting runs left-to-right satisfies standard PDF layout AND keeps PDFium & MuPDF rows cleanly separated!
  const runOffsetsEm: number[] = new Array(runs.length).fill(0);
  let totalEm = 0;
  for (let idx = 0; idx < runs.length; idx++) {
    runOffsetsEm[idx] = totalEm;
    totalEm += runWidths[idx];
  }
  // Fit the painted runs, including mirrored punctuation, using the advances used below.
  fitToFrame(totalEm);
  const squeeze = Math.abs(wf - 1) > 1e-3;

  // On extreme wide-span plots where fontPt < 1.5 pt (e.g. 15,000 mm fit-to-A3), PDFium merges adjacent stacked rows
  // if a row splits across multiple BT objects. Collapse multi-run non-CJK tiny lines into ONE single BT + vector paths
  // with exact LOGICAL UTF-16BE `/ActualText`!
  if (fontPt < 1.5 && runs.length > 1 && !runs.some((r) => r.kind === 'cjk')) {
    const combinedStrokeOps: string[] = [];
    let allVectorizable = true;
    const emitTinyGlyph = (ch: string, localX: number, adv: number): boolean => {
      if (ch === ' ') return true;
      const g = getTinyScaleAsciiStrokeGlyph(ch) ?? getVectorStrokeGlyph(ch);
      if (g) {
        const sx = g.w > 0 ? adv / g.w : 1;
        for (const poly of g.s) {
          if (poly.length === 1) {
            const [px, py] = poly[0];
            combinedStrokeOps.push(`${n(localX + px * sx)} ${n(py)} m ${n(localX + px * sx + 0.01)} ${n(py)} l`);
          } else if (poly.length >= 2) {
            combinedStrokeOps.push(poly.map(([px, py], pi) => `${n(localX + px * sx)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
          }
        }
        return true;
      }
      // Decompose accented WinAnsi Latin-1 characters (e.g. `é`, `ó`, `ü`, `Š`, `ç`) into base glyph + vector overlay!
      const diac = decomposeLatinDiacritic(ch, advFn);
      if (diac) {
        let bx = localX;
        for (const bch of diac.base) {
          const badv = winAnsiAdvanceEm(bch, bold);
          const bg = getTinyScaleAsciiStrokeGlyph(bch) ?? getVectorStrokeGlyph(bch);
          if (!bg) return false;
          const sx = bg.w > 0 ? badv / bg.w : 1;
          for (const poly of bg.s) {
            if (poly.length >= 2) {
              combinedStrokeOps.push(poly.map(([px, py], pi) => `${n(bx + px * sx)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
            }
          }
          bx += badv;
        }
        for (const poly of diac.overlays) {
          if (poly.length >= 2) {
            combinedStrokeOps.push(poly.map(([px, py], pi) => `${n(localX + px)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
          }
        }
        return true;
      }
      return false;
    };
    for (let rIdx = 0; rIdx < runs.length; rIdx++) {
      const run = runs[rIdx];
      const baseOff = runOffsetsEm[rIdx];
      if (run.kind === 'stroke') {
        const plan = strokePlans[rIdx]!;
        let localX = baseOff;
        for (const g of plan.drawOrder) {
          for (const poly of g.s) {
            if (poly.length === 1) {
              const [px, py] = poly[0];
              combinedStrokeOps.push(`${n(localX + px)} ${n(py)} m ${n(localX + px + 0.01)} ${n(py)} l`);
            } else if (poly.length >= 2) {
              combinedStrokeOps.push(poly.map(([px, py], pi) => `${n(localX + px)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
            }
          }
          localX += g.w;
        }
      } else if (run.kind === 'winansi' || run.kind === 'diacritic') {
        const painted = run.kind === 'diacritic' ? (run.mapped ?? run.raw) : (run.visualOverride ?? run.raw);
        let localX = baseOff;
        for (const ch of painted) {
          const adv = winAnsiAdvanceEm(ch, bold);
          if (!emitTinyGlyph(ch, localX, adv)) {
            allVectorizable = false;
            break;
          }
          localX += adv;
        }
        if (!allVectorizable) break;
        if (run.kind === 'diacritic' && run.overlays) {
          for (const poly of run.overlays) {
            if (poly.length >= 2) {
              combinedStrokeOps.push(poly.map(([px, py], pi) => `${n(baseOff + px)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
            }
          }
        }
      } else if (run.kind === 'symbol') {
        const painted = run.visualOverride ?? run.raw;
        let localX = baseOff;
        for (const ch of painted) {
          const adv = (ch === ' ' ? 0.25 : (PDF_SYMBOL_MAP[ch]?.width ?? 0.55)) * SYMBOL_RUN_SCALE;
          if (!emitTinyGlyph(ch, localX, adv)) {
            allVectorizable = false;
            break;
          }
          localX += adv;
        }
        if (!allVectorizable) break;
      } else if (run.kind === 'greek-diacritic') {
        const baseChar = run.mapped ?? 'α';
        const adv = (PDF_SYMBOL_MAP[baseChar]?.width ?? 0.55) * SYMBOL_RUN_SCALE;
        if (!emitTinyGlyph(baseChar, baseOff, adv)) {
          allVectorizable = false;
          break;
        }
        for (const poly of run.overlays ?? []) {
          if (poly.length >= 2) {
            combinedStrokeOps.push(poly.map(([px, py], pi) => `${n(baseOff + px)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
          }
        }
      } else {
        allVectorizable = false;
        break;
      }
    }
    if (allVectorizable && totalEm > 0) {
      // Preserve exact LOGICAL character order in `/ActualText` (never visual run concatenation!)
      const logicalLineText = allClusters
        .filter((cl) => !(cl.length === 1 && isZeroWidthFormatChar(cl)))
        .join('');
      const actualHex = encodePdfUtf16BeHex(logicalLineText, true);
      const a = c * fontPt * wf;
      const b = s * fontPt * wf;
      const mc = mC * fontPt;
      const md = mD * fontPt;
      const strokeW = bold ? 0.095 : 0.068;
      const anchorCount = Math.max(2, Math.min(256, Array.from(logicalLineText).length));
      const anchorTz = Math.max(20, Math.min(400, ((Math.max(0.1, totalEm) * wf) / (anchorCount * 0.556)) * 100));
      const anchorStr = 'a'.repeat(anchorCount);
      const vectorPart =
        combinedStrokeOps.length > 0
          ? ` q [] 0 d 1 J 1 j ${n(a)} ${n(b)} ${n(mc)} ${n(md)} ${n(x)} ${n(y)} cm ${n(strokeW)} w ${combinedStrokeOps.join(' ')} S Q`
          : '';
      return (
        `/Span << /ActualText <${actualHex}> >> BDC ` +
        `BT /F1 ${n(fontPt)} Tf 3 Tr ${n(anchorTz)} Tz ${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(x)} ${n(y)} Tm (${anchorStr}) Tj 100 Tz 0 Tr ET` +
        `${vectorPart} EMC`
      );
    }
  }

  const parts: string[] = [];
  for (let rIdx = 0; rIdx < runs.length; rIdx++) {
    const run = runs[rIdx];
    const advEm = runOffsetsEm[rIdx];
    const rx = x + advEm * fontPt * wf * c;
    const ry = y + advEm * fontPt * wf * s;
    if (run.kind === 'winansi') {
      // Emit visual glyph directly (standard PDF practice: PDFium mirrors RTL visual brackets/inequalities back to logical without double-mirroring!)
      const painted = run.visualOverride ?? run.raw;
      parts.push(
        `BT /${baseFont} ${n(fontPt)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
          `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(rx)} ${n(ry)} Tm (${pdfEscapeWinAnsi(painted)}) Tj ${squeeze ? '100 Tz ' : ''}ET`,
      );
    } else if (run.kind === 'diacritic') {
      const overlayOps: string[] = [];
      for (const poly of run.overlays ?? []) {
        if (poly.length >= 2) {
          overlayOps.push(poly.map(([px, py], pi) => `${n(px)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
        }
      }
      const a = c * fontPt * wf;
      const b = s * fontPt * wf;
      const mc = mC * fontPt;
      const md = mD * fontPt;
      const strokeW = bold ? 0.088 : 0.064;
      const overlayPart =
        overlayOps.length > 0
          ? ` q [] 0 d 1 J 1 j ${n(a)} ${n(b)} ${n(mc)} ${n(md)} ${n(rx)} ${n(ry)} cm ${n(strokeW)} w ${overlayOps.join(' ')} S Q`
          : '';
      if (run.diacParts && run.diacParts.length > 0) {
        const tjOps = run.diacParts.map((seg) =>
          seg.kind === 'plain'
            ? `(${pdfEscapeWinAnsi(seg.text)}) Tj`
            : `/Span << /ActualText <${encodePdfUtf16BeHex(seg.raw, true)}> >> BDC (${pdfEscapeWinAnsi(seg.base)}) Tj EMC`,
        );
        parts.push(
          `BT /${baseFont} ${n(fontPt)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
            `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(rx)} ${n(ry)} Tm ${tjOps.join(' ')} ${squeeze ? '100 Tz ' : ''}ET` +
            `${overlayPart}`,
        );
      } else {
        const actualHex = encodePdfUtf16BeHex(run.raw, true);
        const baseStr = run.mapped ?? run.raw;
        parts.push(
          `/Span << /ActualText <${actualHex}> >> BDC ` +
            `BT /${baseFont} ${n(fontPt)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
            `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(rx)} ${n(ry)} Tm (${pdfEscapeWinAnsi(baseStr)}) Tj ${squeeze ? '100 Tz ' : ''}ET` +
            `${overlayPart} EMC`,
        );
      }
    } else if (run.kind === 'symbol') {
      const codes = run.symbolCodes ?? (PDF_SYMBOL_MAP[run.visualOverride ?? run.raw] ? [PDF_SYMBOL_MAP[run.visualOverride ?? run.raw].code] : []);
      if (codes.length > 0) {
        const escaped = codes.map((cd) => pdfEscapeSingleByte(cd)).join('');
        if (run.visualOverride && run.visualOverride !== run.raw) {
          // Mirrored RTL symbol (e.g. `≤` -> `≥`): emit visual Symbol byte directly so PDFium mirrors it back to exact logical `≤`!
          parts.push(
            `BT /F3 ${n(fontPt * SYMBOL_RUN_SCALE)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
              `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(rx)} ${n(ry)} Tm (${escaped}) Tj ${squeeze ? '100 Tz ' : ''}ET`,
          );
        } else {
          const actualHex = encodePdfUtf16BeHex(run.raw, true);
          parts.push(
            `/Span << /ActualText <${actualHex}> >> BDC ` +
              `BT /F3 ${n(fontPt * SYMBOL_RUN_SCALE)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
              `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(rx)} ${n(ry)} Tm (${escaped}) Tj ${squeeze ? '100 Tz ' : ''}ET EMC`,
          );
        }
      }
    } else if (run.kind === 'greek-diacritic') {
      const actualHex = encodePdfUtf16BeHex(run.raw, true);
      const baseChar = run.mapped ?? 'α';
      const entry = PDF_SYMBOL_MAP[baseChar];
      if (entry) {
        const overlayOps: string[] = [];
        for (const poly of run.overlays ?? []) {
          if (poly.length >= 2) {
            overlayOps.push(poly.map(([px, py], pi) => `${n(px)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '));
          }
        }
        const symPt = fontPt * SYMBOL_RUN_SCALE;
        const a = c * symPt * wf;
        const b = s * symPt * wf;
        const mc = mC * symPt;
        const md = mD * symPt;
        const strokeW = bold ? 0.088 : 0.064;
        const overlayPart =
          overlayOps.length > 0
            ? ` q [] 0 d 1 J 1 j ${n(a)} ${n(b)} ${n(mc)} ${n(md)} ${n(rx)} ${n(ry)} cm ${n(strokeW)} w ${overlayOps.join(' ')} S Q`
            : '';
        parts.push(
          `/Span << /ActualText <${actualHex}> >> BDC ` +
            `BT /F3 ${n(symPt)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
            `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(rx)} ${n(ry)} Tm (${pdfEscapeSingleByte(entry.code)}) Tj ${squeeze ? '100 Tz ' : ''}ET` +
            `${overlayPart} EMC`,
        );
      }
    } else if (run.kind === 'stroke') {
      const plan = strokePlans[rIdx]!;
      const actualHex = encodePdfUtf16BeHex(plan.logicalText, true);
      const strokeW = bold ? 0.095 : 0.068;
      const strokeOps: string[] = [];
      let localX = 0;
      for (const g of plan.drawOrder) {
        for (const poly of g.s) {
          if (poly.length === 1) {
            const [px, py] = poly[0];
            strokeOps.push(`${n(localX + px)} ${n(py)} m ${n(localX + px + 0.01)} ${n(py)} l`);
          } else if (poly.length >= 2) {
            strokeOps.push(
              poly.map(([px, py], pi) => `${n(localX + px)} ${n(py)} ${pi === 0 ? 'm' : 'l'}`).join(' '),
            );
          }
        }
        localX += g.w;
      }
      if (strokeOps.length > 0 || localX > 0) {
        // Transform unit-em vector glyphs by rotation, oblique shear, widthFactor, and fontPt.
        // Emit >=2 realistic-scale invisible Helvetica `'a'` anchor chars (`3 Tr`, Tz near 100%) inside `/ActualText`:
        // prevents PDFium's 1-char micro-object line split even at small font sizes alongside title blocks!
        const a = c * fontPt * wf;
        const b = s * fontPt * wf;
        const mc = mC * fontPt;
        const md = mD * fontPt;
        const anchorCount = Math.max(2, Math.min(256, Math.round(Math.max(0.2, localX) / 0.556)));
        const anchorTz = Math.max(20, Math.min(400, ((Math.max(0.1, localX) * wf) / (anchorCount * 0.556)) * 100));
        const anchorStr = 'a'.repeat(anchorCount);
        const vectorPart =
          strokeOps.length > 0
            ? ` q [] 0 d 1 J 1 j ${n(a)} ${n(b)} ${n(mc)} ${n(md)} ${n(rx)} ${n(ry)} cm ${n(strokeW)} w ${strokeOps.join(' ')} S Q`
            : '';
        parts.push(
          `/Span << /ActualText <${actualHex}> >> BDC ` +
            `BT /F1 ${n(fontPt)} Tf 3 Tr ${n(anchorTz)} Tz ${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(rx)} ${n(ry)} Tm (${anchorStr}) Tj 100 Tz 0 Tr ET` +
            `${vectorPart} EMC`,
        );
      }
    } else {
      // CJK: glyphs from the bundled font are embedded (/F7, Identity-H CIDs + ToUnicode); a character the font
      // lacks is drawn as its embedded .notdef box. Only when the font is not loaded do the characters keep the referenced Adobe CIDFont
      // (/F4 MS-Gothic Japan1, /F5 STSong-Light GB1, /F6 MalgunGothic Korea1). Each character still advances 1 em.
      const cidFont = run.cjkFont ?? 'F5';
      const paintedCjk = run.visualOverride ?? run.raw;
      const actualHex = encodePdfUtf16BeHex(paintedCjk, true);
      const chars = Array.from(paintedCjk);
      const segments: Array<{ at: number; font: string; hex: string }> = [];
      chars.forEach((ch, k) => {
        const cid = cjkPdfCid(ch, rawText);
        const font = cid === null ? cidFont : 'F7';
        const hex = cid === null ? encodePdfUtf16BeHex(ch, false) : cid.toString(16).toUpperCase().padStart(4, '0');
        const last = segments[segments.length - 1];
        if (last && last.font === font) last.hex += hex;
        else segments.push({ at: k, font, hex });
      });
      const cjkPt = fontPt * CJK_RUN_SCALE;
      const shows = segments.map(({ at, font, hex }) => {
        const sx = rx + at * cjkPt * wf * c;
        const sy = ry + at * cjkPt * wf * s;
        return (
          `BT /${font} ${n(cjkPt)} Tf ${squeeze ? `${n(wf * 100)} Tz ` : ''}` +
          `${n(c)} ${n(s)} ${n(mC)} ${n(mD)} ${n(sx)} ${n(sy)} Tm <${hex}> Tj ${squeeze ? '100 Tz ' : ''}ET`
        );
      });
      parts.push(`/Span << /ActualText <${actualHex}> >> BDC ${shows.join(' ')} EMC`);
    }
  }
  return parts.join('\n');
}

interface PdfImageRegistry {
  images: Array<{ name: string; decoded: PdfDecodedImage }>;
  byDataUrl: Map<string, string>;
  register: (dataUrl: string) => { name: string; decoded: PdfDecodedImage } | null;
  extGStates: Array<{ name: string; alpha: number }>;
  registerAlpha: (alpha: number, minimum?: number) => string;
  extraFonts: Array<{ name: string; baseFont: string }>;
  registerFont: (baseFont: string) => string;
}

function createPdfImageRegistry(): PdfImageRegistry {
  const images: Array<{ name: string; decoded: PdfDecodedImage }> = [];
  const byDataUrl = new Map<string, string>();
  const byName = new Map<string, PdfDecodedImage>();
  const extGStates: Array<{ name: string; alpha: number }> = [];
  const byAlpha = new Map<string, string>();
  const extraFonts: Array<{ name: string; baseFont: string }> = [];
  const byFont = new Map<string, string>([
    ['Helvetica', 'F1'],
    ['Helvetica-Bold', 'F2'],
  ]);
  return {
    images,
    byDataUrl,
    extGStates,
    extraFonts,
    register(dataUrl: string): { name: string; decoded: PdfDecodedImage } | null {
      if (!dataUrl) return null;
      const existing = byDataUrl.get(dataUrl);
      if (existing) {
        const dec = byName.get(existing);
        return dec ? { name: existing, decoded: dec } : null;
      }
      const decoded = decodeImageDataUrlForPdf(dataUrl);
      if (!decoded) return null;
      const name = `Im${images.length + 1}`;
      images.push({ name, decoded });
      byDataUrl.set(dataUrl, name);
      byName.set(name, decoded);
      return { name, decoded };
    },
    registerAlpha(alpha: number, minimum = 0.01): string {
      const clamped = Math.max(minimum, Math.min(1, alpha));
      const key = clamped.toFixed(3);
      const existing = byAlpha.get(key);
      if (existing) return existing;
      const name = `GS${extGStates.length + 1}`;
      extGStates.push({ name, alpha: Number(key) });
      byAlpha.set(key, name);
      return name;
    },
    registerFont(baseFont: string): string {
      const existing = byFont.get(baseFont);
      if (existing) return existing;
      // F1..F7 are fixed/CJK font slots; extra Core-14 fonts start at F8 and are only added when used.
      const name = `F${8 + extraFonts.length}`;
      extraFonts.push({ name, baseFont });
      byFont.set(baseFont, name);
      return name;
    },
  };
}

// ---------- ENTITY RENDERING ----------

interface RenderTarget {
  ctx: PlotContext;
  ops: string[];
  /** World units -> page points */
  tx: (p: Point2D) => Point2D;
  ptPerUnit: number;
  /** One linetype pattern unit (LTSCALE applied) in this target's world units (`linetypeUnitLength`). */
  linetypeUnit: number;
  /** Lower-cased layer names hidden in this viewport */
  frozen: Set<string>;
  /** Length (world units) long enough for XLINE / RAY to cross the clip window */
  reach: number;
  /** Document-wide raster image XObject registry */
  imageRegistry?: PdfImageRegistry;
  /** Optional map of lower-cased layer name -> PDF OCG resource key (e.g. 'OC_L0') (GAP-05) */
  ocgByLayer?: Map<string, string>;
  /** Height of the printed window (model area, viewport, tile or sheet) in page points: relative point size. */
  windowHeightPt: number;
  fitPoints?: boolean;
  /** True only when rendering `layout.paperEntities` directly on a sheet (never scaled by model `annotativeScale`). */
  inPaperSpace?: boolean;
  /** Space where the entity (or its containing INSERT) stands for dynamic FIELD evaluation (`'model'` when omitted). */
  fieldSpace?: FieldEvalContext['space'];
}

const GDT_LABELS: Record<GdtSymbol, string> = {
  position: '⌖',
  perpendicularity: '⊥',
  parallelism: '∥',
  concentricity: '◎',
  flatness: '⏥',
  straightness: '⎯',
  circularity: '○',
  cylindricity: '⌭',
  profileLine: '⌒',
  profileSurface: '⌓',
  angularity: '∠',
  runout: '↗',
  totalRunout: '⌰',
  symmetry: '⌯',
};

const GDT_MATERIAL_SYMBOLS: Record<string, string> = {
  M: 'Ⓜ',
  L: 'Ⓛ',
  S: 'Ⓢ',
  P: 'Ⓟ',
};

/**
 * The longest chord of an arc of radius `r` (drawing units) whose bulge stays under PDF_ARC_SAGITTA_PT on the
 * sheet, so large arcs print smooth instead of as visible straight pieces (maal-hjaelpebue-02 F5).
 */
const PDF_ARC_SAGITTA_PT = 0.03;
function pdfArcChord(r: number, ptPerUnit: number): number | undefined {
  const s = PDF_ARC_SAGITTA_PT / ptPerUnit;
  if (!(s > 0) || !Number.isFinite(s) || !(r > s)) return undefined;
  return 2 * Math.sqrt(2 * r * s - s * s);
}

/** A sampled arc that prints smooth at this sheet scale. */
function pdfArcPoints(arc: Parameters<typeof sampleArc>[0], ptPerUnit: number, minSegs: number): Point2D[] {
  return sampleArc(arc, pdfArcChord(arc.radius, ptPerUnit), minSegs);
}

function polylinePoints(vertices: Parameters<typeof decomposePolyline>[0], closed: boolean, ptPerUnit: number): Point2D[] {
  const pieces = decomposePolyline(vertices, closed);
  const pts: Point2D[] = [];
  pieces.forEach((pc, i) => {
    if (pc.kind === 'line') {
      if (i === 0) pts.push(pc.p1);
      pts.push(pc.p2);
    } else {
      const arc = pdfArcPoints(pc.arc, ptPerUnit, 16);
      pts.push(...(i === 0 ? arc : arc.slice(1)));
    }
  });
  return pts;
}

/** A whole circle's steps that print smooth at this sheet scale: at least `min`, at most 512. */
function pdfCircleSteps(radius: number, ptPerUnit: number, min = 64): number {
  const chord = pdfArcChord(radius, ptPerUnit);
  // Include all four extrema so the plotted width and height stay equal to the diameter.
  const steps = chord ? Math.max(min, (2 * Math.PI * radius) / chord) : min;
  return Math.min(512, 4 * Math.ceil(steps / 4));
}

function circlePoints(center: Point2D, radius: number, steps = 64): Point2D[] {
  return Array.from({ length: steps }, (_, i) => polarPoint(center, radius, (Math.PI * 2 * i) / steps));
}

function renderEntity(t: RenderTarget, entity: CadEntity, parentColor?: string, depth = 0, parentIsColor7?: boolean): void {
  const { ctx, ops, tx, ptPerUnit } = t;
  const doc = ctx.doc;
  // The same rule as plotExtents: what is skipped here never moves or shrinks the drawing on the sheet.
  if (depth > 8 || !isEntityPlotted(entity, doc, t.frozen)) return;
  const layerName = entity.layer.toLowerCase();

  const layerObj = getLayer(doc, entity.layer);
  const entityAlpha = resolvePlotEntityAlpha(entity, layerObj?.transparency, ctx.pdfA);
  const alphaGs = entityAlpha < 1 && t.imageRegistry ? t.imageRegistry.registerAlpha(entityAlpha) : undefined;
  const ocgKey = depth === 0 ? t.ocgByLayer?.get(layerName) : undefined;
  if (ocgKey) ops.push(`/OC /${ocgKey} BDC`);
  if (alphaGs) ops.push('q', `/${alphaGs} gs`);
  try {
  const secStyle = entity.sectionStyleId
    ? doc.sectionStyles?.find((s) => s.id === entity.sectionStyleId || s.name === entity.sectionStyleId)
    : undefined;
  const rawObjectColor = secStyle?.strokeColor ?? resolveEntityColor(entity, doc, 'dark', parentColor);
  const objectColor = rawObjectColor;
  const objectIsColor7 = !secStyle?.strokeColor && isAdaptiveColor7(entity, doc, parentColor, parentIsColor7);
  const rawLineweight = secStyle?.lineweight ?? resolveEntityLineweight(entity, doc);
  const style = resolvePlotEntityColorAndWeight(
    entity,
    doc,
    ctx,
    rawObjectColor,
    rawLineweight,
    parentColor,
    parentIsColor7,
  );
  const lwPt = Math.max(0.3, style.lineweight * MM_TO_PT);
  const ltKey = resolveEntityLinetype(entity, doc);
  // linjetype-skala-03: a DXF/DWG drawing's own pattern for the linetype (file name through ByLayer).
  const dashes = entityLinetypeDashes(entity, doc, ltKey);
  // linjetype-skala-02: pattern × LTSCALE × object (and block) scale in world units, then onto the page.
  const dashPt = dashes.length > 0 ? t.linetypeUnit * entityLinetypeFactor(entity, doc.settings) * ptPerUnit : 0;
  // A Desk2D pattern keeps its old 0.8 pt floor so short dots print as before; a DXF/DWG pattern keeps its proportions.
  const dashMinPt = linetypesFollowPrintScale(doc.settings) ? 0.8 : 0.001;
  const dashOp =
    dashes.length > 0 && Number.isFinite(dashPt) && dashPt * dashes.reduce((a, d) => a + d, 0) >= 0.3
      ? `[${dashes.map((d) => n(Math.max(dashMinPt, d * dashPt))).join(' ')}] 0 d`
      : '[] 0 d';

  /** (Re)apply this entity's pen — needed after recursing into child entities */
  const pen = () => ops.push(colorOps(style.color), `${n(lwPt)} w`, dashOp);
  const solid = () => ops.push('[] 0 d');

  const fillSectionClosed = (pts: readonly Point2D[]) => {
    if (pts.length < 3) return;
    const paint = resolvePlotSectionFillPaint(secStyle, ctx);
    if (!paint) return;
    if (paint.alpha < 0.999 && t.imageRegistry) {
      const gsName = t.imageRegistry.registerAlpha(paint.alpha);
      ops.push('q', `/${gsName} gs`, colorOps(paint.color), `${pathOps(pts.map(tx))} h f`, 'Q');
    } else {
      ops.push(colorOps(paint.color), `${pathOps(pts.map(tx))} h f`);
    }
    pen();
  };

  const stroke = (pts: readonly Point2D[], closed = false) => {
    if (pts.length < 2) return;
    if (closed && secStyle?.fillColor) fillSectionClosed(pts);
    ops.push(`${pathOps(pts.map(tx))} ${closed ? 'h S' : 'S'}`);
  };

  const loopsPath = (loops: Point2D[][]): boolean => {
    let any = false;
    for (const loop of loops) {
      if (loop.length < 3) continue;
      ops.push(`${pathOps(loop.map(tx))} h`);
      any = true;
    }
    return any;
  };

  const arrow = (tip: Point2D, angleRad: number, size: number) => {
    const pts = [tip, polarPoint(tip, size, angleRad + 0.28), polarPoint(tip, size, angleRad - 0.28)];
    ops.push(`${pathOps(pts.map(tx))} h f`);
  };

  const text = (
    value: string,
    pos: Point2D,
    height: number,
    rotation: number,
    align: 'left' | 'center' | 'right' = 'left',
    bold = false,
    widthFactor = 1,
    obliqueDeg = 0,
    frameWidth?: number,
    fontFamily: 'sans' | 'serif' | 'mono' = 'sans',
    italic = false,
  ) => {
    const capEm = pdfFontCapEm(fontFamily, bold, italic);
    const fontPt = Math.max(0.25, (height * ptPerUnit) / capEm);
    // Match Desk2D's drawn font width (Consolas for mono, Georgia for serif) to the PDF Core-14 face (Courier / Times).
    let pdfWf = widthFactor;
    if (fontFamily === 'mono') {
      pdfWf = widthFactor * (CONSOLAS_PER_CAP / COURIER_PER_CAP);
    } else if (fontFamily === 'serif' && value.length > 0) {
      const timesW = timesAdvanceEm(value, bold, italic) / capEm;
      const georgiaW = georgiaAdvanceEm(value, bold, italic) / GEORGIA_CAP_EM;
      if (timesW > 0 && georgiaW > 0) pdfWf = widthFactor * (georgiaW / timesW);
    }
    const fontRes = fontFamily === 'sans' && !italic
      ? (bold ? 'F2' : 'F1')
      : (t.imageRegistry
        ? t.imageRegistry.registerFont(pdfBaseFontName(fontFamily, bold, italic))
        : (bold ? 'F2' : 'F1'));
    const frame = frameWidth === undefined ? undefined : { widthPt: frameWidth * ptPerUnit, align };
    const estWidth = frame || align === 'left'
      ? 0
      : (fontFamily === 'sans'
        ? measurePdfTextEm(value, bold) * fontPt * pdfWf
        : pdfFontAdvanceEm(value, fontFamily, bold, italic) * fontPt * pdfWf);
    const dx = align === 'center' ? -estWidth * 0.5 : align === 'right' ? -estWidth : 0;
    const p = tx(pos);
    ops.push(
      textOp(
        value,
        p.x + dx * Math.cos(rotation),
        p.y + dx * Math.sin(rotation),
        fontPt,
        bold,
        rotation,
        pdfWf,
        obliqueDeg,
        frame,
        fontFamily,
        italic,
        fontRes,
      ),
    );
  };

  const child = (e: CadEntity) => renderEntity(t, e, objectColor, depth + 1, objectIsColor7);

  pen();

  switch (entity.type) {
    case 'line':
      stroke([entity.p1, entity.p2]);
      break;

    case 'polyline':
      if (entity.width && entity.width > 0) ops.push(`${n(Math.max(lwPt, entity.width * ptPerUnit))} w`);
      stroke(polylinePoints(entity.vertices, entity.closed, ptPerUnit), entity.closed);
      break;

    case 'circle':
      stroke(circlePoints(entity.center, entity.radius, pdfCircleSteps(entity.radius, ptPerUnit)), true);
      break;

    case 'arc':
      stroke(pdfArcPoints(entity, ptPerUnit, 24));
      break;

    case 'ellipse':
      stroke(
        entity.startAngle !== undefined && entity.endAngle !== undefined
          ? sampleEllipticalArc(entity, 64)
          : sampleEllipse(entity, 64),
        entity.startAngle === undefined,
      );
      break;

    case 'spline':
      stroke(sampleSplineEntity(entity, 14), entity.closed);
      break;

    case 'xline':
    case 'ray': {
      const far = (sign: number) => ({
        x: entity.origin.x + entity.dir.x * t.reach * sign,
        y: entity.origin.y + entity.dir.y * t.reach * sign,
      });
      stroke([entity.type === 'xline' ? far(-1) : entity.origin, far(1)]);
      break;
    }

    case 'point': {
      // The same mark as on screen (PDMODE), sized for paper (PDSIZE, see plotPointMarkSizeMm).
      const shape = pointMarkerShape(doc.settings.pdmode);
      if (!shape) break;
      const s = paperPointSizeMm(doc.settings.pdsize, ptPerUnit / MM_TO_PT, t.windowHeightPt / MM_TO_PT, t.fitPoints) * MM_TO_PT;
      const c = tx(entity.position);
      const at = (p: Point2D): Point2D => ({ x: c.x + p.x * s, y: c.y + p.y * s });
      solid();
      for (const [a, b] of shape.lines) ops.push(`${pathOps([at(a), at(b)])} S`);
      if (shape.circle) ops.push(`${pathOps(circlePoints(c, shape.circle * s, 48))} h S`);
      if (shape.square) {
        const h = shape.square * s;
        ops.push(`${n(c.x - h)} ${n(c.y - h)} ${n(2 * h)} ${n(2 * h)} re S`);
      }
      if (shape.dot) ops.push(`${pathOps(circlePoints(c, Math.max((POINT_DOT_MM * MM_TO_PT) / 2, lwPt / 2), 16))} h f`);
      break;
    }

    case 'text': {
      const tStyle = entity.styleName
        ? doc.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase())
        : undefined;
      const effH = effectiveTextHeight(doc, entity, t.inPaperSpace);
      const textStr = evaluateFieldText(entity.fieldExpr || entity.text, doc, entity, { space: t.fieldSpace ?? 'model' });
      if (tStyle?.strokeFont && tStyle.strokeFont !== 'none') {
        solid();
        const strokes = layoutStrokeTextSegments(
          textStr,
          entity.position,
          effH,
          entity.rotation,
          tStyle.strokeFont,
          entity.widthFactor ?? tStyle.widthFactor ?? 1,
          entity.align,
        );
        for (const s of strokes) stroke(s);
        break;
      }
      const effFam = entity.fontFamily ?? tStyle?.fontFamily ?? 'sans';
      const effItalic = Boolean(entity.italic ?? tStyle?.italic);
      text(
        textStr,
        entity.position,
        effH,
        entity.rotation,
        entity.align,
        entity.bold ?? tStyle?.bold,
        entity.widthFactor ?? tStyle?.widthFactor ?? 1,
        entity.obliqueDeg ?? tStyle?.obliqueDeg ?? 0,
        undefined,
        effFam,
        effItalic,
      );
      break;
    }

    case 'mtext': {
      const mStyle = entity.styleName
        ? doc.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase())
        : undefined;
      const effH = effectiveTextHeight(doc, entity, t.inPaperSpace);
      const resolvedRaw = evaluateFieldText(entity.fieldExpr || entity.text, doc, entity, { space: t.fieldSpace ?? 'model' });
      const richLines = parseRichMText(resolvedRaw, {
        bold: Boolean(entity.bold ?? mStyle?.bold),
        italic: Boolean(entity.italic ?? mStyle?.italic),
        height: entity.height,
      });
      const step = mtextLinePitch(effH, entity.lineSpacing);
      const upAngle = entity.rotation + Math.PI * 0.5;
      const wf = mStyle?.widthFactor ?? 1;
      const emOf = (h: number) => h / HELVETICA_CAP_EM;
      const baseObl = mStyle?.obliqueDeg ?? 0;
      const baseColor = style.color;

      for (let i = 0; i < richLines.length; i++) {
        const rLine = richLines[i];
        const lineOrigin = polarPoint(entity.position, -(effH + i * step), upAngle);
        let xOff = ((rLine.indentEm ?? 0) + (rLine.isBullet ? 0.25 : 0)) * emOf(effH);

        for (const sp of rLine.spans) {
          const spH = Math.max(1e-3, effH * sp.heightScale);
          const spObl = sp.italic && Math.abs(baseObl) < 1e-3 ? 12 : baseObl;
          // A coloured run prints through the same pen as an object of its colour (mtext-farver-udskrift-01).
          // A `\C256;` / `\C0;` run prints like the text with the colour ByLayer / ByBlock (mtext-lagfarve-01).
          const spColor = sp.colorBy
            ? resolvePlotInlineTextColor(entity, doc, ctx, sp, parentColor, parentIsColor7)
            : sp.color ? resolvePlotInlineTextColor(entity, doc, ctx, sp as InlineTextColor) : baseColor;
          ops.push(colorOps(spColor));

          if (sp.stack) {
            // Numerator above, denominator below the bar, each at half the run's height (as the canvas and SVG).
            const fracH = spH * MTEXT_STACK_CAP;
            const topW = measurePdfTextEm(sp.stack.top, sp.bold) * emOf(fracH) * wf;
            const botW = measurePdfTextEm(sp.stack.bottom, sp.bold) * emOf(fracH) * wf;
            const boxW = Math.max(topW, botW) + emOf(fracH) * 0.25;
            const topOrigin = polarPoint(polarPoint(lineOrigin, xOff + (boxW - topW) * 0.5, entity.rotation), spH * MTEXT_STACK_TOP, upAngle);
            const botOrigin = polarPoint(polarPoint(lineOrigin, xOff + (boxW - botW) * 0.5, entity.rotation), -spH * MTEXT_STACK_BOTTOM, upAngle);
            text(sp.stack.top, topOrigin, fracH, entity.rotation, 'left', sp.bold, wf, spObl);
            text(sp.stack.bottom, botOrigin, fracH, entity.rotation, 'left', sp.bold, wf, spObl);
            if (sp.stack.divider === '/' || sp.stack.divider === '#') {
              ops.push(`${n(Math.max(0.35, fracH * ptPerUnit * 0.1))} w`);
              if (sp.stack.divider === '#') {
                const d1 = polarPoint(polarPoint(lineOrigin, xOff, entity.rotation), spH * 0.05, upAngle);
                const d2 = polarPoint(polarPoint(lineOrigin, xOff + boxW, entity.rotation), spH * 0.95, upAngle);
                stroke([d1, d2]);
              } else {
                const d1 = polarPoint(polarPoint(lineOrigin, xOff, entity.rotation), spH * MTEXT_STACK_BAR, upAngle);
                const d2 = polarPoint(polarPoint(lineOrigin, xOff + boxW, entity.rotation), spH * MTEXT_STACK_BAR, upAngle);
                stroke([d1, d2]);
              }
            }
            xOff += boxW + emOf(fracH) * 0.2;
          } else {
            const spPos = polarPoint(lineOrigin, xOff, entity.rotation);
            const estW = measurePdfTextEm(sp.text, sp.bold) * emOf(spH) * wf;
            if (sp.text.length > 0) {
              text(sp.text, spPos, spH, entity.rotation, 'left', sp.bold, wf, spObl);
              if (sp.underline) {
                ops.push(`${n(Math.max(0.35, spH * ptPerUnit * 0.1))} w`);
                const u1 = polarPoint(spPos, -spH * 0.2, upAngle);
                const u2 = polarPoint(u1, estW, entity.rotation);
                stroke([u1, u2]);
              }
              if (sp.overline) {
                ops.push(`${n(Math.max(0.35, spH * ptPerUnit * 0.1))} w`);
                const o1 = polarPoint(spPos, spH * 1.15, upAngle);
                const o2 = polarPoint(o1, estW, entity.rotation);
                stroke([o1, o2]);
              }
            }
            xOff += estW;
          }
        }
      }
      // Restore base entity stroke/fill color after rich span overrides
      ops.push(colorOps(baseColor));
      break;
    }

    case 'hatch': {
      solid();
      if (entity.pattern === 'SOLID') {
        if (loopsPath(entity.loops)) ops.push('f*');
      } else if (entity.customPatternName) {
        const customDef = doc.customHatchPatterns?.find(
          (p) => p.name.toLowerCase() === entity.customPatternName!.toLowerCase(),
        );
        ops.push(`${n(Math.max(0.25, lwPt * 0.7))} w`);
        if (customDef) {
          for (const [p1, p2] of generateCustomPatSegments(
            entity.loops,
            { name: customDef.name, description: customDef.description ?? '', lines: customDef.lines },
            entity.scale,
            entity.angle,
          )) {
            stroke([p1, p2]);
          }
        }
      } else {
        // At small plot scales neighbouring ink spots otherwise join. Only the printed
        // repeat changes, never the editable hatch, its angle or its model-space size.
        const dots = entity.pattern === 'DOTS';
        const scale = dots ? Math.max(entity.scale, 0.8 * MM_TO_PT / (4 * ptPerUnit)) : entity.scale;
        const width = Math.max(0.25, lwPt * 0.7);
        if (dots) ops.push('q', '1 J');
        ops.push(`${n(dots ? Math.min(width, 0.18 * MM_TO_PT) : width)} w`);
        for (const s of generateHatchSegments(entity.loops, entity.pattern, entity.angle, scale)) {
          stroke([s.p1, s.p2]);
        }
        if (dots) ops.push('Q');
      }
      break;
    }

    case 'gradient': {
      // Shared with Plot Preview & Paper Space (plotFillStyle.ts): opaque flat mid-tone
      const gradPaint = resolvePlotGradientPaint(entity, doc, ctx);
      ops.push(colorOps(gradPaint.color));
      if (loopsPath(entity.loops)) ops.push('f*');
      break;
    }

    case 'region': {
      // Fill all rings together. Filling each closed outline separately would paint over the holes.
      const paint = regionFillPaint(entity, style.color, secStyle, ctx);
      if (paint) {
        ops.push('q', colorOps(paint.color));
        if (paint.alpha < 1 && t.imageRegistry) {
          // A PDF graphics state replaces (rather than multiplies) the enclosing alpha.
          ops.push(`/${t.imageRegistry.registerAlpha(entityAlpha * paint.alpha, 0)} gs`);
        }
        if (loopsPath(entity.loops)) ops.push('f*');
        ops.push('Q');
      }
      for (const loop of entity.loops) {
        if (loop.length >= 2) ops.push(`${pathOps(loop.map(tx))} h S`);
      }
      break;
    }

    case 'dimension': {
      const ds = resolveDimStyle(entity, doc);
      // The screen's own geometry (dimensionDisplay.ts): radial leaders, jog lines and inspection frames.
      const g = dimensionDisplayGeometry(entity, doc);
      const sc = entity.dimScale ?? ds.scale ?? 1;
      const th = ds.textHeight * sc;
      solid();
      const hasBreaks = !!entity.breaks?.length;
      const jogLine = dimensionJogLine(entity, g, doc);
      const basePos = computeDimensionTextPos(g, th);
      const wrapW = ds.multilineWrapWidth && ds.multilineWrapWidth > 0 ? ds.multilineWrapWidth * sc : undefined;
      const wrapped = wrapDimLabel(g.label, wrapW, th);
      const lineStep = th * TEXT_LINE_PITCH;
      if (entity.dimType === 'arcLength' && g.arc && wrapped.some(line => line.trim())) {
        // Same centered advance and font scale as text() below, in PDF points.
        const font = Math.max(0.25, (th * ptPerUnit) / HELVETICA_CAP_EM);
        const pad = 0.12 * font + lwPt / 2;
        const { x, y } = tx(basePos);
        const w = wrapped.reduce((max, line) => Math.max(max, measurePdfTextEm(line)), 0) * font / 2 + pad;
        const bottom = y - font * 0.25 - pad;
        const top = y + (wrapped.length - 1) * lineStep * ptPerUnit + font + pad;
        const box = [{ x: x - w, y: bottom }, { x: x + w, y: bottom },
          { x: x + w, y: top }, { x: x - w, y: top }];
        const cuts = hasBreaks ? dimensionStrokeBreaks(entity, g, doc) : [];
        const paths = hasBreaks ? sampleDimensionStrokes(cuts.filter(c => c.stroke.kind === 'arc'))
          : [pdfArcPoints(g.arc, ptPerUnit, 24)];
        for (const path of paths) {
          for (const part of outsideArcLabel(path.map(tx), box)) ops.push(`${pathOps(part)} S`);
        }
        for (const line of sampleDimensionStrokes(cuts.filter(c => c.stroke.kind === 'segment'))) stroke(line);
        if (!hasBreaks) for (const segment of g.extraLines ?? []) stroke(segment);
      } else if (hasBreaks) {
        for (const segment of openJogGap(dimensionStrokeSegments(entity, g, doc), jogLine)) stroke(segment);
      } else if (g.jogPath && g.jogPath.length >= 2) {
        for (const seg of joggedDimensionSegments(entity, g, doc)) stroke(seg);
      } else if (g.arc) {
        stroke(pdfArcPoints(g.arc, ptPerUnit, 24));
        for (const segment of g.extraLines ?? []) stroke(segment);
      } else {
        for (const segment of openJogGap(dimensionLinePieces(g), jogLine)) stroke(segment);
      }
      if (jogLine) stroke(jogLine.zigzag);
      for (const tk of computeDimensionTicks(entity, g, doc)) {
        if (tk.kind === 'archtick') {
          stroke([tk.p1, tk.p2]);
          if (tk.ext) stroke([tk.ext[0], tk.ext[1]]);
        } else {
          const poly = (tk.kind === 'dot' ? tk.loop : tk.triangle).map(tx);
          ops.push(`${pathOps(poly)} h f`);
        }
      }
      if (!hasBreaks && g.ext1Start && g.ext1End) stroke([g.ext1Start, g.ext1End]);
      if (!hasBreaks && g.ext2Start && g.ext2End) stroke([g.ext2Start, g.ext2End]);
      // The extension arc of a radius or diameter beyond its arc (maal-hjaelpebue-01).
      if (!hasBreaks) for (const arc of g.arcExtensions ?? []) stroke(pdfArcPoints(arc, ptPerUnit, 8));
      const upX = -Math.sin(g.textAngle);
      const upY = Math.cos(g.textAngle);
      for (let li = 0; li < wrapped.length; li++) {
        const upOffset = (wrapped.length - 1 - li) * lineStep;
        text(
          wrapped[li],
          { x: basePos.x + upX * upOffset, y: basePos.y + upY * upOffset },
          th,
          g.textAngle,
          'center',
        );
      }
      // DIMINSPECT: the screen's frame; label and rate in the same lettering as the value.
      const inspection = dimensionInspectionFrame(entity, g, doc);
      if (inspection) {
        for (const path of inspection.strokes) stroke(path);
        for (const t of inspection.texts) text(t.text, t.pos, inspection.fontHeight, inspection.angle, 'center');
      }
      break;
    }

    case 'tolerance': {
      solid();
      const eh = entity.height;
      const boxH = eh * 2;
      const rot = entity.rotation ?? 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const toWorld = (lx: number, ly: number): Point2D => ({
        x: entity.position.x + lx * cosR - ly * sinR,
        y: entity.position.y + lx * sinR + ly * cosR,
      });
      const measureWorldText = (str: string) => (measurePdfTextEm(str, false) * eh) / HELVETICA_CAP_EM;
      const allRows = getToleranceDisplayRows(entity);
      allRows.forEach((rowCells, rIdx) => {
        if (rowCells.length === 0) return;
        let lx = 0;
        const ly = -rIdx * boxH;
        const rowMidY = ly + eh;
        for (const cell of rowCells) {
          const tokens = parseToleranceCellTokens(cell);
          const layout = layoutToleranceCell(tokens, eh, measureWorldText);
          const w = layout.cellWidth;
          stroke([toWorld(lx, ly), toWorld(lx + w, ly), toWorld(lx + w, ly + boxH), toWorld(lx, ly + boxH)], true);
          for (const item of layout.items) {
            const tok = item.token;
            if (tok.kind === 'symbol') {
              const scx = lx + item.x + item.width * 0.5;
              const sr = layout.symbolRadius;
              const prims = gdtSymbolPrimitives(tok.symbol);
              for (const c of prims.circles) {
                stroke(circlePoints(toWorld(scx + c.cx * sr, rowMidY + c.cy * sr), c.r * sr, 32), true);
              }
              for (const pl of prims.polylines) {
                const worldPts = pl.pts.map(([px, py]) => toWorld(scx + px * sr, rowMidY + py * sr));
                if (pl.fill) {
                  ops.push(`${pathOps(worldPts.map(tx))} h f`);
                } else {
                  stroke(worldPts, Boolean(pl.closed));
                }
              }
              if (prims.semicircle) {
                const sc = prims.semicircle;
                const arcPts: Point2D[] = [];
                for (let k = 0; k <= 24; k++) {
                  const a = (Math.PI * k) / 24;
                  arcPts.push(toWorld(scx + (sc.cx + sc.r * Math.cos(a)) * sr, rowMidY + (sc.cy + sc.r * Math.sin(a)) * sr));
                }
                stroke(arcPts, sc.closed);
              }
            } else if (tok.kind === 'modifier') {
              const mx = lx + item.x + layout.modRadius;
              const letterH = eh * 0.82;
              stroke(circlePoints(toWorld(mx, rowMidY), layout.modRadius, 32), true);
              text(tok.letter, toWorld(mx, rowMidY - letterH * 0.5), letterH, rot, 'center');
            } else if (tok.text) {
              // Capitals of the frame's height, centred vertically in the row.
              text(tok.text, toWorld(lx + item.x, ly + eh * 0.5), eh, rot, 'left');
            }
          }
          lx += w;
        }
      });
      break;
    }

    case 'arctext': {
      for (const glyph of arctextGlyphs(entity, evaluateFieldText(entity.text, doc, entity, { space: t.fieldSpace ?? 'model' }))) {
        text(glyph.char, glyph.pos, entity.height, glyph.rotation, 'center');
      }
      break;
    }

    case 'leader': {
      solid();
      for (const branch of [entity.points, ...(entity.extraLeaders ?? [])]) {
        if (branch.length < 2) continue;
        stroke(branch);
        arrow(branch[0], angleBetweenPoints(branch[0], branch[1]), entity.arrowSize ?? doc.dimStyle.arrowSize);
      }
      if (entity.text && entity.points.length > 0) {
        const rs = resolveLeaderTextStyle(doc, entity);
        const effH = effectiveLeaderTextHeight(doc, entity, t.inPaperSpace);
        const { position: origin, rotation, align } = leaderTextPlacement(entity, effH)!;
        const textStr = evaluateFieldText(entity.text, doc, entity, { space: t.fieldSpace ?? 'model' });
        if (rs.strokeFont) {
          solid();
          const strokes = layoutStrokeTextSegments(textStr, origin, effH, rotation, rs.strokeFont, rs.widthFactor, align);
          for (const s of strokes) stroke(s);
          break;
        }
        text(
          textStr,
          origin,
          effH,
          rotation,
          align,
          rs.bold,
          rs.widthFactor,
          rs.obliqueDeg,
          undefined,
          rs.fontFamily,
          rs.italic,
        );
      }
      break;
    }

    case 'donut': {
      const midR = (entity.innerRadius + entity.outerRadius) * 0.5;
      ops.push(`${n(Math.max(0.5, (entity.outerRadius - entity.innerRadius) * ptPerUnit))} w [] 0 d`);
      stroke(circlePoints(entity.center, midR, 48), true);
      break;
    }

    case 'insert': {
      const clip = entity.clipPolygon;
      if (clip && clip.length >= 3) ops.push('q', `${pathOps(clip.map(tx))} h W n`);
      for (const c of resolveDynamicInsertEntities(entity, doc)) {
        if (c.visible === false) continue;
        child(paperBlockChild(doc, c));
      }
      if (clip && clip.length >= 3) ops.push('Q');
      break;
    }

    case 'xref': {
      if (!entity.loaded) break;
      const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY);
      const clip = entity.clipPolygon;
      // The Xref's own layers and overrides (xbind-lagfarver-01).
      const xrefDoc = xrefChildDoc(doc, entity);
      // The host's A frozen in this viewport is not the Xref's A (`x|A`): only layer 0 and DEFPOINTS reach inside.
      const childFrozen = xrefChildFrozen(t.frozen, entity) ?? t.frozen;
      const xrefTarget = xrefDoc === doc && childFrozen === t.frozen
        ? t
        : { ...t, ctx: { ...ctx, doc: xrefDoc }, frozen: childFrozen as Set<string> };
      if (clip && clip.length >= 3) ops.push('q', `${pathOps(clip.map(tx))} h W n`);
      for (const e of entity.entities) renderEntity(xrefTarget, transformEntityByMatrix(e, m), objectColor, depth + 1, objectIsColor7);
      if (clip && clip.length >= 3) ops.push('Q');
      break;
    }

    case 'wipeout': {
      if (entity.points.length < 3) break;
      ops.push('1 1 1 rg', `${pathOps(entity.points.map(tx))} h ${entity.showFrame ? 'B' : 'f'}`);
      break;
    }

    case 'mline': {
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      if (entity.joints?.length || entity.openings?.length) {
        for (const [p1, p2] of wallSegments(entity, doc)) {
          stroke([p1, p2]);
        }
      } else {
        stroke(left, entity.closed);
        stroke(right, entity.closed);
      }
      if (!entity.joints?.length && !entity.openings?.length && !entity.closed && entity.caps && left.length >= 2 && right.length >= 2) {
        stroke([left[0], right[0]]);
        stroke([left[left.length - 1], right[right.length - 1]]);
      }
      break;
    }

    case 'table': {
      const { x: left, y: top } = entity.position;
      const totalW = entity.colWidths.reduce((a, b) => a + b, 0);
      const titleH = entity.title ? entity.textHeight * TABLE_TITLE_ROW : 0;
      const totalH = titleH + entity.rowHeights.reduce((a, b) => a + b, 0);
      let cy = top;
      stroke([entity.position, { x: left + totalW, y: cy }]);
      if (entity.title) {
        const title = evaluateFieldText(entity.title, doc, entity, { space: t.fieldSpace ?? 'model' });
        const height = entity.textHeight * TABLE_TITLE_SCALE;
        const inset = tableCellInset(height, totalW);
        text(title, { x: left + totalW * 0.5, y: tableTextBaseline(cy, titleH, height) }, height, 0, 'center', true, 1, 0, totalW - 2 * inset);
        cy -= titleH;
        stroke([{ x: left, y: cy }, { x: left + totalW, y: cy }]);
      }
      for (let r = 0; r < entity.rows; r++) {
        const rh = entity.rowHeights[r] ?? entity.textHeight * 2;
        let cx = left;
        for (let c = 0; c < entity.cols; c++) {
          const cw = entity.colWidths[c] ?? 60;
          const val = entity.cells[r]?.[c] ?? '';
          if (val) {
            const value = evaluateFieldText(val, doc, entity, { space: t.fieldSpace ?? 'model' });
            const inset = tableCellInset(entity.textHeight, cw);
            text(value, { x: cx + inset, y: tableTextBaseline(cy, rh, entity.textHeight) }, entity.textHeight, 0, 'left', false, 1, 0, cw - 2 * inset);
          }
          cx += cw;
        }
        cy -= rh;
        stroke([{ x: left, y: cy }, { x: left + totalW, y: cy }]);
      }
      let vx = left;
      for (let c = 0; c <= entity.cols; c++) {
        stroke([{ x: vx, y: c === 0 || c === entity.cols ? top : top - titleH }, { x: vx, y: top - totalH }]);
        if (c < entity.cols) vx += entity.colWidths[c] ?? 60;
      }
      break;
    }

    case 'image': {
      if (!entity.dataUrl || entity.width <= 1e-6 || entity.height <= 1e-6 || !t.imageRegistry) break;
      const registered = t.imageRegistry.register(entity.dataUrl);
      const origin = tx(entity.position);
      const wPt = entity.width * ptPerUnit;
      const hPt = entity.height * ptPerUnit;
      const c = Math.cos(entity.rotation);
      const s = Math.sin(entity.rotation);
      if (!registered) {
        // Fallback outline box + cross when an imported `.f2d` holds an undecodable image format
        const p0 = entity.position;
        const p1 = { x: p0.x + entity.width * c, y: p0.y + entity.width * s };
        const p2 = { x: p1.x - entity.height * s, y: p1.y + entity.height * c };
        const p3 = { x: p0.x - entity.height * s, y: p0.y + entity.height * c };
        stroke([p0, p1, p2, p3], true);
        stroke([p0, p2]);
        stroke([p1, p3]);
        break;
      }
      const { name: imName, decoded } = registered;
      // Map EXIF Orientation 2..8 inside the PDF [0,1]x[0,1] image space so raw JPEG data aligns upright
      const exifCm: Record<number, string> = {
        2: '-1 0 0 1 1 0 cm',
        3: '-1 0 0 -1 1 1 cm',
        4: '1 0 0 -1 0 1 cm',
        5: '0 -1 -1 0 1 1 cm',
        6: '0 -1 1 0 0 1 cm',
        7: '0 1 1 0 0 0 cm',
        8: '0 1 -1 0 1 0 cm',
      };
      const orientOp = decoded.orientation && exifCm[decoded.orientation] ? ` ${exifCm[decoded.orientation]}` : '';
      ops.push('q');
      if (entity.opacity !== undefined && entity.opacity < 0.999) {
        const gsName = t.imageRegistry.registerAlpha(entity.opacity);
        ops.push(`/${gsName} gs`);
      }
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        ops.push(`${pathOps(entity.clipPolygon.map(tx))} h W n`);
      }
      ops.push(`${n(c * wPt)} ${n(s * wPt)} ${n(-s * hPt)} ${n(c * hPt)} ${n(origin.x)} ${n(origin.y)} cm${orientOp} /${imName} Do Q`);
      break;
    }

    case 'pdfunderlay': {
      const cached = getPdfUnderlayWorldEntities(entity, false, doc);
      const pageSize = getPdfUnderlayPageSize(entity);
      ops.push('q');
      if (entity.opacity !== undefined && entity.opacity < 0.999 && t.imageRegistry && !ctx.pdfA) {
        const gsName = t.imageRegistry.registerAlpha(entity.opacity);
        ops.push(`/${gsName} gs`);
      }
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        ops.push(`${pathOps(entity.clipPolygon.map(tx))} h W n`);
      }
      if (entity.previewDataUrl && t.imageRegistry && pageSize.width > 1e-6 && pageSize.height > 1e-6) {
        const registered = t.imageRegistry.register(entity.previewDataUrl);
        if (registered) {
          const origin = tx(entity.position);
          const wPt = pageSize.width * entity.scale * ptPerUnit;
          const hPt = pageSize.height * entity.scale * ptPerUnit * (entity.mirrored ? -1 : 1);
          const c = Math.cos(entity.rotation);
          const s = Math.sin(entity.rotation);
          ops.push(`q ${n(c * wPt)} ${n(s * wPt)} ${n(-s * hPt)} ${n(c * hPt)} ${n(origin.x)} ${n(origin.y)} cm /${registered.name} Do Q`);
        }
      }
      for (const item of cached) {
        renderEntity(t, item.entity, objectColor, depth + 1, objectIsColor7);
      }
      if (entity.showFrame && pageSize.width > 1e-6 && pageSize.height > 1e-6) {
        stroke(getPdfUnderlayFrameCorners(entity), true);
      }
      ops.push('Q');
      break;
    }
  }
  } finally {
    if (alphaGs) ops.push('Q');
    if (ocgKey) ops.push('EMC');
  }
}

// ---------- VIEWPORTS & PAGES ----------

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function unitToMm(doc: CadDocument): number {
  switch (doc.settings.units) {
    case 'in':
      return 25.4;
    case 'ft':
      return 304.8;
    case 'cm':
      return 10;
    case 'm':
      return 1000;
    default:
      return 1;
  }
}

// The construction center may be far below an arc and the generic entity
// bounds don't include the baselines stacked above a DIMARC label.
function multilineArcPlotBounds(entity: CadEntity, doc: CadDocument) {
  if (entity.type !== 'dimension' || entity.dimType !== 'arcLength') return;
  if (doc.layers.find(layer => layer.name.toLowerCase() === entity.layer.toLowerCase())?.printable === false) return;
  const ds = resolveDimStyle(entity, doc);
  const sc = entity.dimScale ?? ds.scale ?? 1;
  const th = ds.textHeight * sc;
  const g = computeDimensionGeometry(entity, doc);
  if (!g.arc || !(th > 0)) return;
  const wrap = ds.multilineWrapWidth && ds.multilineWrapWidth > 0 ? ds.multilineWrapWidth * sc : undefined;
  const rows = wrapDimLabel(g.label, wrap, th);
  if (rows.length < 2 || !rows.some(row => row.trim())) return;

  const points = [g.ext1Start, g.ext1End, g.ext2Start, g.ext2End].filter((p): p is Point2D => !!p);
  for (const tick of computeDimensionTicks(entity, g, doc)) {
    if (tick.kind === 'archtick') points.push(tick.p1, tick.p2, ...(tick.ext ?? []));
    else points.push(...(tick.kind === 'dot' ? tick.loop : tick.triangle));
  }
  // DIMARC is horizontal. Match text()'s centered advance and line spacing,
  // reserving an em above the top baseline and space for descenders below.
  const { x, y } = computeDimensionTextPos(g, th);
  const em = th / HELVETICA_CAP_EM;
  const width = rows.reduce((max, row) => Math.max(max, measurePdfTextEm(row)), 0);
  const half = em * (0.12 + width / 2);
  points.push({ x: x - half, y: y - 0.3 * em },
    { x: x + half, y: y + (rows.length - 1) * TEXT_LINE_PITCH * th + em });
  return bboxUnion(bboxFromArc(g.arc), bboxFromPoints(points));
}

export { modelPlotExtents } from '@core/plotExtents';

/**
 * Room (page points) a tiled print keeps free at its edges so no point mark is cut: the relative mark
 * size, or the smallest mark on paper. 0 when the window prints no points.
 */
function pointMarkPadPt(doc: CadDocument, frozen: ReadonlySet<string>, windowHeightPt: number): number {
  const shape = pointMarkerShape(doc.settings.pdmode);
  if (!shape || !doc.entities.some((e) => e.type === 'point' && isEntityPlotted(e, doc, frozen))) return 0;
  const sizeMm = doc.settings.pdsize > 0 ? POINT_MARK_MIN_MM : plotPointMarkSizeMm(doc.settings.pdsize, 0, windowHeightPt / MM_TO_PT);
  return Math.max(sizeMm * pointMarkerReach(shape), shape.dot ? POINT_DOT_MM / 2 : 0) * MM_TO_PT;
}

/** What prints inside a picked plot window: each printed object's box cut to the window. Null when nothing prints there. */
export function windowPlotExtents(doc: CadDocument, box: ReturnType<typeof emptyBBox>): ReturnType<typeof emptyBBox> | null {
  let out: ReturnType<typeof emptyBBox> | null = null;
  for (const e of doc.entities) {
    const b = plotExtents(doc, [e], { bounds: (x) => pointMarkBBox(x, doc) });
    if (!b) continue;
    const minX = Math.max(b.minX, box.minX);
    const maxX = Math.min(b.maxX, box.maxX);
    const minY = Math.max(b.minY, box.minY);
    const maxY = Math.min(b.maxY, box.maxY);
    if (minX > maxX || minY > maxY) continue;
    out = out
      ? { minX: Math.min(out.minX, minX), minY: Math.min(out.minY, minY), maxX: Math.max(out.maxX, maxX), maxY: Math.max(out.maxY, maxY) }
      : { minX, minY, maxX, maxY };
  }
  return out;
}

/** The model window of a sheet without viewports, in PDF points: inside the border, above the title block (or edge-to-edge in Full page mode). */
export function layoutModelWindowPt(
  layout: Pick<LayoutConfig, 'paperSize' | 'orientation' | 'showTitleBlock' | 'pageMargin'>,
): { x: number; y: number; width: number; height: number } {
  const paper = PAPER_SIZES_MM[layout.paperSize] ?? PAPER_SIZES_MM.A3;
  const long = Math.max(paper.width, paper.height);
  const short = Math.min(paper.width, paper.height);
  const pageW = (layout.orientation === 'landscape' ? long : short) * MM_TO_PT;
  const pageH = (layout.orientation === 'landscape' ? short : long) * MM_TO_PT;
  const titleH = layout.showTitleBlock ? TITLE_BLOCK_PT : 0;
  if (layout.pageMargin === 'full') {
    return {
      x: 0,
      y: titleH,
      width: Math.max(20, pageW),
      height: Math.max(20, pageH - titleH),
    };
  }
  return {
    x: MARGIN_PT + 4,
    y: MARGIN_PT + titleH + 4,
    width: Math.max(20, pageW - 2 * MARGIN_PT - 8),
    height: Math.max(20, pageH - 2 * MARGIN_PT - titleH - 8),
  };
}

/** Points per millimetre on a PDF page. */
export const PDF_PT_PER_MM = MM_TO_PT;

/**
 * Render model space into a page rectangle (points). `scale` 1:N is centered on `center`;
 * 0 fits the extents of the entities visible in this window.
 */
function renderModelWindow(
  ctx: PlotContext,
  ops: string[],
  rect: Rect,
  scale: number,
  center: Point2D | null,
  frozenLayers: string[],
  clipPolygonPt?: Point2D[],
  imageRegistry?: PdfImageRegistry,
  ocgByLayer?: Map<string, string>,
  /** A sheet viewport sizes DXF/DWG linetypes by PSLTSCALE; a plotted model window as model space. */
  linetypeKind: 'plot' | 'viewport' = 'plot',
  /** Explicit world-space crop box when plotting a mouse-picked Window area. */
  windowBox?: BBox,
  viewTwistAngle = 0,
): number {
  let { doc } = ctx;
  const frozen = lowerLayerSet(frozenLayers);
  const twistRad = normalizeViewportTwistRad(viewTwistAngle);

  // The same extents the PDF dialog checks against the sheet (modelPlotExtents).
  // Fit reserves marker space on paper. Counting absolute model radii too would shrink the drawing twice.
  let bb = windowBox ?? (scale > 0 ? modelPlotExtents(doc, frozenLayers) : plotExtents(doc, doc.entities, { frozenLayers })) ?? emptyBBox();
  let painted: typeof bb | undefined;
  const fitSheet = scale === 0 && !center && !clipPolygonPt && !windowBox && twistRad === 0;
  if (fitSheet) {
    // A multiline DIMARC paints its own bounds instead of the generic entity box.
    let anyArc = false;
    const union = plotExtents(doc, doc.entities, {
      frozenLayers,
      bounds: (e) => {
        const arc = multilineArcPlotBounds(e, doc);
        anyArc ||= !!arc;
        return arc;
      },
    });
    if (anyArc && union) painted = union;
  }
  if (!isBBoxValid(bb)) bb = { minX: -50, minY: -50, maxX: 50, maxY: 50 };

  const size = bboxSize(bb);
  const rectMm = { x: rect.x / MM_TO_PT, y: rect.y / MM_TO_PT, width: rect.width / MM_TO_PT, height: rect.height / MM_TO_PT };
  const baseCenter = center ?? bboxCenter(bb);
  const vpt = computeViewportModelTransform(
    {
      ...rectMm,
      camera: { x: baseCenter.x, y: baseCenter.y, zoom: 1 },
      scale,
      viewTwistAngle: twistRad,
    },
    doc.settings.units,
    { size, center: bboxCenter(bb), points: scale > 0 ? undefined : plotPointSettings(doc, frozen) },
  );
  let ptPerUnit = vpt.paperMmPerModelUnit * MM_TO_PT;
  let viewCenter: Point2D = { x: vpt.modelCx, y: vpt.modelCy };

  if (scale <= 0 && painted && isBBoxValid(painted)) {
    // Use spare space on the opposite edge first. Only refit an automatic
    // sheet if the complete drawing cannot fit at the original scale.
    const span = bboxSize(painted);
    const available = Math.min((rect.width - 4) / span.width, (rect.height - 4) / span.height);
    if (available < ptPerUnit) ptPerUnit = available * 0.9;
    const halfW = (rect.width - 4) / (2 * ptPerUnit);
    const halfH = (rect.height - 4) / (2 * ptPerUnit);
    viewCenter = {
      x: Math.max(painted.maxX - halfW, Math.min(viewCenter.x, painted.minX + halfW)),
      y: Math.max(painted.maxY - halfH, Math.min(viewCenter.y, painted.minY + halfH)),
    };
  }

  const cx = rect.x + rect.width * 0.5;
  const cy = rect.y + rect.height * 0.5;

  ops.push('q', `${n(rect.x)} ${n(rect.y)} ${n(rect.width)} ${n(rect.height)} re W n`);
  if (clipPolygonPt && clipPolygonPt.length >= 3) ops.push(`${pathOps(clipPolygonPt)} h W n`);
  // Rotate model content CCW around the viewport centre in PDF (+Y up) page space after paper clipping.
  if (vpt.twistRad !== 0) {
    const r6 = (v: number) => (Number.isFinite(v) ? Number(v.toFixed(6)).toString() : '0');
    const e = cx - cx * vpt.cos + cy * vpt.sin;
    const f = cy - cx * vpt.sin - cy * vpt.cos;
    ops.push(`${r6(vpt.cos)} ${r6(vpt.sin)} ${r6(-vpt.sin)} ${r6(vpt.cos)} ${n(e)} ${n(f)} cm`);
  }

  const tx = (p: Point2D) => ({ x: cx + (p.x - viewCenter.x) * ptPerUnit, y: cy + (p.y - viewCenter.y) * ptPerUnit });
  if (windowBox) {
    const w0 = tx({ x: windowBox.minX, y: windowBox.minY });
    const w1 = tx({ x: windowBox.maxX, y: windowBox.maxY });
    const wx = Math.min(w0.x, w1.x);
    const wy = Math.min(w0.y, w1.y);
    const ww = Math.max(0, Math.abs(w1.x - w0.x));
    const wh = Math.max(0, Math.abs(w1.y - w0.y));
    ops.push(`${n(wx)} ${n(wy)} ${n(ww)} ${n(wh)} re W n`);
  }

  doc = forPaper(doc, ptPerUnit / MM_TO_PT);
  const target: RenderTarget = {
    ctx: doc === ctx.doc ? ctx : { ...ctx, doc },
    ops,
    ptPerUnit,
    linetypeUnit: linetypeUnitLength(doc, { kind: linetypeKind, paperMmPerUnit: ptPerUnit / MM_TO_PT }),
    frozen,
    tx,
    reach: (rect.width + rect.height) / ptPerUnit + Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY) + Math.hypot(viewCenter.x, viewCenter.y),
    imageRegistry,
    ocgByLayer,
    windowHeightPt: rect.height,
    fitPoints: scale <= 0,
    fieldSpace: 'model',
  };
  const cull = viewportModelCullBounds(
    rectMm,
    { ...vpt, modelCx: viewCenter.x, modelCy: viewCenter.y, paperMmPerModelUnit: ptPerUnit / MM_TO_PT },
    24 / MM_TO_PT,
  );
  const winMinX = windowBox ? Math.max(cull.minX, windowBox.minX - 1e-6) : cull.minX;
  const winMaxX = windowBox ? Math.min(cull.maxX, windowBox.maxX + 1e-6) : cull.maxX;
  const winMinY = windowBox ? Math.max(cull.minY, windowBox.minY - 1e-6) : cull.minY;
  const winMaxY = windowBox ? Math.min(cull.maxY, windowBox.maxY + 1e-6) : cull.maxY;

  for (const e of doc.entities) {
    // XLINE / RAY origins may sit far outside the window
    if (e.type === 'xline' || e.type === 'ray') {
      const away = Math.hypot(e.origin.x - viewCenter.x, e.origin.y - viewCenter.y);
      renderEntity({ ...target, reach: target.reach + away }, e);
    } else if (constructionLinesOf(e, doc).length > 0) {
      // A block or XREF with an XLINE/RAY: its box leaves the construction line out, so never cull it, and let the
      // line reach the window from a start point far outside it.
      const starts = constructionLineStarts(e, doc);
      const away = isBBoxValid(starts)
        ? Math.max(Math.abs(starts.minX - viewCenter.x), Math.abs(starts.maxX - viewCenter.x)) +
          Math.max(Math.abs(starts.minY - viewCenter.y), Math.abs(starts.maxY - viewCenter.y))
        : 0;
      renderEntity({ ...target, reach: target.reach + away }, e);
    } else {
      // Per-window / per-tile BBox culling keeps multi-sheet tiled PDFs compact!
      const eb = entityBBox(e, doc);
      if (
        e.type !== 'point' && // a point mark has its size on paper and may reach in from outside
        isBBoxValid(eb) &&
        (eb.maxX < winMinX || eb.minX > winMaxX || eb.maxY < winMinY || eb.minY > winMaxY)
      ) {
        continue;
      }
      renderEntity(target, e);
    }
  }
  ops.push('Q');
  return docUnitToMm(doc.settings.units) * MM_TO_PT / ptPerUnit;
}

function viewportRect(vp: PaperViewport): Rect {
  return { x: vp.x * MM_TO_PT, y: vp.y * MM_TO_PT, width: vp.width * MM_TO_PT, height: vp.height * MM_TO_PT };
}

function renderNestSheetSummaryLine(
  ops: string[],
  doc: CadDocument,
  pageW: number,
  lang: AppLanguage = 'en',
  achromatic = false,
  area?: PlotAreaChoice,
): void {
  const selected = area?.kind === 'selection' ? new Set(area.ids) : undefined;
  const { windowBox } = area?.kind === 'window' ? resolvePlotArea(doc, area) : {};
  const perSheet = new Map<string, { sheetNum: number; material?: string; places: Map<string, string> }>();
  const perMatCount = new Map<string, number>();
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (tag?.role !== 'part' || typeof tag.sheet !== 'number') continue;
    const key = `${tag.run}:${tag.sheet}`;
    let entry = perSheet.get(key);
    if (!entry) {
      const mat = tag.material?.trim();
      let sheetNum: number;
      if (mat) {
        const mk = mat.toLowerCase();
        sheetNum = (perMatCount.get(mk) ?? 0) + 1;
        perMatCount.set(mk, sheetNum);
      } else {
        sheetNum = perSheet.size + 1;
      }
      entry = { sheetNum, ...(mat ? { material: mat } : {}), places: new Map<string, string>() };
      perSheet.set(key, entry);
    } else if (!entry.material && tag.material) {
      entry.material = tag.material;
    }
    // Number all sheets before filtering, so plotting just the second one keeps its number.
    if ((selected && !selected.has(e.id)) || !isEntityPlotted(e, doc) ||
        (windowBox && !entityMatchesBox(e, windowBox, true, doc))) continue;
    const placeKey = `${tag.run}:${tag.place ?? e.id}`;
    if (!entry.places.has(placeKey)) {
      entry.places.set(placeKey, printedNestPartName(tag, lang) || `#${entry.places.size + 1}`);
    }
  }
  if (perSheet.size === 0) return;

  const sheetWord = trUi('Sheet', lang, 'nest');
  const segments: string[] = [];
  for (const entry of perSheet.values()) {
    if (!entry.places.size) continue;
    const counts = new Map<string, number>();
    for (const name of entry.places.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
    const items = [...counts.entries()].map(([name, cnt]) => `${name} ×${cnt}`).join(', ');
    segments.push(entry.material ? `${entry.material} · ${sheetWord} ${entry.sheetNum}: ${items}` : `${sheetWord} ${entry.sheetNum}: ${items}`);
  }
  if (!segments.length) return;
  const fullLine = segments.join('  ·  ');
  const maxWidthPt = Math.max(120, pageW - 2 * MARGIN_PT - 12);
  const sizePt = 7.5;
  const clipped = truncateTextByWidth(fullLine, maxWidthPt, sizePt * HELVETICA_CAP_EM);
  // Pure PDF text (no vector path operators) right above the title block
  ops.push(achromatic ? '0 0 0 rg' : '0.12 0.14 0.18 rg', textOp(clipped, MARGIN_PT + 4, MARGIN_PT + TITLE_BLOCK_PT + 4, sizePt, false));
}

// Model-only exports can supply paper settings without a named layout.
function printedSheetName(layout: LayoutConfig): string {
  return layout.name ? autoLayoutNameForPaper(layout.name, layout.paperSize, layout.autoName) : '';
}

function renderTitleBlock(
  ops: string[],
  doc: CadDocument,
  layout: LayoutConfig,
  pageW: number,
  sheet: number,
  sheetCount: number,
  lang: AppLanguage = 'en',
  achromatic = false,
  sheetName = printedSheetName(layout),
): void {
  const L = titleBlockLabels(lang);
  const marginPt = layout.pageMargin === 'full' ? 0 : MARGIN_PT;
  const y = marginPt;
  const w = pageW - 2 * marginPt;
  const h = TITLE_BLOCK_PT;
  const cols = titleBlockColumns(layout);
  const at = (f: number) => marginPt + w * f;

  ops.push('1 1 1 rg', `${n(marginPt)} ${n(y)} ${n(w)} ${n(h)} re f`);
  ops.push(`${colorOps(achromatic ? '#000000' : '#1f242e')} [] 0 d 0.75 w`);
  ops.push(`${n(marginPt)} ${n(y)} ${n(w)} ${n(h)} re S`);
  for (const f of [cols.number, cols.material, cols.scale, cols.sheet]) {
    if (f !== undefined) ops.push(`${n(at(f))} ${n(y)} m ${n(at(f))} ${n(y + h)} l S`);
  }
  for (const [a, b] of cols.middle) ops.push(`${n(at(a))} ${n(y + h * 0.5)} m ${n(at(b))} ${n(y + h * 0.5)} l S`);

  const footer = L.footer(sheetName, sheet, sheetCount);
  for (const item of titleBlockTexts(doc, layout, pageW, footer, lang)) ops.push(textOp(item.text, item.x, item.y, item.sizePt, item.bold));
}

function renderLayoutPage(
  doc: CadDocument,
  layout: LayoutConfig,
  sheet: number,
  sheetCount: number,
  imageRegistry: PdfImageRegistry,
  ocgByLayer?: Map<string, string>,
  lang?: AppLanguage,
  plotArea?: PlotAreaChoice,
  sheetName = printedSheetName(layout),
): RenderedPdfPage {
  const paper = PAPER_SIZES_MM[layout.paperSize] ?? PAPER_SIZES_MM.A3;
  const long = Math.max(paper.width, paper.height);
  const short = Math.min(paper.width, paper.height);
  const pageW = (layout.orientation === 'landscape' ? long : short) * MM_TO_PT;
  const pageH = (layout.orientation === 'landscape' ? short : long) * MM_TO_PT;

  const ctx = plotContext(doc, layout);
  const achromatic = ctx.monochrome || ctx.grayscale;
  const ops: string[] = ['1 J 1 j'];
  let plottedScale = layout.scale;

  if (layout.viewports && layout.viewports.length > 0) {
    for (const source of layout.viewports) {
      const vp = fitPlotViewport(layout, source);
      const rect = viewportRect(vp);
      if (rect.width <= 0 || rect.height <= 0) continue;
      // VPCLIP boundary is given in sheet millimetres
      const clip = vp.clipPolygon?.map((p) => ({ x: p.x * MM_TO_PT, y: p.y * MM_TO_PT }));
      // The viewport's layer overrides, and its `x|A` freezes and colours on the Xrefs (xref-lag-i-laglisten-01).
      const vpDoc = viewportDocument(doc, vp);
      const vpCtx = vpDoc === doc ? ctx : { ...ctx, doc: vpDoc };
      renderModelWindow(vpCtx, ops, rect, vp.scale, vp.camera, vp.frozenLayers ?? [], clip, imageRegistry, ocgByLayer, 'viewport', undefined, vp.viewTwistAngle ?? 0);

      // The frame only with Print border on and on a printing layer (never DEFPOINTS); the view itself always prints.
      if (viewportPrintsBorder(doc, vp)) {
        ops.push(achromatic ? '0.58 0.58 0.58 RG [] 0 d 0.35 w' : '0.55 0.58 0.62 RG [] 0 d 0.35 w');
        ops.push(
          clip && clip.length >= 3
            ? `${pathOps(clip)} h S`
            : `${n(rect.x)} ${n(rect.y)} ${n(rect.width)} ${n(rect.height)} re S`,
        );
      }
    }
  } else {
    const rect = layoutModelWindowPt(layout);
    const { doc: areaDoc, windowBox } = resolvePlotArea(doc, plotArea);
    const areaCtx = areaDoc === doc ? ctx : { ...ctx, doc: areaDoc };
    plottedScale = renderModelWindow(areaCtx, ops, rect, layout.scale, null, [], undefined, imageRegistry, ocgByLayer, 'plot', windowBox);
  }

  // Page border & Title Block (a sheet with its own title block or Full page mode keeps no Desk2D outer frame)
  if (layout.pageMargin !== 'full' && (layout.showTitleBlock || !sheetHasOwnTitleArea(doc, layout))) {
    ops.push(`${colorOps(achromatic ? '#000000' : '#1f242e')} [] 0 d 1 w`);
    ops.push(`${n(MARGIN_PT)} ${n(MARGIN_PT)} ${n(pageW - 2 * MARGIN_PT)} ${n(pageH - 2 * MARGIN_PT)} re S`);
  }
  if (layout.showTitleBlock) {
    const titleLayout = layout.scale === 0 && plottedScale > 0 && plottedScale < 1 ? { ...layout, scale: 1 / Number((1 / plottedScale).toFixed(2)) } : layout;
    renderTitleBlock(ops, doc, titleLayout, pageW, sheet, sheetCount, lang, achromatic, sheetName);
    renderNestSheetSummaryLine(ops, doc, pageW, lang, achromatic, layout.viewports?.length ? undefined : plotArea);
  }

  // Paper space entities are drawn in sheet millimetres, on top of everything
  if (layout.paperEntities?.length) {
    const target: RenderTarget = {
      ctx,
      ops,
      ptPerUnit: MM_TO_PT,
      linetypeUnit: linetypeUnitLength(doc, { kind: 'paper' }),
      frozen: new Set(),
      tx: (p) => ({ x: p.x * MM_TO_PT, y: p.y * MM_TO_PT }),
      reach: long * 4,
      imageRegistry,
      ocgByLayer,
      windowHeightPt: pageH,
      inPaperSpace: true,
      fieldSpace: layout,
    };
    ops.push('q');
    for (const e of layout.paperEntities) renderEntity(target, e);
    ops.push('Q');
  }

  return { width: pageW, height: pageH, content: ops.join('\n') + '\n', bookmark: sheetName };
}

// ---------- DOCUMENT ASSEMBLY ----------

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function utf8Bytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function xmlEscape(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface PdfExportOptions {
  /** Emit PDF Optional Content Groups (OCG) for toggleable CAD layers in PDF viewers (GAP-05) */
  includeLayers?: boolean;
  /** Emit archival XMP metadata, embedded sRGB ICC OutputIntent, deterministic /ID, and suppress transparency (GAP-05) */
  pdfA?: boolean;
  /** Optional document title for PDF properties and archival XMP */
  title?: string;
  /** Language of Desk2D's title block labels (default English) */
  lang?: AppLanguage;
  /** Transient plot area choice (Whole drawing, Selection, or mouse-picked Window). Ignored on layouts with viewports. */
  plotArea?: PlotAreaChoice;
  /**
   * What the title block's footer line and the bookmark call the printed sheet, instead of the layout's name. Plot from
   * Model borrows a sheet's paper settings and prints "Model" here (mtext-lagfarve-01).
   */
  sheetName?: string;
}

interface OcgLayerEntry {
  key: string;
  name: string;
  on: boolean;
}

function buildOcgRegistry(docs: readonly CadDocument[]): {
  entries: OcgLayerEntry[];
  ocgByLayer: Map<string, string>;
} {
  const entries: OcgLayerEntry[] = [];
  const ocgByLayer = new Map<string, string>();
  const addLayer = (name: string, on: boolean) => {
    const norm = name.toLowerCase();
    if (ocgByLayer.has(norm)) return;
    const key = `OC_L${entries.length}`;
    ocgByLayer.set(norm, key);
    entries.push({ key, name, on });
  };
  for (const doc of docs) {
    for (const lay of doc.layers) {
      if (lay.printable === false) continue;
      addLayer(lay.name, lay.visible && !lay.frozen);
    }
    for (const e of doc.entities) addLayer(e.layer, true);
  }
  return { entries, ocgByLayer };
}

/**
 * Build a compact, spec-valid ICC v2.1 sRGB IEC61966-2.1 profile (528 bytes)
 * with D50 illuminant, sRGB XYZ primaries, and gamma 2.2 TRCs for `/DestOutputProfile`.
 */
function buildMinimalSrgbIccProfile(): Uint8Array {
  // 128-byte header + 4-byte tag count + 9*12 tag table (108) = 240 bytes, followed by tag payloads
  const tags: Array<{ sig: string; data: Uint8Array }> = [];
  const u32 = (v: number): Uint8Array => {
    const b = new Uint8Array(4);
    b[0] = (v >>> 24) & 0xff;
    b[1] = (v >>> 16) & 0xff;
    b[2] = (v >>> 8) & 0xff;
    b[3] = v & 0xff;
    return b;
  };
  const s15Fixed16 = (val: number): Uint8Array => u32(Math.round(val * 65536) >>> 0);
  const concat = (...arrs: Uint8Array[]): Uint8Array => {
    const len = arrs.reduce((a, b) => a + b.length, 0);
    const out = new Uint8Array(len);
    let p = 0;
    for (const a of arrs) {
      out.set(a, p);
      p += a.length;
    }
    return out;
  };
  const makeXyz = (x: number, y: number, z: number): Uint8Array =>
    concat(asciiBytes('XYZ '), new Uint8Array(4), s15Fixed16(x), s15Fixed16(y), s15Fixed16(z));
  const makeText = (txt: string): Uint8Array => concat(asciiBytes('text'), new Uint8Array(4), asciiBytes(`${txt}\0`));
  const makeDesc = (txt: string): Uint8Array => {
    const strBytes = asciiBytes(`${txt}\0`);
    return concat(
      asciiBytes('desc'),
      new Uint8Array(4),
      u32(strBytes.length),
      strBytes,
      new Uint8Array(4 + 4 + 2 + 1 + 67), // Unicode & ScriptCode empty slots per ICC v2 desc spec
    );
  };
  // Gamma 2.2 curve tag (count=1, u8Fixed8 = 2.2 * 256 = 563)
  const gamma22 = concat(asciiBytes('curv'), new Uint8Array(4), u32(1), new Uint8Array([0x02, 0x33, 0x00, 0x00]));

  tags.push({ sig: 'desc', data: makeDesc('sRGB IEC61966-2.1') });
  tags.push({ sig: 'cprt', data: makeText('Public Domain minimal sRGB profile (Desk2D)') });
  tags.push({ sig: 'wtpt', data: makeXyz(0.95045, 1.0, 1.08905) });
  tags.push({ sig: 'rXYZ', data: makeXyz(0.43607, 0.22249, 0.01392) });
  tags.push({ sig: 'gXYZ', data: makeXyz(0.38515, 0.71687, 0.09708) });
  tags.push({ sig: 'bXYZ', data: makeXyz(0.14307, 0.06061, 0.71410) });
  tags.push({ sig: 'rTRC', data: gamma22 });
  tags.push({ sig: 'gTRC', data: gamma22 });
  tags.push({ sig: 'bTRC', data: gamma22 });

  const headerSize = 128;
  const tableSize = 4 + tags.length * 12;
  let dataOffset = headerSize + tableSize;
  const paddedTags = tags.map((t) => {
    const pad = (4 - (t.data.length % 4)) % 4;
    const offset = dataOffset;
    dataOffset += t.data.length + pad;
    return { sig: t.sig, offset, size: t.data.length, padded: pad > 0 ? concat(t.data, new Uint8Array(pad)) : t.data };
  });

  const totalSize = dataOffset;
  const out = new Uint8Array(totalSize);
  out.set(u32(totalSize), 0); // Profile size
  // Preferred CMM (bytes 4..7) = 0 per ICC spec for generic profiles
  out.set(new Uint8Array([0x02, 0x10, 0x00, 0x00]), 8); // ICC v2.1.0
  out.set(asciiBytes('mntr'), 12); // Display device class
  out.set(asciiBytes('RGB '), 16); // Color space
  out.set(asciiBytes('XYZ '), 20); // PCS
  // Date 2026-01-01 00:00:00 (deterministic)
  out.set(new Uint8Array([0x07, 0xea, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), 24);
  out.set(asciiBytes('acsp'), 36); // Profile file signature
  // Primary platform (bytes 40..43) = 0 (platform-independent)
  // PCS Illuminant D50 (0.9642, 1.0000, 0.8249)
  out.set(s15Fixed16(0.9642), 68);
  out.set(s15Fixed16(1.0), 72);
  out.set(s15Fixed16(0.8249), 76);

  out.set(u32(paddedTags.length), headerSize);
  let tblPos = headerSize + 4;
  for (const ptTag of paddedTags) {
    out.set(asciiBytes(ptTag.sig), tblPos);
    out.set(u32(ptTag.offset), tblPos + 4);
    out.set(u32(ptTag.size), tblPos + 8);
    tblPos += 12;
    out.set(ptTag.padded, ptTag.offset);
  }
  return out;
}

const MINIMAL_SRGB_ICC_BYTES = buildMinimalSrgbIccProfile();

function buildArchivalXmpPacket(title: string, includeLayers: boolean): Uint8Array {
  const safeTitle = xmlEscape(title || 'Desk2D Drawing');
  // Honest archival XMP metadata packet (does NOT assert ISO 19005 pdfaid conformance since Base14 fonts are unembedded)
  const desc = xmlEscape(
    `Desk2D vector CAD PDF with embedded sRGB ICC OutputIntent${includeLayers ? ' and OCG CAD layers' : ''} (uses standard unembedded Base14 PDF fonts).`,
  );
  const xml =
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">\n` +
    `  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n` +
    `    <rdf:Description rdf:about=""\n` +
    `      xmlns:dc="http://purl.org/dc/elements/1.1/"\n` +
    `      xmlns:xmp="http://ns.adobe.com/xap/1.0/"\n` +
    `      xmlns:pdf="http://ns.adobe.com/pdf/1.3/">\n` +
    `      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${safeTitle}</rdf:li></rdf:Alt></dc:title>\n` +
    `      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${desc}</rdf:li></rdf:Alt></dc:description>\n` +
    `      <xmp:CreatorTool>Desk2D</xmp:CreatorTool>\n` +
    `      <pdf:Producer>Desk2D Pure-TS Vector PDF Engine</pdf:Producer>\n` +
    `    </rdf:Description>\n` +
    `  </rdf:RDF>\n` +
    `</x:xmpmeta>\n` +
    `<?xpacket end="w"?>`;
  return utf8Bytes(xml);
}

function deterministicHexIdFromPages(title: string, pages: readonly RenderedPdfPage[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const mix = (str: string) => {
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    }
  };
  mix(title);
  for (const p of pages) {
    mix(`${p.width}x${p.height}:`);
    mix(p.content);
  }
  const a = h1.toString(16).padStart(8, '0');
  const b = h2.toString(16).padStart(8, '0');
  return `${a}${b}${((h1 ^ h2) >>> 0).toString(16).padStart(8, '0')}${((h1 + h2) >>> 0).toString(16).padStart(8, '0')}`.toUpperCase();
}

function encodePdfNameString(name: string): string {
  // Use UTF-16BE hex string for non-ASCII layer and bookmark names so Danish/international characters display accurately
  let hasNonAscii = false;
  for (let i = 0; i < name.length; i++) {
    if (name.charCodeAt(i) > 0x7e || name.charCodeAt(i) < 0x20) {
      hasNonAscii = true;
      break;
    }
  }
  if (hasNonAscii) {
    return `<FEFF${encodePdfUtf16BeHex(name)}>`;
  }
  return `(${pdfEscapeWinAnsi(name)})`;
}

export interface RenderedPdfPage {
  bookmark?: string;
  width: number;
  height: number;
  content: string;
}

function assemblePdfBinary(
  renderedPages: readonly RenderedPdfPage[],
  imageRegistry: PdfImageRegistry,
  ocgEntries: readonly OcgLayerEntry[],
  options: PdfExportOptions,
): Uint8Array {
  const includeLayers = Boolean(options.includeLayers && ocgEntries.length > 0);
  const pdfA = Boolean(options.pdfA);
  const pdfVersion = includeLayers ? '1.5' : '1.4';

  const pdfObjects: Uint8Array[] = [
    asciiBytes(''), // 1 = Catalog (patched below)
    asciiBytes(''), // 2 = Pages (patched below)
    asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
    asciiBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>'),
    asciiBytes('<< /Type /Font /Subtype /Type0 /BaseFont /MS-Gothic /Encoding /UniJIS-UTF16-H /DescendantFonts [7 0 R] >>'),
    asciiBytes(
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /MS-Gothic ' +
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 /FontDescriptor 8 0 R >>',
    ),
    asciiBytes(
      '<< /Type /FontDescriptor /FontName /MS-Gothic /Flags 4 /FontBBox [-100 -250 1100 950] ' +
        '/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>',
    ),
    asciiBytes('<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [10 0 R] >>'),
    asciiBytes(
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light ' +
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 /FontDescriptor 11 0 R >>',
    ),
    asciiBytes(
      '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-100 -250 1100 950] ' +
        '/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>',
    ),
    asciiBytes('<< /Type /Font /Subtype /Type0 /BaseFont /MalgunGothic /Encoding /UniKS-UTF16-H /DescendantFonts [13 0 R] >>'),
    asciiBytes(
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /MalgunGothic ' +
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /DW 1000 /FontDescriptor 14 0 R >>',
    ),
    asciiBytes(
      '<< /Type /FontDescriptor /FontName /MalgunGothic /Flags 4 /FontBBox [-100 -250 1100 950] ' +
        '/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>',
    ),
  ];

  const makeStreamObj = (dict: string, data: Uint8Array): Uint8Array => {
    const head = asciiBytes(`${dict}\nstream\n`);
    const tail = asciiBytes('\nendstream');
    const merged = new Uint8Array(head.length + data.length + tail.length);
    merged.set(head, 0);
    merged.set(data, head.length);
    merged.set(tail, head.length + data.length);
    return merged;
  };

  const xObjectEntries: string[] = [];
  for (const img of imageRegistry.images) {
    let smaskObjNum = 0;
    if (img.decoded.softMask) {
      smaskObjNum = pdfObjects.length + 1;
      const sm = img.decoded.softMask;
      pdfObjects.push(
        makeStreamObj(
          `<< /Type /XObject /Subtype /Image /Width ${sm.width} /Height ${sm.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${sm.data.length} >>`,
          sm.data,
        ),
      );
    }
    const imObjNum = pdfObjects.length + 1;
    const filterPart = img.decoded.filter ? ` /Filter ${img.decoded.filter}` : '';
    const parmsPart = img.decoded.decodeParms ? ` /DecodeParms ${img.decoded.decodeParms}` : '';
    const decodePart = img.decoded.decode ? ` /Decode ${img.decoded.decode}` : '';
    const smaskPart = smaskObjNum > 0 ? ` /SMask ${smaskObjNum} 0 R` : '';
    pdfObjects.push(
      makeStreamObj(
        `<< /Type /XObject /Subtype /Image /Width ${img.decoded.width} /Height ${img.decoded.height} ` +
          `/ColorSpace ${img.decoded.colorSpace} /BitsPerComponent ${img.decoded.bitsPerComponent}` +
          `${filterPart}${parmsPart}${decodePart}${smaskPart} /Length ${img.decoded.data.length} >>`,
        img.decoded.data,
      ),
    );
    xObjectEntries.push(`/${img.name} ${imObjNum} 0 R`);
  }

  const extGsEntries: string[] = [];
  for (const gs of imageRegistry.extGStates) {
    const gsObjNum = pdfObjects.length + 1;
    pdfObjects.push(asciiBytes(`<< /Type /ExtGState /ca ${n(gs.alpha)} /CA ${n(gs.alpha)} >>`));
    extGsEntries.push(`/${gs.name} ${gsObjNum} 0 R`);
  }

  // Optional Content Groups (OCG) for toggleable CAD layers (GAP-05)
  const ocgPropEntries: string[] = [];
  const ocgAllRefs: string[] = [];
  const ocgOnRefs: string[] = [];
  const ocgOffRefs: string[] = [];
  if (includeLayers) {
    for (const ocg of ocgEntries) {
      const ocgNum = pdfObjects.length + 1;
      const nameToken = encodePdfNameString(ocg.name || ocg.key || 'Layer');
      pdfObjects.push(asciiBytes(`<< /Type /OCG /Name ${nameToken} >>`));
      const ref = `${ocgNum} 0 R`;
      ocgPropEntries.push(`/${ocg.key} ${ref}`);
      ocgAllRefs.push(ref);
      if (ocg.on) ocgOnRefs.push(ref);
      else ocgOffRefs.push(ref);
    }
  }

  // Optional Archival XMP Metadata & Embedded sRGB ICC OutputIntent (GAP-05)
  let metadataObjNum = 0;
  let outputIntentObjNum = 0;
  if (pdfA) {
    const xmpBytes = buildArchivalXmpPacket(options.title ?? 'Desk2D Drawing', includeLayers);
    metadataObjNum = pdfObjects.length + 1;
    pdfObjects.push(
      makeStreamObj(`<< /Type /Metadata /Subtype /XML /Length ${xmpBytes.length} >>`, xmpBytes),
    );
    const iccObjNum = pdfObjects.length + 1;
    pdfObjects.push(
      makeStreamObj(`<< /N 3 /Length ${MINIMAL_SRGB_ICC_BYTES.length} >>`, MINIMAL_SRGB_ICC_BYTES),
    );
    outputIntentObjNum = pdfObjects.length + 1;
    pdfObjects.push(
      asciiBytes(
        '<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) ' +
          `/RegistryName (http://www.color.org) /Info (sRGB IEC61966-2.1) /DestOutputProfile ${iccObjNum} 0 R >>`,
      ),
    );
  }

  // Embedded CJK glyphs (/F7), only when this export used any: Latin-only PDFs keep their exact bytes.
  let cjkFontRes = '';
  const cjkCollector = activeCjkPdfCollector();
  const cjkObjects = cjkCollector ? cjkPdfFontObjects(cjkCollector, pdfObjects.length + 1) : null;
  if (cjkObjects) {
    cjkFontRes = ` /F7 ${pdfObjects.length + 1} 0 R`;
    for (const o of cjkObjects) pdfObjects.push(o.stream ? makeStreamObj(o.dict, o.stream) : asciiBytes(o.dict));
  }

  let extraFontRes = '';
  for (const ef of imageRegistry.extraFonts) {
    const fObjNum = pdfObjects.length + 1;
    pdfObjects.push(asciiBytes(`<< /Type /Font /Subtype /Type1 /BaseFont /${ef.baseFont} /Encoding /WinAnsiEncoding >>`));
    extraFontRes += ` /${ef.name} ${fObjNum} 0 R`;
  }

  const xObjRes = xObjectEntries.length > 0 ? ` /XObject << ${xObjectEntries.join(' ')} >>` : '';
  const extGsRes = extGsEntries.length > 0 ? ` /ExtGState << ${extGsEntries.join(' ')} >>` : '';
  const propRes = ocgPropEntries.length > 0 ? ` /Properties << ${ocgPropEntries.join(' ')} >>` : '';
  const fontRes = `/Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R /F5 9 0 R /F6 12 0 R${cjkFontRes}${extraFontRes} >>`;
  const pageObjNums: number[] = [];
  const bookmarks: { name: string; page: number }[] = [];

  for (const page of renderedPages) {
    const pageNum = pdfObjects.length + 1;
    const contentNum = pageNum + 1;
    pageObjNums.push(pageNum);
    if (page.bookmark) bookmarks.push({ name: page.bookmark, page: pageNum });
    pdfObjects.push(
      asciiBytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(page.width)} ${n(page.height)}] ` +
          `/Resources << ${fontRes}${xObjRes}${extGsRes}${propRes} >> /Contents ${contentNum} 0 R >>`,
      ),
      makeStreamObj(`<< /Length ${page.content.length} >>`, asciiBytes(page.content)),
    );
  }

  const catalogParts = ['/Type /Catalog', '/Pages 2 0 R'];
  // One flat outline in printed order. A copied sheet can have the same title as its source.
  if (bookmarks.length) {
    const root = pdfObjects.length + 1;
    const count = bookmarks.length;
    catalogParts.push(`/Outlines ${root} 0 R`);
    pdfObjects.push(asciiBytes(`<< /Type /Outlines /First ${root + 1} 0 R /Last ${root + count} 0 R /Count ${count} >>`));
    bookmarks.forEach(({ name, page }, i) => {
      const item = root + 1 + i;
      const prev = i > 0 ? ` /Prev ${item - 1} 0 R` : '';
      const next = i + 1 < count ? ` /Next ${item + 1} 0 R` : '';
      pdfObjects.push(asciiBytes(
        `<< /Title ${encodePdfNameString(name)} /Parent ${root} 0 R${prev}${next} /Dest [${page} 0 R /Fit] >>`,
      ));
    });
  }
  if (includeLayers) {
    const onPart = ocgOnRefs.length > 0 ? ` /ON [${ocgOnRefs.join(' ')}]` : '';
    const offPart = ocgOffRefs.length > 0 ? ` /OFF [${ocgOffRefs.join(' ')}]` : '';
    catalogParts.push(
      `/OCProperties << /OCGs [${ocgAllRefs.join(' ')}] /D << /Name (CAD Layers) /BaseState /ON /Order [${ocgAllRefs.join(' ')}]${onPart}${offPart} >> >>`,
    );
  }
  if (pdfA) {
    catalogParts.push(`/Metadata ${metadataObjNum} 0 R`);
    catalogParts.push(`/OutputIntents [${outputIntentObjNum} 0 R]`);
  }
  pdfObjects[0] = asciiBytes(`<< ${catalogParts.join(' ')} >>`);
  pdfObjects[1] = asciiBytes(
    `<< /Type /Pages /Kids [${pageObjNums.map((num) => `${num} 0 R`).join(' ')}] /Count ${renderedPages.length} >>`,
  );

  // The document property is independent of page bookmarks. Append it after the numbered page objects.
  const info = pdfObjects.push(asciiBytes(`<< /Title ${encodePdfNameString(options.title || 'Desk2D Drawing')} >>`));

  // Byte-accurate PDF binary assembly (handles arbitrary raw binary Image XObject streams!)
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  const emit = (chunk: Uint8Array) => {
    chunks.push(chunk);
    totalLen += chunk.length;
  };
  const headerPrefix = asciiBytes(`%PDF-${pdfVersion}\n`);
  const headerBinary = new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
  emit(headerPrefix);
  emit(headerBinary);
  const offsets: number[] = [];
  for (let i = 0; i < pdfObjects.length; i++) {
    offsets.push(totalLen);
    emit(asciiBytes(`${i + 1} 0 obj\n`));
    emit(pdfObjects[i]);
    emit(asciiBytes('\nendobj\n'));
  }

  const xrefStart = totalLen;
  let trailer = `xref\n0 ${pdfObjects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) trailer += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const idPart = pdfA
    ? (() => {
        const hex = deterministicHexIdFromPages(options.title ?? 'Desk2D', renderedPages);
        return ` /ID [<${hex}> <${hex}>]`;
      })()
    : '';
  trailer += `trailer\n<< /Size ${pdfObjects.length + 1} /Root 1 0 R /Info ${info} 0 R${idPart} >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  emit(asciiBytes(trailer));

  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const ch of chunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  return out;
}

/**
 * Publish layouts into a single PDF, one page each. Without `layoutIds` every layout is
 * published in document order; otherwise pages follow the order of `layoutIds`.
 * Supports toggleable PDF OCG CAD layers (`includeLayers`) and PDF/A archival profile (`pdfA`).
 */
export function exportMultiLayoutPdf(
  doc: CadDocument,
  layoutIds?: string[],
  options?: PdfExportOptions,
): Uint8Array {
  return withCjkPdfCollector(() => exportMultiLayoutPdfPages(doc, layoutIds, options));
}

function exportMultiLayoutPdfPages(
  doc: CadDocument,
  layoutIds?: string[],
  options?: PdfExportOptions,
): Uint8Array {
  const available = doc.layouts.length > 0 ? doc.layouts : [createDefaultLayouts()[0]];
  const layouts = layoutIds
    ? layoutIds.map((id) => {
        const layout = available.find((l) => l.id === id);
        if (!layout) throw new Error(`PUBLISH: unknown layout id "${id}".`);
        return layout;
      })
    : available;
  if (layouts.length === 0) throw new Error('PUBLISH: no layouts selected.');

  const includeLayers = options?.includeLayers ?? layouts.some((l) => Boolean(l.includeLayers));
  const pdfA = options?.pdfA ?? layouts.some((l) => Boolean(l.pdfA));
  const { entries: ocgEntries, ocgByLayer } = includeLayers
    ? buildOcgRegistry([doc])
    : { entries: [] as OcgLayerEntry[], ocgByLayer: undefined };

  const imageRegistry = createPdfImageRegistry();
  const renderedPages = layouts.map((layout, i) =>
    renderLayoutPage(doc, layout, i + 1, layouts.length, imageRegistry, ocgByLayer, options?.lang, options?.plotArea, options?.sheetName),
  );
  return assemblePdfBinary(renderedPages, imageRegistry, ocgEntries, {
    includeLayers,
    pdfA,
    title: options?.title ?? (layouts.length === 1 ? resolveSheetTitle(layouts[0], doc.name) : drawingBaseName(doc.name)),
  });
}

/**
 * Publish layouts across MULTIPLE separate `CadDocument` files into a single combined PDF (GAP-09 Sheet Set Manager).
 */
export function exportMultiDocumentPdf(
  sheets: ReadonlyArray<{ doc: CadDocument; layout: LayoutConfig }>,
  options?: PdfExportOptions,
): Uint8Array {
  return withCjkPdfCollector(() => exportMultiDocumentPdfPages(sheets, options));
}

function exportMultiDocumentPdfPages(
  sheets: ReadonlyArray<{ doc: CadDocument; layout: LayoutConfig }>,
  options?: PdfExportOptions,
): Uint8Array {
  if (sheets.length === 0) throw new Error('SHEETSET: no sheets to publish.');
  const includeLayers = Boolean(options?.includeLayers);
  const pdfA = Boolean(options?.pdfA);
  const { entries: ocgEntries, ocgByLayer } = includeLayers
    ? buildOcgRegistry(sheets.map((s) => s.doc))
    : { entries: [] as OcgLayerEntry[], ocgByLayer: undefined };
  const imageRegistry = createPdfImageRegistry();
  const renderedPages = sheets.map((s, i) =>
    renderLayoutPage(s.doc, s.layout, i + 1, sheets.length, imageRegistry, ocgByLayer, options?.lang),
  );
  return assemblePdfBinary(renderedPages, imageRegistry, ocgEntries, {
    includeLayers,
    pdfA,
    title: sheets.length === 1
      ? resolveSheetTitle(sheets[0].layout, sheets[0].doc.name)
      : sheets.every(s => s.doc === sheets[0].doc)
        ? drawingBaseName(sheets[0].doc.name)
        : options?.title ?? 'Desk2D Sheet Set',
  });
}

// ============================================================================
// GAP-02: 1:1 Tiled / Poster Print over multiple A4 / A3 / Letter sheets
// ============================================================================

export interface TiledPdfOptions extends PdfExportOptions {
  paperSize?: PaperSizeName;
  orientation?: 'landscape' | 'portrait';
  /** Physical scale denominator (default 1 = exact 1:1 print; e.g. 2 = 1:2) */
  scale?: number;
  /** Printable margin on all 4 sheet edges in mm (default 10) */
  marginMm?: number;
  /** Overlap strip between neighboring tiles in mm (default 10) */
  overlapMm?: number;
  /** Draw registration crosshairs, cut ticks and tile labels (default true) */
  cropMarks?: boolean;
  /** Monochrome output */
  monochrome?: boolean;
  /** Darken pale strokes/text on white paper (default true when not monochrome) */
  autoDarkenLightColors?: boolean;
  /** Optional CTB/STB plot style name */
  plotStyleName?: string;
}

export interface TiledPdfGrid {
  cols: number;
  rows: number;
  totalSheets: number;
  sheetWidthMm: number;
  sheetHeightMm: number;
  printableWidthMm: number;
  printableHeightMm: number;
  overlapMm: number;
  stepWidthMm: number;
  stepHeightMm: number;
  drawingWidthMm: number;
  drawingHeightMm: number;
  scale: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MAX_TILED_SHEETS = 200;

export function computeTiledPdfGrid(doc: CadDocument, options: TiledPdfOptions = {}): TiledPdfGrid {
  const paper = PAPER_SIZES_MM[options.paperSize ?? 'A4'] ?? PAPER_SIZES_MM.A4;
  const long = Math.max(paper.width, paper.height);
  const short = Math.min(paper.width, paper.height);
  const landscape = (options.orientation ?? 'landscape') === 'landscape';
  const sheetWidthMm = landscape ? long : short;
  const sheetHeightMm = landscape ? short : long;
  const marginMm = Math.max(4, Math.min(30, options.marginMm ?? 10));
  const printableWidthMm = Math.max(20, sheetWidthMm - 2 * marginMm);
  const printableHeightMm = Math.max(20, sheetHeightMm - 2 * marginMm);
  const overlapMm = Math.max(0, Math.min(Math.min(printableWidthMm, printableHeightMm) * 0.4, options.overlapMm ?? 10));
  const stepWidthMm = Math.max(10, printableWidthMm - overlapMm);
  const stepHeightMm = Math.max(10, printableHeightMm - overlapMm);
  const scale = options.scale && options.scale > 0 ? options.scale : 1;

  // Tiles cover what prints: a far-away DEFPOINTS frame must not add empty sheets.
  const { doc: areaDoc, windowBox } = resolvePlotArea(doc, options.plotArea);
  let bb = windowBox ?? (plotExtents(areaDoc, areaDoc.entities, { bounds: (e) => pointMarkBBox(e, areaDoc) }) ?? { minX: 0, minY: 0, maxX: 100, maxY: 100 });
  const uMm = unitToMm(areaDoc);
  // Keep point marks on the poster whole: their room on paper, in drawing units at this scale.
  const markPad = windowBox ? 0 : (pointMarkPadPt(areaDoc, new Set(), printableHeightMm * MM_TO_PT) / MM_TO_PT) * (scale / uMm);
  if (markPad > 0) bb = { minX: bb.minX - markPad, minY: bb.minY - markPad, maxX: bb.maxX + markPad, maxY: bb.maxY + markPad };

  const drawingWidthMm = Math.max(1, ((bb.maxX - bb.minX) * uMm) / scale);
  const drawingHeightMm = Math.max(1, ((bb.maxY - bb.minY) * uMm) / scale);

  const cols = Math.max(
    1,
    drawingWidthMm <= printableWidthMm + 1e-6
      ? 1
      : 1 + Math.ceil((drawingWidthMm - printableWidthMm) / stepWidthMm),
  );
  const rows = Math.max(
    1,
    drawingHeightMm <= printableHeightMm + 1e-6
      ? 1
      : 1 + Math.ceil((drawingHeightMm - printableHeightMm) / stepHeightMm),
  );

  return {
    cols,
    rows,
    totalSheets: cols * rows,
    sheetWidthMm,
    sheetHeightMm,
    printableWidthMm,
    printableHeightMm,
    overlapMm,
    stepWidthMm,
    stepHeightMm,
    drawingWidthMm,
    drawingHeightMm,
    scale,
    minX: bb.minX,
    minY: bb.minY,
    maxX: bb.maxX,
    maxY: bb.maxY,
  };
}

/**
 * GAP-02: Export a multi-sheet 1:1 (or 1:N) tiled / poster PDF across A4/A3/Letter sheets
 * with configurable overlap and corner registration / cut marks for workshop assembly.
 */
export function exportTiledPdf(doc: CadDocument, options: TiledPdfOptions = {}): Uint8Array {
  return withCjkPdfCollector(() => exportTiledPdfPages(doc, options));
}

function exportTiledPdfPages(doc: CadDocument, options: TiledPdfOptions): Uint8Array {
  const grid = computeTiledPdfGrid(doc, options);
  if (grid.totalSheets > MAX_TILED_SHEETS) {
    throw new Error(
      `TILEDPLOT: Drawing at ${formatDrawingScale(grid.scale)} requires ${grid.cols}x${grid.rows} = ${grid.totalSheets} sheets (limit ${MAX_TILED_SHEETS}). Increase plot scale or choose larger paper.`,
    );
  }

  const paperSize = options.paperSize ?? 'A4';
  const orientation = options.orientation ?? 'landscape';
  const marginMm = (grid.sheetWidthMm - grid.printableWidthMm) * 0.5;
  const marginPt = marginMm * MM_TO_PT;
  const pageW = grid.sheetWidthMm * MM_TO_PT;
  const pageH = grid.sheetHeightMm * MM_TO_PT;
  const printRect: Rect = {
    x: marginPt,
    y: marginPt,
    width: grid.printableWidthMm * MM_TO_PT,
    height: grid.printableHeightMm * MM_TO_PT,
  };

  const syntheticLayout: LayoutConfig = {
    id: 'tiled',
    name: 'Tiled Plot',
    paperSize,
    orientation,
    scale: grid.scale,
    monochrome: Boolean(options.monochrome),
    autoDarkenLightColors: options.autoDarkenLightColors,
    showTitleBlock: false,
    title: doc.name,
    author: '',
    drawingNumber: '',
    revision: '',
    plotStyleName: options.plotStyleName,
  };
  const { doc: areaDoc, windowBox } = resolvePlotArea(doc, options.plotArea);
  const ctx = plotContext(areaDoc, syntheticLayout);
  const includeLayers = Boolean(options.includeLayers);
  const { entries: ocgEntries, ocgByLayer } = includeLayers
    ? buildOcgRegistry([areaDoc])
    : { entries: [] as OcgLayerEntry[], ocgByLayer: undefined };

  const uMm = unitToMm(areaDoc);
  const worldPerMm = grid.scale / uMm;
  const tileWorldW = grid.printableWidthMm * worldPerMm;
  const tileWorldH = grid.printableHeightMm * worldPerMm;
  const stepWorldW = grid.stepWidthMm * worldPerMm;
  const stepWorldH = grid.stepHeightMm * worldPerMm;

  const cropMarks = options.cropMarks ?? true;
  const imageRegistry = createPdfImageRegistry();
  const pages: RenderedPdfPage[] = [];

  // Row 0 = top row of poster, increasing downward for intuitive R1C1 top-left assembly!
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      const ops: string[] = ['1 J 1 j'];
      const tileCenterX = grid.minX + col * stepWorldW + tileWorldW * 0.5;
      const tileCenterY = grid.maxY - row * stepWorldH - tileWorldH * 0.5;

      renderModelWindow(
        ctx,
        ops,
        printRect,
        grid.scale,
        { x: tileCenterX, y: tileCenterY },
        [],
        undefined,
        imageRegistry,
        ocgByLayer,
        'plot',
        windowBox,
      );

      if (cropMarks) {
        ops.push('0.35 0.35 0.35 RG [] 0 d 0.4 w');
        // Dashed printable frame border
        ops.push('[3 3] 0 d');
        ops.push(`${n(printRect.x)} ${n(printRect.y)} ${n(printRect.width)} ${n(printRect.height)} re S`);
        ops.push('[] 0 d 0.55 w');

        // Corner registration crosshairs (+ inside target circle) at all 4 printable corners
        const corners = [
          { x: printRect.x, y: printRect.y },
          { x: printRect.x + printRect.width, y: printRect.y },
          { x: printRect.x + printRect.width, y: printRect.y + printRect.height },
          { x: printRect.x, y: printRect.y + printRect.height },
        ];
        const arm = 3.5 * MM_TO_PT;
        const rad = 1.6 * MM_TO_PT;
        for (const c of corners) {
          ops.push(`${n(c.x - arm)} ${n(c.y)} m ${n(c.x + arm)} ${n(c.y)} l S`);
          ops.push(`${n(c.x)} ${n(c.y - arm)} m ${n(c.x)} ${n(c.y + arm)} l S`);
          const k = rad * 0.55228475;
          ops.push(
            `${n(c.x + rad)} ${n(c.y)} m ` +
              `${n(c.x + rad)} ${n(c.y + k)} ${n(c.x + k)} ${n(c.y + rad)} ${n(c.x)} ${n(c.y + rad)} c ` +
              `${n(c.x - k)} ${n(c.y + rad)} ${n(c.x - rad)} ${n(c.y + k)} ${n(c.x - rad)} ${n(c.y)} c ` +
              `${n(c.x - rad)} ${n(c.y - k)} ${n(c.x - k)} ${n(c.y - rad)} ${n(c.x)} ${n(c.y - rad)} c ` +
              `${n(c.x + k)} ${n(c.y - rad)} ${n(c.x + rad)} ${n(c.y - k)} ${n(c.x + rad)} ${n(c.y)} c S`,
          );
        }

        // Overlap seam tick lines if overlap > 0
        if (grid.overlapMm > 0.5) {
          const ovPt = grid.overlapMm * MM_TO_PT;
          ops.push('0.6 0.6 0.6 RG [2 2] 0 d 0.35 w');
          if (col > 0) {
            ops.push(`${n(printRect.x + ovPt)} ${n(printRect.y)} m ${n(printRect.x + ovPt)} ${n(printRect.y + printRect.height)} l S`);
          }
          if (row > 0) {
            ops.push(`${n(printRect.x)} ${n(printRect.y + printRect.height - ovPt)} m ${n(printRect.x + printRect.width)} ${n(printRect.y + printRect.height - ovPt)} l S`);
          }
        }

        // Tile assembly label in bottom margin, cleanly clear of the bottom-left registration crosshair
        ops.push('0.15 0.15 0.15 rg');
        const lbl = `Desk2D Tiled Print | Tile R${row + 1}C${col + 1} (${grid.cols}x${grid.rows}, Sheet ${row * grid.cols + col + 1}/${grid.totalSheets}) | Scale ${formatDrawingScale(grid.scale)} | Overlap ${grid.overlapMm}mm | ${paperSize} | ${doc.name}`;
        const footerX = printRect.x + arm + 2 * MM_TO_PT;
        const footerY = Math.max(3, Math.min(marginPt - arm - 7.5, marginPt * 0.3));
        ops.push(textOp(lbl, footerX, footerY, 6.5, false));
      }

      pages.push({ width: pageW, height: pageH, content: ops.join('\n') + '\n' });
    }
  }

  return assemblePdfBinary(pages, imageRegistry, ocgEntries, {
    includeLayers,
    pdfA: Boolean(options.pdfA),
    title: options.title ?? `${doc.name} (Tiled ${formatDrawingScale(grid.scale)})`,
  });
}

/**
 * Inspect all text-bearing entities and layout title blocks in `doc` and report any
 * script/glyph simplifications applied by the zero-dependency Vector PDF exporter
 * (e.g. unsupported scripts rendered as fallback boxes while preserved in `/ActualText`).
 */
export function summarizePdfExportSimplifications(doc: CadDocument): string[] {
  const texts: string[] = [];
  const visitedBlocks = new Set<string>();
  const collectEntities = (ents: readonly CadEntity[], fieldSpace: FieldEvalContext['space']) => {
    const fCtx: FieldEvalContext = { space: fieldSpace };
    const spaceKey = typeof fieldSpace === 'object' ? fieldSpace.id : String(fieldSpace ?? 'model');
    for (const e of ents) {
      if (e.type === 'text' || e.type === 'mtext') {
        texts.push(evaluateFieldText(e.fieldExpr || e.text, doc, e, fCtx));
      } else if (e.type === 'arctext') {
        texts.push(evaluateFieldText(e.text, doc, e, fCtx));
      } else if (e.type === 'leader' && e.text) {
        texts.push(evaluateFieldText(e.text, doc, e, fCtx));
      } else if (e.type === 'dimension' && e.textOverride) {
        texts.push(evaluateFieldText(e.textOverride, doc, e, fCtx));
      } else if (e.type === 'table') {
        if (e.title) texts.push(evaluateFieldText(e.title, doc, e, fCtx));
        for (const row of e.cells) for (const cell of row) texts.push(evaluateFieldText(cell, doc, e, fCtx));
      } else if (e.type === 'tolerance') {
        for (const row of getToleranceDisplayRows(e)) {
          for (const cell of row) {
            for (const tok of parseToleranceCellTokens(cell)) {
              if (tok.kind === 'text') texts.push(tok.text);
            }
          }
        }
      } else if (e.type === 'insert') {
        const blk = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
        if (blk) {
          for (const slot of insertAttributeSlots(e, blk)) {
            if (slot.shown) texts.push(evaluateFieldText(slot.value, doc, e, fCtx));
          }
        } else if (e.attributes) {
          for (const val of Object.values(e.attributes)) texts.push(evaluateFieldText(val, doc, e, fCtx));
        }
        const visitKey = `${spaceKey}\0${blk?.name ?? e.blockName}`;
        if (blk && !visitedBlocks.has(visitKey)) {
          visitedBlocks.add(visitKey);
          collectEntities(blk.entities, fieldSpace);
        }
      } else if (e.type === 'xref' && e.loaded && e.entities.length > 0) {
        collectEntities(e.entities, fieldSpace);
      }
    }
  };
  collectEntities(doc.entities, 'model');
  for (const lay of doc.layouts) {
    if (lay.showTitleBlock) {
      texts.push(lay.title, lay.author, lay.drawingNumber, lay.revision);
    }
    if (lay.paperEntities) collectEntities(lay.paperEntities, lay);
  }

  const unsupportedScripts = new Set<string>();
  let unsupportedCount = 0;
  let complexIndicConjuncts = 0;

  for (const raw of texts) {
    if (!raw) continue;
    const clusters = splitGraphemeClusters(raw);
    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      if (!cl || (cl.length === 1 && isZeroWidthFormatChar(cl))) continue;
      const cps = Array.from(cl);
      const baseCh = cps[0] ?? '';
      const baseCp = baseCh.codePointAt(0) ?? 0;
      // Check for Devanagari/Bengali/Tamil virama conjunct sequences
      if (cps.length >= 2) {
        const lastCp = cps[cps.length - 1].codePointAt(0) ?? 0;
        if (lastCp === 0x094d || lastCp === 0x09cd || lastCp === 0x0bcd) {
          complexIndicConjuncts++;
        }
      }
      if (cl.length === 1 && winAnsiCodeOf(cl) !== null) continue;
      if (LIGATURE_EXPANSIONS[cl] || PDF_SYMBOL_MAP[cl]) continue;
      if (decomposeAccentedGreek(cl) || (cl.length > 1 && decomposeAccentedGreek(cl.normalize('NFC')))) continue;
      if (INDIC_SPLIT_VOWELS[baseCp]) continue;
      if (baseCp >= 0x0600 && baseCp <= 0x06ff && getArabicStrokeGlyph(baseCh, false, false)) continue;
      if (getVectorStrokeGlyph(baseCh)) continue;
      if (cl.length === 1 && classifyCjkPdfFont(cl, raw)) continue;
      const diac = decomposeLatinDiacritic(cl, (ch) => helveticaAdvanceEm(ch, false));
      if (diac && Array.from(diac.base).every((bch) => winAnsiCodeOf(bch) !== null)) continue;

      unsupportedCount++;
      unsupportedScripts.add(describeUnsupportedPdfScript(baseCp) ?? 'Unmapped Unicode symbols');
    }
  }

  const notices: string[] = [];
  if (unsupportedCount > 0) {
    notices.push(
      `${unsupportedCount} character(s) from script(s) without embedded PDF font (${Array.from(unsupportedScripts).join(', ')}) are preserved in searchable /ActualText but drawn as fallback boxes`,
    );
  }
  if (complexIndicConjuncts > 0) {
    notices.push(
      `${complexIndicConjuncts} Indic virama conjunct(s) rendered via stroke glyphs with full /ActualText (no embedded OpenType shaping font)`,
    );
  }
  return notices;
}

// ============================================================================
// CJK text check before export: which texts would not be embedded?
// ============================================================================

/** CJK ideographs outside the Basic Multilingual Plane (Extension B and later, compatibility supplement). The PDF writer cannot paint them. */
function isSupplementaryCjkIdeograph(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return cp >= 0x20000 && cp <= 0x3ffff;
}

/**
 * Characters of `text` that textOp paints from a CJK CIDFont (same routing order as textOp), plus supplementary-plane
 * CJK ideographs, which no PDF font path can paint and therefore always count as missing.
 */
export function pdfCjkCharsOf(text: string): string[] {
  const out: string[] = [];
  for (const ch of text) {
    if (ch.length === 2 && isSupplementaryCjkIdeograph(ch)) {
      out.push(ch);
      continue;
    }
    if (ch.length !== 1 || winAnsiCodeOf(ch) !== null || LIGATURE_EXPANSIONS[ch] || PDF_SYMBOL_MAP[ch]) continue;
    if (decomposeAccentedGreek(ch) || getVectorStrokeGlyph(ch) || INDIC_SPLIT_VOWELS[ch.charCodeAt(0)]) continue;
    if (classifyCjkPdfFont(ch, '') !== null) out.push(ch);
  }
  return out;
}

// Keys that hold identifiers, references or binary data rather than text printed on the sheet.
const NON_PRINTED_KEYS = new Set([
  'id', 'layer', 'linetype', 'handle', 'ownerId', 'ownerHandle', 'dataUrl', 'blockId', 'blockName', 'style', 'styleName',
  'textStyle', 'dimStyle', 'dimStyleName', 'font', 'fontFamily', 'fontFile', 'bigFontFile', 'tag', 'prompt', 'url', 'href',
  'xrefPath', 'path', 'sourcePath', 'fileName', 'plotStyleName', 'groupId', 'materialName', 'hyperlink',
]);

/** Distinct strings in the drawings that contain CJK characters (entities, blocks, sheets and the drawing name). */
export function collectPdfCjkTexts(docs: readonly CadDocument[]): string[] {
  const found = new Set<string>();
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number): void => {
    if (typeof value === 'string') {
      if (value.length < 20000 && pdfCjkCharsOf(value).length > 0) found.add(value);
      return;
    }
    if (!value || typeof value !== 'object' || depth > 40 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const v of value) if (v && (typeof v === 'object' || typeof v === 'string')) visit(v, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(value)) {
      if (NON_PRINTED_KEYS.has(k)) continue;
      if (typeof v === 'string' || (v && typeof v === 'object')) visit(v, depth + 1);
    }
  };
  for (const doc of docs) {
    visit(doc.name, 0);
    visit(doc.entities, 0);
    visit(doc.blocks, 0);
    visit(doc.layouts, 0);
  }
  return Array.from(found);
}

export interface PdfCjkCheck {
  /** True when no CJK text exists or every CJK character will be embedded. */
  ok: boolean;
  /** The bundled font could not be loaded (e.g. offline on first use): every listed text falls back. */
  fontUnavailable: boolean;
  /** Affected texts with the characters that will not be embedded. */
  texts: Array<{ text: string; missing: string[] }>;
}

/**
 * Load the bundled CJK font if (and only if) the drawings, or Desk2D's title block in `options.lang`, contain CJK
 * text, then report the texts whose characters cannot be embedded. Latin drawings in a Latin language never read the font.
 */
export async function checkPdfCjkText(docs: readonly CadDocument[], options?: { lang?: AppLanguage }): Promise<PdfCjkCheck> {
  const texts = collectPdfCjkTexts(docs);
  // Desk2D's own title block is printed in the UI language, so Chinese labels need the font even on a Latin drawing.
  const L = options?.lang ? titleBlockLabels(options.lang) : null;
  const labels = L ? [L.title, L.number, L.author, L.scale, L.units, L.sheet, L.date, L.rev, L.asShown, L.fit, L.footer('', 1, 1)].join(' ') : '';
  if (pdfCjkCharsOf(labels).length > 0) texts.push(labels);
  if (texts.length === 0) return { ok: true, fontUnavailable: false, texts: [] };
  const font = await loadCjkPdfFont();
  if (!font) {
    return { ok: false, fontUnavailable: true, texts: texts.map((text) => ({ text, missing: Array.from(new Set(pdfCjkCharsOf(text))) })) };
  }
  const affected = texts
    .map((text) => ({ text, missing: Array.from(new Set(pdfCjkCharsOf(text).filter((ch) => ch.length !== 1 || font.glyphFor(ch.charCodeAt(0)) === 0))) }))
    .filter((t) => t.missing.length > 0);
  return { ok: affected.length === 0, fontUnavailable: false, texts: affected };
}
