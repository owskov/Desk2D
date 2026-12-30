import { withoutIsoIllustrations } from '@core/cutGeometry';
import { mmPerUnit } from '@core/v4SymbolLibrary';
import { svgSplinePath } from './svgSpline';
import { paperBlockChild, forPaper, hasPaperHeight, viewTransform } from '@core/paperHeight';
import { activePaperLayout, paperSpaceView } from '@core/paperSpaceView';
import { fitPlotViewport, paperDrawingArea, paperSheetSizeMm } from '@core/paperSheet';
import { isEntityPlotted, lowerLayerSet, plotExtents } from '@core/plotExtents';
import { viewportDocument } from '@core/xrefLayerTable';
import type { LayoutConfig, PaperViewport } from '@core/types';
import {
  bboxCenter,
  angleBetweenPoints,
  arcEndpoints,
  arcSweepCCW,
  BBox,
  bboxExpand,
  bboxSize,
  bboxUnion,
  clipSegmentToPolygons,
  computeMLineOutlines,
  decomposePolyline,
  generateCustomPatSegments,
  generateHatchSegments,
  isBBoxValid,
  matBlockTransform,
  Point2D,
  polarPoint,
  RAD2DEG,
  sampleArc,
  sampleEllipticalArc,
} from '@geom/index';
import { evaluateFieldText } from '@scripting/index';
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
  effectiveLeaderTextHeight,
  effectiveTextHeight,
  resolveLeaderTextStyle,
  gdtSymbolPrimitives,
  getToleranceDisplayRows,
  hasRichMTextCodes,
  getLayer,
  isAdaptiveColor7,
  isEntityVisible,
  toGrayscaleHex,
  joggedDimensionSegments,
  layoutToleranceCell,
  parseRichMText,
  parseToleranceCellTokens,
  plotPointMarkSizeMm,
  pointMarkerReach,
  pointMarkerShape,
  layoutStrokeTextSegments,
  entityLinetypeDashes,
  entityLinetypeFactor,
  linetypeUnitLength,
  MODEL_LINETYPE_SPACE,
  resolveDimStyle,
  resolveDynamicInsertEntities,
  xrefChildDoc,
  resolveEntityColor,
  regionFillPaint,
  resolvePlotEntityAlpha,
  resolvePlotEntityColorAndWeight,
  resolvePlotGradientPaint,
  resolvePlotSectionFillPaint,
  type SheetPlotColorContext,
  inlineRunObject,
  getPdfUnderlayPageSize,
  getPdfUnderlayWorldEntities,
  resolveEntityLinetype,
  resolveEntityLineweight,
  tableCellInset,
  transformEntityByMatrix,
  wrapDimLabel,
  ARC_LENGTH_SYMBOL,
  ARC_SYMBOL_ADVANCE_EM,
  ARC_SYMBOL_ARC_EM,
  ARC_SYMBOL_STROKE_EM,
  splitArcSymbolRuns,
  leaderTextPlacement,
  isDrawingNoteLayer,
} from '@core/index';
import {
  ARIAL_CAP_EM,
  CJK_SVG_FACE_EM,
  CJK_TEXT_RE,
  MTEXT_STACK_BOTTOM,
  MTEXT_STACK_CAP,
  MTEXT_STACK_TOP,
  mtextLinePitch,
  splitCjkRuns,
  TABLE_TITLE_ROW,
  TABLE_TITLE_SCALE,
  tableTextBaseline,
  TEXT_LINE_PITCH,
} from '@core/textMetrics';
import { helveticaAdvanceEm } from './pdfUnicodeAndImages';
import { clipConstructionLine, constructionLineOrigins, svgDrawingBBox } from './svgConstructionLines';
import { withoutPdfUnderlays } from '@core/pdfUnderlayExchange';
import { isMarkLayerName } from '../laser/layerRoles';

export { countConstructionLines, svgConstructionLinesNotice } from './svgConstructionLines';

export interface SvgExportOptions {
  theme?: 'light' | 'dark';
  monochrome?: boolean;
  padding?: number;
  background?: boolean;
  /** Optional target world viewport bbox used to scale stroke widths for cropped previews */
  viewportBBox?: BBox;
  /** Emit physical CSS length units (mm/cm/in) on root <svg> width/height for 1:1 laser/CAM/Inkscape scale (default true) */
  physicalUnits?: boolean;
  /** Decimal places to retain in drawing coordinates for precision-sensitive exports. */
  minCoordinateDecimals?: number;
  /**
   * Draw PDF underlays (underlag-i-dxf-01). Off for SVG files: an SVG goes to lasers and cutters as it is, and an
   * underlay's vectors would be cut. Only pictures of the screen (agent preview, redline view) turn it on.
   */
  underlays?: boolean;
  /** Draw XLINE and RAY trimmed to the frame (default true). False for a cutting file: they must never become cuts. */
  constructionLines?: boolean;
  /**
   * A file for a cutter (default: when construction lines are left out). Everything in it is cut, so nothing is
   * dashed: a cutter would cut the dashes as dashes. Only bend, score and engrave layers keep their pattern.
   */
  cutFile?: boolean;
  /** Vinyl cutters follow even the dashes on marking layers. Nest exports keep their marking patterns. */
  solidMarks?: boolean;
  /**
   * A margin around the drawing (default true: 5 % of the larger side). False for a file for a cutter or plotter: the
   * frame is the drawing's own extent, so width, height and viewBox give its true size.
   */
  margin?: boolean;
}

const SAFE_SVG_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,24}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;
const SAFE_SVG_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;

function safeSvgColor(c: string | undefined, fallback = '#e6edf3'): string {
  if (!c) return fallback;
  const trimmed = c.trim();
  return SAFE_SVG_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

function stripIllegalXmlChars(s: string): string {
  // Strip XML 1.0 illegal control chars, U+FFFE/U+FFFF noncharacters, and unpaired UTF-16 surrogates
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i] + s[i + 1];
        i++;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += s[i];
  }
  return out;
}

