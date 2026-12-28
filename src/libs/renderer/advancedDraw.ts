/**
 * Free2dCad v3.0 — advanced Canvas2D entity & overlay drawing.
 *
 * Every function is self-contained and leaves the canvas state stack balanced, with one deliberate
 * exception: `applyClipPolygon` installs a clip on the CURRENT state, so its caller must wrap it in
 * save()/restore().
 *
 * Entity functions multiply into the incoming `globalAlpha` so that ghost previews and locked-layer
 * fading set by the caller keep working.
 */
import { cadFontPx } from './cadText';
import { regionFillPaint, type PlotFillPaint } from '@core/plotFillStyle';
import { resolveParameters } from '../parametric/expressions';
import {
  arcSweepCCW,
  BBox,
  bboxCenter,
  bboxFromPoints,
  closestPointOnSegment,
  DEG2RAD,
  dist,
  generateRevCloudVertices,
  isBBoxValid,
  bboxUnion,
  emptyBBox,
  midpoint,
  Point2D,
  polarPoint,
  PolylineVertex,
  samplePolyline,
} from '@geom/index';
import {
  ArcTextEntity,
  arctextGlyphs,
  CadDocument,
  CadEntity,
  CameraState,
  computeDimensionGeometry,
  computeDimensionTicks,
  createBlankDocument,
  dimensionDisplayGeometry,
  dimensionInspectionFrame,
  dimensionJogLine,
  DimensionalConstraintKind,
  DimensionEntity,
  entityBBox,
  GdtSymbol,
  GeometricConstraintKind,
  getToleranceDisplayRows,
  GradientEntity,
  InsertEntity,
  isEntityVisible,
  joggedDimensionSegments,
  layoutToleranceCell,
  parseToleranceCellTokens,
  xrefChildDoc,
  ParametricConstraint,
  RegionEntity,
  SplineEntity,
  ToleranceEntity,
  TraceOverlay,
  XrefEntity,
} from '@core/index';

import type { InferredConstraintPreview } from '@parametric/index';

export type ToScreen = (p: Point2D) => Point2D;

/**
 * Callback that renders one entity with the host renderer. When `color` is given the entity passed
 * in has already been recolored with it, so `(e) => drawEntity(ctx, e, doc, dc)` is sufficient.
 */
export type OverlayDrawEntityFn = (entity: CadEntity, color?: string) => void;

export interface DynamicBlockGrip {
  point: Point2D;
  kind: 'stretch' | 'flip' | 'rotate' | 'visibility';
  label: string;
}

export interface QuickMeasureOverlay {
  cursor: Point2D;
  left?: { point: Point2D; dist: number };
  right?: { point: Point2D; dist: number };
  up?: { point: Point2D; dist: number };
  down?: { point: Point2D; dist: number };
  enclosedArea?: number;
}

export type LassoMode = 'lasso-window' | 'lasso-crossing' | 'fence';

const FONT_SANS = '"Inter", "Segoe UI", Arial, sans-serif';
export const BADGE_FONT_SANS = `600 10px ${FONT_SANS}`;
const FONT_MONO = 'ui-monospace, SFMono-Regular, Consolas, monospace';
const SELECT_COLOR = '#60a5fa';
const HOVER_COLOR = '#38bdf8';
const TWO_PI = Math.PI * 2;

// ---------- SHARED HELPERS ----------

function isFinitePoint(p: Point2D): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

/** Append a polygon/polyline subpath (screen space). Returns false when there is nothing to draw. */
function traceScreen(ctx: CanvasRenderingContext2D, pts: readonly Point2D[], close: boolean): boolean {
  if (pts.length < 2) return false;
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  if (close) ctx.closePath();
  return true;
}

/** Project loops to screen, dropping degenerate or non-finite ones. */
function screenLoops(loops: readonly Point2D[][], toScreen: ToScreen): Point2D[][] {
  const out: Point2D[][] = [];
  for (const loop of loops) {
    if (loop.length < 3) continue;
    const pts = loop.map(toScreen);
    if (pts.every(isFinitePoint)) out.push(pts);
  }
  return out;
}

function traceLoops(ctx: CanvasRenderingContext2D, loops: readonly Point2D[][]): void {
  ctx.beginPath();
  for (const loop of loops) traceScreen(ctx, loop, true);
}

function strokeSegment(ctx: CanvasRenderingContext2D, a: Point2D, b: Point2D): void {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/** Rounded-rectangle path built from arcTo, so it does not depend on ctx.roundRect support. */
function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Centered text pill at a screen position. Returns its width in px. */
function drawPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  style: { font: string; height: number; fill: string; stroke: string; text: string },
): number {
  ctx.save();
  ctx.font = style.font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
  const w = Math.max(style.height, ctx.measureText(text).width + style.height * 0.7);
  roundRectPath(ctx, cx - w / 2, cy - style.height / 2, w, style.height, style.height / 2);
  ctx.fillStyle = style.fill;
  ctx.fill();
  ctx.strokeStyle = style.stroke;
  ctx.stroke();
  ctx.fillStyle = style.text;
  ctx.fillText(text, cx, cy + 0.5);
  ctx.restore();
  return w;
}

/** toFixed that tolerates any precision value (toFixed throws RangeError outside 0..100). */
function formatNumber(v: number, precision: number): string {
  const p = Number.isFinite(precision) ? Math.max(0, Math.min(12, Math.round(precision))) : 2;
  return v.toFixed(p);
}

function setSolidCrisp(ctx: CanvasRenderingContext2D): void {
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;
}

// ---------- 1. GRADIENT ----------

/** addColorStop throws SyntaxError on non-CSS colors (e.g. a stray 'BYLAYER'); degrade instead. */
function addStop(grad: CanvasGradient, offset: number, color: string): void {
  try {
    grad.addColorStop(offset, color);
  } catch {
    grad.addColorStop(offset, '#808080');
  }
}

export function drawGradientEntity(
  ctx: CanvasRenderingContext2D,
  entity: GradientEntity,
  toScreen: ToScreen,
  zoom: number,
  selected: boolean,
  hovered: boolean,
  colors?: readonly [string, string],
): void {
  const loops = screenLoops(entity.loops, toScreen);
  if (loops.length === 0) return;

  // All gradient axes are computed in world space and then projected, so they follow any camera.
  const worldPts = entity.loops.filter((l) => l.length >= 3 && l.every(isFinitePoint)).flat();
  const bb = bboxFromPoints(worldPts);
  const sb = bboxFromPoints(loops.flat());
  const ang = (Number.isFinite(entity.angle) ? entity.angle : 0) * DEG2RAD;
  const u = { x: Math.cos(ang), y: Math.sin(ang) };
  const center = bboxCenter(bb);
  let tMin = Infinity;
  let tMax = -Infinity;
  let rWorld = 0;
  for (const p of worldPts) {
    const t = (p.x - center.x) * u.x + (p.y - center.y) * u.y;
    tMin = Math.min(tMin, t);
    tMax = Math.max(tMax, t);
    rWorld = Math.max(rWorld, dist(p, center));
  }
  const rPx = Math.max(0.5, rWorld * Math.abs(zoom));
  if (![tMin, tMax, rPx].every(Number.isFinite)) return;

  ctx.save();
  setSolidCrisp(ctx);

  ctx.save();
  traceLoops(ctx, loops);
  ctx.clip('evenodd');
  ctx.globalAlpha *= clamp01(entity.opacity ?? 1);

  const c1 = colors?.[0] ?? entity.color1;
  const c2 = colors?.[1] ?? entity.color2;
  let grad: CanvasGradient;
  if (entity.gradientStyle === 'radial' || entity.gradientStyle === 'spherical') {
    const c = toScreen(center);
    // Spherical: highlight pulled toward `angle`, giving the lit-ball look; radial is concentric.
    const focal =
      entity.gradientStyle === 'spherical'
        ? toScreen({ x: center.x + u.x * rWorld * 0.4, y: center.y + u.y * rWorld * 0.4 })
        : c;
    grad = ctx.createRadialGradient(focal.x, focal.y, 0, c.x, c.y, rPx);
    addStop(grad, 0, c1);
    addStop(grad, 1, c2);
  } else {
    const a = toScreen({ x: center.x + u.x * tMin, y: center.y + u.y * tMin });
    const b = toScreen({ x: center.x + u.x * tMax, y: center.y + u.y * tMax });
    grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    addStop(grad, 0, c1);
    if (entity.gradientStyle === 'cylindrical') {
      addStop(grad, 0.5, c2);
      addStop(grad, 1, c1);
    } else {
      addStop(grad, 1, c2);
    }
  }
  ctx.fillStyle = grad;
  ctx.fillRect(sb.minX - 1, sb.minY - 1, sb.maxX - sb.minX + 2, sb.maxY - sb.minY + 2);
  ctx.restore();

  if (selected || hovered) {
    ctx.strokeStyle = selected ? SELECT_COLOR : HOVER_COLOR;
    ctx.lineWidth = selected ? 2.3 : 1.6;
    ctx.setLineDash(selected ? [7, 4] : []);
    traceLoops(ctx, loops);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------- 2. REGION ----------

/** Inherits the caller's line width and dash pattern for the perimeter (BYLAYER lineweight/linetype). */
export function drawRegionEntity(
  ctx: CanvasRenderingContext2D,
  entity: RegionEntity,
  toScreen: ToScreen,
  color: string,
  selected: boolean,
  hovered: boolean,
  fill: PlotFillPaint | null = regionFillPaint(entity, color),
): void {
  const loops = screenLoops(entity.loops, toScreen);
  if (loops.length === 0) return;

  ctx.save();
  if (fill) {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.fillStyle = fill.color;
    ctx.globalAlpha *= fill.alpha;
    traceLoops(ctx, loops);
    ctx.fill('evenodd');
    ctx.restore();
  }

  ctx.strokeStyle = selected ? SELECT_COLOR : color;
  ctx.lineWidth = Math.max(ctx.lineWidth || 1, selected ? 2.3 : hovered ? 2.25 : 1);
  ctx.lineJoin = 'round';
  if (selected) ctx.setLineDash([7, 4]);
  traceLoops(ctx, loops);
  ctx.stroke();
  ctx.restore();
}

// ---------- 3. TOLERANCE (GD&T FEATURE CONTROL FRAME) ----------

/**
 * Draws a geometric-characteristic symbol as vectors in a box of half-size `r` centered on (cx, cy).
 * Vectors are used because most system fonts lack glyphs such as ⏥ ⌭ ⌰ ⌯.
 */
function drawGdtSymbol(ctx: CanvasRenderingContext2D, symbol: GdtSymbol, cx: number, cy: number, r: number): void {
  const lines = (...segs: [number, number, number, number][]) => {
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segs) {
      ctx.moveTo(cx + x1 * r, cy + y1 * r);
      ctx.lineTo(cx + x2 * r, cy + y2 * r);
    }
    ctx.stroke();
  };
  const circle = (k: number) => {
    ctx.beginPath();
    ctx.arc(cx, cy, r * k, 0, TWO_PI);
    ctx.stroke();
  };
  const poly = (close: boolean, fill: boolean, pts: [number, number][]) => {
    ctx.beginPath();
    traceScreen(ctx, pts.map(([x, y]) => ({ x: cx + x * r, y: cy + y * r })), close);
    if (fill) ctx.fill();
    else ctx.stroke();
  };
  /** Runout arrow from lower-left to a filled head at upper-right. */
  const runoutArrow = (dx: number) => {
    lines([dx - 0.45, 0.8, dx + 0.3, -0.5]);
    poly(true, true, [
      [dx + 0.5, -0.85],
      [dx + 0.48, -0.33],
      [dx + 0.08, -0.56],
    ]);
  };

  switch (symbol) {
    case 'position':
      circle(0.6);
      lines([-1, 0, 1, 0], [0, -1, 0, 1]);
      break;
    case 'perpendicularity':
      lines([-0.9, 0.8, 0.9, 0.8], [0, 0.8, 0, -0.9]);
      break;
    case 'parallelism':
      lines([-0.65, 0.85, 0.15, -0.85], [-0.15, 0.85, 0.65, -0.85]);
      break;
    case 'concentricity':
      circle(0.9);
      circle(0.45);
      break;
    case 'flatness':
      poly(true, false, [
        [-1, 0.55],
        [-0.4, -0.55],
        [1, -0.55],
        [0.4, 0.55],
      ]);
      break;
    case 'straightness':
      lines([-1, 0, 1, 0]);
      break;
    case 'circularity':
      circle(0.8);
      break;
    case 'cylindricity':
      circle(0.55);
      lines([-0.95, 0.8, -0.2, -0.8], [0.2, 0.8, 0.95, -0.8]);
      break;
    case 'profileLine':
      ctx.beginPath();
      ctx.arc(cx, cy + r * 0.45, r * 0.9, Math.PI, 0);
      ctx.stroke();
      break;
    case 'profileSurface':
      ctx.beginPath();
      ctx.arc(cx, cy + r * 0.45, r * 0.9, Math.PI, 0);
      ctx.closePath();
      ctx.stroke();
      break;
    case 'angularity':
      lines([-0.9, 0.7, 0.9, 0.7], [-0.9, 0.7, 0.7, -0.7]);
      break;
    case 'runout':
      runoutArrow(0);
      break;
    case 'totalRunout':
      runoutArrow(-0.45);
      runoutArrow(0.45);
      lines([-0.9, 0.8, 0, 0.8]);
      break;
    case 'symmetry':
      lines([-0.9, 0, 0.9, 0], [-0.55, -0.5, 0.55, -0.5], [-0.55, 0.5, 0.55, 0.5]);
      break;
  }
}

/** `position` is the bottom-left corner of row 0; each stacked row is 2 × height tall (matches entityBBox). */
export function drawToleranceEntity(
  ctx: CanvasRenderingContext2D,
  entity: ToleranceEntity,
  toScreen: ToScreen,
  zoom: number,
  color: string,
  selected: boolean,
): void {
  const p = toScreen(entity.position);
  const h = entity.height * zoom;
  const boxH = h * 2;
  if (!isFinitePoint(p) || !(boxH > 0.5) || !Number.isFinite(boxH)) return;
  // The value text's capitals are the frame's text height, centred in the 2 × height row.
  const fontSize = cadFontPx(ctx, h, FONT_SANS, '500');
  const pad = h * 0.45;
  const rot = entity.rotation ?? 0;

  const hasRawRows = Boolean(entity.rawRows && entity.rawRows.length > 0);
  const displayRows = hasRawRows ? getToleranceDisplayRows(entity) : null;
  const extraRowsParsed = hasRawRows
    ? []
    : (entity.extraRows ?? []).map((r) => r.split(/%%v|\|/i).map((c) => c.trim()));
  const rowCount = displayRows ? displayRows.length : 1 + extraRowsParsed.length;

  ctx.save();
  setSolidCrisp(ctx);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1, Math.min(3, h * 0.09));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'miter';
  const hasRot = Math.abs(rot) > 1e-6;
  if (hasRot) {
    ctx.translate(p.x, p.y);
    // Canvas screen Y points down while world rotation is CCW
    ctx.rotate(-rot);
  }
  const ox = hasRot ? 0 : p.x;
  const oy = hasRot ? 0 : p.y;

  // Too small to read: stacked outline boxes keep the annotation visible while zoomed out.
  if (fontSize < 3) {
    ctx.strokeRect(ox, oy - boxH, h * 9, boxH * rowCount);
    ctx.restore();
    return;
  }

  ctx.font = `500 ${fontSize}px ${FONT_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const capMid = h * 0.5;

  const drawModifierCircle = (mx: number, my: number, modR: number, letter: string) => {
    ctx.beginPath();
    ctx.arc(mx, my, modR, 0, TWO_PI);
    ctx.stroke();
    ctx.font = `500 ${fontSize * 0.82}px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(letter, mx, my + capMid * 0.82);
    ctx.font = `500 ${fontSize}px ${FONT_SANS}`;
  };

  const drawCellContent = (cell: string, cellLeft: number, rowMid: number, minWidthFactor = 1): number => {
    const tokens = parseToleranceCellTokens(cell);
    const layout = layoutToleranceCell(tokens, h, (t) => ctx.measureText(t).width, minWidthFactor);
    for (const item of layout.items) {
      const tok = item.token;
      if (tok.kind === 'symbol') {
        drawGdtSymbol(ctx, tok.symbol, cellLeft + item.x + item.width * 0.5, rowMid, layout.symbolRadius);
      } else if (tok.kind === 'modifier') {
        drawModifierCircle(cellLeft + item.x + layout.modRadius, rowMid, layout.modRadius, tok.letter);
      } else if (tok.text) {
        ctx.textAlign = 'left';
        ctx.fillText(tok.text, cellLeft + item.x, rowMid + capMid);
      }
    }
    return layout.cellWidth;
  };

  const drawCellRow = (rowCells: string[], rowTop: number): number => {
    const rowMid = rowTop + h;
    let rx = ox;
    for (const cell of rowCells) {
      const tokens = parseToleranceCellTokens(cell);
      const layout = layoutToleranceCell(tokens, h, (t) => ctx.measureText(t).width);
      ctx.strokeRect(rx, rowTop, layout.cellWidth, boxH);
      drawCellContent(cell, rx, rowMid);
      rx += layout.cellWidth;
    }
    return rx - ox;
  };

  let maxRowW = 0;
  if (displayRows) {
    displayRows.forEach((rowCells, rIdx) => {
      const rowTop = oy - boxH + rIdx * boxH;
      const rw = drawCellRow(rowCells, rowTop);
      if (rw > maxRowW) maxRowW = rw;
    });
  } else {
    const value = `${entity.diameterSymbol ? 'Ø' : ''}${entity.toleranceValue}`;
    const valueW = ctx.measureText(value).width;
    const modR = h * 0.7;
    const modW = entity.materialCondition ? modR * 2 + pad * 0.5 : 0;
    const datums = [entity.datum1?.trim() ?? '', entity.datum2?.trim() ?? '', entity.datum3?.trim() ?? ''];
    while (datums.length > 0 && datums[datums.length - 1] === '') datums.pop();

    const symbolW = boxH;
    const valueCellW = Math.max(boxH, valueW + modW + pad * 2);
    const datumLayouts = datums.map((d) =>
      layoutToleranceCell(parseToleranceCellTokens(d), h, (t) => ctx.measureText(t).width, 0.85),
    );
    const datumWs = datumLayouts.map((l) => l.cellWidth);
    const primaryW = symbolW + valueCellW + datumWs.reduce((a, b) => a + b, 0);

    // Row 0 (local y in [oy - boxH .. oy])
    const top0 = oy - boxH;
    const midY0 = oy - h;
    ctx.strokeRect(ox, top0, primaryW, boxH);
    drawGdtSymbol(ctx, entity.symbol, ox + symbolW / 2, midY0, h * 0.62);
    let x = ox + symbolW;
    strokeSegment(ctx, { x, y: top0 }, { x, y: oy });

    const contentX = x + (valueCellW - valueW - modW) / 2;
    if (value) ctx.fillText(value, contentX, midY0 + capMid);
    if (entity.materialCondition) {
      const mx = contentX + valueW + pad * 0.5 + modR;
      drawModifierCircle(mx, midY0, modR, entity.materialCondition);
    }
    x += valueCellW;

    datums.forEach((d, i) => {
      strokeSegment(ctx, { x, y: top0 }, { x, y: oy });
      if (d) drawCellContent(d, x, midY0, 0.85);
      x += datumWs[i];
    });

    maxRowW = primaryW;
    extraRowsParsed.forEach((rowCells, idx) => {
      const rw = drawCellRow(rowCells, oy + idx * boxH);
      if (rw > maxRowW) maxRowW = rw;
    });
  }

  if (selected) {
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(ox - 3, oy - boxH - 3, maxRowW + 6, boxH * rowCount + 6);
  }
  ctx.restore();
}

// ---------- 4. ARC-ALIGNED TEXT ----------

/**
 * ARCTEXT, using the unified `arctextGlyphs` placement shared across Canvas, crossing selection,
 * bounding boxes, clipping, PDF, SVG, DXF, and DWG so every glyph aligns identically everywhere.
 *  - convex:  outside the arc, reads clockwise (end → start angle), glyph tops point outward.
 *  - concave: inside the arc, reads counter-clockwise (start → end angle), glyph tops point inward.
 */