function escXml(s: string): string {
  return stripIllegalXmlChars(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

let activeMinDecimals = 4;

function precisionForSpan(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 4;
  return Math.min(12, Math.max(4, Math.ceil(-Math.log10(span)) + 3));
}

function fmt(n: number, minDecimals = activeMinDecimals): string {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-12) return '0';
  const abs = Math.abs(n);
  const magDecimals = abs >= 1 ? 4 : Math.min(12, Math.max(4, Math.ceil(-Math.log10(abs)) + 3));
  const decimals = Math.min(12, Math.max(minDecimals, magDecimals));
  return n.toFixed(decimals).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
}

type RenderOptions = Required<Pick<SvgExportOptions, 'theme' | 'monochrome' | 'padding' | 'background'>> & {
  /** File fills use the paper palette. Screen snapshots and cutting contours do not. */
  plot?: SheetPlotColorContext;
  underlays?: boolean;
  cutFile?: boolean;
  solidMarks?: boolean;
  autoFrame?: BBox;
  hasSpline?: boolean;
  /** Height of the exported frame (drawing units): the window that relative point sizes refer to. */
  frameHeight?: number;
  /** XLINE / RAY waiting for the final frame (text can still widen it): drawn in place of their marker. */
  construction?: { origin: Point2D; dir: Point2D; ray: boolean; attrs: string }[];
};

// SVG keeps live text. Reserve space per horizontal DIMARC row for fallback
// glyphs, descenders and round line caps, including rows above the text point.
// Fonts are listed so the first one an SVG viewer has is a known font: font-size is the text height divided
// by that font's capital height, so capitals are the text height. Arial is on Windows and macOS.
const SVG_SANS = 'Arial, Helvetica, sans-serif';
const SVG_SERIF = 'Georgia, Times New Roman, serif';
const SVG_MONO = 'Consolas, monospace';
const SVG_CJK = 'Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif';
const GEORGIA_CAP_EM = 0.6924;
const CONSOLAS_CAP_EM = 0.6387;
const DIM_FONT = SVG_SANS;

/**
 * `textLength` that squeezes a table text into its cell when it would be wider (as the screen and the PDF do),
 * so it never runs over the cell's border; empty when it fits.
 */
function svgFitLength(text: string, fontSize: number, room: number, bold: boolean): string {
  if (!(room > 0) || CJK_TEXT_RE.test(text)) return '';
  const width = helveticaAdvanceEm(text, bold) * fontSize;
  return width > room ? ` textLength="${fmt(room)}" lengthAdjust="spacingAndGlyphs"` : '';
}

/** Font list and capital height (em) of a Desk2D font family in SVG. */
function svgFontOf(fam: string | undefined): { family: string; capEm: number } {
  if (fam === 'mono') return { family: SVG_MONO, capEm: CONSOLAS_CAP_EM };
  if (fam === 'serif') return { family: SVG_SERIF, capEm: GEORGIA_CAP_EM };
  return { family: SVG_SANS, capEm: ARIAL_CAP_EM };
}

/** Capital height (em) matching the SVG font families Desk2D writes (and Arial for foreign SVGs). */
export function svgCapEm(fontFamily: string | undefined): number {
  const first = (fontFamily ?? '').split(',')[0]?.trim().replace(/^['"]|['"]$/g, '').toLowerCase() ?? '';
  if (first === 'consolas' || first === 'monospace' || first === 'mono' || first === 'courier new' || first === 'courier') {
    return CONSOLAS_CAP_EM;
  }
  if (first === 'georgia' || first === 'serif' || first === 'times new roman' || first === 'times') {
    return GEORGIA_CAP_EM;
  }
  return ARIAL_CAP_EM;
}

/** Text content of a <text> or <tspan>: Chinese, Japanese and Korean runs become tspans sized by their character height. */
function svgTextBody(text: string, capHeight: number): string {
  if (!CJK_TEXT_RE.test(text)) return escXml(text);
  const cjkSize = fmt(capHeight / CJK_SVG_FACE_EM);
  return splitCjkRuns(text)
    .map((r) => (r.cjk ? `<tspan font-family="${SVG_CJK}" font-size="${cjkSize}">${escXml(r.text)}</tspan>` : `<tspan>${escXml(r.text)}</tspan>`))
    .join('');
}

// One centred dimension label row in drawing units (baseline at x, y). A row with ⌒
// draws the symbol as a stroke, like the PDF stroke font, so viewers without the
// glyph never show an empty box. The remaining characters stay searchable text.
function svgDimLabelRow(row: string, x: number, y: number, em: number, color: string): string {
  return svgTextWithArcSymbol(row, x, -y, em, color, 'center', `font-family="${DIM_FONT}"`);
}

// A single text row in SVG coordinates (y down, baseline at ySvg). Without ⌒ it
// stays one <text>; with ⌒ the symbol becomes a stroked path and the other runs
// stay text. Used for dimension rows and TEXT entities (a reopened DXF/DWG label).
function svgTextWithArcSymbol(
  row: string,
  x: number,
  ySvg: number,
  em: number,
  color: string,
  align: 'left' | 'center' | 'right',
  fontAttrs: string,
  transform = '',
): string {
  const tf = transform ? ` transform="${transform}"` : '';
  if (!row.includes(ARC_LENGTH_SYMBOL)) {
    const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
    return `<text x="${fmt(x)}" y="${fmt(ySvg)}" fill="${color}" ${fontAttrs} font-size="${fmt(em)}" text-anchor="${anchor}"${tf}>${escXml(row)}</text>`;
  }
  const runs = splitArcSymbolRuns(row).map(run =>
    ({ run, advance: (run.kind === 'arcSymbol' ? ARC_SYMBOL_ADVANCE_EM : helveticaAdvanceEm(run.text)) * em }));
  const total = runs.reduce((sum, r) => sum + r.advance, 0);
  let cursor = x - (align === 'center' ? total / 2 : align === 'right' ? total : 0);
  const { cx, cy, radius } = ARC_SYMBOL_ARC_EM;
  const parts: string[] = [];
  for (const { run, advance } of runs) {
    if (run.kind === 'text') {
      parts.push(`<text x="${fmt(cursor)}" y="${fmt(ySvg)}" fill="${color}" ${fontAttrs} font-size="${fmt(em)}">${escXml(run.text)}</text>`);
    } else {
      const r = radius * em;
      const x0 = cursor + (cx - radius) * em;
      const x1 = cursor + (cx + radius) * em;
      const yBase = ySvg - cy * em;
      const d = `M ${fmt(x0)} ${fmt(yBase)} A ${fmt(r)} ${fmt(r)} 0 0 1 ${fmt(x1)} ${fmt(yBase)}`;
      parts.push(`<path d="${d}" stroke="${color}" stroke-width="${fmt(ARC_SYMBOL_STROKE_EM * em)}" fill="none" stroke-linecap="round" data-glyph="arc-length"/>`);
    }
    cursor += advance;
  }
  return `<g aria-label="${escXml(row)}"${tf}>${parts.join('')}</g>`;
}

function arcLabelBoxes(rows: string[], pos: Point2D, step: number, em: number, lw: number, opts: RenderOptions) {
  const boxes: Point2D[][] = [];
  const pad = em * 0.12 + lw / 2;
  rows.forEach((row, i) => {
    if (!row.trim()) return;
    let advance = 0;
    for (const ch of row) advance += /[0-9]/.test(ch) ? 0.65 : ch === '.' ? 0.35 : 1;
    const half = advance * em / 2 + pad;
    const y = pos.y + (rows.length - 1 - i) * step;
    const minX = pos.x - half, maxX = pos.x + half;
    // A row under another reaches up to that row's box, so no sliver of the arc shows between the rows.
    const minY = y - em * 0.22 - pad, maxY = i > 0 ? y + step - em * 0.22 - pad : y + em * 0.8 + pad;
    if (opts.autoFrame) opts.autoFrame = bboxUnion(opts.autoFrame, { minX, minY, maxX, maxY });
    boxes.push([{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }]);
  });
  return boxes;
}

// Cut the exported chords themselves so path-only readers also see the gap.
function outsideArcText(a: Point2D, b: Point2D, boxes: Point2D[][]): [Point2D, Point2D][] {
  let pieces: [Point2D, Point2D][] = [[a, b]];
  for (const box of boxes) {
    const next: typeof pieces = [];
    for (const [start, end] of pieces) {
      const [hit] = clipSegmentToPolygons(start, end, [box]);
      if (!hit) next.push([start, end]);
      else {
        if (Math.hypot(start.x - hit.p1.x, start.y - hit.p1.y) > 1e-6) next.push([start, hit.p1]);
        if (Math.hypot(end.x - hit.p2.x, end.y - hit.p2.y) > 1e-6) next.push([hit.p2, end]);
      }
    }
    pieces = next;
  }
  return pieces;
}

function ringPath(loop: Point2D[]): string {
  return `M ${fmt(loop[0].x)} ${fmt(-loop[0].y)} ` +
    loop.slice(1).map((p) => `L ${fmt(p.x)} ${fmt(-p.y)}`).join(' ') + ' Z';
}

function renderEntitySvg(
  entity: CadEntity,
  doc: CadDocument,
  opts: RenderOptions,
  strokeScale: number,
  parentColor?: string,
  clipDefs?: string[],
  depth = 0,
  parentInk?: { color: string; adaptive: boolean },
): string[] {
  if (depth > 8) return [];
  const out: string[] = [];
  const secStyle = entity.sectionStyleId
    ? doc.sectionStyles?.find((s) => s.id === entity.sectionStyleId || s.name === entity.sectionStyleId)
    : undefined;
  const rawColor = secStyle?.strokeColor ?? resolveEntityColor(entity, doc, opts.theme, parentColor);
  const fallbackCol = opts.monochrome ? (opts.theme === 'light' ? '#000000' : '#ffffff') : (opts.theme === 'light' ? '#111827' : '#f8fafc');
  const color = opts.monochrome ? fallbackCol : safeSvgColor(rawColor, fallbackCol);
  const lt = resolveEntityLinetype(entity, doc);
  const lw = Math.max(0.15, secStyle?.lineweight ?? resolveEntityLineweight(entity, doc)) * strokeScale;
  // linjetype-skala-03: a DXF/DWG drawing's own pattern for the linetype (file name through ByLayer).
  // A cutting file draws every cut solid (laser-keep-felt-01); a bend or engrave layer may stay dashed.
  const dashes = opts.cutFile && (opts.solidMarks || !isMarkLayerName(entity.layer)) ? [] : entityLinetypeDashes(entity, doc, lt);
  // linjetype-skala-02: the pattern in drawing units, the same length as on screen.
  const dashUnit = dashes.length > 0 ? linetypeUnitLength(doc, MODEL_LINETYPE_SPACE) * entityLinetypeFactor(entity, doc.settings) : 0;
  const dashAttr =
    dashes.length > 0 && Number.isFinite(dashUnit) && dashUnit > 0
      ? ` stroke-dasharray="${dashes.map((d) => fmt(d * dashUnit)).join(' ')}"`
      : '';

  const strokeAttrs = `stroke="${color}" stroke-width="${fmt(lw)}" fill="none" stroke-linecap="round" stroke-linejoin="round"${dashAttr}`;
  const plot = opts.plot;
  const container = entity.type === 'xref' || entity.type === 'insert';
  const needsPen = entity.type === 'region' || (entity.type === 'hatch' && entity.pattern === 'SOLID');
  const plotAlpha = plot && (needsPen || entity.type === 'gradient' || entity.type === 'xref' || secStyle?.fillColor)
    ? resolvePlotEntityAlpha(entity, getLayer(doc, entity.layer)?.transparency, plot.pdfA) : 1;
  // Keep the original BYBLOCK colour separate from SVG's screen-adjusted stroke.
  const objectColor = plot && (container || needsPen)
    ? secStyle?.strokeColor ?? resolveEntityColor(entity, doc, 'dark', parentInk?.color) : rawColor;
  const childInk = plot && container ? {
    color: objectColor,
    adaptive: !secStyle?.strokeColor && isAdaptiveColor7(entity, doc, parentInk?.color, parentInk?.adaptive),
  } : undefined;
  const plotPen = plot && needsPen ? safeSvgColor(resolvePlotEntityColorAndWeight(
    entity, doc, plot, objectColor, lw, parentInk?.color, parentInk?.adaptive,
  ).color, color) : color;
  const section = !opts.cutFile && secStyle?.fillColor && entity.type !== 'region'
    ? resolvePlotSectionFillPaint(secStyle, plot ?? { monochrome: opts.monochrome, grayscale: false })
    : null;
  // A translucent PDF section replaces the current alpha, whereas a solid one inherits it.
  const sectionAttrs = section
    ? `fill="${safeSvgColor(section.color, color)}" fill-opacity="${fmt(plot && section.alpha >= 0.999 ? plotAlpha : section.alpha)}"`
    : 'fill="none"';
  const closedStrokeAttrs = section
    ? `stroke="${color}" stroke-width="${fmt(lw)}" ${sectionAttrs} stroke-linecap="round" stroke-linejoin="round"${dashAttr}`
    : strokeAttrs;

  // Note: CAD Y is up; SVG Y is down -> flip Y with -y!
  const Y = (y: number) => fmt(-y);

  switch (entity.type) {
    case 'xline':
    case 'ray': {
      if (!opts.construction) break;
      const n = opts.construction.push({ origin: entity.origin, dir: entity.dir, ray: entity.type === 'ray', attrs: strokeAttrs });
      out.push(`<!--d2d-construction-${n - 1}-->`);
      break;
    }

    case 'line':
      out.push(
        `<line x1="${fmt(entity.p1.x)}" y1="${Y(entity.p1.y)}" x2="${fmt(entity.p2.x)}" y2="${Y(entity.p2.y)}" ${strokeAttrs}/>`,
      );
      break;

    case 'polyline': {
      const pieces = decomposePolyline(entity.vertices, entity.closed);
      if (pieces.length === 0) break;
      let d = `M ${fmt(pieces[0].p1.x)} ${Y(pieces[0].p1.y)}`;
      for (const pc of pieces) {
        if (pc.kind === 'line') {
          d += ` L ${fmt(pc.p2.x)} ${Y(pc.p2.y)}`;
        } else {
          // A true arc (not chords), so cutters and Desk2D's own SVG import get the exact curve back.
          const sweep = pc.arc.clockwise
            ? arcSweepCCW(pc.arc.endAngle, pc.arc.startAngle)
            : arcSweepCCW(pc.arc.startAngle, pc.arc.endAngle);
          // Because Y is inverted, CCW in CAD = sweepFlag 0 in SVG.
          d += ` A ${fmt(pc.arc.radius)} ${fmt(pc.arc.radius)} 0 ${sweep > Math.PI ? 1 : 0} ${pc.arc.clockwise ? 1 : 0} ${fmt(pc.p2.x)} ${Y(pc.p2.y)}`;
        }
      }
      if (entity.closed) d += ' Z';
      const fillPart = entity.closed ? sectionAttrs : 'fill="none"';
      const wAttr = entity.width
        ? `stroke="${color}" stroke-width="${fmt(entity.width)}" ${fillPart} stroke-linejoin="round"${dashAttr}`
        : entity.closed
          ? closedStrokeAttrs
          : strokeAttrs;
      out.push(`<path d="${d}" ${wAttr}/>`);
      break;
    }

    case 'circle':
      out.push(
        `<circle cx="${fmt(entity.center.x)}" cy="${Y(entity.center.y)}" r="${fmt(entity.radius)}" ${closedStrokeAttrs}/>`,
      );
      break;

    case 'arc': {
      const { start, end } = arcEndpoints(entity);
      const sweep = entity.clockwise
        ? arcSweepCCW(entity.endAngle, entity.startAngle)
        : arcSweepCCW(entity.startAngle, entity.endAngle);
      const largeArc = sweep > Math.PI ? 1 : 0;
      // Because Y is inverted, CCW in CAD = sweepFlag 0 in SVG!
      const sweepFlag = entity.clockwise ? 1 : 0;
      out.push(
        `<path d="M ${fmt(start.x)} ${Y(start.y)} A ${fmt(entity.radius)} ${fmt(entity.radius)} 0 ${largeArc} ${sweepFlag} ${fmt(end.x)} ${Y(end.y)}" ${strokeAttrs}/>`,
      );
      break;
    }

    case 'ellipse': {
      const isFull = entity.startAngle === undefined || entity.endAngle === undefined;
      if (!(entity.rx > 0 && entity.ry > 0)) break;
      // Exact curves: <ellipse> for a whole one, an elliptical arc for a part (CAD Y up → SVG rotation is negated).
      const rotDeg = -(entity.rotation || 0) * RAD2DEG;
      if (isFull) {
        const rotAttr = Math.abs(rotDeg) > 1e-9 ? ` transform="rotate(${fmt(rotDeg)} ${fmt(entity.center.x)} ${Y(entity.center.y)})"` : '';
        out.push(
          `<ellipse cx="${fmt(entity.center.x)}" cy="${Y(entity.center.y)}" rx="${fmt(entity.rx)}" ry="${fmt(entity.ry)}"${rotAttr} ${closedStrokeAttrs}/>`,
        );
        break;
      }
      const pts = sampleEllipticalArc(entity, 2);
      if (pts.length < 2) break;
      const start = pts[0], end = pts[pts.length - 1];
      let sweep = (entity.endAngle ?? 0) - (entity.startAngle ?? 0);
      if (sweep <= 0) sweep += Math.PI * 2;
      if (sweep >= Math.PI * 2 - 1e-9) {
        const mid = pts[1];
        out.push(`<path d="M ${fmt(start.x)} ${Y(start.y)} A ${fmt(entity.rx)} ${fmt(entity.ry)} ${fmt(rotDeg)} 0 0 ${fmt(mid.x)} ${Y(mid.y)} A ${fmt(entity.rx)} ${fmt(entity.ry)} ${fmt(rotDeg)} 0 0 ${fmt(end.x)} ${Y(end.y)}" ${strokeAttrs}/>`);
        break;
      }
      out.push(
        `<path d="M ${fmt(start.x)} ${Y(start.y)} A ${fmt(entity.rx)} ${fmt(entity.ry)} ${fmt(rotDeg)} ${sweep > Math.PI ? 1 : 0} 0 ${fmt(end.x)} ${Y(end.y)}" ${strokeAttrs}/>`,
      );
      break;
    }

    case 'spline': {
      opts.hasSpline = true;
      const d = svgSplinePath(entity, mmPerUnit(doc.settings.units), n => fmt(n, Math.max(9, activeMinDecimals)), opts.autoFrame);
      out.push(`<path d="${d}" ${entity.closed ? closedStrokeAttrs : strokeAttrs}/>`);
      break;
    }

    case 'point': {
      // The mark of the screen (PDMODE), sized like a plot of this frame (PDSIZE). The SVG is about 600
      // stroke units across, so the smallest mark matches the 4 px the screen never goes below.
      const shape = pointMarkerShape(doc.settings.pdmode);
      if (!shape) break;
      const s = plotPointMarkSizeMm(doc.settings.pdsize, 1, opts.frameHeight ?? 600 * strokeScale, 4 * strokeScale);
      const { x, y } = entity.position;
      const parts = shape.lines.map(([a, b]) =>
        `<line x1="${fmt(x + a.x * s)}" y1="${Y(y + a.y * s)}" x2="${fmt(x + b.x * s)}" y2="${Y(y + b.y * s)}"/>`);
      if (shape.circle) parts.push(`<circle cx="${fmt(x)}" cy="${Y(y)}" r="${fmt(shape.circle * s)}"/>`);
      if (shape.square) {
        const h = shape.square * s;
        parts.push(`<rect x="${fmt(x - h)}" y="${Y(y + h)}" width="${fmt(2 * h)}" height="${fmt(2 * h)}"/>`);
      }
      if (shape.dot) parts.push(`<circle cx="${fmt(x)}" cy="${Y(y)}" r="${fmt(Math.max(lw / 2, 2 * strokeScale))}" fill="${color}" stroke="none"/>`);
      out.push(`<g stroke="${color}" stroke-width="${fmt(lw)}" fill="none" stroke-linecap="round">${parts.join('')}</g>`);
      break;
    }

    case 'text': {
      const anchor = entity.align === 'center' ? 'middle' : entity.align === 'right' ? 'end' : 'start';
      const tStyle = entity.styleName
        ? doc.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase())
        : undefined;
      const effH = effectiveTextHeight(doc, entity);
      const effFam = entity.fontFamily ?? tStyle?.fontFamily ?? 'sans';
      const { family: svgFont, capEm } = svgFontOf(effFam);
      const fontSize = effH / capEm;
      const weightAttr = (entity.bold ?? tStyle?.bold) ? ' font-weight="700"' : '';
      const italicAttr = (entity.italic ?? tStyle?.italic) ? ' font-style="italic"' : '';
      const rotDeg = -(entity.rotation * RAD2DEG);
      const rawWf = entity.widthFactor ?? tStyle?.widthFactor ?? 1;
      const wf = rawWf > 0 ? rawWf : 1;
      const oblDeg = entity.obliqueDeg ?? tStyle?.obliqueDeg ?? 0;
      const hasWf = Math.abs(wf - 1) > 1e-4;
      const hasObl = Math.abs(oblDeg) > 1e-3;
      const hasRot = Math.abs(rotDeg) > 1e-3;
      const resolvedText = evaluateFieldText(entity.fieldExpr || entity.text, doc, entity, { space: 'model' });
      if (tStyle?.strokeFont && tStyle.strokeFont !== 'none') {
        const strokes = layoutStrokeTextSegments(
          resolvedText,
          entity.position,
          effH,
          entity.rotation,
          tStyle.strokeFont,
          wf,
          entity.align,
        );
        if (strokes.length > 0) {
          const d = strokes
            .filter((s) => s.length >= 2)
            .map((s) => `M ${fmt(s[0].x)} ${Y(s[0].y)} ` + s.slice(1).map((p) => `L ${fmt(p.x)} ${Y(p.y)}`).join(' '))
            .join(' ');
          if (d) out.push(`<path d="${d}" stroke="${color}" stroke-width="${fmt(lw)}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
        }
        break;
      }
      if (resolvedText.includes(ARC_LENGTH_SYMBOL)) {
        const tfParts = [`translate(${fmt(entity.position.x)} ${Y(entity.position.y)})`];
        if (hasRot) tfParts.push(`rotate(${fmt(rotDeg)})`);
        if (hasObl) tfParts.push(`skewX(${fmt(-oblDeg)})`);
        if (hasWf) tfParts.push(`scale(${fmt(wf)} 1)`);
        out.push(svgTextWithArcSymbol(resolvedText, 0, 0, fontSize, color, entity.align,
          `font-family="${svgFont}"${weightAttr}${italicAttr}`, tfParts.join(' ')));
        break;
      }
      if (hasWf || hasObl) {
        const tfParts = [`translate(${fmt(entity.position.x)} ${Y(entity.position.y)})`];
        if (hasRot) tfParts.push(`rotate(${fmt(rotDeg)})`);
        if (hasObl) tfParts.push(`skewX(${fmt(-oblDeg)})`);
        if (hasWf) tfParts.push(`scale(${fmt(wf)} 1)`);
        out.push(
          `<text x="0" y="0" fill="${color}" font-family="${svgFont}"${weightAttr}${italicAttr} font-size="${fmt(fontSize)}" text-anchor="${anchor}" transform="${tfParts.join(' ')}">${svgTextBody(resolvedText, effH)}</text>`,
        );
      } else {
        const tf = hasRot ? ` transform="rotate(${fmt(rotDeg)} ${fmt(entity.position.x)} ${Y(entity.position.y)})"` : '';
        out.push(
          `<text x="${fmt(entity.position.x)}" y="${Y(entity.position.y)}" fill="${color}" font-family="${svgFont}"${weightAttr}${italicAttr} font-size="${fmt(fontSize)}" text-anchor="${anchor}"${tf}>${svgTextBody(resolvedText, effH)}</text>`,
        );
      }
      break;
    }

    case 'mtext': {
      const resolvedText = evaluateFieldText(entity.fieldExpr || entity.text, doc, entity, { space: 'model' });
      const mStyle = entity.styleName
        ? doc.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase())
        : undefined;
      const effFam = entity.fontFamily ?? mStyle?.fontFamily ?? 'sans';
      const { family: svgFont, capEm } = svgFontOf(effFam);
      const h = effectiveTextHeight(doc, entity);
      const fontSize = h / capEm;
      const lh = mtextLinePitch(h, entity.lineSpacing);
      const weightAttr = (entity.bold ?? mStyle?.bold) ? ' font-weight="700"' : '';
      const italicAttr = (entity.italic ?? mStyle?.italic) ? ' font-style="italic"' : '';
      if (hasRichMTextCodes(resolvedText)) {
        const richLines = parseRichMText(resolvedText, {
          bold: Boolean(entity.bold ?? mStyle?.bold),
          italic: Boolean(entity.italic ?? mStyle?.italic),
          height: entity.height,
        });
        const rotDeg = -(entity.rotation * RAD2DEG);
        const gTf = `transform="translate(${fmt(entity.position.x)} ${Y(entity.position.y)})${Math.abs(rotDeg) > 1e-3 ? ` rotate(${fmt(rotDeg)})` : ''}"`;
        const parts: string[] = [];
        for (let idx = 0; idx < richLines.length; idx++) {
          const line = richLines[idx];
          // Capitals hang from the top: the first baseline is one text height below it.
          const yBase = h + idx * lh;
          const xIndent = ((line.indentEm ?? 0) + (line.isBullet ? 0.25 : 0)) * fontSize;
          // dy carried to the next span so it is back on the line's baseline after a stacked fraction.
          let backDy = 0;
          const tspanStr = line.spans
            .map((sp) => {
              const fw = sp.bold ? ' font-weight="700"' : '';
              const fi = sp.italic ? ' font-style="italic"' : '';
              const td = sp.underline && sp.overline
                ? ' text-decoration="underline overline"'
                : sp.underline
                  ? ' text-decoration="underline"'
                  : sp.overline
                    ? ' text-decoration="overline"'
                    : '';
              const isLightBg = opts.theme !== 'dark';
              // A `\C256;` / `\C0;` run shows like the text with the colour ByLayer / ByBlock (mtext-lagfarve-01).
              let resolvedSpanColor = sp.colorBy
                ? (opts.monochrome ? color : safeSvgColor(resolveEntityColor(inlineRunObject(entity, sp.colorBy), doc, opts.theme, parentColor), fallbackCol))
                : opts.monochrome ? '#000000' : (sp.color ?? '');
              if (!opts.monochrome && isLightBg && (resolvedSpanColor.toLowerCase() === '#e6edf3' || resolvedSpanColor.toLowerCase() === '#ffffff')) {
                resolvedSpanColor = '#111827';
              }
              const fl = resolvedSpanColor ? ` fill="${resolvedSpanColor}"` : '';
              const ff = sp.fontFamily ? ` font-family="${escXml(sp.fontFamily)}, ${svgFont}"` : '';
              const runH = h * sp.heightScale;
              const back = backDy ? ` dy="${fmt(backDy)}"` : '';
              backDy = 0;
              if (sp.stack) {
                const fSz = fmt((runH * MTEXT_STACK_CAP) / capEm);
                const div = sp.stack.divider === '^' ? ' ' : sp.stack.divider;
                backDy = -runH * MTEXT_STACK_BOTTOM;
                return `<tspan${fw}${fi}${fl}${ff} font-size="${fSz}" dy="${fmt(backDy - runH * MTEXT_STACK_TOP)}">${escXml(sp.stack.top)}</tspan>` +
                  `<tspan${fw}${fi}${fl}${ff} font-size="${fSz}" dy="${fmt(runH * (MTEXT_STACK_TOP + MTEXT_STACK_BOTTOM))}">${escXml(div)}${escXml(sp.stack.bottom)}</tspan>`;
              }
              const fs = Math.abs(sp.heightScale - 1) > 1e-3 ? ` font-size="${fmt(runH / capEm)}"` : '';
              return `<tspan${back}${fw}${fi}${td}${fl}${ff}${fs}>${svgTextBody(sp.text, runH)}</tspan>`;
            })
            .join('');
          parts.push(`<text x="${fmt(xIndent)}" y="${fmt(yBase)}" fill="${color}" font-family="${svgFont}" font-size="${fmt(fontSize)}">${tspanStr}</text>`);
        }
        out.push(`<g ${gTf}>${parts.join('')}</g>`);
        break;
      }
      const lines = resolvedText.split('\n');
      const rotDeg = -(entity.rotation * RAD2DEG);
      const wf = mStyle?.widthFactor && mStyle.widthFactor > 0 ? mStyle.widthFactor : 1;
      const oblDeg = mStyle?.obliqueDeg ?? 0;
      const hasWf = Math.abs(wf - 1) > 1e-4;
      const hasObl = Math.abs(oblDeg) > 1e-3;
      const hasRot = Math.abs(rotDeg) > 1e-3;
      const own = hasWf || hasObl;
      const x0 = own ? 0 : entity.position.x;
      let tf = '';
      if (own) {
        const parts = [`translate(${fmt(entity.position.x)} ${Y(entity.position.y)})`];
        if (hasRot) parts.push(`rotate(${fmt(rotDeg)})`);
        if (hasObl) parts.push(`skewX(${fmt(-oblDeg)})`);
        if (hasWf) parts.push(`scale(${fmt(wf)} 1)`);
        tf = ` transform="${parts.join(' ')}"`;
      } else if (hasRot) {
        tf = ` transform="rotate(${fmt(rotDeg)} ${fmt(entity.position.x)} ${Y(entity.position.y)})"`;
      }
      out.push(
        `<text x="${fmt(x0)}" y="${own ? '0' : Y(entity.position.y)}" fill="${color}" font-family="${svgFont}"${weightAttr}${italicAttr} font-size="${fmt(fontSize)}"${tf}>` +
          lines
            .map((line, idx) => `<tspan x="${fmt(x0)}" dy="${fmt(idx === 0 ? h : lh)}">${CJK_TEXT_RE.test(line) ? svgTextBody(line, h) : escXml(line)}</tspan>`)
            .join('') +
          `</text>`,
      );
      break;
    }

    case 'hatch': {
      if (entity.pattern === 'SOLID') {
        // A hatch has no stroke. Never turn its fill into an extra cut.
        if (opts.cutFile) break;
        const d = entity.loops.filter((l) => l.length >= 3).map(ringPath).join(' ');
        const solidFillCol = plot ? plotPen : opts.monochrome
          ? (isAdaptiveColor7(entity, doc, parentColor) ? color : toGrayscaleHex(safeSvgColor(rawColor, color)))
          : color;
        const alpha = plot ? plotAlpha : entity.solidOpacity ?? 0.35;
        out.push(`<path d="${d}" fill="${solidFillCol}" fill-opacity="${fmt(alpha)}" fill-rule="evenodd" stroke="none"/>`);
      } else if (entity.customPatternName) {
        const customDef = doc.customHatchPatterns?.find(
          (p) => p.name.toLowerCase() === entity.customPatternName!.toLowerCase(),
        );
        if (customDef) {
          const segs = generateCustomPatSegments(
            entity.loops,
            { name: customDef.name, description: customDef.description ?? '', lines: customDef.lines },
            entity.scale,
            entity.angle,
          );
          if (segs.length > 0) {
            const d = segs
              .map(([p1, p2]) => `M ${fmt(p1.x)} ${Y(p1.y)} L ${fmt(p2.x)} ${Y(p2.y)}`)
              .join(' ');
            out.push(`<path d="${d}" stroke="${color}" stroke-width="${fmt(lw * 0.75)}" fill="none"/>`);
          }
        }
      } else {
        const dots = entity.pattern === 'DOTS';
        const scale = dots ? Math.max(entity.scale, strokeScale * 0.5) : entity.scale;
        const segs = generateHatchSegments(entity.loops, entity.pattern, entity.angle, scale);
        if (segs.length > 0) {
          const d = segs
            .map((s) => `M ${fmt(s.p1.x)} ${Y(s.p1.y)} L ${fmt(s.p2.x)} ${Y(s.p2.y)}`)
            .join(' ');
          const width = dots ? Math.min(lw * 0.75, scale * 0.8) : lw * 0.75;
          out.push(`<path d="${d}" stroke="${color}" stroke-width="${fmt(width)}"${dots ? ' stroke-linecap="round"' : ''} fill="none"/>`);
        }
      }
      break;
    }

    case 'dimension': {
      const ds = resolveDimStyle(entity, doc);
      // The screen's own geometry (dimensionDisplay.ts): radial leaders, jog lines and inspection frames.
      const g = dimensionDisplayGeometry(entity, doc);
      const jogLine = dimensionJogLine(entity, g, doc);
      const sc = entity.dimScale ?? ds.scale ?? 1;
      const th = ds.textHeight * sc;

      const parts: string[] = [];
      const hasBreaks = !!entity.breaks?.length;
      const tpos = computeDimensionTextPos(g, th);
      const wrapW = ds.multilineWrapWidth && ds.multilineWrapWidth > 0 ? ds.multilineWrapWidth * sc : undefined;
      const wrappedLines = wrapDimLabel(g.label, wrapW, th);
      const lineStep = th * TEXT_LINE_PITCH;
      const dimEm = th / ARIAL_CAP_EM;
      const boxes = entity.dimType === 'arcLength' && g.arc
        ? arcLabelBoxes(wrappedLines, tpos, lineStep, dimEm, lw, opts) : [];
      if (hasBreaks) {
        const segments = boxes.length
          ? dimensionStrokeBreaks(entity, g, doc).flatMap(cut => {
              const lines = sampleDimensionStrokes([cut]);
              return cut.stroke.kind === 'arc' ? lines.flatMap(([a, b]) => outsideArcText(a, b, boxes)) : lines;
            })
          : openJogGap(dimensionStrokeSegments(entity, g, doc), jogLine);
        for (const [start, end] of segments) {
          parts.push(`<line x1="${fmt(start.x)}" y1="${Y(start.y)}" x2="${fmt(end.x)}" y2="${Y(end.y)}" ${strokeAttrs}/>`);
        }
      } else if (g.jogPath && g.jogPath.length >= 2) {
        for (const [a, b] of joggedDimensionSegments(entity, g, doc)) {
          parts.push(`<path d="M ${fmt(a.x)} ${Y(a.y)} L ${fmt(b.x)} ${Y(b.y)}" ${strokeAttrs}/>`);
        }
      } else if (g.arc) {
        const pts = sampleArc(g.arc, undefined, 24);
        const commands: string[] = [];
        let last: Point2D | undefined;
        for (let i = 1; i < pts.length; i++) {
          for (const [a, b] of outsideArcText(pts[i - 1], pts[i], boxes)) {
            if (a !== last) commands.push(`M ${fmt(a.x)} ${Y(a.y)}`);
            commands.push(`L ${fmt(b.x)} ${Y(b.y)}`);
            last = b;
          }
        }
        if (commands.length) parts.push(`<path d="${commands.join(' ')}" ${strokeAttrs}/>`);
        // The leader to a moved value (maal-tekst-udenfor-01).
        for (const [start, end] of g.extraLines ?? []) {
          parts.push(`<line x1="${fmt(start.x)}" y1="${Y(start.y)}" x2="${fmt(end.x)}" y2="${Y(end.y)}" ${strokeAttrs}/>`);
        }
      } else {
        for (const [start, end] of openJogGap(dimensionLinePieces(g), jogLine)) {
          parts.push(`<line x1="${fmt(start.x)}" y1="${Y(start.y)}" x2="${fmt(end.x)}" y2="${Y(end.y)}" ${strokeAttrs}/>`);
        }
      }
      const svgPath = (pts: readonly Point2D[]) =>
        `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'} ${fmt(p.x)} ${Y(p.y)}`).join(' ')}" ${strokeAttrs}/>`;
      if (jogLine) parts.push(svgPath(jogLine.zigzag));
      for (const tk of computeDimensionTicks(entity, g, doc)) {
        if (tk.kind === 'archtick') {
          parts.push(`<line x1="${fmt(tk.p1.x)}" y1="${Y(tk.p1.y)}" x2="${fmt(tk.p2.x)}" y2="${Y(tk.p2.y)}" ${strokeAttrs}/>`);
          if (tk.ext) {
            parts.push(`<line x1="${fmt(tk.ext[0].x)}" y1="${Y(tk.ext[0].y)}" x2="${fmt(tk.ext[1].x)}" y2="${Y(tk.ext[1].y)}" ${strokeAttrs}/>`);
          }
        } else if (tk.kind === 'dot') {
          parts.push(`<circle cx="${fmt(tk.tip.x)}" cy="${Y(tk.tip.y)}" r="${fmt(tk.radius)}" fill="${color}"/>`);
        } else {
          const pts = tk.triangle.map((p) => `${fmt(p.x)},${Y(p.y)}`).join(' ');
          parts.push(`<polygon points="${pts}" fill="${color}"/>`);
        }
      }
      if (!hasBreaks && g.ext1Start && g.ext1End) {
        parts.push(`<line x1="${fmt(g.ext1Start.x)}" y1="${Y(g.ext1Start.y)}" x2="${fmt(g.ext1End.x)}" y2="${Y(g.ext1End.y)}" ${strokeAttrs}/>`);
      }
      if (!hasBreaks && g.ext2Start && g.ext2End) {
        parts.push(`<line x1="${fmt(g.ext2Start.x)}" y1="${Y(g.ext2Start.y)}" x2="${fmt(g.ext2End.x)}" y2="${Y(g.ext2End.y)}" ${strokeAttrs}/>`);
      }
      // The extension arc of a radius or diameter beyond its arc (maal-hjaelpebue-01).
      // One true SVG arc each (CCW in the drawing = sweep flag 0 with Y inverted).
      if (!hasBreaks) {
        for (const arc of g.arcExtensions ?? []) {
          const a = polarPoint(arc.center, arc.radius, arc.startAngle);
          const z = polarPoint(arc.center, arc.radius, arc.endAngle);
          const large = arcSweepCCW(arc.startAngle, arc.endAngle) > Math.PI ? 1 : 0;
          parts.push(`<path d="M ${fmt(a.x)} ${Y(a.y)} A ${fmt(arc.radius)} ${fmt(arc.radius)} 0 ${large} 0 ${fmt(z.x)} ${Y(z.y)}" ${strokeAttrs}/>`);
        }
      }
      const rotDeg = -(g.textAngle * RAD2DEG);
      if (wrappedLines.some(ln => ln.includes(ARC_LENGTH_SYMBOL))) {
        const rows = wrappedLines.length ? wrappedLines : [g.label];
        parts.push(
          `<g transform="rotate(${fmt(rotDeg)} ${fmt(tpos.x)} ${Y(tpos.y)})">` +
          rows.map((ln, li) => svgDimLabelRow(ln, tpos.x, tpos.y + (rows.length - 1 - li) * lineStep, dimEm, color)).join('') +
          '</g>',
        );
      } else if (wrappedLines.length <= 1) {
        parts.push(
          `<text x="${fmt(tpos.x)}" y="${Y(tpos.y)}" fill="${color}" font-family="${DIM_FONT}" font-size="${fmt(dimEm)}" text-anchor="middle" transform="rotate(${fmt(rotDeg)} ${fmt(tpos.x)} ${Y(tpos.y)})">${escXml(wrappedLines[0] ?? g.label)}</text>`,
        );
      } else {
        const tspans = wrappedLines
          .map(
            (ln, li) =>
              `<tspan x="${fmt(tpos.x)}" y="${Y(tpos.y + (wrappedLines.length - 1 - li) * lineStep)}">${escXml(ln)}</tspan>`,
          )
          .join('');
        parts.push(
          `<text fill="${color}" font-family="${DIM_FONT}" font-size="${fmt(dimEm)}" text-anchor="middle" transform="rotate(${fmt(rotDeg)} ${fmt(tpos.x)} ${Y(tpos.y)})">${tspans}</text>`,
        );
      }
      // DIMINSPECT: the screen's frame; label and rate in the same lettering as the value.
      const inspection = dimensionInspectionFrame(entity, g, doc);
      if (inspection) {
        for (const path of inspection.strokes) parts.push(svgPath(path));
        const size = inspection.fontHeight / ARIAL_CAP_EM;
        const deg = -(inspection.angle * RAD2DEG);
        for (const t of inspection.texts) {
          parts.push(`<text x="${fmt(t.pos.x)}" y="${Y(t.pos.y)}" fill="${color}" font-family="${DIM_FONT}" font-size="${fmt(size)}" text-anchor="middle" transform="rotate(${fmt(deg)} ${fmt(t.pos.x)} ${Y(t.pos.y)})">${escXml(t.text)}</text>`);
        }
      }
      out.push(`<g>${parts.join('')}</g>`);
      break;
    }

    case 'leader': {
      for (const branch of [entity.points, ...(entity.extraLeaders ?? [])]) {
        if (branch.length >= 2) {
          const d =
            `M ${fmt(branch[0].x)} ${Y(branch[0].y)} ` +
            branch.slice(1).map((p) => `L ${fmt(p.x)} ${Y(p.y)}`).join(' ');
          out.push(`<path d="${d}" ${strokeAttrs}/>`);
          out.push(
            svgArrow(
              branch[0],
              angleBetweenPoints(branch[0], branch[1]),
              entity.arrowSize ?? doc.dimStyle.arrowSize,
              color,
            ),
          );
        }
      }
      if (entity.text && entity.points.length > 0) {
        const rs = resolveLeaderTextStyle(doc, entity);
        const effH = effectiveLeaderTextHeight(doc, entity);
        const lText = evaluateFieldText(entity.text, doc, entity, { space: 'model' });
        const { position: at, rotation: rot, align } = leaderTextPlacement(entity, effH)!;
        const anchorAttr = align === 'right' ? ' text-anchor="end"' : '';
        const turn = rot === 0 ? '' : ` transform="rotate(${fmt(-rot * (180 / Math.PI))} ${fmt(at.x)} ${Y(at.y)})"`;
        if (rs.strokeFont) {
          const strokes = layoutStrokeTextSegments(lText, at, effH, rot, rs.strokeFont, rs.widthFactor, align);
          if (strokes.length > 0) {
            const d = strokes
              .filter((s) => s.length >= 2)
              .map((s) => `M ${fmt(s[0].x)} ${Y(s[0].y)} ` + s.slice(1).map((p) => `L ${fmt(p.x)} ${Y(p.y)}`).join(' '))
              .join(' ');
            if (d) out.push(`<path d="${d}" stroke="${color}" stroke-width="${fmt(lw)}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
          }
          break;
        }
        const { family: svgFont, capEm } = svgFontOf(rs.fontFamily);
        const fontSize = effH / capEm;
        const weightAttr = rs.bold ? ' font-weight="700"' : '';
        const italicAttr = rs.italic ? ' font-style="italic"' : '';
        const hasWf = Math.abs(rs.widthFactor - 1) > 1e-4;
        const hasObl = Math.abs(rs.obliqueDeg) > 1e-3;
        if (hasWf || hasObl) {
          const tfParts = [`translate(${fmt(at.x)} ${Y(at.y)})`];
          if (rot) tfParts.push(`rotate(${fmt(-rot * (180 / Math.PI))})`);
          if (hasObl) tfParts.push(`skewX(${fmt(-rs.obliqueDeg)})`);
          if (hasWf) tfParts.push(`scale(${fmt(rs.widthFactor)} 1)`);
          out.push(
            `<text x="0" y="0" fill="${color}" font-family="${svgFont}"${weightAttr}${italicAttr}${anchorAttr} font-size="${fmt(fontSize)}" transform="${tfParts.join(' ')}">${svgTextBody(lText, effH)}</text>`,
          );
        } else {
          out.push(
            `<text x="${fmt(at.x)}" y="${Y(at.y)}"${turn} fill="${color}" font-family="${svgFont}"${weightAttr}${italicAttr}${anchorAttr} font-size="${fmt(fontSize)}">${svgTextBody(lText, effH)}</text>`,
          );
        }
      }
      break;
    }

    case 'donut': {
      const midR = (entity.innerRadius + entity.outerRadius) * 0.5;
      const thick = Math.max(strokeScale * 0.5, entity.outerRadius - entity.innerRadius);
      out.push(
        `<circle cx="${fmt(entity.center.x)}" cy="${Y(entity.center.y)}" r="${fmt(midR)}" stroke="${color}" stroke-width="${fmt(thick)}" fill="none"/>`,
      );
      break;
    }

    case 'insert': {
      const children = resolveDynamicInsertEntities(entity, doc);
      const childSvg: string[] = [];
      for (const ch of children) {
        if (!isEntityVisible(ch, doc)) continue;
        childSvg.push(...renderEntitySvg(paperBlockChild(doc, ch), doc, opts, strokeScale, color, clipDefs, depth + 1, childInk));
      }
      if (entity.clipPolygon && entity.clipPolygon.length >= 3 && clipDefs) {
        const clipId = `clip-${clipDefs.length + 1}`;
        const pts = entity.clipPolygon.map((p) => `${fmt(p.x)},${Y(p.y)}`).join(' ');
        clipDefs.push(`<clipPath id="${clipId}"><polygon points="${pts}"/></clipPath>`);
        out.push(`<g clip-path="url(#${clipId})">${childSvg.join('')}</g>`);
      } else {
        out.push(...childSvg);
      }
      break;
    }

    case 'wipeout': {
      if (entity.points.length < 3) break;
      const d = `M ${fmt(entity.points[0].x)} ${Y(entity.points[0].y)} ` + entity.points.slice(1).map((p) => `L ${fmt(p.x)} ${Y(p.y)}`).join(' ') + ' Z';
      const fill = opts.theme === 'dark' ? '#14171f' : '#ffffff';
      out.push(`<path d="${d}" fill="${fill}" stroke="${entity.showFrame ? color : 'none'}" stroke-width="${fmt(lw)}"/>`);
      break;
    }

    case 'mline': {
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      if (entity.joints?.length || entity.openings?.length) {
        for (const [p1, p2] of wallSegments(entity, doc)) {
          out.push(`<line x1="${fmt(p1.x)}" y1="${Y(p1.y)}" x2="${fmt(p2.x)}" y2="${Y(p2.y)}" ${strokeAttrs}/>`);
        }
      } else {
        for (const arr of [left, right]) {
          if (arr.length < 2) continue;
          const d = `M ${fmt(arr[0].x)} ${Y(arr[0].y)} ` + arr.slice(1).map((p) => `L ${fmt(p.x)} ${Y(p.y)}`).join(' ') + (entity.closed ? ' Z' : '');
          out.push(`<path d="${d}" ${strokeAttrs}/>`);
        }
      }
      if (!entity.joints?.length && !entity.openings?.length && !entity.closed && entity.caps && left.length >= 2 && right.length >= 2) {
        out.push(`<line x1="${fmt(left[0].x)}" y1="${Y(left[0].y)}" x2="${fmt(right[0].x)}" y2="${Y(right[0].y)}" ${strokeAttrs}/>`);
        out.push(`<line x1="${fmt(left[left.length - 1].x)}" y1="${Y(left[left.length - 1].y)}" x2="${fmt(right[right.length - 1].x)}" y2="${Y(right[right.length - 1].y)}" ${strokeAttrs}/>`);
      }
      break;
    }

    case 'table': {
      const totalW = entity.colWidths.reduce((a, b) => a + b, 0);
      const titleH = entity.title ? entity.textHeight * TABLE_TITLE_ROW : 0;
      const totalH = titleH + entity.rowHeights.reduce((a, b) => a + b, 0);
      let cy = entity.position.y;
      out.push(`<rect x="${fmt(entity.position.x)}" y="${Y(entity.position.y)}" width="${fmt(totalW)}" height="${fmt(totalH)}" ${strokeAttrs}/>`);
      if (entity.title) {
        const titleText = evaluateFieldText(entity.title, doc, entity, { space: 'model' });
        const titleCap = entity.textHeight * TABLE_TITLE_SCALE;
        const titleFit = svgFitLength(titleText, titleCap / ARIAL_CAP_EM, totalW - 2 * tableCellInset(titleCap, totalW), true);
        out.push(`<text x="${fmt(entity.position.x + totalW * 0.5)}" y="${Y(tableTextBaseline(cy, titleH, titleCap))}" fill="${color}" font-family="${SVG_SANS}" font-weight="700" font-size="${fmt(titleCap / ARIAL_CAP_EM)}" text-anchor="middle"${titleFit}>${svgTextBody(titleText, titleCap)}</text>`);
        cy -= titleH;
        out.push(`<line x1="${fmt(entity.position.x)}" y1="${Y(cy)}" x2="${fmt(entity.position.x + totalW)}" y2="${Y(cy)}" ${strokeAttrs}/>`);
      }
      for (let r = 0; r < entity.rows; r++) {
        const rh = entity.rowHeights[r] ?? entity.textHeight * 2;
        let cx = entity.position.x;
        for (let c = 0; c < entity.cols; c++) {
          const cw = entity.colWidths[c] ?? 60;
          const rawVal = entity.cells[r]?.[c] ?? '';
          const val = rawVal ? evaluateFieldText(rawVal, doc, entity, { space: 'model' }) : '';
          if (val) {
            const inset = tableCellInset(entity.textHeight, cw);
            const fit = svgFitLength(val, entity.textHeight / ARIAL_CAP_EM, cw - 2 * inset, false);
            out.push(`<text x="${fmt(cx + inset)}" y="${Y(tableTextBaseline(cy, rh, entity.textHeight))}" fill="${color}" font-family="${SVG_SANS}" font-size="${fmt(entity.textHeight / ARIAL_CAP_EM)}"${fit}>${svgTextBody(val, entity.textHeight)}</text>`);
          }
          cx += cw;
        }
        cy -= rh;
        out.push(`<line x1="${fmt(entity.position.x)}" y1="${Y(cy)}" x2="${fmt(entity.position.x + totalW)}" y2="${Y(cy)}" ${strokeAttrs}/>`);
      }
      let vx = entity.position.x;
      for (let c = 1; c < entity.cols; c++) {
        vx += entity.colWidths[c - 1] ?? 60;
        out.push(`<line x1="${fmt(vx)}" y1="${Y(entity.position.y - titleH)}" x2="${fmt(vx)}" y2="${Y(entity.position.y - totalH)}" ${strokeAttrs}/>`);
      }
      break;
    }

    case 'image': {
      if (!entity.dataUrl || !SAFE_SVG_RASTER_DATA_URL_RE.test(entity.dataUrl.trim()) || entity.width <= 1e-6 || entity.height <= 1e-6) break;
      const rotDeg = -(entity.rotation * RAD2DEG);
      const tf =
        Math.abs(rotDeg) > 1e-3
          ? ` transform="rotate(${fmt(rotDeg)} ${fmt(entity.position.x)} ${Y(entity.position.y)})"`
          : '';
      const opAttr = entity.opacity !== undefined && entity.opacity < 0.999 ? ` opacity="${fmt(entity.opacity)}"` : '';
      const imgTag = `<image href="${escXml(entity.dataUrl)}" x="${fmt(entity.position.x)}" y="${Y(entity.position.y + entity.height)}" width="${fmt(entity.width)}" height="${fmt(entity.height)}" preserveAspectRatio="none"${opAttr}${tf}/>`;
      if (entity.clipPolygon && entity.clipPolygon.length >= 3 && clipDefs) {
        const clipId = `clip-${clipDefs.length + 1}`;
        const pts = entity.clipPolygon.map((p) => `${fmt(p.x)},${Y(p.y)}`).join(' ');
        clipDefs.push(`<clipPath id="${clipId}"><polygon points="${pts}"/></clipPath>`);
        out.push(`<g clip-path="url(#${clipId})">${imgTag}</g>`);
      } else {
        out.push(imgTag);
      }
      break;
    }

    case 'gradient':
    case 'region': {
      if (plot) {
        // Fill rings together so holes and islands survive, just like PDF's f*.
        const gradient = entity.type === 'gradient';
        const paint = gradient ? resolvePlotGradientPaint(entity, doc, plot) : regionFillPaint(entity, plotPen, secStyle, plot);
        const fill = paint
          ? `fill="${safeSvgColor(paint.color, color)}" fill-opacity="${fmt(plotAlpha * paint.alpha)}" fill-rule="evenodd"`
          : 'fill="none"';
        const stroke = gradient ? 'stroke="none"' : `stroke="${plotPen}" stroke-width="${fmt(lw)}" stroke-opacity="${fmt(plotAlpha)}"`;
        const d = entity.loops.filter((l) => l.length >= (gradient ? 3 : 2)).map(ringPath).join(' ');
        if (d) out.push(`<path d="${d}" ${fill} ${stroke}/>`);
        break;
      }
      for (const loop of entity.loops) {
        if (loop.length < 3) continue;
        const d = ringPath(loop);
        if (opts.cutFile) {
          out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${fmt(lw)}"/>`);
          continue;
        }
        const fillCol =
          entity.type === 'gradient'
            ? (opts.monochrome ? toGrayscaleHex(safeSvgColor(entity.color1, color)) : safeSvgColor(entity.color1, color))
            : color;
        const op = entity.type === 'gradient' ? entity.opacity ?? 0.45 : entity.fillOpacity ?? 0.16;
        out.push(`<path d="${d}" fill="${fillCol}" fill-opacity="${fmt(op)}" stroke="${color}" stroke-width="${fmt(lw)}"/>`);
      }
      break;
    }

    case 'tolerance': {
      const allRows = getToleranceDisplayRows(entity);
      const eh = entity.height;
      const boxH = eh * 2;
      const fontSize = eh / ARIAL_CAP_EM;
      const modFontSize = fontSize * 0.82;
      const rotDeg = -((entity.rotation ?? 0) * RAD2DEG);
      const cellParts: string[] = [];
      const measureSvgText = (t: string) => helveticaAdvanceEm(t) * fontSize;
      allRows.forEach((rowCells, rIdx) => {
        const rowY = entity.position.y - rIdx * boxH;
        const rowMidY = rowY + eh;
        let cx = entity.position.x;
        for (const cell of rowCells) {
          const tokens = parseToleranceCellTokens(cell);
          const layout = layoutToleranceCell(tokens, eh, measureSvgText);
          const cw = layout.cellWidth;
          cellParts.push(`<rect x="${fmt(cx)}" y="${Y(rowY + boxH)}" width="${fmt(cw)}" height="${fmt(boxH)}" ${strokeAttrs}/>`);
          for (const item of layout.items) {
            const tok = item.token;
            if (tok.kind === 'symbol') {
              const scx = cx + item.x + item.width * 0.5;
              const sr = layout.symbolRadius;
              const prims = gdtSymbolPrimitives(tok.symbol);
              for (const c of prims.circles) {
                cellParts.push(
                  `<circle cx="${fmt(scx + c.cx * sr)}" cy="${Y(rowMidY + c.cy * sr)}" r="${fmt(c.r * sr)}" ${strokeAttrs}/>`,
                );
              }
              for (const pl of prims.polylines) {
                if (pl.pts.length === 2 && !pl.closed) {
                  cellParts.push(
                    `<line x1="${fmt(scx + pl.pts[0][0] * sr)}" y1="${Y(rowMidY + pl.pts[0][1] * sr)}" x2="${fmt(scx + pl.pts[1][0] * sr)}" y2="${Y(rowMidY + pl.pts[1][1] * sr)}" ${strokeAttrs}/>`,
                  );
                } else {
                  const ptsStr = pl.pts.map(([px, py]) => `${fmt(scx + px * sr)},${Y(rowMidY + py * sr)}`).join(' ');
                  if (pl.fill) {
                    cellParts.push(`<polygon points="${ptsStr}" fill="${color}" stroke="none"/>`);
                  } else {
                    cellParts.push(`<${pl.closed ? 'polygon' : 'polyline'} points="${ptsStr}" ${strokeAttrs}/>`);
                  }
                }
              }
              if (prims.semicircle) {
                const sc = prims.semicircle;
                const arcR = sc.r * sr;
                const acx = scx + sc.cx * sr;
                const acy = rowMidY + sc.cy * sr;
                const d = `M ${fmt(acx - arcR)} ${Y(acy)} A ${fmt(arcR)} ${fmt(arcR)} 0 0 1 ${fmt(acx + arcR)} ${Y(acy)}${sc.closed ? ' Z' : ''}`;
                cellParts.push(`<path d="${d}" ${strokeAttrs}/>`);
              }
            } else if (tok.kind === 'modifier') {
              const mx = cx + item.x + layout.modRadius;
              cellParts.push(`<circle cx="${fmt(mx)}" cy="${Y(rowMidY)}" r="${fmt(layout.modRadius)}" ${strokeAttrs}/>`);
              cellParts.push(
                `<text x="${fmt(mx)}" y="${Y(rowMidY - eh * 0.41)}" fill="${color}" font-family="${SVG_SANS}" font-size="${fmt(modFontSize)}" text-anchor="middle">${tok.letter}</text>`,
              );
            } else if (tok.text) {
              cellParts.push(
                `<text x="${fmt(cx + item.x)}" y="${Y(rowY + eh * 0.5)}" fill="${color}" font-family="${SVG_SANS}" font-size="${fmt(fontSize)}" text-anchor="start">${escXml(tok.text)}</text>`,
              );
            }
          }
          cx += cw;
        }
      });
      if (Math.abs(rotDeg) > 1e-3) {
        out.push(`<g transform="rotate(${fmt(rotDeg)} ${fmt(entity.position.x)} ${Y(entity.position.y)})">${cellParts.join('')}</g>`);
      } else {
        out.push(`<g>${cellParts.join('')}</g>`);
      }
      break;
    }

    case 'arctext': {
      const aText = evaluateFieldText(entity.text, doc, entity, { space: 'model' });
      for (const glyph of arctextGlyphs(entity, aText)) {
        const rotDeg = -(glyph.rotation * RAD2DEG);
        const tf = Math.abs(rotDeg) > 1e-3 ? ` transform="rotate(${fmt(rotDeg)} ${fmt(glyph.pos.x)} ${Y(glyph.pos.y)})"` : '';
        out.push(
          `<text x="${fmt(glyph.pos.x)}" y="${Y(glyph.pos.y)}" fill="${color}" font-family="${SVG_SANS}" font-size="${fmt(entity.height / (CJK_TEXT_RE.test(glyph.char) ? CJK_SVG_FACE_EM : ARIAL_CAP_EM))}" text-anchor="middle"${tf}>${escXml(glyph.char)}</text>`,
        );
      }
      break;
    }

    case 'xref': {
      if (entity.loaded) {
        // The Xref's own layers and overrides (xbind-lagfarver-01).
        const xrefDoc = xrefChildDoc(doc, entity);
        const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
        const childSvg: string[] = [];
        for (const ch of entity.entities) {
          if (!isEntityVisible(ch, xrefDoc)) continue;
          const worldCh = transformEntityByMatrix(ch, m);
          childSvg.push(...renderEntitySvg(worldCh, xrefDoc, opts, strokeScale, color, clipDefs, depth + 1, childInk));
        }
        const alpha = plot ? plotAlpha : entity.opacity;
        const opAttr = alpha < 0.99 ? ` opacity="${fmt(alpha)}"` : '';
        if (entity.clipPolygon && entity.clipPolygon.length >= 3 && clipDefs) {
          const clipId = `clip-${clipDefs.length + 1}`;
          const pts = entity.clipPolygon.map((p) => `${fmt(p.x)},${Y(p.y)}`).join(' ');
          clipDefs.push(`<clipPath id="${clipId}"><polygon points="${pts}"/></clipPath>`);
          out.push(`<g clip-path="url(#${clipId})"${opAttr}>${childSvg.join('')}</g>`);
        } else if (opAttr) {
          out.push(`<g${opAttr}>${childSvg.join('')}</g>`);
        } else {
          out.push(...childSvg);
        }
      }
      break;
    }

    case 'pdfunderlay': {
      if (!opts.underlays) break;
      const cached = getPdfUnderlayWorldEntities(entity, false, doc);
      const childSvg: string[] = [];
      if (entity.previewDataUrl) {
        const pageSize = getPdfUnderlayPageSize(entity);
        const w = pageSize.width * entity.scale;
        const h = pageSize.height * entity.scale;
        const rotDeg = -(entity.rotation * RAD2DEG);
        const scaleYStr = entity.mirrored ? ' scale(1 -1)' : '';
        childSvg.push(
          `<image href="${escXml(entity.previewDataUrl)}" x="0" y="${fmt(-h)}" width="${fmt(w)}" height="${fmt(h)}" preserveAspectRatio="none" transform="translate(${fmt(entity.position.x)} ${Y(entity.position.y)})${Math.abs(rotDeg) > 1e-3 ? ` rotate(${fmt(rotDeg)})` : ''}${scaleYStr}"/>`,
        );
      }
      for (const item of cached) {
        childSvg.push(...renderEntitySvg(item.entity, doc, opts, strokeScale, color, clipDefs, depth + 1));
      }
      const opVal = Math.max(0.01, Math.min(1, entity.opacity ?? 1));
      const opAttr = opVal < 1 ? ` opacity="${fmt(opVal)}"` : '';
      if (entity.clipPolygon && entity.clipPolygon.length >= 3 && clipDefs) {
        const clipId = `clip-${clipDefs.length + 1}`;
        const pts = entity.clipPolygon.map((p) => `${fmt(p.x)},${Y(p.y)}`).join(' ');
        clipDefs.push(`<clipPath id="${clipId}"><polygon points="${pts}"/></clipPath>`);
        out.push(`<g clip-path="url(#${clipId})"${opAttr}>${childSvg.join('')}</g>`);
      } else if (opAttr) {
        out.push(`<g${opAttr}>${childSvg.join('')}</g>`);
      } else {
        out.push(...childSvg);
      }
      break;
    }
  }

  return out;
}

function svgArrow(tip: Point2D, dirAngle: number, size: number, color: string): string {
  const spread = 0.28;
  const p1 = polarPoint(tip, size, dirAngle + spread);
  const p2 = polarPoint(tip, size, dirAngle - spread);
  return `<polygon points="${fmt(tip.x)},${fmt(-tip.y)} ${fmt(p1.x)},${fmt(-p1.y)} ${fmt(p2.x)},${fmt(-p2.y)}" fill="${color}"/>`;
}

/**
 * Export a `CadDocument` as a clean, layered, true-scale Vector SVG string.
 */
function paperSvg(doc: CadDocument, sheet: LayoutConfig, options: SvgExportOptions): string {
  const { pw, ph } = paperSheetSizeMm(sheet);
  const defs: string[] = [];
  const content: string[] = [];
  const opts: RenderOptions = {
    theme: options.theme ?? 'light', monochrome: options.monochrome ?? sheet.monochrome,
    plot: buildSheetPlotColorContext(doc, { ...sheet, monochrome: options.monochrome ?? sheet.monochrome }),
    padding: 0, background: options.background ?? true,
  };
  if (opts.background) content.push(`<rect width="${pw}" height="${ph}" fill="white"/>`);
  const area = paperDrawingArea(sheet);
  const box = plotExtents(doc, doc.entities);
  const center = box ? bboxCenter(box) : { x: 0, y: 0 };
  const views: PaperViewport[] = sheet.viewports?.length ? sheet.viewports : [{
    ...area, id: 'default', scale: sheet.scale, camera: { ...center, zoom: 1 }, locked: false, frozenLayers: [],
  }];
  for (const [i, source] of views.entries()) {
    const vp = fitPlotViewport(sheet, source);
    if (!(vp.width > 0 && vp.height > 0)) continue;
    const local = viewportDocument(doc, vp);
    const t = viewTransform(local, vp);
    const ratio = t.paperMmPerModelUnit;
    const view = forPaper(local, ratio);
    const frozen = lowerLayerSet(vp.frozenLayers);
    const boundary = vp.clipPolygon && vp.clipPolygon.length >= 3
      ? `<polygon points="${vp.clipPolygon.map(p => fmt(p.x)+','+fmt(ph-p.y)).join(' ')}"/>`
      : `<rect x="${fmt(vp.x)}" y="${fmt(ph-vp.y-vp.height)}" width="${fmt(vp.width)}" height="${fmt(vp.height)}"/>`;
    defs.push(`<clipPath id="view-${i}">${boundary}</clipPath>`);
    const transform = `translate(${t.paperCx} ${ph-t.paperCy}) rotate(${-t.twistRad * RAD2DEG}) scale(${ratio}) translate(${-t.modelCx} ${t.modelCy})`;
    content.push(`<g clip-path="url(#view-${i})"><g transform="${transform}">`);
    for (const e of view.entities) {
      if (isEntityPlotted(e, view, frozen)) content.push(...renderEntitySvg(e, view, opts, 1 / ratio, undefined, defs));
    }
    content.push('</g></g>');
  }
  const paper = paperSpaceView(doc);
  if (paper) {
    content.push(`<g transform="translate(0 ${ph})">`);
    for (const e of paper.entities) {
      if (isEntityPlotted(e, paper)) content.push(...renderEntitySvg(e, paper, opts, 1, undefined, defs));
    }
    content.push('</g>');
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${pw}mm" height="${ph}mm" viewBox="0 0 ${pw} ${ph}"><defs>${defs.join('')}</defs>${content.join('\n')}</svg>`;
}

export function exportDocumentToSvg(doc: CadDocument, options: SvgExportOptions = {}): string {
  // Model previews and manufacturing exports must retain their original 1:1 coordinate space.
  const layout = activePaperLayout(doc);
  if (layout && !options.cutFile && options.constructionLines !== false && !options.viewportBBox &&
      !options.underlays && hasPaperHeight(doc)) return paperSvg(doc, layout, options);
  // A cutting file never holds the revision clouds saved from DWG Compare (sammenlign-panel-01).
  if ((options.cutFile ?? options.constructionLines === false) && doc.entities.some((e) => isDrawingNoteLayer(e.layer))) {
    return exportDocumentToSvg({
      ...doc,
      entities: doc.entities.filter((e) => !isDrawingNoteLayer(e.layer)),
      layers: doc.layers.filter((l) => !isDrawingNoteLayer(l.name)),
    }, options);
  }
  const opts: RenderOptions = {
    theme: options.theme ?? 'light',
    monochrome: options.monochrome ?? false,
    padding: options.padding ?? 20,
    background: options.background ?? true,
    underlays: options.underlays ?? false,
    cutFile: options.cutFile ?? options.constructionLines === false,
    solidMarks: options.solidMarks,
  };
  if (opts.cutFile) doc = withoutIsoIllustrations(doc);
  const usePhysicalUnits = options.physicalUnits ?? true;
  if (!opts.cutFile && !opts.underlays) opts.plot = buildSheetPlotColorContext(doc, { monochrome: opts.monochrome });

  // The page fits what the file holds: without PDF underlays (also in blocks and XREFs) unless they are drawn, and
  // without construction lines, which never make the frame larger.
  const framed = opts.underlays ? doc : withoutPdfUnderlays(doc);
  if (options.constructionLines ?? true) opts.construction = [];
  let bb = options.viewportBBox && isBBoxValid(options.viewportBBox) ? options.viewportBBox : svgDrawingBBox(framed);
  if (!isBBoxValid(bb)) {
    // Nothing but construction lines: a frame around their start points, so the file shows them.
    const o = opts.construction ? constructionLineOrigins(doc) : null;
    bb = o ? bboxExpand(o, 100) : { minX: -100, minY: -100, maxX: 100, maxY: 100 };
  }
  const markShape = pointMarkerShape(doc.settings.pdmode);
  if (!options.viewportBBox && markShape && doc.settings.pdsize > 0 && doc.entities.some((e) => e.type === 'point' && isEntityVisible(e, doc))) {
    // An absolute point size is part of the drawing: keep whole marks inside the frame.
    bb = bboxExpand(bb, doc.settings.pdsize * pointMarkerReach(markShape));
  }
  const sz = bboxSize(bb);
  const span = Math.max(sz.width, sz.height);
  const pad = options.viewportBBox || options.margin === false
    ? 0
    : options.padding !== undefined
      ? Math.max(options.padding, span * 0.05)
      : Math.max(1e-6, (span > 0 ? span : 10) * 0.05);
  const initial = pad > 0 ? bboxExpand(bb, pad) : bb;
  if (!options.viewportBBox) opts.autoFrame = initial;
  // Keep the original stroke scale and precision even if text needs more paper.
  const size = bboxSize(initial);
  const strokeScale = Math.max(1e-9, Math.max(size.width, size.height) / 600);
  opts.frameHeight = size.height > 0 ? size.height : undefined;
  const prevMinDecimals = activeMinDecimals;
  activeMinDecimals = Math.max(precisionForSpan(Math.max(1e-9, Math.min(size.width, size.height))), options.minCoordinateDecimals ?? 0);

  try {
    // Preserve exact CAD draw order across interleaved layers by emitting contiguous layer runs.
    const layerRuns: { layerName: string; ents: CadEntity[] }[] = [];
    for (const e of doc.entities) {
      if (!isEntityVisible(e, doc)) continue;
      const prev = layerRuns[layerRuns.length - 1];
      if (prev && prev.layerName === e.layer) {
        prev.ents.push(e);
      } else {
        layerRuns.push({ layerName: e.layer, ents: [e] });
      }
    }

    const bgFill = opts.theme === 'dark' ? '#14171f' : '#ffffff';
    const layerGroups: string[] = [];
    const clipDefs: string[] = [];
    const seenLayerCount = new Map<string, number>();

    for (const { layerName, ents } of layerRuns) {
      const runNum = (seenLayerCount.get(layerName) ?? 0) + 1;
      seenLayerCount.set(layerName, runNum);
      const idAttr = runNum === 1 ? `layer-${escXml(layerName)}` : `layer-${escXml(layerName)}-${runNum}`;
      const dataLayerAttr = runNum === 1 ? '' : ` data-layer="${escXml(layerName)}"`;
      const items = ents.flatMap((e) => renderEntitySvg(e, doc, opts, strokeScale, undefined, clipDefs));
      layerGroups.push(`  <g id="${idAttr}"${dataLayerAttr}>\n    ${items.join('\n    ')}\n  </g>`);
    }

    // Map CAD drawing units to standard SVG physical length units (1:1 true scale for Inkscape/LightBurn/Illustrator)
    // Keep the frame as precise as the curve. Rounding meters to four places can rescale the entire file.
    if (opts.hasSpline) activeMinDecimals = Math.max(9, activeMinDecimals);
    const padded = opts.autoFrame ?? initial;
    const construction = opts.construction ?? [];
    const drawConstruction = (group: string) =>
      group.replace(/(\n *)?<!--d2d-construction-(\d+)-->/g, (_m, ws: string | undefined, i: string) => {
        const c = construction[Number(i)];
        const seg = c && clipConstructionLine(c.origin, c.dir, c.ray, padded);
        if (!seg) return '';
        return `${ws ?? ''}<line x1="${fmt(seg[0].x)}" y1="${fmt(-seg[0].y)}" x2="${fmt(seg[1].x)}" y2="${fmt(-seg[1].y)}" ${c.attrs}/>`;
      });
    const w = Math.max(1e-9, padded.maxX - padded.minX);
    const h = Math.max(1e-9, padded.maxY - padded.minY);
    const rawUnits = doc.settings?.units ?? 'mm';
    let widthAttr = fmt(w);
    let heightAttr = fmt(h);
    if (usePhysicalUnits) {
      switch (rawUnits) {
        case 'mm':
          widthAttr = `${fmt(w)}mm`;
          heightAttr = `${fmt(h)}mm`;
          break;
        case 'cm':
          widthAttr = `${fmt(w)}cm`;
          heightAttr = `${fmt(h)}cm`;
          break;
        case 'm':
          widthAttr = `${fmt(w * 1000)}mm`;
          heightAttr = `${fmt(h * 1000)}mm`;
          break;
        case 'in':
          widthAttr = `${fmt(w)}in`;
          heightAttr = `${fmt(h)}in`;
          break;
        case 'ft':
          widthAttr = `${fmt(w * 12)}in`;
          heightAttr = `${fmt(h * 12)}in`;
          break;
      }
    }

    const customPropEntries = doc.customProperties
      ? Object.entries(doc.customProperties).filter(([k]) => k.trim().length > 0)
      : [];
    const metadataBlock =
      customPropEntries.length > 0
        ? [
            `  <metadata>`,
            `    <desk2d:properties xmlns:desk2d="https://desk2d.com/ns/properties">`,
            ...customPropEntries.map(
              ([k, v]) => `      <desk2d:property name="${escXml(k.trim())}">${escXml(v)}</desk2d:property>`,
            ),
            `    </desk2d:properties>`,
            `  </metadata>`,
          ].join('\n')
        : '';

    return [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(padded.minX)} ${fmt(-padded.maxY)} ${fmt(w)} ${fmt(h)}" width="${widthAttr}" height="${heightAttr}" data-desk2d-units="${escXml(rawUnits)}">`,
      `  <!-- Generated by Desk2D -->`,
      metadataBlock,
      clipDefs.length > 0 ? `  <defs>\n    ${clipDefs.join('\n    ')}\n  </defs>` : '',
      opts.background
        ? `  <rect x="${fmt(padded.minX)}" y="${fmt(-padded.maxY)}" width="${fmt(w)}" height="${fmt(h)}" fill="${bgFill}"/>`
        : '',
      ...(construction.length > 0 ? layerGroups.map(drawConstruction) : layerGroups),
      `</svg>`,
    ]
      .filter(Boolean)
      .join('\n');
  } finally {
    activeMinDecimals = prevMinDecimals;
  }
}