export function drawArcTextEntity(
  ctx: CanvasRenderingContext2D,
  entity: ArcTextEntity,
  toScreen: ToScreen,
  zoom: number,
  color: string,
): void {
  // Capitals of the text height.
  const fontSize = cadFontPx(ctx, entity.height * zoom, FONT_SANS, '500');
  if (!(fontSize >= 2) || !Number.isFinite(fontSize)) return;
  const glyphs = arctextGlyphs(entity);
  if (glyphs.length === 0) return;

  ctx.save();
  setSolidCrisp(ctx);
  ctx.font = `500 ${fontSize}px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;

  for (const g of glyphs) {
    const s = toScreen(g.pos);
    const t = toScreen(polarPoint(g.pos, entity.height, g.rotation));
    if (!isFinitePoint(s) || !isFinitePoint(t)) continue;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(Math.atan2(t.y - s.y, t.x - s.x));
    ctx.fillText(g.char, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

// ---------- 5. XREF FRAME & CLIPPING ----------

/**
 * Intersects the current clip with a world-space polygon (XCLIP / IMAGECLIP).
 * The caller MUST wrap this in save()/restore(). Returns false (no clip) below three vertices.
 */
export function applyClipPolygon(
  ctx: CanvasRenderingContext2D,
  clipPoly: Point2D[],
  toScreen: ToScreen,
): boolean {
  if (clipPoly.length < 3) return false;
  const pts = clipPoly.map(toScreen);
  if (!pts.every(isFinitePoint)) return false;
  ctx.beginPath();
  traceScreen(ctx, pts, true);
  ctx.clip();
  return true;
}

/** The page border is clipped by the crop. Draw the other edges of their intersection too. */
export function drawPdfClipBoundary(
  ctx: CanvasRenderingContext2D,
  page: Point2D[],
  crop: Point2D[],
  toScreen: ToScreen,
): void {
  const points = crop.map(toScreen);
  if (points.length < 3 || !points.every(isFinitePoint)) return;
  ctx.save();
  if (applyClipPolygon(ctx, page, toScreen)) {
    ctx.beginPath();
    traceScreen(ctx, points, true);
    ctx.stroke();
  }
  ctx.restore();
}

// Style-only fallback document for geometry helpers that need one (DimStyle, blocks).
let fallbackDoc: CadDocument | null = null;
function getFallbackDoc(): CadDocument {
  if (!fallbackDoc) fallbackDoc = createBlankDocument();
  return fallbackDoc;
}

// Reference content is cached by entity-array identity and host block table (so BSAVE updates unloaded XREF frames).
const xrefExtentsCache = new WeakMap<CadEntity[], { blocks: CadDocument['blocks']; bbox: BBox }>();

function xrefLocalExtents(entities: CadEntity[], doc?: CadDocument): BBox {
  const d = doc ?? getFallbackDoc();
  const cached = xrefExtentsCache.get(entities);
  if (cached && cached.blocks === d.blocks) return cached.bbox;
  let bb = emptyBBox();
  for (const child of entities) {
    if (child.type === 'xline' || child.type === 'ray') continue;
    const cb = entityBBox(child, d, 0, true, false, true);
    if (isBBoxValid(cb)) bb = bboxUnion(bb, cb);
  }
  xrefExtentsCache.set(entities, { blocks: d.blocks, bbox: bb });
  return bb;
}

/** World-space outline of an Xref: its clip polygon, or its transformed content extents (skipping hidden children when loaded). */
function xrefOutline(entity: XrefEntity, doc?: CadDocument): Point2D[] {
  if (entity.clipPolygon && entity.clipPolygon.length >= 3) return entity.clipPolygon;
  let bb: BBox;
  if (entity.loaded && doc) {
    const xdoc = xrefChildDoc(doc, entity);
    bb = emptyBBox();
    for (const child of entity.entities) {
      if (!isEntityVisible(child, xdoc)) continue;
      const cb = entityBBox(child, xdoc);
      if (isBBoxValid(cb)) bb = bboxUnion(bb, cb);
    }
  } else {
    bb = xrefLocalExtents(entity.entities, doc ? xrefChildDoc(doc, entity) : undefined);
  }
  if (!isBBoxValid(bb)) return [];
  const c = Math.cos(entity.rotation);
  const s = Math.sin(entity.rotation);
  return [
    { x: bb.minX, y: bb.minY },
    { x: bb.maxX, y: bb.minY },
    { x: bb.maxX, y: bb.maxY },
    { x: bb.minX, y: bb.maxY },
  ].map((p) => {
    const x = p.x * entity.scaleX;
    const y = p.y * entity.scaleY;
    return { x: entity.position.x + x * c - y * s, y: entity.position.y + x * s + y * c };
  });
}

export function drawXrefFrame(
  ctx: CanvasRenderingContext2D,
  entity: XrefEntity,
  toScreen: ToScreen,
  color: string,
  selected: boolean,
  hovered: boolean,
  doc?: CadDocument,
): void {
  const pts = xrefOutline(entity, doc).map(toScreen).filter(isFinitePoint);
  const anchor = toScreen(entity.position);
  if (pts.length < 3 && !isFinitePoint(anchor)) return;
  const active = selected || hovered;
  const clipped = (entity.clipPolygon?.length ?? 0) >= 3;
  const frameColor = !entity.loaded ? '#f59e0b' : selected ? SELECT_COLOR : hovered ? HOVER_COLOR : color;

  ctx.save();
  setSolidCrisp(ctx);
  ctx.strokeStyle = frameColor;
  ctx.lineWidth = selected ? 1.8 : hovered ? 1.5 : 1;

  let badgeX = anchor.x;
  let badgeY = anchor.y;
  let widthPx = 0;
  if (pts.length >= 3) {
    const sb = bboxFromPoints(pts);
    badgeX = sb.minX;
    badgeY = sb.minY;
    widthPx = sb.maxX - sb.minX;
    ctx.save();
    if (!active) ctx.globalAlpha *= 0.5;
    ctx.setLineDash(clipped ? [10, 3, 2, 3] : [5, 4]);
    ctx.beginPath();
    traceScreen(ctx, pts, true);
    ctx.stroke();
    ctx.restore();
  } else {
    // No geometry (unloaded / not found): mark the insertion point.
    strokeSegment(ctx, { x: anchor.x - 6, y: anchor.y }, { x: anchor.x + 6, y: anchor.y });
    strokeSegment(ctx, { x: anchor.x, y: anchor.y - 6 }, { x: anchor.x, y: anchor.y + 6 });
  }

  // Badge — suppressed on tiny frames unless interacting, so overview zooms stay clean.
  if (active || !entity.loaded || widthPx >= 60) {
    const label = `XREF: ${entity.name || entity.fileName}${entity.loaded ? '' : ' (unloaded)'}${clipped ? ' ✂' : ''}`;
    ctx.font = `600 10px ${FONT_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(label).width + 10;
    if (!active) ctx.globalAlpha *= 0.8;
    roundRectPath(ctx, badgeX, badgeY - 17, w, 15, 3);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = entity.loaded ? '#e2e8f0' : '#fbbf24';
    ctx.fillText(label, badgeX + 5, badgeY - 9);
  }
  ctx.restore();
}

/**
 * Dashed clip boundary + ✂ badge for a clipped ordinary block (`InsertEntity`), matching `drawXrefFrame` so clipped
 * blocks have the same on-screen visual cue as clipped XREFs. Never called in PDF / Plot preview.
 */
export function drawInsertClipFrame(
  ctx: CanvasRenderingContext2D,
  entity: InsertEntity,
  toScreen: ToScreen,
  color: string,
  selected: boolean,
  hovered: boolean,
): void {
  if (!entity.clipPolygon || entity.clipPolygon.length < 3) return;
  const pts = entity.clipPolygon.map(toScreen).filter(isFinitePoint);
  if (pts.length < 3) return;
  const active = selected || hovered;
  const frameColor = selected ? SELECT_COLOR : hovered ? HOVER_COLOR : color;

  ctx.save();
  setSolidCrisp(ctx);
  ctx.strokeStyle = frameColor;
  ctx.lineWidth = selected ? 1.8 : hovered ? 1.5 : 1;

  const sb = bboxFromPoints(pts);
  const badgeX = sb.minX;
  const badgeY = sb.minY;
  const widthPx = sb.maxX - sb.minX;

  ctx.save();
  if (!active) ctx.globalAlpha *= 0.5;
  ctx.setLineDash([10, 3, 2, 3]);
  ctx.beginPath();
  traceScreen(ctx, pts, true);
  ctx.stroke();
  ctx.restore();

  if (active || widthPx >= 60) {
    const label = `${entity.blockName} ✂`;
    ctx.font = `600 10px ${FONT_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(label).width + 10;
    if (!active) ctx.globalAlpha *= 0.8;
    roundRectPath(ctx, badgeX, badgeY - 17, w, 15, 3);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(label, badgeX + 5, badgeY - 9);
  }
  ctx.restore();
}

// ---------- 6. SPLINE CONTROL POLYGON ----------

export function drawSplineControlPolygon(
  ctx: CanvasRenderingContext2D,
  entity: SplineEntity,
  toScreen: ToScreen,
): void {
  if (entity.mode !== 'cv' || entity.points.length < 2) return;
  const pts = entity.points.map(toScreen).filter(isFinitePoint);
  if (pts.length < 2) return;

  ctx.save();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  traceScreen(ctx, pts, entity.closed);
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.strokeStyle = '#0ea5e9';
  ctx.lineWidth = 1.3;
  const r = 4.5;
  for (const p of pts) {
    ctx.beginPath();
    traceScreen(
      ctx,
      [
        { x: p.x, y: p.y - r },
        { x: p.x + r, y: p.y },
        { x: p.x, y: p.y + r },
        { x: p.x - r, y: p.y },
      ],
      true,
    );
    ctx.stroke();
  }
  ctx.restore();
}

// ---------- 7. DIMENSION EXTRAS ----------

function unitOf(a: Point2D, b: Point2D): Point2D {
  const d = dist(a, b);
  return d > 1e-12 ? { x: (b.x - a.x) / d, y: (b.y - a.y) / d } : { x: 1, y: 0 };
}

/**
 * Draw AFTER the base dimension. Pass `doc` so DimStyle-driven geometry (text height, extension
 * offsets) matches the base drawing; the default ISO-25 style is assumed without it.
 * The jogged radius, the DIMJOGLINE zig-zag and the DIMINSPECT frame come from the shared
 * dimensionDisplay geometry, so PDF and SVG draw exactly the same lines.
 */
export function drawDimensionExtras(
  ctx: CanvasRenderingContext2D,
  entity: DimensionEntity,
  toScreen: ToScreen,
  zoom: number,
  color: string,
  theme: 'dark' | 'light',
  doc: CadDocument = getFallbackDoc(),
): void {
  const breaks = entity.breaks ?? [];
  const wantsJog = entity.dimType === 'jogged' || !!entity.jogPoint;
  if (!wantsJog && !entity.inspection) return;

  const g = dimensionDisplayGeometry(entity, doc);
  void theme;

  ctx.save();
  setSolidCrisp(ctx);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.25;
  ctx.lineJoin = 'round';

  const strokePath = (pts: readonly Point2D[], closed = false) => {
    const screen = pts.map(toScreen);
    if (screen.length < 2 || !screen.every(isFinitePoint)) return;
    ctx.beginPath();
    traceScreen(ctx, screen, closed);
    ctx.stroke();
  };

  // --- DIMJOGGED with an override center: radial leg + 45° transverse jog + offset parallel leg ---
  if (entity.dimType === 'jogged' && entity.jogPoint) {
    // Broken paths and their arrowhead were drawn by the base renderer from shared geometry.
    if (breaks.length === 0 && g.jogPath && g.jogPath.length >= 2 && dist(entity.p1, entity.p2) > 1e-9) {
      for (const [a, b] of joggedDimensionSegments(entity, g, doc)) {
        strokePath([a, b]);
      }
      // Arrowhead / tick on the arc rim, pointing along the radial leg (the shared tick, as in PDF/SVG/DXF).
      for (const tk of computeDimensionTicks(entity, g, doc)) {
        if (tk.kind === 'archtick') {
          strokePath([tk.p1, tk.p2]);
          if (tk.ext) strokePath(tk.ext);
        } else {
          const poly = (tk.kind === 'dot' ? tk.loop : tk.triangle).map(toScreen);
          if (!poly.every(isFinitePoint)) continue;
          ctx.beginPath();
          traceScreen(ctx, poly, true);
          ctx.fill();
        }
      }
    }
  } else if (wantsJog) {
    // --- DIMJOGLINE zig-zag across the gap the base renderer left in the dimension line ---
    const jog = dimensionJogLine(entity, g, doc);
    if (jog) strokePath(jog.zigzag);
  }

  // --- DIMINSPECT frame: [ label | value | rate ], laid out in the dimension text's own frame ---
  if (entity.inspection) {
    const font = (capHeight: number) => `600 ${Math.max(6, cadFontPx(ctx, capHeight * zoom, FONT_SANS, '600'))}px ${FONT_SANS}`;
    const frame = dimensionInspectionFrame(entity, g, doc);
    if (frame) {
      for (const path of frame.strokes) strokePath(path, false);
      ctx.font = font(frame.fontHeight);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      for (const t of frame.texts) {
        const p = toScreen(t.pos);
        if (!isFinitePoint(p)) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(-frame.angle);
        ctx.fillText(t.text, 0, 0);
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

// ---------- 8. PARAMETRIC CONSTRAINT BADGES ----------

const GEOMETRIC_GLYPHS: Record<GeometricConstraintKind, string> = {
  coincident: '●',
  collinear: '╱',
  concentric: '◎',
  fix: '🔒',
  parallel: '∥',
  perpendicular: '⊥',
  horizontal: 'H',
  vertical: 'V',
  tangent: 'T',
  smooth: '≈',
  symmetric: '⋈',
  equal: '=',
};

const DIMENSIONAL_PREFIX: Record<DimensionalConstraintKind, string> = {
  distance: 'd',
  horizontalDist: 'dx',
  verticalDist: 'dy',
  radius: 'R',
  diameter: 'Ø',
  angle: '∠',
};

function constraintLabel(c: ParametricConstraint, precision: number, paramValues?: Record<string, number>): string {
  if (c.category === 'geometric') return GEOMETRIC_GLYPHS[c.kind as GeometricConstraintKind] ?? '?';
  const name = c.parameterName?.trim() || DIMENSIONAL_PREFIX[c.kind as DimensionalConstraintKind] || 'd';
  const expr = c.expression?.trim();
  // Show a formula verbatim, but plain numbers with the drawing's precision.
  if (expr && !Number.isFinite(Number(expr))) return `${name}=${expr}`;
  // Same precedence as the solver: numeric expression -> live parameter value -> stored targetValue (never stale!).
  const exprNum = expr ? Number(expr) : NaN;
  const paramVal =
    c.parameterName && paramValues && Object.hasOwn(paramValues, c.parameterName)
      ? paramValues[c.parameterName]
      : undefined;
  const value = Number.isFinite(exprNum)
    ? exprNum
    : paramVal !== undefined && Number.isFinite(paramVal)
      ? paramVal
      : c.targetValue;
  return value !== undefined && Number.isFinite(value) ? `${name}=${formatNumber(value, precision)}${c.kind === 'angle' ? '°' : ''}` : name;
}

// Kinds whose pointIndices address points; for the others a polyline index addresses an edge.
const POINT_KINDS = new Set<ParametricConstraint['kind']>([
  'coincident',
  'smooth',
  'fix',
  'distance',
  'horizontalDist',
  'verticalDist',
]);

/** Anchor of the constraint's `i`-th entity, following the parametric solver's index conventions. */
function badgeAnchor(c: ParametricConstraint, e: CadEntity, i: number, doc: CadDocument): Point2D | null {
  const idx = c.pointIndices ?? [];
  const isSingleEntitySpan =
    c.entityIds.length === 1 &&
    (c.kind === 'distance' || c.kind === 'horizontalDist' || c.kind === 'verticalDist');
  if (isSingleEntitySpan && (e.type === 'line' || e.type === 'arc')) {
    const start = idx[0] ?? 0;
    const end = idx.length >= 2 ? idx[1] : idx.length === 1 ? (start === 0 ? 1 : 0) : 1;
    if ((start === 0 && end === 1) || (start === 1 && end === 0)) {
      // A single-entity endpoint-to-endpoint dimension stays on the visible line/arc midpoint,
      // also for legacy 1-index constraints (`pointIndices: [1]`) and after REVERSE.
      return constraintAnchor(e, doc);
    }
  }
  if (c.entityIds.length === 1 && idx.length >= 2) {
    // One entity, two indices: the constraint spans a pair of its points.
    const a = constraintAnchor(e, doc, idx[0]);
    const b = constraintAnchor(e, doc, idx[1]);
    return a && b ? midpoint(a, b) : a ?? b;
  }
  if (POINT_KINDS.has(c.kind)) return constraintAnchor(e, doc, idx[i]);
  if (e.type === 'polyline' && idx[i] !== undefined) {
    const p = e.vertices[idx[i]];
    const q = e.vertices[(idx[i] + 1) % e.vertices.length];
    if (p && q) return midpoint(p, q);
  }
  return constraintAnchor(e, doc);
}

/** Point on an entity: 0 = start, 1 = end, 2 = center; polylines use a vertex index. */
function constraintAnchor(e: CadEntity, doc: CadDocument, pointIndex?: number): Point2D | null {
  switch (e.type) {
    case 'line':
      return pointIndex === 0 ? e.p1 : pointIndex === 1 ? e.p2 : midpoint(e.p1, e.p2);
    case 'circle':
      return pointIndex === 2 ? e.center : polarPoint(e.center, e.radius, Math.PI / 4);
    case 'arc': {
      if (pointIndex === 0) return polarPoint(e.center, e.radius, e.startAngle);
      if (pointIndex === 1) return polarPoint(e.center, e.radius, e.endAngle);
      if (pointIndex === 2) return e.center;
      const from = e.clockwise ? e.endAngle : e.startAngle;
      const to = e.clockwise ? e.startAngle : e.endAngle;
      return polarPoint(e.center, e.radius, from + arcSweepCCW(from, to) / 2);
    }
    case 'polyline': {
      const n = e.vertices.length;
      if (n === 0) return null;
      if (pointIndex !== undefined && e.vertices[pointIndex]) return e.vertices[pointIndex];
      if (n === 1) return e.vertices[0];
      const pts = samplePolyline(e.vertices, e.closed);
      const i = Math.max(0, Math.floor((pts.length - 2) / 2));
      return pts.length >= 2 ? midpoint(pts[i], pts[i + 1]) : e.vertices[0];
    }
    case 'point':
      return e.position;
    default: {
      const bb = entityBBox(e, doc);
      return isBBoxValid(bb) ? bboxCenter(bb) : null;
    }
  }
}

export interface ConstraintBadgeHit {
  constraint: ParametricConstraint;
  text: string;
  dimensional: boolean;
  cx: number;
  cy: number;
  x: number;
  y: number;
  w: number;
  h: number;
  anchorWorld: Point2D;
  /** Set on the "+N" pill that stands in for N further badges at a crowded anchor (a click opens their list). */
  overflowCount?: number;
  /** Constraints hidden behind a "+N" pill (clicking it opens Parameters filtered to them). */
  overflowConstraintIds?: string[];
}

/** At most this many badges are drawn side by side at one anchor; the rest collapse into a "+N" pill. */
export const MAX_BADGES_PER_ANCHOR = 4;
/** Anchors within this many screen pixels share one badge row. */
export const BADGE_CLUSTER_PX = 24;

export interface DrawConstraintBadgesOptions {
  hoveredConstraintId?: string | null;
  selectedConstraintId?: string | null;
  conflictIds?: ReadonlySet<string> | null;
  precomputedHits?: readonly ConstraintBadgeHit[];
}

interface CachedBadgeEntry {
  entities: CadDocument['entities'];
  layers: CadDocument['layers'];
  constraints: CadDocument['constraints'];
  parameters: CadDocument['parameters'];
  showConstraints: boolean | undefined;
  precision: number;
  camX: number;
  camY: number;
  zoom: number;
  width: number;
  height: number;
  hasMeasure: boolean;
  hits: ConstraintBadgeHit[];
}

const BADGE_LAYOUT_CACHE: CachedBadgeEntry[] = [];
const MAX_BADGE_CACHE_ENTRIES = 6;

/**
 * Cached wrapper around `layoutConstraintBadges` keyed by document geometry/constraint/layer refs
 * and viewport camera+size. Eliminates per-rAF bbox & text-width recomputation on hover/overlay frames
 * while supporting tiled VPORTS panes cleanly.
 */
export function getCachedConstraintBadges(
  doc: CadDocument,
  camera: CameraState,
  width: number,
  height: number,
  toScreen: ToScreen,
  measureWidth?: (text: string) => number,
): ConstraintBadgeHit[] {
  const hasMeasure = Boolean(measureWidth);
  for (let i = 0; i < BADGE_LAYOUT_CACHE.length; i++) {
    const entry = BADGE_LAYOUT_CACHE[i];
    if (
      entry.entities === doc.entities &&
      entry.layers === doc.layers &&
      entry.constraints === doc.constraints &&
      entry.parameters === doc.parameters &&
      entry.showConstraints === doc.settings.showConstraints &&
      entry.precision === doc.settings.precision &&
      entry.camX === camera.x &&
      entry.camY === camera.y &&
      entry.zoom === camera.zoom &&
      entry.width === width &&
      entry.height === height &&
      entry.hasMeasure === hasMeasure
    ) {
      return entry.hits;
    }
  }
  const hits = layoutConstraintBadges(doc, toScreen, camera.zoom, measureWidth, { width, height });
  BADGE_LAYOUT_CACHE.unshift({
    entities: doc.entities,
    layers: doc.layers,
    constraints: doc.constraints,
    parameters: doc.parameters,
    showConstraints: doc.settings.showConstraints,
    precision: doc.settings.precision,
    camX: camera.x,
    camY: camera.y,
    zoom: camera.zoom,
    width,
    height,
    hasMeasure,
    hits,
  });
  if (BADGE_LAYOUT_CACHE.length > MAX_BADGE_CACHE_ENTRIES) {
    BADGE_LAYOUT_CACHE.length = MAX_BADGE_CACHE_ENTRIES;
  }
  return hits;
}

/**
 * Compute screen-space bounding boxes for all visible parametric constraint badges.
 * Shared identically between `drawConstraintBadges` and interactive Canvas hit-testing.
 */
export function layoutConstraintBadges(
  doc: CadDocument,
  toScreen: ToScreen,
  zoom: number,
  measureWidth?: (text: string) => number,
  /** Screen size: anchors outside it get no badge (keeps pan/zoom frames cheap on large drawings). */
  viewport?: { width: number; height: number },
): ConstraintBadgeHit[] {
  const constraints = doc.constraints ?? [];
  if (doc.settings.showConstraints === false || constraints.length === 0) return [];

  const wanted = new Set(constraints.flatMap((c) => c.entityIds));
  // A sketch dimension (SKETCHDIM) shows its value in its own dimension line, so its rule gets no extra badge while
  // that dimension is visible. Built once per layout, only when such rules exist.
  let shownInDimension: Set<string> | null = null;
  if (constraints.some((c) => c.dimensionId)) {
    const dimIds = new Set<string>();
    for (const c of constraints) if (c.dimensionId) dimIds.add(c.dimensionId);
    shownInDimension = new Set<string>();
    for (const e of doc.entities) if (dimIds.has(e.id) && isEntityVisible(e, doc)) shownInDimension.add(e.id);
  }
  const entities = new Map<string, CadEntity>();
  for (const e of doc.entities) {
    if (!wanted.has(e.id) || !isEntityVisible(e, doc)) continue;
    // Hide badges for geometry that is only a few pixels on screen (points stay eligible).
    const bb = entityBBox(e, doc);
    const size = isBBoxValid(bb) ? Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY) : 0;
    if (size > 0 && size * zoom < 8) continue;
    entities.set(e.id, e);
  }

  const hits: ConstraintBadgeHit[] = [];
  const rowEnd = new Map<string, number>();
  const height = 14;
  const estimateW = measureWidth ?? ((txt: string) => txt.length * 6.2);

  const perKey = new Map<string, number>();
  const overflow = new Map<string, { first: ParametricConstraint; count: number; anchor: Point2D; sy: number; ids: string[] }>();
  // Anchors closer than CLUSTER_PX on screen share one badge row (a corner with 2 lines, a hole near an edge …)
  // so their badges line up instead of stacking. Clusters and placed boxes live in grid hashes, so layout stays
  // linear in the number of badges (the layout is recomputed on every pan/zoom frame).
  const clusters: Array<{ x: number; y: number }> = [];
  const clusterGrid = new Map<string, number[]>();
  const cellOf = (v: number, size: number) => Math.floor(v / size);
  const clusterKey = (sx: number, sy: number): string => {
    const cx = cellOf(sx, BADGE_CLUSTER_PX), cy = cellOf(sy, BADGE_CLUSTER_PX);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = clusterGrid.get(`${cx + dx}:${cy + dy}`);
        if (!list) continue;
        for (const k of list) {
          const cl = clusters[k];
          if (Math.abs(cl.x - sx) <= BADGE_CLUSTER_PX && Math.abs(cl.y - sy) <= BADGE_CLUSTER_PX) return String(k);
        }
      }
    }
    const k = clusters.length;
    clusters.push({ x: sx, y: sy });
    const gk = `${cx}:${cy}`;
    const list = clusterGrid.get(gk);
    if (list) list.push(k);
    else clusterGrid.set(gk, [k]);
    return String(k);
  };
  // Placed badge boxes, for collision avoidance between neighbouring rows.
  const BOX_CELL = 48;
  const boxGrid = new Map<string, number[]>();
  /** Badges folded into a last-resort "+N" pill after they were placed (dropped from the result at the end). */
  const removed = new Set<number>();
  /** Indices of every placed badge overlapping a box (cold path: only for a last-resort pill). */
  const overlappingAll = (x: number, y: number, w: number, h: number): number[] => {
    const out: number[] = [];
    for (let gx = cellOf(x, BOX_CELL); gx <= cellOf(x + w, BOX_CELL); gx++) {
      for (let gy = cellOf(y, BOX_CELL); gy <= cellOf(y + h, BOX_CELL); gy++) {
        const list = boxGrid.get(`${gx}:${gy}`);
        if (!list) continue;
        for (const i of list) {
          if (removed.has(i) || out.includes(i)) continue;
          const o = hits[i];
          if (x < o.x + o.w + 1 && o.x < x + w + 1 && y < o.y + o.h + 1 && o.y < y + h + 1) out.push(i);
        }
      }
    }
    return out;
  };
  const overlapping = (x: number, y: number, w: number, h: number): ConstraintBadgeHit | null => {
    for (let gx = cellOf(x, BOX_CELL); gx <= cellOf(x + w, BOX_CELL); gx++) {
      for (let gy = cellOf(y, BOX_CELL); gy <= cellOf(y + h, BOX_CELL); gy++) {
        const list = boxGrid.get(`${gx}:${gy}`);
        if (!list) continue;
        for (const i of list) {
          if (removed.has(i)) continue;
          const o = hits[i];
          if (x < o.x + o.w + 1 && o.x < x + w + 1 && y < o.y + o.h + 1 && o.y < y + h + 1) return o;
        }
      }
    }
    return null;
  };
  const addBox = (i: number) => {
    const o = hits[i];
    for (let gx = cellOf(o.x, BOX_CELL); gx <= cellOf(o.x + o.w, BOX_CELL); gx++) {
      for (let gy = cellOf(o.y, BOX_CELL); gy <= cellOf(o.y + o.h, BOX_CELL); gy++) {
        const gk = `${gx}:${gy}`;
        const list = boxGrid.get(gk);
        if (list) list.push(i);
        else boxGrid.set(gk, [i]);
      }
    }
  };
  const fitsView = (x: number, y: number, w: number) =>
    !viewport || (x >= 0 && y >= 0 && x + w <= viewport.width && y + height <= viewport.height);
  // Candidate rows around an anchor: above it (the normal row), then further above / below.
  const ROW_DY = [-13, -13 - (height + 3), -13 + (height + 3) * 2, -13 - (height + 3) * 2, -13 + (height + 3) * 3];
  const MAX_REACH = 220;
  /**
   * First collision-free spot (inside the viewport) for a badge of width `w` near anchor (ax, ay): slide right along
   * each candidate row, then left. `null` when the neighbourhood is full — the caller folds the badge into "+N".
   */
  const findSpot = (ax: number, ay: number, w: number, rowStart?: number): { x: number; cy: number } | null => {
    for (let r = 0; r < ROW_DY.length; r++) {
      const cy = ay + ROW_DY[r];
      const top = cy - height / 2;
      let x = r === 0 && rowStart !== undefined ? rowStart : ax + 8;
      for (let hop = 0; hop < 8 && x - ax <= MAX_REACH; hop++) {
        const o = overlapping(x, top, w, height);
        if (!o) {
          if (fitsView(x, top, w)) return { x, cy };
          break;
        }
        x = o.x + o.w + 3;
      }
      x = ax - 8 - w;
      for (let hop = 0; hop < 8 && ax - x <= MAX_REACH; hop++) {
        const o = overlapping(x, top, w, height);
        if (!o) {
          if (fitsView(x, top, w)) return { x, cy };
          break;
        }
        x = o.x - w - 3;
      }
    }
    return null;
  };
  // Anchors a little off-screen (a long line whose midpoint just left the view) still get a badge; `fitsView` keeps
  // the badge itself on screen.
  /**
   * Wider, bounded search for a "+N" pill (rare): rings of grid positions around the anchor, nearest first, inside the
   * viewport. Pills are few, so the extra checks never matter for frame time.
   */
  const findSpotWide = (ax: number, ay: number, w: number): { x: number; cy: number } | null => {
    const stepX = 24;
    const stepY = height + 3;
    // At most ~5 rings (≈120 px sideways, ≈85 px up/down): a pill must stay near the rules it stands for — beyond
    // that the merge-into-the-nearest-pill fallback takes over.
    for (let ring = 1; ring <= 5; ring++) {
      for (let iy = -ring; iy <= ring; iy++) {
        for (let ix = -ring; ix <= ring; ix++) {
          if (Math.max(Math.abs(ix), Math.abs(iy)) !== ring) continue;
          const x = ax + 8 + ix * stepX;
          const cy = ay - 13 + iy * stepY;
          const top = cy - height / 2;
          if (fitsView(x, top, w) && !overlapping(x, top, w, height)) return { x, cy };
        }
      }
    }
    return null;
  };
  const inView = (p: Point2D) =>
    !viewport || (p.x > -120 && p.y > -40 && p.x < viewport.width + 40 && p.y < viewport.height + 40);
  const fold = (key: string, c: ParametricConstraint, anchor: Point2D, sy: number) => {
    const o = overflow.get(key);
    if (o) o.count++;
    else overflow.set(key, { first: c, count: 1, anchor, sy, ids: [] });
    overflow.get(key)!.ids.push(c.id);
  };
  const place = (c: ParametricConstraint, anchor: Point2D, text: string, dimensional: boolean) => {
    const s = toScreen(anchor);
    if (!isFinitePoint(s) || !inView(s)) return;
    const key = clusterKey(s.x, s.y);
    const shown = perKey.get(key) ?? 0;
    if (shown >= MAX_BADGES_PER_ANCHOR) {
      fold(key, c, anchor, s.y);
      return;
    }
    const w = Math.max(height, estimateW(text) + height * 0.7);
    const cl = clusters[Number(key)];
    const spot = findSpot(cl?.x ?? s.x, cl?.y ?? s.y, w, rowEnd.get(key));
    if (!spot) {
      // No free room nearby: never draw on top of another badge — it is listed behind "+N" instead.
      fold(key, c, anchor, s.y);
      return;
    }
    perKey.set(key, shown + 1);
    const { x, cy } = spot;
    if (cy === (cl?.y ?? s.y) + ROW_DY[0]) rowEnd.set(key, Math.max(rowEnd.get(key) ?? -Infinity, x + w + 3));
    hits.push({
      constraint: c,
      text,
      dimensional,
      cx: x + w / 2,
      cy,
      x,
      y: cy - height / 2,
      w,
      h: height,
      anchorWorld: anchor,
    });
    addBox(hits.length - 1);
  };

  const paramValues = (doc.parameters?.length ?? 0) > 0 ? resolveParameters(doc.parameters ?? []).values : undefined;
  for (const c of constraints) {
    if (c.dimensionId && shownInDimension?.has(c.dimensionId)) continue;
    const text = constraintLabel(c, doc.settings.precision, paramValues);
    const anchors: Point2D[] = [];
    c.entityIds.forEach((id, i) => {
      const e = entities.get(id);
      if (!e) return;
      const anchor = badgeAnchor(c, e, i, doc);
      if (anchor) anchors.push(anchor);
    });
    if (anchors.length === 0) continue;
    if (c.category === 'dimensional') {
      // One badge between the constrained features.
      place(
        c,
        {
          x: anchors.reduce((sum, p) => sum + p.x, 0) / anchors.length,
          y: anchors.reduce((sum, p) => sum + p.y, 0) / anchors.length,
        },
        text,
        true,
      );
    } else if (c.kind === 'coincident') {
      place(c, anchors[0], text, false);
    } else {
      for (const a of anchors) place(c, a, text, false);
    }
  }
  const pills: number[] = []; // indices into `hits`
  // Pills reserve room for "+99" up front, so merging more hidden rules in rarely widens one.
  const makePill = (count: number) => {
    const text = `+${count}`;
    return { text, w: Math.max(height, estimateW(count > 99 ? text : '+99') + height * 0.7) };
  };
  /**
   * Add hidden rules to pill `pi` and keep it from covering anything: whatever lies under it (it can widen past
   * "+99", or be a last-resort pill) is folded into it — single badges and other pills alike — so every rule stays
   * reachable through exactly one "+N" list. Cold path: only runs when a pill has no free spot.
   */
  const settlePill = (pi: number, extra: readonly string[]) => {
    const p = hits[pi];
    const ids = new Set([...(p.overflowConstraintIds ?? []), ...extra]);
    for (let guard = 0; guard < 64; guard++) {
      const next = makePill(ids.size);
      p.text = next.text;
      p.w = next.w;
      if (viewport) p.x = Math.min(p.x, Math.max(0, viewport.width - p.w));
      p.cx = p.x + p.w / 2;
      const under = overlappingAll(p.x, p.y, p.w, p.h).filter((i) => i !== pi);
      if (under.length === 0) break;
      for (const i of under) {
        removed.add(i);
        for (const id of hits[i].overflowConstraintIds ?? [hits[i].constraint.id]) ids.add(id);
      }
    }
    p.overflowConstraintIds = [...ids];
    p.overflowCount = ids.size;
    p.text = `+${p.overflowCount}`;
    addBox(pi); // re-register the (possibly wider) box so later pills avoid it
  };
  for (const [key, o] of overflow) {
    const cl = clusters[Number(key)];
    const ax = cl?.x ?? toScreen(o.anchor).x;
    const ay = cl?.y ?? o.sy;
    // Count unique rules: a two-object rule folded at both of its anchors is still one hidden rule.
    const ids = [...new Set(o.ids)];
    const pill = makePill(ids.length);
    // Search from the anchor as seen on screen: an anchor just outside the view is clamped to its edge first.
    const sax = viewport ? Math.min(Math.max(ax, 0), viewport.width) : ax;
    const say = viewport ? Math.min(Math.max(ay, 0), viewport.height) : ay;
    const spot = findSpot(sax, say, pill.w, sax === ax ? rowEnd.get(key) : undefined) ?? findSpotWide(sax, say, pill.w);
    if (!spot) {
      // Even the "+N" pill has no room: merge into the nearest pill so every hidden rule stays reachable.
      // Only a pill close to the hidden rules qualifies, so "+N" never lists rules far away from it.
      let best = -1;
      let bestD = MAX_REACH;
      for (const i of pills) {
        if (removed.has(i)) continue;
        const d = Math.hypot(hits[i].cx - ax, hits[i].cy - ay);
        if (d <= bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) {
        settlePill(best, ids);
        continue;
      }
    }
    // Last resort (the whole neighbourhood is full and no pill nearby): still keep the pill on screen and clickable.
    let x = spot ? spot.x : (rowEnd.get(key) ?? sax + 8);
    let cy = spot ? spot.cy : say - 13;
    if (!spot && viewport) {
      x = Math.min(Math.max(0, x), Math.max(0, viewport.width - pill.w));
      cy = Math.min(Math.max(height / 2, cy), Math.max(height / 2, viewport.height - height / 2));
    }
    rowEnd.set(key, x + pill.w + 3);
    const hit: ConstraintBadgeHit = {
      constraint: o.first,
      text: pill.text,
      dimensional: o.first.category === 'dimensional',
      cx: x + pill.w / 2,
      cy,
      x,
      y: cy - height / 2,
      w: pill.w,
      h: height,
      anchorWorld: o.anchor,
      overflowCount: ids.length,
      overflowConstraintIds: ids,
    };
    hits.push(hit);
    pills.push(hits.length - 1);
    if (spot) addBox(hits.length - 1);
    else settlePill(hits.length - 1, []); // never on top of another badge: fold what is underneath into this pill
  }
  return removed.size > 0 ? hits.filter((_, i) => !removed.has(i)) : hits;
}

export function drawConstraintBadges(
  ctx: CanvasRenderingContext2D,
  doc: CadDocument,
  toScreen: ToScreen,
  zoom: number,
  options?: DrawConstraintBadgesOptions,
): void {
  const constraints = doc.constraints ?? [];
  if (doc.settings.showConstraints === false || constraints.length === 0) return;

  const font = BADGE_FONT_SANS;
  ctx.save();
  setSolidCrisp(ctx);
  ctx.globalAlpha = 0.92;
  ctx.font = font;

  const hits = options?.precomputedHits ?? layoutConstraintBadges(doc, toScreen, zoom, (txt) => ctx.measureText(txt).width);
  for (const h of hits) {
    const isConflict = Boolean(options?.conflictIds?.has(h.constraint.id));
    const isActive =
      options?.selectedConstraintId === h.constraint.id || options?.hoveredConstraintId === h.constraint.id;
    if (h.overflowCount) {
      // A conflicting rule folded into "+N" keeps the pill red-outlined, so a conflict is never hidden.
      const conflictIds = options?.conflictIds;
      const hidesConflict = Boolean(conflictIds && conflictIds.size > 0 && h.overflowConstraintIds?.some((id) => conflictIds.has(id)));
      drawPill(ctx, h.text, h.cx, h.cy, {
        font,
        height: h.h,
        fill: 'rgba(51, 65, 85, 0.92)',
        stroke: isActive ? '#facc15' : hidesConflict ? '#f87171' : '#94a3b8',
        text: '#e2e8f0',
      });
      continue;
    }
    drawPill(ctx, h.text, h.cx, h.cy, {
      font,
      height: h.h,
      fill: isConflict
        ? 'rgba(127, 29, 29, 0.95)'
        : h.dimensional
          ? 'rgba(30, 58, 138, 0.9)'
          : 'rgba(8, 51, 68, 0.9)',
      stroke: isActive ? '#facc15' : isConflict ? '#f87171' : h.dimensional ? '#60a5fa' : '#22d3ee',
      text: isConflict ? '#fee2e2' : h.dimensional ? '#dbeafe' : '#67e8f9',
    });
  }
  ctx.restore();
}

/**
 * Draw real-time live inferred constraint preview badges & dashed guides on the interactive overlay canvas.
 */
export function drawInferredConstraintOverlay(
  ctx: CanvasRenderingContext2D,
  inferred: readonly InferredConstraintPreview[],
  toScreen: ToScreen,
  width: number,
  height: number,
): void {
  if (inferred.length === 0) return;
  ctx.save();
  setSolidCrisp(ctx);

  // Draw crisp cyan/emerald inference guide rays first
  const far = Math.max(width, height) * 1.5;
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.65)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (const item of inferred) {
    if (!item.guideRay) continue;
    const o = toScreen(item.guideRay.origin);
    if (!isFinitePoint(o)) continue;
    const dx = Math.cos(item.guideRay.angleRad) * far;
    const dy = -Math.sin(item.guideRay.angleRad) * far;
    ctx.beginPath();
    ctx.moveTo(o.x - dx, o.y - dy);
    ctx.lineTo(o.x + dx, o.y + dy);
    ctx.stroke();
  }

  // Draw glowing live constraint pills at each inferred anchor (laid out left-to-right if sharing an anchor)
  ctx.setLineDash([]);
  const font = `700 10.5px ${FONT_SANS}`;
  ctx.font = font;
  const pillH = 16;
  const rowEnd = new Map<string, number>();

  for (const item of inferred) {
    const s = toScreen(item.anchorWorld);
    if (!isFinitePoint(s)) continue;
    const key = `${Math.round(s.x / 10)}:${Math.round(s.y / 10)}`;
    const w = Math.max(pillH, ctx.measureText(item.glyph).width + pillH * 0.75);
    const x = rowEnd.get(key) ?? s.x + 10;
    rowEnd.set(key, x + w + 4);
    const cy = s.y - 16;

    // Subtle anchor ring at coincident / concentric / tangent / perpendicular point
    if (
      item.kind === 'coincident' ||
      item.kind === 'concentric' ||
      item.kind === 'tangent' ||
      item.kind === 'perpendicular'
    ) {
      ctx.save();
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 6, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
    }

    drawPill(ctx, item.glyph, x + w / 2, cy, {
      font,
      height: pillH,
      fill: 'rgba(6, 78, 59, 0.94)',
      stroke: '#34d399',
      text: '#d1fae5',
    });
  }
  ctx.restore();
}

// ---------- 9. DYNAMIC BLOCK GRIPS ----------

export function drawDynamicBlockGrips(
  ctx: CanvasRenderingContext2D,
  grips: DynamicBlockGrip[],
  toScreen: ToScreen,
): void {
  if (grips.length === 0) return;
  ctx.save();
  setSolidCrisp(ctx);
  ctx.lineJoin = 'round';

  const shape = (pts: [number, number][]) => {
    ctx.beginPath();
    traceScreen(ctx, pts.map(([x, y]) => ({ x, y })), true);
    ctx.fill();
    ctx.stroke();
  };

  for (const grip of grips) {
    const s = toScreen(grip.point);
    if (!isFinitePoint(s)) continue;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.fillStyle = '#22d3ee';
    ctx.strokeStyle = '#0e7490';
    ctx.lineWidth = 1;
    switch (grip.kind) {
      case 'stretch':
        shape([[-5, -6], [7, 0], [-5, 6]]);
        break;
      case 'flip':
        shape([[-9, 0], [-3, -5], [-3, -2], [3, -2], [3, -5], [9, 0], [3, 5], [3, 2], [-3, 2], [-3, 5]]);
        break;
      case 'rotate':
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 6, Math.PI * 0.25, Math.PI * 1.75);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, 2, 0, TWO_PI);
        ctx.fill();
        // Arrowhead at the arc's end (upper right), following its clockwise tangent.
        ctx.strokeStyle = '#0e7490';
        ctx.lineWidth = 1;
        shape([[7.5, -1], [7.8, -7.4], [1.6, -5.2]]);
        break;
      case 'visibility':
        shape([[-6, -4], [6, -4], [0, 6]]);
        break;
    }
    if (grip.label) {
      ctx.font = `500 9px ${FONT_SANS}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
      ctx.strokeText(grip.label, 12, 0);
      ctx.fillStyle = '#67e8f9';
      ctx.fillText(grip.label, 12, 0);
    }
    ctx.restore();
  }
  ctx.restore();
}

// ---------- 10. QUICK MEASURE ----------

export function drawQuickMeasureOverlay(
  ctx: CanvasRenderingContext2D,
  qm: QuickMeasureOverlay,
  toScreen: ToScreen,
  precision: number,
  units?: string,
  areaLabel = 'Area',
): void {
  const cur = toScreen(qm.cursor);
  if (!isFinitePoint(cur)) return;
  const pill = {
    font: `600 11px ${FONT_MONO}`,
    height: 17,
    fill: 'rgba(124, 45, 18, 0.94)',
    stroke: '#fb923c',
    text: '#ffedd5',
  };
  const orange = '#f97316';
  const padGap = 3;

  ctx.save();
  setSolidCrisp(ctx);
  ctx.font = pill.font;
  const candidates: Array<{ text: string; x: number; y: number; len: number; order: number }> = [];
  const unitSuffix = units ? ` ${units}` : '';

  const rays = [qm.left, qm.right, qm.up, qm.down];
  for (let i = 0; i < rays.length; i++) {
    const ray = rays[i];
    if (!ray || !Number.isFinite(ray.dist)) continue;
    const end = toScreen(ray.point);
    const len = dist(cur, end);
    if (!isFinitePoint(end) || len < 1) continue;
    const u = unitOf(end, cur);
    const n = { x: -u.y, y: u.x };

    ctx.strokeStyle = orange;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([6, 4]);
    strokeSegment(ctx, cur, end);

    // Right-angle corner box where the ray meets the geometry
    const k = Math.min(8, len * 0.5);
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    traceScreen(
      ctx,
      [
        { x: end.x + u.x * k, y: end.y + u.y * k },
        { x: end.x + (u.x + n.x) * k, y: end.y + (u.y + n.y) * k },
        { x: end.x + n.x * k, y: end.y + n.y * k },
      ],
      false,
    );
    ctx.stroke();
    ctx.fillStyle = orange;
    ctx.beginPath();
    ctx.arc(end.x, end.y, 2.5, 0, TWO_PI);
    ctx.fill();

    const mid = midpoint(cur, end);
    candidates.push({ text: `${formatNumber(ray.dist, precision)}${unitSuffix}`, x: mid.x, y: mid.y, len, order: i });
  }

  // Place non-overlapping pills: keep longer/clearer rays first, drop any pill that would collide.
  const placed: Array<{ text: string; x: number; y: number; minX: number; maxX: number; minY: number; maxY: number; order: number }> = [];
  const pillBox = (text: string, cx: number, cy: number) => {
    const w = Math.max(pill.height, ctx.measureText(text).width + pill.height * 0.7);
    const h = pill.height;
    return { minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2, w, h };
  };
  const collides = (box: { minX: number; maxX: number; minY: number; maxY: number }) =>
    placed.some(
      (p) =>
        box.minX - padGap < p.maxX &&
        box.maxX + padGap > p.minX &&
        box.minY - padGap < p.maxY &&
        box.maxY + padGap > p.minY,
    );

  // Preserve ray order when spacing permits; prefer longer rays when tight.
  const sorted = [...candidates].sort((a, b) => (Math.abs(b.len - a.len) > 12 ? b.len - a.len : a.order - b.order));
  for (const c of sorted) {
    const box = pillBox(c.text, c.x, c.y);
    if (!collides(box)) {
      placed.push({ text: c.text, x: c.x, y: c.y, ...box, order: c.order });
    }
  }
  placed.sort((a, b) => a.order - b.order);

  if (qm.enclosedArea !== undefined && Number.isFinite(qm.enclosedArea) && qm.enclosedArea > 0) {
    const areaText = `${areaLabel} ${formatNumber(qm.enclosedArea, precision)}${units ? ` ${units}²` : ''}`;
    const sample = pillBox(areaText, 0, 0);
    const halfW = sample.w / 2;
    const spots: Point2D[] = [
      { x: cur.x + halfW + 24, y: cur.y + 24 },
      { x: cur.x - halfW - 24, y: cur.y + 24 },
      { x: cur.x + halfW + 24, y: cur.y - 24 },
      { x: cur.x - halfW - 24, y: cur.y - 24 },
      { x: cur.x, y: cur.y + 42 },
    ];
    for (const spot of spots) {
      const box = pillBox(areaText, spot.x, spot.y);
      if (!collides(box)) {
        placed.push({ text: areaText, x: spot.x, y: spot.y, ...box, order: 99 });
        break;
      }
    }
  }

  // Badges last, so no ray crosses their text.
  for (const b of placed) drawPill(ctx, b.text, b.x, b.y, pill);
  ctx.restore();
}

// ---------- 11. DWG COMPARE ----------

const COMPARE_ONLY_A = '#ef4444';
const COMPARE_ONLY_B = '#22c55e';
const COMPARE_MOVED = '#3b82f6';
const COMPARE_CHANGED = '#f59e0b';
/** World box of one change, keyed "A:id" / "B:id" (as DwgCompareResult.changeBoxes). */
type CompareBox = { minX: number; minY: number; maxX: number; maxY: number };
/** Above this many changes the symbols are left out (they would cover the drawing and slow every frame). */
const MAX_COMPARE_BADGES = 1500;
/** Default colour for Trace markups drawn with BYLAYER/BYBLOCK colour, so review notes never look like base geometry. */
export const TRACE_MARKUP_COLOR = '#f43f5e';

/** Clone with an explicit color override (recursing into Xref snapshots, which carry own colors). */
function recolored(entity: CadEntity, color: string): CadEntity {
  if (entity.type === 'xref') {
    return { ...entity, color, entities: entity.entities.map((e) => recolored(e, color)) };
  }
  return { ...entity, color };
}

function movedAnchor(e: CadEntity): Point2D | null {
  if ('position' in e && e.position && typeof e.position === 'object') return e.position as Point2D;
  if ('center' in e && e.center && typeof e.center === 'object') return e.center as Point2D;
  if ('p1' in e && e.p1 && typeof e.p1 === 'object') return e.p1 as Point2D;
  if (e.type === 'polyline' && e.vertices.length > 0) return e.vertices[0];
  return null;
}

function drawMoveArrow(ctx: CanvasRenderingContext2D, a: Point2D, b: Point2D): void {
  if (!isFinitePoint(a) || !isFinitePoint(b) || Math.hypot(b.x - a.x, b.y - a.y) < 6) return;
  ctx.save();
  ctx.strokeStyle = COMPARE_MOVED;
  ctx.fillStyle = COMPARE_MOVED;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.setLineDash([]);
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - 10 * Math.cos(ang - 0.4), b.y - 10 * Math.sin(ang - 0.4));
  ctx.lineTo(b.x - 10 * Math.cos(ang + 0.4), b.y - 10 * Math.sin(ang + 0.4));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Render each entity in an isolated canvas state, restoring it even when the callback throws. */
function drawIsolated(
  ctx: CanvasRenderingContext2D,
  entity: CadEntity,
  drawEntityFn: OverlayDrawEntityFn,
  color?: string,
): void {
  ctx.save();
  try {
    if (color === undefined) drawEntityFn(entity);
    else drawEntityFn(recolored(entity, color), color);
  } finally {
    ctx.restore();
  }
}

function signedArea(pts: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Loops already carrying bulges are used as-is; plain polygons get revision-cloud scallops. */
function revCloudOutline(loop: readonly Point2D[]): Point2D[] {
  const verts = loop as readonly PolylineVertex[];
  if (verts.some((v) => v.bulge)) return samplePolyline([...verts], true);
  const ccw = signedArea(loop) < 0 ? [...loop].reverse() : [...loop];
  const perimeter = ccw.reduce((sum, p, i) => sum + dist(p, ccw[(i + 1) % ccw.length]), 0);
  return samplePolyline(generateRevCloudVertices(ccw, perimeter / 32, true), true);
}

export function drawCompareOverlay(
  ctx: CanvasRenderingContext2D,
  onlyInA: CadEntity[],
  onlyInB: CadEntity[],
  revClouds: Point2D[][],
  toScreen: ToScreen,
  drawEntityFn: OverlayDrawEntityFn,
  moved: ReadonlyArray<{ from: CadEntity; to: CadEntity }> = [],
  opts: {
    /** Draws objects of drawing B (with B's block definitions). Defaults to `drawEntityFn`. */
    drawEntityB?: OverlayDrawEntityFn;
    /** Drawing A is the newer revision: swap the removed/added colours and the move direction. */
    currentIsNewer?: boolean;
    /** Objects changed in place: the older one faded, the newer one solid, both orange. */
    changed?: ReadonlyArray<{ from: CadEntity; to: CadEntity }>;
    /** World box of each change ("A:id" / "B:id"): places the −, +, Δ symbols and the mark of the picked change. */
    changeBoxes?: Readonly<Record<string, CompareBox>>;
    /** The change picked in the list ("A:id" / "B:id"). */
    focusKey?: string;
  } = {},
): void {
  const drawB = opts.drawEntityB ?? drawEntityFn;
  const newer = Boolean(opts.currentIsNewer);
  const changed = opts.changed ?? [];
  ctx.save();
  try {
    for (const e of onlyInA) drawIsolated(ctx, e, drawEntityFn, newer ? COMPARE_ONLY_B : COMPARE_ONLY_A);
    for (const e of onlyInB) drawIsolated(ctx, e, drawB, newer ? COMPARE_ONLY_A : COMPARE_ONLY_B);
    if (moved.length > 0) {
      // Old position faded, new position solid blue, joined by a dashed arrow (old → new).
      for (const m of moved) {
        const oldEnt = newer ? m.to : m.from, newEnt = newer ? m.from : m.to;
        const drawOld = newer ? drawB : drawEntityFn, drawNew = newer ? drawEntityFn : drawB;
        ctx.save();
        ctx.globalAlpha = 0.35;
        drawIsolated(ctx, oldEnt, drawOld, COMPARE_MOVED);
        ctx.restore();
        drawIsolated(ctx, newEnt, drawNew, COMPARE_MOVED);
        const a = movedAnchor(oldEnt), b = movedAnchor(newEnt);
        if (a && b) drawMoveArrow(ctx, toScreen(a), toScreen(b));
      }
    }
    for (const c of changed) {
      const before = newer ? c.to : c.from, after = newer ? c.from : c.to;
      ctx.save();
      ctx.globalAlpha = 0.35;
      drawIsolated(ctx, before, newer ? drawB : drawEntityFn, COMPARE_CHANGED);
      ctx.restore();
      drawIsolated(ctx, after, newer ? drawEntityFn : drawB, COMPARE_CHANGED);
    }
    // Colour is never the only difference (WCAG 1.4.1): a symbol beside every change, as in the legend.
    const boxes = opts.changeBoxes;
    const badgeCount = onlyInA.length + onlyInB.length + changed.length;
    if (boxes && badgeCount > 0 && badgeCount <= MAX_COMPARE_BADGES) {
      const badge = (key: string, glyph: string, color: string) => {
        const b = boxes[key];
        if (!b) return;
        const p = toScreen({ x: b.maxX, y: b.maxY });
        if (!isFinitePoint(p)) return;
        drawPill(ctx, glyph, p.x + 8, p.y - 8, { font: `700 11px ${FONT_SANS}`, height: 15, fill: 'rgba(15, 23, 42, 0.85)', stroke: color, text: '#ffffff' });
      };
      for (const e of onlyInA) badge(`A:${e.id}`, newer ? '+' : '−', newer ? COMPARE_ONLY_B : COMPARE_ONLY_A);
      for (const e of onlyInB) badge(`B:${e.id}`, newer ? '−' : '+', newer ? COMPARE_ONLY_A : COMPARE_ONLY_B);
      for (const c of changed) badge(newer ? `A:${c.from.id}` : `B:${c.to.id}`, 'Δ', COMPARE_CHANGED);
    }
    // The change picked in the list: a bold frame with a contrasting edge, whatever the theme.
    const focus = opts.focusKey && boxes ? opts.focusKey : undefined;
    if (focus && boxes) {
      const [side, id] = [focus.slice(0, 1), focus.slice(2)];
      const pair = moved.find((m) => (side === 'A' ? m.from.id : m.to.id) === id) ?? changed.find((c) => (side === 'A' ? c.from.id : c.to.id) === id);
      const keys = pair ? [`A:${pair.from.id}`, `B:${pair.to.id}`] : [focus];
      const list = keys.map((k) => boxes[k]).filter((b): b is CompareBox => Boolean(b));
      if (list.length > 0) {
        const p1 = toScreen({ x: Math.min(...list.map((b) => b.minX)), y: Math.min(...list.map((b) => b.minY)) });
        const p2 = toScreen({ x: Math.max(...list.map((b) => b.maxX)), y: Math.max(...list.map((b) => b.maxY)) });
        if (isFinitePoint(p1) && isFinitePoint(p2)) {
          const x = Math.min(p1.x, p2.x) - 8, y = Math.min(p1.y, p2.y) - 8;
          const w = Math.abs(p2.x - p1.x) + 16, h = Math.abs(p2.y - p1.y) + 16;
          ctx.save();
          ctx.setLineDash([]);
          ctx.lineWidth = 5;
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
          ctx.strokeRect(x, y, w, h);
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = '#e879f9';
          ctx.setLineDash([8, 5]);
          ctx.strokeRect(x, y, w, h);
          ctx.restore();
        }
      }
    }

    setSolidCrisp(ctx);
    ctx.globalAlpha = 1;
    ctx.lineJoin = 'round';
    for (const loop of revClouds) {
      if (loop.length < 3 || !loop.every(isFinitePoint)) continue;
      const pts = revCloudOutline(loop).map(toScreen);
      if (pts.length < 3 || !pts.every(isFinitePoint)) continue;
      ctx.beginPath();
      traceScreen(ctx, pts, true);
      // Magenta halo keeps the yellow core visible on the light theme.
      ctx.strokeStyle = 'rgba(217, 70, 239, 0.6)';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.75;
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
}

// ---------- 12. TRACE OVERLAY ----------

export function drawTraceBannerAndOverlay(
  ctx: CanvasRenderingContext2D,
  trace: TraceOverlay,
  _toScreen: ToScreen,
  width: number,
  height: number,
  drawEntityFn: OverlayDrawEntityFn,
  showPill = true,
  isActiveTrace = true,
): void {
  if (!trace.visible) return;
  ctx.save();
  try {
    for (const e of trace.entities) {
      drawIsolated(ctx, e, drawEntityFn, e.color === 'BYLAYER' || e.color === 'BYBLOCK' ? TRACE_MARKUP_COLOR : undefined);
    }

    if (isActiveTrace) {
      setSolidCrisp(ctx);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.55)';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, Math.max(0, width - 4), Math.max(0, height - 4));
      // Draw bottom canvas pill only when no matching DOM TRACE banner is already shown (prevents triple TRACE labels in split VPORTS!)
      if (showPill && width >= 260 && height >= 80) {
        drawPill(ctx, `TRACE: ${trace.name}${trace.author ? ` — ${trace.author}` : ''}`, width / 2, height - 18, {
          font: `600 11px ${FONT_SANS}`,
          height: 20,
          fill: 'rgba(30, 64, 175, 0.88)',
          stroke: '#60a5fa',
          text: '#eff6ff',
        });
      }
    }
  } finally {
    ctx.restore();
  }
}

// ---------- 13. LASSO / FENCE ----------

export function drawSelectionLassoOrFence(
  ctx: CanvasRenderingContext2D,
  points: Point2D[],
  mode: LassoMode,
  toScreen: ToScreen,
): void {
  const pts = points.map(toScreen).filter(isFinitePoint);
  if (pts.length < 2) return;
  ctx.save();
  setSolidCrisp(ctx);
  ctx.lineWidth = 1.25;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (mode === 'fence') {
    traceScreen(ctx, pts, false);
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
  } else {
    const crossing = mode === 'lasso-crossing';
    traceScreen(ctx, pts, true);
    ctx.fillStyle = crossing ? 'rgba(74, 222, 128, 0.14)' : 'rgba(56, 189, 248, 0.16)';
    ctx.fill('evenodd');
    ctx.strokeStyle = crossing ? '#4ade80' : '#38bdf8';
    ctx.setLineDash(crossing ? [6, 4] : []);
  }
  ctx.stroke();
  ctx.restore();
}

// ---------- 14. ISOMETRIC GRID ----------

const ISO_MAJOR_EVERY = 5;
const ISO_AXES_DEG = [30, 150, 90];

/** Lines through the lattice spanned by `spacing`-long steps along the 30° and 150° axes. */
export function drawIsometricGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cam: CameraState,
  spacing: number,
  theme: 'dark' | 'light',
): void {
  if (!(spacing > 0) || !(cam.zoom > 1e-12) || cam.zoom > 1e12 || !(width > 0) || !(height > 0)) return;
  if (![spacing, cam.zoom, width, height, cam.x, cam.y].every(Number.isFinite)) return;

  // Same adaptive stepping as the rectangular grid: 12..90 px between minor lines (bounded iterations).
  let step = Math.max(1e-4, Math.min(1e9, spacing));
  let iter = 0;
  while (step * cam.zoom < 12 && iter++ < 64 && Number.isFinite(step) && step < 1e12) step *= ISO_MAJOR_EVERY;
  iter = 0;
  while (step * cam.zoom > 90 && iter++ < 64 && Number.isFinite(step) && step > 1e-12) step /= ISO_MAJOR_EVERY;
  // All three line families of the lattice share this perpendicular spacing.
  const d = step * Math.cos(30 * DEG2RAD);
  if (!Number.isFinite(d) || d <= 0) return;
  const halfDiag = Math.hypot(width, height) / 2 / cam.zoom;
  if (!Number.isFinite(halfDiag)) return;
  const isDark = theme === 'dark';

  ctx.save();
  setSolidCrisp(ctx);
  ctx.lineWidth = 1;
  for (const major of [false, true]) {
    ctx.strokeStyle = isDark
      ? `rgba(148, 163, 184, ${major ? 0.18 : 0.08})`
      : `rgba(15, 23, 42, ${major ? 0.16 : 0.07})`;
    ctx.beginPath();
    for (const deg of ISO_AXES_DEG) {
      const a = deg * DEG2RAD;
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      // Signed distance of the view center from the origin line of this family
      const camN = -uy * cam.x + ux * cam.y;
      const kMin = Math.ceil((camN - halfDiag) / d);
      const kMax = Math.floor((camN + halfDiag) / d);
      // Guard against IEEE-754 integer precision loss (|k| >= 2^53 where k++ never advances!)
      if (
        !Number.isFinite(kMin) ||
        !Number.isFinite(kMax) ||
        Math.abs(kMin) > 1e14 ||
        Math.abs(kMax) > 1e14 ||
        kMax - kMin > 1000
      ) {
        continue;
      }
      for (let k = kMin; k <= kMax; k++) {
        if ((k % ISO_MAJOR_EVERY === 0) !== major) continue;
        // Nearest point of line k to the view center, in screen px
        const off = (k * d - camN) * cam.zoom;
        const sx = width / 2 - uy * off;
        const sy = height / 2 - ux * off;
        const far = halfDiag * cam.zoom;
        ctx.moveTo(sx - ux * far, sy + uy * far);
        ctx.lineTo(sx + ux * far, sy - uy * far);
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}
