import { railMarks } from '@core/wireRails';
import { paperBlockChild, forPaper } from '@core/paperHeight';
import {
  analyzeHatchDensity,
  angleBetweenPoints,
  type BBox,
  bboxCenter,
  bboxSize,
  bboxUnion,
  bulgeToArc,
  computeMLineOutlines,
  decomposePolyline,
  dist,
  emptyBBox,
  generateCustomPatSegments,
  generateHatchSegments,
  isBBoxValid,
  matBlockTransform,
  Point2D,
  polarPoint,
  polylineHasVertexWidths,
  polylineWidthBands,
  RAD2DEG,
  sampleEllipse,
  sampleEllipticalArc,
  Segment2D,
} from '@geom/index';
import {
  buildSheetPlotColorContext,
  CadDocument,
  CadEntity,
  CameraState,
  hideBlockPartsOnLayers,
  CompiledInsert,
  computeDimensionArrowheads,
  computeDimensionGeometry,
  dimensionDisplayGeometry,
  dimensionJogLine,
  dimensionStrokeSegments,
  openJogGap,
  computeDimensionTextPos,
  enlargedSpanLabel,
  dimensionLinePieces,
  computeDimensionTicks,
  wallSegments,
  documentBBox,
  DocumentSceneIndex,
  effectiveLeaderTextHeight,
  effectiveMTextWidth,
  effectiveTextHeight,
  resolveLeaderTextStyle,
  entityBBox,
  EntityGrip,
  getCachedEllipsePoints,
  getCachedPolylinePieces,
  getCachedSplineBBox,
  getCachedSplinePoints,
  getDocumentSceneIndex,
  getDynamicBlockGrips,
  getEntityById,
  getEntityGrips,
  getLayerExactMap,
  getLayerMap,
  HatchEntity,
  isAdaptiveColor7,
  isEntityPlotted,
  resolvePlotEntityAlpha,
  regionFillPaint,
  resolvePlotEntityColorAndWeight,
  resolvePlotInlineTextColor,
  inlineRunObject,
  resolvePlotGradientPaint,
  resolvePlotSectionFillPaint,
  SheetPlotColorContext,
  type InlineTextColor,
  SplineEntity,
  isEntityLocked,
  hasRichMTextCodes,
  isEntityVisible,
  plotPointMarkSizeMm,
  paperPointSizeMm,
  plotPointSettings,
  lowerLayerSet,
  modelPlotExtents,
  pointMarkerShape,
  POINT_DOT_MM,
  POINT_SCREEN_MIN_PX,
  parseRichMText,
  PlotAreaChoice,
  plotExtents,
  resolvePlotArea,
  isLargeDocumentForIndex,
  LayoutConfig,
  layoutStrokeTextSegments,
  entityLinetypeDashes,
  entityLinetypeFactor,
  linetypeDashesLookup,
  type LinetypeDashesLookup,
  linetypeUnitLength,
  type LinetypeSpace,
  MODEL_LINETYPE_SPACE,
  MAX_BLOCK_RECURSION_DEPTH,
  MIN_CAMERA_ZOOM,
  PAPER_SIZES_MM,
  resolveDimStyle,
  resolveDynamicInsertEntities,
  xrefChildDoc,
  viewportDocument,
  resolveEntityColor,
  screenInkColor,
  getPdfUnderlayFrameCorners,
  getPdfUnderlayPageSize,
  getPdfUnderlayWorldEntities,
  resolveEntityLinetype,
  resolveEntityLineweight,
  SnapResult,
  transformEntityByMatrix,
  wrapDimLabel,
  ARC_LENGTH_SYMBOL,
  ARC_SYMBOL_ADVANCE_EM,
  ARC_SYMBOL_ASCENT_EM,
  ARC_SYMBOL_ARC_EM,
  ARC_SYMBOL_STROKE_EM,
  splitArcSymbolRuns,
  mtextLinePitch,
  MTEXT_STACK_BAR,
  MTEXT_STACK_BOTTOM,
  MTEXT_STACK_CAP,
  MTEXT_STACK_TOP,
  TEXT_DESCENT,
  TEXT_LINE_PITCH,
  HELVETICA_CAP_EM,
  TABLE_TITLE_ROW,
  TABLE_TITLE_SCALE,
  tableCellInset,
  tableTextBaseline,
  leaderTextPlacement,
  underlayVisibleOutline,
} from '@core/index';
import { CAD_MONO, CAD_SANS, CAD_SERIF, cadFontMetrics, cadFontPx, fillCadText, hasCjk, measureCadText, setCadFont } from './cadText';
/** Desk2D's title block is printed in Helvetica; on screen the same metrics family. */
const TITLE_BLOCK_FONT = 'Arial, Helvetica, sans-serif';
import { getCachedParametricDof, type InferredConstraintPreview, type ParametricDofAnalysis } from '@parametric/index';
import { evaluateFieldText, type FieldEvalContext } from '@scripting/index';
import {
  applyClipPolygon,
  drawPdfClipBoundary,
  BADGE_FONT_SANS,
  drawArcTextEntity,
  drawCompareOverlay,
  drawConstraintBadges,
  drawDimensionExtras,
  drawDynamicBlockGrips,
  drawGradientEntity,
  drawInferredConstraintOverlay,
  drawIsometricGrid,
  drawQuickMeasureOverlay,
  drawRegionEntity,
  drawSelectionLassoOrFence,
  drawSplineControlPolygon,
  drawToleranceEntity,
  drawTraceBannerAndOverlay,
  drawInsertClipFrame,
  drawXrefFrame,
  getCachedConstraintBadges,
  LassoMode,
  QuickMeasureOverlay,
} from './advancedDraw';
import {
  computePaperSheetTransform,
  computeViewportModelTransform,
  fitPlotViewport,
  sheetPrintsBorder,
  titleBlockTexts,
  titleBlockColumns,
  viewportModelCullBounds,
  viewportPrintsBorder,
} from '@core/paperSheet';
import { formatDrawingScale } from '@core/drawingScale';
import { trUi, type AppLanguage } from '@core/i18n';
import { imagePlaceholderLabel } from '@core/imageExchange';
import { pdfUnderlayLabel } from '@core/pdfClipText';
import { SCREEN_GUARD_PX, ScreenPath, type PathSink } from './screenPath';

export interface SelectionBoxState {
  startWorld: Point2D;
  endWorld: Point2D;
  crossing: boolean;
}

export interface TiledPaneRect {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  isPrimary: boolean;
  defaultCamera: CameraState;
  showActiveRect?: boolean;
}

export interface PaperViewTransform {
  panX: number;
  panY: number;
  zoom: number;
}

export interface UxInspectMarker {
  terminal?: boolean;
  id?: string;
  /** Reserve space for the OSNAP tooltip at this pick point. */
  stackWithSnap?: boolean;
  box?: { minX: number; minY: number; maxX: number; maxY: number };
  point?: Point2D;
  /** Optional gap span endpoints `[p1, p2]` drawn as a short dashed highlight when zoomed in. */
  span?: readonly [Point2D, Point2D];
  label?: string;
  kind: 'issue' | 'match' | 'gap' | 'changed' | 'removed';
}

export interface UxOutcomeFlash {
  removedEntities?: readonly CadEntity[];
  changedIds?: readonly string[];
  gapPoints?: readonly Point2D[];
  bounds?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  startedAt: number;
  durationMs: number;
}

export interface UxSafeInsets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface UxCanvasOverlay {
  /**
   * The space the marks belong to ('model' or a layout id). Set: drawn only while that space is shown, also on a
   * layout sheet. Unset: Model Space only, as before.
   */
  space?: string;
  /**
   * Set when the marks show open gaps (failed HATCH / GRADIENT click or HATCHLEAKS): they belong to that command in
   * that drawing tab. When `persistWhileIdle` is true (HATCHLEAKS), they remain until the user edits the drawing,
   * starts a new command, presses Esc, or switches tabs.
   */
  gapFor?: { command: string; tabId: string; whenIdle?: boolean; persistWhileIdle?: boolean; entitiesRef?: readonly CadEntity[] };
  markers?: readonly UxInspectMarker[];
  activeIndex?: number;
  highlightIds?: ReadonlySet<string>;
  activeHighlightId?: string | null;
  /** A frame around a wire can look like another connection. Keep the active stroke alone. */
  hideActiveHighlightBox?: boolean;
  /** Wave 1B: Non-mutating live preview entities (e.g. Array ghost preview, capped at 250 for 120 FPS). */
  ghostEntities?: readonly CadEntity[];
  flash?: UxOutcomeFlash | null;
}

export interface StretchCommandOverlay {
  /** Entity IDs currently caught by an active crossing window (highlighted in PASS 2 before commit). */
  liveEntityIds?: ReadonlySet<string>;
  /** World coordinates of stretchable vertices/anchors caught inside the stretch window(s). */
  vertices?: readonly Point2D[];
  /** Shapes that are not in the drawing, drawn as selected: the picked edge of a polyline in FILLET / CHAMFER. */
  extraEntities?: readonly CadEntity[];
}

export interface RenderOverlayState {
  selectedIds: ReadonlySet<string>;
  hoveredId: string | null;
  curveEdit?: import('@core/modifyOps').CurveEditPreview | null;
  hoveredGrip: EntityGrip | null;
  activeGrip: EntityGrip | null;
  previewEntities: readonly CadEntity[];
  referenceDirection?: boolean;
  typedPoint?: Point2D;
  referenceAngleRad?: number;
  previewDimStyles?: Pick<CadDocument, 'dimStyle' | 'dimStyles'>;
  rubberBands: readonly { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[];
  selectionBox: SelectionBoxState | null;
  snap: SnapResult | null;
  snapLabel?: string;
  /** Shows a dynamic-block grip name (e.g. "Door Width") in the UI language. */
  gripLabel?: (name: string) => string;
  cursorScreen: Point2D | null;
  cursorWorld: Point2D | null;
  basePoint: Point2D | null;
  activeCommand: string | null;
  theme: 'dark' | 'light';
  showCrosshair: boolean;
  /** Skip canvas-drawn DYN HUD when the interactive DOM DYN input overlay is rendered. */
  suppressCanvasDynHud?: boolean;
  quickMeasure?: QuickMeasureOverlay | null;
  /** Active Paper Space viewport projection used when measuring model geometry through a sheet viewport. */
  paperMeasureVp?: PaperViewportScreenTransform | null;
  compareOverlay?: {
    onlyInA: CadEntity[];
    onlyInB: CadEntity[];
    revClouds: Point2D[][];
    moved?: ReadonlyArray<{ from: CadEntity; to: CadEntity }>;
    /** Drawing B's own blocks/layers: B-only objects are drawn with these (new or edited blocks). */
    comparedBlocks?: CadDocument['blocks'];
    comparedLayers?: CadDocument['layers'];
    /** B's blocks with parts on ignored (hidden) layers hidden; preferred over comparedBlocks when set. */
    shownBlocks?: CadDocument['blocks'];
    /** Ignored (hidden) layers, lower case: block parts on them are not highlighted in this drawing either. */
    ignoredLayers?: string[];
    /** Drawing A is the newer revision: A-only objects are "added" (green), B-only "removed" (red). */
    currentIsNewer?: boolean;
    /** Objects changed in place (radius, length, text, layer): `from` in A, `to` in B. */
    changed?: ReadonlyArray<{ from: CadEntity; to: CadEntity }>;
    /** World box of every change ("A:id" / "B:id"). */
    changeBoxes?: Record<string, { minX: number; minY: number; maxX: number; maxY: number }>;
    /** The change picked in the result list ("A:id" / "B:id"). */
    focusKey?: string;
  } | null;
  lassoOrFence?: { points: Point2D[]; mode: LassoMode } | null;
  activePaneIdx?: number;
  paneCameras?: Record<number, CameraState>;
  paperView?: PaperViewTransform;
  /** papirrum-skriv: a command draws on the sheet, so the crosshair, snap marker and guide lines are shown on it. */
  paperDrawing?: boolean;
  /** papirrum-skriv trin 3: grips of the selected sheet objects (paper mm); `hot` is the one being dragged or under the cursor. */
  paperGrips?: { point: Point2D; hot?: boolean }[];
  /** Live inferred constraints while drawing with CONSTRAINTINFER enabled */
  inferredConstraints?: readonly InferredConstraintPreview[];
  /** Currently hovered or selected constraint badge ID on canvas */
  hoveredConstraintId?: string | null;
  /** Non-mutating PASS 2 inspection highlights, markers, and post-action flashes */
  uxOverlay?: UxCanvasOverlay | null;
  /** Viewport edge insets occupied by floating/flyout side panels or bottom/top HUD bars so labels never clip. */
  uxSafeInsets?: UxSafeInsets;
  /** STRETCH / MSTRETCH live selection highlight and caught-vertex markers (PASS 2) */
  stretchOverlay?: StretchCommandOverlay | null;
  selectedConstraintId?: string | null;
  /** App language for text the canvas draws itself (the PDF underlay frame label). Default English. */
  uiLang?: AppLanguage;
}

/**
 * Compute non-overlapping Model Space tiled viewport sub-rectangles for `VPORTS` (`single` | `2v` | `2h` | `4`).
 * Shared identically between Canvas renderer and `CadCanvas` hit-testing/pan/zoom so every pane is 100% interactive.
 */
export function computeTiledViewportRects(
  mode: CadDocument['tiledVports'],
  width: number,
  height: number,
  doc: CadDocument,
): TiledPaneRect[] {
  const m = mode ?? 'single';
  if (m === 'single') {
    return [{ index: 0, x: 0, y: 0, w: width, h: height, label: 'VP1', isPrimary: true, defaultCamera: doc.camera }];
  }

  const bb = documentBBox(doc);
  const extCenter = isBBoxValid(bb) ? bboxCenter(bb) : { x: 0, y: 0 };
  const extSize = isBBoxValid(bb) ? bboxSize(bb) : { width: 400, height: 300 };
  const halfW = Math.floor(width / 2);
  const halfH = Math.floor(height / 2);
  const fitCam = (pw: number, ph: number): CameraState => ({
    x: extCenter.x,
    y: extCenter.y,
    zoom: Math.max(
      MIN_CAMERA_ZOOM,
      Math.min((pw * 0.82) / Math.max(10, extSize.width), (ph * 0.82) / Math.max(10, extSize.height)),
    ),
  });

  if (m === '2v') {
    return [
      { index: 0, x: 0, y: 0, w: halfW, h: height, label: 'VP1 · Main', isPrimary: true, defaultCamera: doc.camera },
      {
        index: 1,
        x: halfW,
        y: 0,
        w: width - halfW,
        h: height,
        label: 'VP2 · Whole drawing',
        isPrimary: false,
        defaultCamera: fitCam(width - halfW, height),
        showActiveRect: true,
      },
    ];
  }
  if (m === '2h') {
    return [
      { index: 0, x: 0, y: 0, w: width, h: halfH, label: 'VP1 · Main', isPrimary: true, defaultCamera: doc.camera },
      {
        index: 1,
        x: 0,
        y: halfH,
        w: width,
        h: height - halfH,
        label: 'VP2 · Whole drawing',
        isPrimary: false,
        defaultCamera: fitCam(width, height - halfH),
        showActiveRect: true,
      },
    ];
  }
  return [
    { index: 0, x: 0, y: 0, w: halfW, h: halfH, label: 'VP1 · Main', isPrimary: true, defaultCamera: doc.camera },
    {
      index: 1,
      x: halfW,
      y: 0,
      w: width - halfW,
      h: halfH,
      label: 'VP2 · Whole drawing',
      isPrimary: false,
      defaultCamera: fitCam(width - halfW, halfH),
      showActiveRect: true,
    },
    {
      index: 2,
      x: 0,
      y: halfH,
      w: halfW,
      h: height - halfH,
      label: 'VP3 · Zoom 2×',
      isPrimary: false,
      defaultCamera: { x: doc.camera.x, y: doc.camera.y, zoom: doc.camera.zoom * 2 },
    },
    {
      index: 3,
      x: halfW,
      y: halfH,
      w: width - halfW,
      h: height - halfH,
      label: 'VP4 · Around 0,0',
      isPrimary: false,
      defaultCamera: { x: 0, y: 0, zoom: Math.max(0.5, doc.camera.zoom) },
    },
  ];
}

export function worldToScreen(
  p: Point2D,
  camera: CameraState,
  width: number,
  height: number,
): Point2D {
  return {
    x: width * 0.5 + (p.x - camera.x) * camera.zoom,
    y: height * 0.5 - (p.y - camera.y) * camera.zoom,
  };
}

export function screenToWorld(
  s: Point2D,
  camera: CameraState,
  width: number,
  height: number,
): Point2D {
  return {
    x: camera.x + (s.x - width * 0.5) / camera.zoom,
    y: camera.y - (s.y - height * 0.5) / camera.zoom,
  };
}

/**
 * Compute a smooth, deltaMode-normalized, clamped zoom multiplier from a wheel/trackpad event.
 * - Standard mouse wheel notch (`deltaY = ±100`, `deltaMode = 0`) produces exact `stepBase` / `1 / stepBase`.
 * - Precision trackpad sub-pixel deltas produce gentle proportional zoom instead of runaway stepping.
 * - Pure horizontal scroll (`deltaY === 0`) or predominantly horizontal trackpad swipes return `null` (no-op).
 */
export function computeWheelZoomFactor(
  deltaY: number,
  deltaX = 0,
  deltaMode = 0,
  stepBase = 1.18,
): number | null {
  if (!Number.isFinite(deltaY) || Math.abs(deltaY) < 1e-6) return null;
  if (Number.isFinite(deltaX) && Math.abs(deltaX) > Math.abs(deltaY) * 2 && Math.abs(deltaY) < 40) {
    return null;
  }
  const modeScale = deltaMode === 1 ? 25 : deltaMode === 2 ? 100 : 1;
  const clampedDelta = Math.max(-240, Math.min(240, deltaY * modeScale));
  return Math.pow(stepBase, -clampedDelta / 100);
}

// Bounded LRU image cache for attached raster underlays (IMAGEATTACH) — prevents unbounded GPU/RAM growth
const IMAGE_CACHE_MAX = 64;
/**
 * Model Space on screen shows a raster image at 40 % of its opacity (billede-underlag-01). A light scan in the dark theme
 * and a dark one in the light theme then no longer hide the lines drawn on top; the opacity still has a visible effect.
 * Plot preview, paper layouts, PDF, SVG and files keep the image's own opacity. An image with `underlay: false`
 * (Properties › Show as underlay off, for photos and logos) is shown at its own opacity on screen too (sort-paa-moerkt-01).
 */
export const SCREEN_IMAGE_DIM = 0.4;
const imageCache = new Map<string, HTMLImageElement>();
const EMPTY_SELECTED_SET: ReadonlySet<string> = new Set();

// Notify subscribed canvases (CadCanvas, Plot preview, Sheets) once an async data-URL image finishes decoding so
// drawings opened with linked images paint immediately without waiting for a click or pan.
let rasterImageReadyRev = 0;
const rasterImageReadyListeners = new Set<() => void>();

export function subscribeRasterImageReady(listener: () => void): () => void {
  rasterImageReadyListeners.add(listener);
  return () => {
    rasterImageReadyListeners.delete(listener);
  };
}

export function getRasterImageReadyRev(): number {
  return rasterImageReadyRev;
}

function notifyRasterImageReady(): void {
  rasterImageReadyRev += 1;
  for (const listener of rasterImageReadyListeners) listener();
}

const SAFE_CANVAS_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;

function getCachedImage(dataUrl: string): HTMLImageElement | null {
  if (typeof Image === 'undefined') return null;
  if (!dataUrl || !SAFE_CANVAS_RASTER_DATA_URL_RE.test(dataUrl.trim())) return null;
  let img = imageCache.get(dataUrl);
  if (img) {
    // Promote recently used entry to most-recent tail
    imageCache.delete(dataUrl);
    imageCache.set(dataUrl, img);
  } else {
    const fresh = new Image();
    fresh.onload = () => {
      if (fresh.naturalWidth > 0) notifyRasterImageReady();
    };
    fresh.src = dataUrl;
    img = fresh;
    imageCache.set(dataUrl, img);
    while (imageCache.size > IMAGE_CACHE_MAX) {
      const oldestKey = imageCache.keys().next().value;
      if (oldestKey === undefined) break;
      imageCache.delete(oldestKey);
    }
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

// WeakMap-backed hatch segment cache (no cliff eviction at 400 entries, auto-GC'd when entities change)
const hatchCache = new WeakMap<HatchEntity, { key: string; effectiveScale: number; segs: Segment2D[] | null }>();
const customHatchCache = new WeakMap<HatchEntity, { key: string; segs: Array<[Point2D, Point2D]> }>();

function hatchGeomKey(entity: HatchEntity): string {
  let geomHash = entity.loops.length * 1315423911;
  let totalPts = 0;
  for (let li = 0; li < entity.loops.length; li++) {
    const loop = entity.loops[li];
    totalPts += loop.length;
    geomHash = Math.imul(geomHash ^ loop.length, 2654435761);
    for (let pi = 0; pi < loop.length; pi++) {
      const p = loop[pi];
      const qx = Math.round(p.x * 100);
      const qy = Math.round(p.y * 100);
      geomHash = Math.imul(geomHash ^ qx, 2246822519);
      geomHash = Math.imul(geomHash ^ qy, 3266489917);
    }
  }
  return `${entity.pattern}:${entity.customPatternName ?? ''}:${entity.scale}:${entity.angle}:${entity.loops.length}:${totalPts}:${geomHash >>> 0}`;
}

function getCachedHatchEntry(entity: HatchEntity): { key: string; effectiveScale: number; segs: Segment2D[] | null } {
  const key = hatchGeomKey(entity);
  const cached = hatchCache.get(entity);
  if (cached && cached.key === key) return cached;
  const effectiveScale = analyzeHatchDensity(entity.loops, entity.pattern, entity.angle, entity.scale).effectiveScale;
  const entry = { key, effectiveScale, segs: null };
  hatchCache.set(entity, entry);
  return entry;
}

function getCachedHatchSegments(entity: HatchEntity, entry?: { key: string; effectiveScale: number; segs: Segment2D[] | null }): Segment2D[] {
  const target = entry ?? getCachedHatchEntry(entity);
  if (target.segs) return target.segs;
  target.segs = generateHatchSegments(entity.loops, entity.pattern, entity.angle, entity.scale);
  return target.segs;
}

// ---------- HIGH-SPEED STYLE-BATCHED CANVAS2D STROKE PIPELINE ----------

interface StrokeBucket {
  color: string;
  lineWidth: number;
  alpha: number;
  dashes: number[];
  /** Flat screen-space segments `[x1, y1, x2, y2, ...]` */
  segs: number[];
  /** Flat screen-space arcs `[cx, cy, r, sAngle, eAngle, ccwFlag]` */
  arcs: number[];
  /**
   * Dashed buckets only: whole objects as one path each, so the pattern runs on along a curve or polyline instead of
   * starting over at every tessellated piece. Ops: `PATH_MOVE x y`, `PATH_LINE x y`, `PATH_ARC cx cy r sa ea ccw`.
   */
  paths: number[];
  ops: number;
}

const PATH_MOVE = 0;
const PATH_LINE = 1;
const PATH_ARC = 2;

/** A linetype pattern shorter than this on screen is drawn as a full line (linjetype-skala-02). */
export const MIN_SCREEN_DASH_PERIOD_PX = 4;

/** Screen dash array for a pattern at `unitPx` pixels per pattern unit, or [] when it is too fine to show. */
const dashPatternIds = new WeakMap<readonly number[], number>();
let nextDashPatternId = 1;

/** A small stable number per pattern array (built-in or a drawing's own), for the stroke bucket key. */
function dashPatternId(pattern: readonly number[]): number {
  let id = dashPatternIds.get(pattern);
  if (id === undefined) {
    id = nextDashPatternId++;
    dashPatternIds.set(pattern, id);
  }
  return id;
}

export function screenDashes(pattern: readonly number[], unitPx: number): number[] {
  if (pattern.length === 0 || !Number.isFinite(unitPx) || unitPx <= 0) return [];
  let period = 0;
  for (let i = 0; i < pattern.length; i++) period += pattern[i];
  if (period * unitPx < MIN_SCREEN_DASH_PERIOD_PX) return [];
  const out = new Array<number>(pattern.length);
  for (let i = 0; i < pattern.length; i++) out[i] = Math.max(0.5, pattern[i] * unitPx);
  return out;
}

const BATCH_FLUSH_THRESHOLD = 4096;

/**
 * Largest gap (screen px) allowed between a curve and the straight segments that draw it. Above about half a pixel
 * the corners of the polygon show, e.g. a circle from another CAD program (bulge polyline, ELLIPSE, NURBS SPLINE)
 * looks jagged once zoomed in.
 */
const CURVE_TOLERANCE_PX = 0.25;

/** Straight segments per full turn that keep a curve of on-screen radius `rPx` within CURVE_TOLERANCE_PX. */
export function curveSegmentsPerTurn(rPx: number): number {
  if (!(rPx > CURVE_TOLERANCE_PX * 2)) return 8;
  return Math.ceil(Math.PI / Math.acos(1 - CURVE_TOLERANCE_PX / rPx));
}

/** Ellipse samples: the earlier steps up to 180 px, then enough for the tolerance, rounded up to 72·2^k (few cache entries). */
export function ellipseScreenSteps(spanPx: number): number {
  if (spanPx < 14) return 12;
  if (spanPx < 60) return 24;
  if (spanPx < 180) return 48;
  const need = curveSegmentsPerTurn(spanPx / 2);
  let steps = 72;
  while (steps < need && steps < 4608) steps *= 2;
  return steps;
}

/**
 * Share of the curve in its longest knot span. Exported NURBS often repeat knots (a 9-point circle has 7 nominal
 * spans but only 4 of non-zero length), and the sampler skips empty spans, so count only the ones it draws.
 */
function splineLongestSpanShare(
  entity: Pick<SplineEntity, 'points' | 'closed'> & Partial<Pick<SplineEntity, 'mode' | 'degree' | 'knots'>>,
): number {
  const n = entity.points.length;
  const degree = Math.max(1, Math.min(Math.round(entity.degree ?? 3), n - 1));
  const k = entity.knots;
  if (entity.mode === 'cv' && k && k.length >= n + degree + 1) {
    let total = 0;
    let longest = 0;
    for (let i = degree; i < n; i++) {
      const d = k[i + 1] - k[i];
      if (d > 1e-12) { total += d; if (d > longest) longest = d; }
    }
    if (total > 0) return longest / total;
  }
  return 1 / Math.max(1, entity.closed ? n : n - (entity.mode === 'cv' ? degree : 1));
}

/** Spline segments per knot span: the earlier counts up to 60 px, then enough for the tolerance, rounded up to 14·2^k. */
export function splineScreenSegmentsPerSpan(
  spanPx: number,
  entity: Pick<SplineEntity, 'points' | 'closed'> & Partial<Pick<SplineEntity, 'mode' | 'degree' | 'knots'>>,
): number {
  if (spanPx < 12) return 3;
  if (spanPx < 60) return 6;
  const need = Math.ceil(curveSegmentsPerTurn(spanPx / 2) * splineLongestSpanShare(entity));
  let segs = 14;
  while (segs < need && segs < 448) segs *= 2;
  return segs;
}

class StrokeBatcher {
  private buckets = new Map<string, StrokeBucket>();
  private byLayerDefault = new Map<string, StrokeBucket>();
  private byLayerSelected = new Map<string, StrokeBucket>();
  // Camera-relative transform `(x - camX) * zoom + screenCx` avoids catastrophic float cancellation
  // at large geodetic / UTM coordinates (e.g. X ~ 600,000, Y ~ 6,200,000 at high zoom).
  private readonly camX: number;
  private readonly camY: number;
  private readonly screenCx: number;
  private readonly screenCy: number;
  readonly zoom: number;
  private readonly doc: CadDocument;
  private readonly theme: 'dark' | 'light';
  private readonly monochrome: boolean;
  private readonly plotCtx?: SheetPlotColorContext;
  private readonly paperPxPerMm?: number;
  private readonly layerMap: Map<string, CadDocument['layers'][number]>;
  private readonly layerExactMap: Map<string, CadDocument['layers'][number]>;
  /** Screen pixels per linetype pattern unit (LTSCALE applied), before the object's own scale. */
  private readonly dashUnitPx: number;
  /** The drawing's linetype patterns, bound once per frame (linjetype-skala-03). */
  private readonly dashesFor: LinetypeDashesLookup;

  constructor(
    camX: number,
    camY: number,
    screenCx: number,
    screenCy: number,
    zoom: number,
    doc: CadDocument,
    theme: 'dark' | 'light',
    monochrome = false,
    linetypeSpace: LinetypeSpace = MODEL_LINETYPE_SPACE,
    plotCtx?: SheetPlotColorContext,
    paperPxPerMm?: number,
  ) {
    this.camX = camX;
    this.camY = camY;
    this.screenCx = screenCx;
    this.screenCy = screenCy;
    this.zoom = zoom;
    this.doc = doc;
    this.theme = theme;
    this.monochrome = monochrome;
    this.plotCtx = plotCtx;
    this.paperPxPerMm = paperPxPerMm;
    this.layerMap = getLayerMap(doc);
    this.layerExactMap = getLayerExactMap(doc);
    this.dashUnitPx = linetypeUnitLength(doc, linetypeSpace) * zoom;
    this.dashesFor = linetypeDashesLookup(doc);
  }

  private getBucket(
    entity: CadEntity,
    parentColor?: string,
    overrideColor?: string,
    widthBoost = 0,
    parentIsColor7?: boolean,
  ): StrokeBucket {
    const isSimpleByLayer =
      !this.plotCtx &&
      !parentColor &&
      entity.color === 'BYLAYER' &&
      entity.linetype === 'BYLAYER' &&
      !entity.linetypeName &&
      entity.lineweight === -1 &&
      entity.transparency === undefined &&
      (entity.ltscale === 1 || entity.ltscale === undefined);
    if (isSimpleByLayer && !overrideColor && widthBoost === 0) {
      const fast = this.byLayerDefault.get(entity.layer);
      if (fast) return fast;
    } else if (isSimpleByLayer && overrideColor === SELECTED_STROKE_COLOR && widthBoost === SELECTED_WIDTH_BOOST) {
      const fast = this.byLayerSelected.get(entity.layer);
      if (fast) return fast;
    }

    const rawLw = resolveEntityLineweight(entity, this.doc);
    let color: string;
    let lwMm = rawLw;
    if (overrideColor) {
      color = overrideColor;
    } else if (this.plotCtx) {
      const rawObjCol = resolveEntityColor(entity, this.doc, 'dark', parentColor);
      const resolved = resolvePlotEntityColorAndWeight(entity, this.doc, this.plotCtx, rawObjCol, rawLw, parentColor, parentIsColor7);
      color = resolved.color;
      lwMm = resolved.lineweight;
    } else {
      const rawColor = entityInk(entity, this.doc, this.theme, parentColor);
      color = this.monochrome ? '#111827' : rawColor;
    }
    const lt = resolveEntityLinetype(entity, this.doc);
    const baseWidth = this.plotCtx
      ? Math.max(0.7, lwMm * Math.max(this.paperPxPerMm ?? 0, 5.4))
      : this.doc.settings.showLineweights
        ? Math.max(1, lwMm * 4.5)
        : 1.35;
    const lineWidth = baseWidth + widthBoost;
    const exactLayer = this.layerExactMap.get(entity.layer);
    const layerObj = exactLayer && exactLayer.name === entity.layer ? exactLayer : this.layerMap.get(entity.layer.toLowerCase());
    let alpha = this.plotCtx ? resolvePlotEntityAlpha(entity, layerObj?.transparency, this.plotCtx.pdfA) : 1;
    if (!this.plotCtx) {
      const effTransparency = entity.transparency ?? layerObj?.transparency ?? 0;
      alpha = effTransparency > 0 ? Math.max(0.08, 1 - effTransparency) : 1;
      if (layerObj?.locked) alpha *= 0.52;
    }

    // linjetype-skala-02: the pattern in drawing units (as printed), on screen. The dash array is only built for a
    // new bucket; the key carries the linetype and its quantised pixel scale.
    // linjetype-skala-03: a DXF/DWG drawing's own pattern (one bucket per pattern, keyed by its id).
    const rawDashes = this.dashesFor(entity, lt, layerObj);
    let unitQ: number;
    if (rawDashes.length > 0) {
      const unitPx = this.dashUnitPx * entityLinetypeFactor(entity, this.doc.settings);
      let period = 0;
      for (let i = 0; i < rawDashes.length; i++) period += rawDashes[i];
      // 1/4096 of an octave: dash lengths within 0.02 % of the exact pattern, few distinct buckets.
      if (Number.isFinite(unitPx) && period * unitPx >= MIN_SCREEN_DASH_PERIOD_PX) unitQ = Math.round(Math.log2(unitPx) * 4096);
      else unitQ = NaN;
    } else unitQ = NaN;

    const key = Number.isFinite(unitQ)
      ? `${color}|${lineWidth.toFixed(2)}|${alpha.toFixed(2)}|${dashPatternId(rawDashes)}:${unitQ}`
      : `${color}|${lineWidth.toFixed(2)}|${alpha.toFixed(2)}|`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      const dashes = Number.isFinite(unitQ) ? screenDashes(rawDashes, 2 ** (unitQ / 4096)) : [];
      bucket = { color, lineWidth, alpha, dashes, segs: [], arcs: [], paths: [], ops: 0 };
      this.buckets.set(key, bucket);
    }
    if (isSimpleByLayer && !overrideColor && widthBoost === 0) {
      this.byLayerDefault.set(entity.layer, bucket);
    } else if (isSimpleByLayer && overrideColor === SELECTED_STROKE_COLOR && widthBoost === SELECTED_WIDTH_BOOST) {
      this.byLayerSelected.set(entity.layer, bucket);
    }
    return bucket;
  }

  private flushBucket(ctx: CanvasRenderingContext2D, b: StrokeBucket): void {
    if (b.segs.length === 0 && b.arcs.length === 0 && b.paths.length === 0) return;
    ctx.save();
    ctx.strokeStyle = b.color;
    ctx.lineWidth = b.lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (b.alpha < 0.999) ctx.globalAlpha *= b.alpha;
    ctx.setLineDash(b.dashes);

    if (b.segs.length > 0) {
      ctx.beginPath();
      const s = b.segs;
      // Segments far off screen are clipped in 64-bit numbers first (screenPath.ts); others draw as before.
      let path: ScreenPath | null = null;
      for (let i = 0; i < s.length; i += 4) {
        const x1 = s[i], y1 = s[i + 1], x2 = s[i + 2], y2 = s[i + 3];
        if (x1 >= -SCREEN_GUARD_PX && x1 <= SCREEN_GUARD_PX && y1 >= -SCREEN_GUARD_PX && y1 <= SCREEN_GUARD_PX &&
          x2 >= -SCREEN_GUARD_PX && x2 <= SCREEN_GUARD_PX && y2 >= -SCREEN_GUARD_PX && y2 <= SCREEN_GUARD_PX) {
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          continue;
        }
        path ??= new ScreenPath(ctx);
        path.moveTo(x1, y1);
        path.lineTo(x2, y2);
      }
      ctx.stroke();
      s.length = 0;
    }

    if (b.arcs.length > 0) {
      ctx.beginPath();
      const a = b.arcs;
      for (let i = 0; i < a.length; i += 6) {
        const cx = a[i];
        const cy = a[i + 1];
        const r = a[i + 2];
        const sa = a[i + 3];
        const ea = a[i + 4];
        const ccw = a[i + 5] === 1;
        if (Math.abs(cx) <= SCREEN_GUARD_PX && Math.abs(cy) <= SCREEN_GUARD_PX && r <= SCREEN_GUARD_PX) {
          ctx.moveTo(cx + r * Math.cos(sa), cy + r * Math.sin(sa));
          ctx.arc(cx, cy, r, sa, ea, ccw);
        } else {
          // A huge arc is drawn only where it crosses the screen guard, sampled within the curve tolerance.
          new ScreenPath(ctx).arc(cx, cy, r, sa, ea, ccw);
        }
      }
      ctx.stroke();
      a.length = 0;
    }

    if (b.paths.length > 0) {
      ctx.beginPath();
      const p = b.paths;
      // Any point or arc beyond the screen guard sends the whole path through ScreenPath (clipped in 64-bit numbers).
      let far = false;
      for (let i = 0; i < p.length && !far;) {
        if (p[i] === PATH_ARC) {
          far = !(Math.abs(p[i + 1]) <= SCREEN_GUARD_PX && Math.abs(p[i + 2]) <= SCREEN_GUARD_PX && p[i + 3] <= SCREEN_GUARD_PX);
          i += 7;
        } else {
          far = !(Math.abs(p[i + 1]) <= SCREEN_GUARD_PX && Math.abs(p[i + 2]) <= SCREEN_GUARD_PX);
          i += 3;
        }
      }
      const sink: PathSink = far ? new ScreenPath(ctx) : ctx;
      let i = 0;
      while (i < p.length) {
        const op = p[i];
        if (op === PATH_ARC) {
          sink.arc(p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5], p[i + 6] === 1);
          i += 7;
        } else {
          if (op === PATH_MOVE) sink.moveTo(p[i + 1], p[i + 2]);
          else sink.lineTo(p[i + 1], p[i + 2]);
          i += 3;
        }
      }
      ctx.stroke();
      p.length = 0;
    }

    b.ops = 0;
    ctx.restore();
  }

  /** A tessellated curve as one path in a dashed bucket (the pattern does not restart at each piece). */
  private pushPointPath(b: StrokeBucket, pts: readonly Point2D[], closed: boolean): void {
    const z = this.zoom;
    const cx = this.camX;
    const cy = this.camY;
    const scx = this.screenCx;
    const scy = this.screenCy;
    const p = b.paths;
    p.push(PATH_MOVE, scx + (pts[0].x - cx) * z, scy - (pts[0].y - cy) * z);
    for (let i = 1; i < pts.length; i++) p.push(PATH_LINE, scx + (pts[i].x - cx) * z, scy - (pts[i].y - cy) * z);
    if (closed) p.push(PATH_LINE, scx + (pts[0].x - cx) * z, scy - (pts[0].y - cy) * z);
    b.ops += pts.length;
  }

  flushAll(ctx: CanvasRenderingContext2D): void {
    if (this.buckets.size === 0) return;
    for (const b of this.buckets.values()) {
      if (b.ops > 0) this.flushBucket(ctx, b);
    }
  }

  /** Batch a single sub-pixel line stub (keeps zoomed-out dims/selected entities visible without flushing). */
  tryAddSubpixelStub(
    ctx: CanvasRenderingContext2D,
    entity: CadEntity,
    bboxMinX: number,
    bboxMinY: number,
    bboxMaxX: number,
    bboxMaxY: number,
    overrideColor?: string,
    widthBoost = 0,
  ): void {
    const z = this.zoom;
    const cx = this.camX;
    const cy = this.camY;
    const scx = this.screenCx;
    const scy = this.screenCy;
    const x1 = scx + (bboxMinX - cx) * z;
    const y1 = scy - (bboxMinY - cy) * z;
    let x2 = scx + (bboxMaxX - cx) * z;
    const y2 = scy - (bboxMaxY - cy) * z;
    if (overrideColor && Math.abs(x2 - x1) < 1 && Math.abs(y2 - y1) < 1) {
      x2 = x1 + 1;
    }
    const b = this.getBucket(entity, undefined, overrideColor, widthBoost);
    b.segs.push(x1, y1, x2, y2);
    b.ops++;
    if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
  }

  /**
   * Attempt to enqueue a plain curve primitive (`line`, `circle`, `arc`, `polyline` w/o wide stroke, `ellipse`, `spline`).
   * Returns `true` if handled by the batcher (including sub-pixel LOD cull); `false` if caller should flush & use `drawEntity`.
   */
  tryAddEntity(
    ctx: CanvasRenderingContext2D,
    entity: CadEntity,
    parentColor?: string,
    bboxMinX?: number,
    bboxMinY?: number,
    bboxMaxX?: number,
    bboxMaxY?: number,
    overrideColor?: string,
    widthBoost = 0,
    parentIsColor7?: boolean,
  ): boolean {
    const z = this.zoom;
    const cx = this.camX;
    const cy = this.camY;
    const scx = this.screenCx;
    const scy = this.screenCy;

    // Section / graphic styles (SECTIONSTYLE) carry their own fill + stroke colour: only drawEntity paints them.
    if (entity.sectionStyleId) return false;

    // Sub-pixel LOD screening when precomputed BBox is available
    let spanPx = Infinity;
    if (bboxMinX !== undefined && bboxMinY !== undefined && bboxMaxX !== undefined && bboxMaxY !== undefined) {
      const wPx = (bboxMaxX - bboxMinX) * z;
      const hPx = (bboxMaxY - bboxMinY) * z;
      spanPx = wPx > hPx ? wPx : hPx;
      if (spanPx < 0.35 && (entity.type === 'line' || entity.type === 'polyline' || entity.type === 'circle' || entity.type === 'arc' || entity.type === 'ellipse' || entity.type === 'spline')) {
        if (overrideColor === SELECTED_STROKE_COLOR) {
          this.tryAddSubpixelStub(ctx, entity, bboxMinX, bboxMinY, bboxMaxX, bboxMaxY, overrideColor, widthBoost);
        }
        return true;
      }
    }

    switch (entity.type) {
      case 'line': {
        const x1 = scx + (entity.p1.x - cx) * z;
        const y1 = scy - (entity.p1.y - cy) * z;
        const x2 = scx + (entity.p2.x - cx) * z;
        const y2 = scy - (entity.p2.y - cy) * z;
        if (Math.abs(x2 - x1) < 0.35 && Math.abs(y2 - y1) < 0.35) return true;
        const b = this.getBucket(entity, parentColor, overrideColor, widthBoost, parentIsColor7);
        b.segs.push(x1, y1, x2, y2);
        b.ops++;
        if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
        return true;
      }

      case 'circle': {
        const r = entity.radius * z;
        if (r < 0.3) return true;
        const b = this.getBucket(entity, parentColor, overrideColor, widthBoost, parentIsColor7);
        b.arcs.push(scx + (entity.center.x - cx) * z, scy - (entity.center.y - cy) * z, r, 0, Math.PI * 2, 0);
        b.ops++;
        if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
        return true;
      }

      case 'arc': {
        const r = entity.radius * z;
        if (r < 0.3) return true;
        const b = this.getBucket(entity, parentColor, overrideColor, widthBoost, parentIsColor7);
        b.arcs.push(
          scx + (entity.center.x - cx) * z,
          scy - (entity.center.y - cy) * z,
          r,
          -entity.startAngle,
          -entity.endAngle,
          entity.clockwise ? 0 : 1,
        );
        b.ops++;
        if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
        return true;
      }

      case 'polyline': {
        if ((entity.width && entity.width > 0) || polylineHasVertexWidths(entity)) return false;
        const pieces = getCachedPolylinePieces(entity);
        if (pieces.length === 0) return true;
        const b = this.getBucket(entity, parentColor, overrideColor, widthBoost, parentIsColor7);
        if (spanPx < 1.8 && bboxMinX !== undefined && bboxMinY !== undefined && bboxMaxX !== undefined && bboxMaxY !== undefined) {
          b.segs.push(
            scx + (bboxMinX - cx) * z,
            scy - (bboxMinY - cy) * z,
            scx + (bboxMaxX - cx) * z,
            scy - (bboxMaxY - cy) * z,
          );
          b.ops++;
          if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
          return true;
        }
        if (b.dashes.length > 0) {
          // One path for the whole polyline: the pattern runs on over its vertices, as in the PDF.
          const p = b.paths;
          for (let pi = 0; pi < pieces.length; pi++) {
            const pc = pieces[pi];
            if (pc.kind === 'line') {
              if (pi === 0) p.push(PATH_MOVE, scx + (pc.p1.x - cx) * z, scy - (pc.p1.y - cy) * z);
              p.push(PATH_LINE, scx + (pc.p2.x - cx) * z, scy - (pc.p2.y - cy) * z);
            } else {
              const a = pc.arc;
              if (pi === 0) {
                p.push(PATH_MOVE, scx + (a.center.x + a.radius * Math.cos(a.startAngle) - cx) * z, scy - (a.center.y + a.radius * Math.sin(a.startAngle) - cy) * z);
              }
              // Exact at any zoom; a huge arc is sampled where it shows when the bucket is drawn (screenPath.ts).
              p.push(PATH_ARC, scx + (a.center.x - cx) * z, scy - (a.center.y - cy) * z, a.radius * z, -a.startAngle, -a.endAngle, a.clockwise ? 0 : 1);
            }
          }
          b.ops += pieces.length;
          if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
          return true;
        }
        for (let pi = 0; pi < pieces.length; pi++) {
          const pc = pieces[pi];
          if (pc.kind === 'line') {
            b.segs.push(
              scx + (pc.p1.x - cx) * z,
              scy - (pc.p1.y - cy) * z,
              scx + (pc.p2.x - cx) * z,
              scy - (pc.p2.y - cy) * z,
            );
            b.ops++;
          } else {
            // Exact at any zoom, like CIRCLE and ARC (screen Y is inverted: negate angles, invert the direction).
            // An arc too large for a canvas arc is sampled where it shows when the bucket is drawn (screenPath.ts).
            b.arcs.push(
              scx + (pc.arc.center.x - cx) * z,
              scy - (pc.arc.center.y - cy) * z,
              pc.arc.radius * z,
              -pc.arc.startAngle,
              -pc.arc.endAngle,
              pc.arc.clockwise ? 0 : 1,
            );
            b.ops++;
          }
        }
        if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
        return true;
      }

      case 'ellipse': {
        const b = this.getBucket(entity, parentColor, overrideColor, widthBoost, parentIsColor7);
        const effSpan = Number.isFinite(spanPx) ? spanPx : Math.max(entity.rx, entity.ry) * 2 * z;
        if (effSpan < 0.35) return true;
        if (effSpan < 1.8 && bboxMinX !== undefined && bboxMinY !== undefined && bboxMaxX !== undefined && bboxMaxY !== undefined) {
          b.segs.push(
            scx + (bboxMinX - cx) * z,
            scy - (bboxMinY - cy) * z,
            scx + (bboxMaxX - cx) * z,
            scy - (bboxMaxY - cy) * z,
          );
          b.ops++;
          if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
          return true;
        }
        const pts = getCachedEllipsePoints(entity, ellipseScreenSteps(effSpan));
        if (pts.length < 2) return true;
        const closed = entity.startAngle === undefined || entity.endAngle === undefined;
        if (b.dashes.length > 0) {
          this.pushPointPath(b, pts, closed);
          if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
          return true;
        }
        for (let i = 0; i < pts.length - 1; i++) {
          b.segs.push(
            scx + (pts[i].x - cx) * z,
            scy - (pts[i].y - cy) * z,
            scx + (pts[i + 1].x - cx) * z,
            scy - (pts[i + 1].y - cy) * z,
          );
          b.ops++;
        }
        if (closed) {
          const last = pts[pts.length - 1];
          const first = pts[0];
          b.segs.push(
            scx + (last.x - cx) * z,
            scy - (last.y - cy) * z,
            scx + (first.x - cx) * z,
            scy - (first.y - cy) * z,
          );
          b.ops++;
        }
        if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
        return true;
      }

      case 'spline': {
        const b = this.getBucket(entity, parentColor, overrideColor, widthBoost, parentIsColor7);
        if (spanPx < 1.8 && bboxMinX !== undefined && bboxMinY !== undefined && bboxMaxX !== undefined && bboxMaxY !== undefined) {
          b.segs.push(
            scx + (bboxMinX - cx) * z,
            scy - (bboxMinY - cy) * z,
            scx + (bboxMaxX - cx) * z,
            scy - (bboxMaxY - cy) * z,
          );
          b.ops++;
          if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
          return true;
        }
        let splineSpan = spanPx;
        if (!Number.isFinite(splineSpan)) {
          const sb = getCachedSplineBBox(entity);
          splineSpan = Math.max(sb.maxX - sb.minX, sb.maxY - sb.minY) * z;
        }
        const pts = getCachedSplinePoints(entity, splineScreenSegmentsPerSpan(splineSpan, entity));
        if (pts.length < 2) return true;
        if (b.dashes.length > 0) {
          this.pushPointPath(b, pts, Boolean(entity.closed));
          if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
          return true;
        }
        for (let i = 0; i < pts.length - 1; i++) {
          b.segs.push(
            scx + (pts[i].x - cx) * z,
            scy - (pts[i].y - cy) * z,
            scx + (pts[i + 1].x - cx) * z,
            scy - (pts[i + 1].y - cy) * z,
          );
          b.ops++;
        }
        if (entity.closed) {
          const last = pts[pts.length - 1];
          const first = pts[0];
          b.segs.push(
            scx + (last.x - cx) * z,
            scy - (last.y - cy) * z,
            scx + (first.x - cx) * z,
            scy - (first.y - cy) * z,
          );
          b.ops++;
        }
        if (b.ops >= BATCH_FLUSH_THRESHOLD) this.flushBucket(ctx, b);
        return true;
      }

      default:
        return false;
    }
  }
}

function drawCompiledInsertCulled(
  ctx: CanvasRenderingContext2D,
  entity: CadEntity & { type: 'insert' },
  compiled: CompiledInsert,
  doc: CadDocument,
  dc: DrawCtx,
  batcher: StrokeBatcher,
  viewMinX: number,
  viewMinY: number,
  viewMaxX: number,
  viewMaxY: number,
  frozenLayers?: ReadonlySet<string>,
  printableOnly = false,
  hiddenLayers?: ReadonlySet<string> | null,
): void {
  const hasClip = !!entity.clipPolygon && entity.clipPolygon.length >= 3;
  if (hasClip) {
    batcher.flushAll(ctx);
    ctx.save();
    applyClipPolygon(ctx, entity.clipPolygon!, dc.toScreen);
  }

  const ownColor = dc.plotCtx
    ? resolveEntityColor(entity, doc, 'dark', dc.parentColor)
    : entityColor(entity, doc, dc.theme, dc.parentColor);
  const ownIsColor7 = isAdaptiveColor7(entity, doc, dc.parentColor, dc.parentIsColor7);
  const childDc: DrawCtx = { ...dc, parentColor: ownColor, parentIsColor7: ownIsColor7 };
  const layerMap = getLayerMap(doc);
  const canBatch = !dc.selected && !dc.hovered && !dc.ghost;
  const lb = compiled.leafBounds;

  const drawLeaf = (idx: number) => {
    const ch = compiled.leaves[idx];
    if (ch.visible === false) return;
    if (hiddenLayers !== undefined) {
      if (hiddenLayers && (hiddenLayers.has(ch.layer) || hiddenLayers.has(ch.layer.toLowerCase()))) return;
    } else if (!isEntityVisible(ch, doc)) {
      return;
    }
    if (frozenLayers && frozenLayers.has(ch.layer.toLowerCase())) return;
    if (printableOnly) {
      const l = layerMap.get(ch.layer.toLowerCase());
      if (l && !l.printable) return;
    }
    const i4 = idx * 4;
    const minX = lb[i4];
    const hasBb = !Number.isNaN(minX);
    if (canBatch) {
      if (
        batcher.tryAddEntity(
          ctx,
          ch,
          ownColor,
          hasBb ? minX : undefined,
          hasBb ? lb[i4 + 1] : undefined,
          hasBb ? lb[i4 + 2] : undefined,
          hasBb ? lb[i4 + 3] : undefined,
          undefined,
          0,
          ownIsColor7,
        )
      ) {
        return;
      }
      batcher.flushAll(ctx);
    } else if (dc.selected && dc.bulkSelection && !dc.hovered && !dc.ghost) {
      if (
        batcher.tryAddEntity(
          ctx,
          ch,
          ownColor,
          hasBb ? minX : undefined,
          hasBb ? lb[i4 + 1] : undefined,
          hasBb ? lb[i4 + 2] : undefined,
          hasBb ? lb[i4 + 3] : undefined,
          SELECTED_STROKE_COLOR,
          SELECTED_WIDTH_BOOST,
          ownIsColor7,
        )
      ) {
        return;
      }
      batcher.flushAll(ctx);
    } else if (dc.hovered && !dc.selected && !dc.ghost) {
      if (
        batcher.tryAddEntity(
          ctx,
          ch,
          ownColor,
          hasBb ? minX : undefined,
          hasBb ? lb[i4 + 1] : undefined,
          hasBb ? lb[i4 + 2] : undefined,
          hasBb ? lb[i4 + 3] : undefined,
          undefined,
          0.9,
          ownIsColor7,
        )
      ) {
        return;
      }
      batcher.flushAll(ctx);
    }
    drawEntity(ctx, ch, doc, childDc, 1);
  };

  if (compiled.bvh) {
    const visibleLeafIndices = compiled.bvh.query(viewMinX, viewMinY, viewMaxX, viewMaxY);
    visibleLeafIndices.sort((a, b) => a - b);
    for (let k = 0; k < visibleLeafIndices.length; k++) {
      drawLeaf(visibleLeafIndices[k]);
    }
    for (let k = 0; k < compiled.infiniteLeafIndices.length; k++) {
      drawLeaf(compiled.infiniteLeafIndices[k]);
    }
  } else {
    for (let i = 0; i < compiled.leaves.length; i++) {
      const i4 = i * 4;
      const minX = lb[i4];
      if (!Number.isNaN(minX)) {
        if (lb[i4 + 2] < viewMinX || minX > viewMaxX || lb[i4 + 3] < viewMinY || lb[i4 + 1] > viewMaxY) {
          continue;
        }
      }
      drawLeaf(i);
    }
  }

  if (hasClip) {
    batcher.flushAll(ctx);
    ctx.restore();
    if (!dc.plotCtx && !dc.isPaperSpace && !dc.ghost && !isSuperHatchTile(entity, doc)) {
      drawInsertClipFrame(ctx, entity, dc.toScreen, ownColor, dc.selected, dc.hovered);
    }
  }
}

function isSuperHatchTile(entity: Extract<CadEntity, { type: 'insert' }>, doc: CadDocument): boolean {
  return Boolean(entity.groupId && doc.groups?.[entity.groupId]?.name?.startsWith('SUPERHATCH_'));
}

function drawDocumentEntitiesFast(
  ctx: CanvasRenderingContext2D,
  doc: CadDocument,
  dcBase: Omit<DrawCtx, 'selected' | 'hovered' | 'ghost'>,
  camX: number,
  camY: number,
  screenCx: number,
  screenCy: number,
  viewMinX: number,
  viewMinY: number,
  viewMaxX: number,
  viewMaxY: number,
  selectedIds: ReadonlySet<string>,
  hoveredId: string | null,
  frozenLayers?: ReadonlySet<string>,
  printableOnly = false,
): void {
  const batcher = new StrokeBatcher(
    camX,
    camY,
    screenCx,
    screenCy,
    dcBase.zoom,
    doc,
    dcBase.theme,
    Boolean(dcBase.monochrome),
    dcBase.linetypeSpace,
    dcBase.plotCtx,
    dcBase.paperPxPerMm,
  );
  const layerMap = getLayerMap(doc);
  let hiddenLayers: Set<string> | null = null;
  for (let i = 0; i < doc.layers.length; i++) {
    const l = doc.layers[i];
    if (!l.visible || l.frozen) {
      hiddenLayers ??= new Set();
      hiddenLayers.add(l.name);
      hiddenLayers.add(l.name.toLowerCase());
    }
  }
  const useIndex = isLargeDocumentForIndex(doc);
  const sceneIdx: DocumentSceneIndex | null = useIndex ? getDocumentSceneIndex(doc) : null;
  // The batched fast path must honour DOF colours on screen (never in monochrome or Plot Preview / Paper Space).
  const dofEntities = dcBase.monochrome || dcBase.plotCtx ? undefined : getCachedDof(doc)?.entities;
  const bulkSelection = selectedIds.size >= BULK_SELECTION_DRAW_THRESHOLD;

  const drawOneTopEntity = (idx: number) => {
    const entity = doc.entities[idx];
    if (entity.visible === false) return;
    if (hiddenLayers && (hiddenLayers.has(entity.layer) || hiddenLayers.has(entity.layer.toLowerCase()))) return;
    if (!useIndex && !isEntityVisible(entity, doc)) return;
    if (frozenLayers && frozenLayers.has(entity.layer.toLowerCase())) return;
    if (printableOnly) {
      const l = layerMap.get(entity.layer.toLowerCase());
      if (l && !l.printable) return;
    }

    const isSelected = selectedIds.has(entity.id);
    const isHovered = hoveredId === entity.id;

    if (entity.type === 'insert' && sceneIdx) {
      const compiled = sceneIdx.compiledInserts.get(entity.id);
      if (compiled) {
        drawCompiledInsertCulled(
          ctx,
          entity,
          compiled,
          doc,
          { ...dcBase, selected: isSelected, hovered: isHovered, ghost: false, bulkSelection },
          batcher,
          viewMinX,
          viewMinY,
          viewMaxX,
          viewMaxY,
          frozenLayers,
          printableOnly,
          hiddenLayers,
        );
        return;
      }
    }

    if (!isHovered && (!isSelected || bulkSelection)) {
      let minX: number | undefined;
      let minY: number | undefined;
      let maxX: number | undefined;
      let maxY: number | undefined;
      if (sceneIdx) {
        const i4 = idx * 4;
        const bx = sceneIdx.topBounds[i4];
        if (!Number.isNaN(bx)) {
          minX = bx;
          minY = sceneIdx.topBounds[i4 + 1];
          maxX = sceneIdx.topBounds[i4 + 2];
          maxY = sceneIdx.topBounds[i4 + 3];
        }
      }
      const added = isSelected
        ? batcher.tryAddEntity(ctx, entity, undefined, minX, minY, maxX, maxY, SELECTED_STROKE_COLOR, SELECTED_WIDTH_BOOST)
        : batcher.tryAddEntity(ctx, entity, undefined, minX, minY, maxX, maxY, dofEntities ? dofStatusColor(dofEntities[entity.id]?.status) : undefined);
      if (added) return;

      // Early sub-pixel LOD for text, mtext, hatch & dimension in Model Space BEFORE flushing StrokeBatcher.
      // Paper Space, Plot Preview, single-selected, hovered, and large-text dimensions bypass this completely.
      if (!dcBase.isPaperSpace) {
        const z = dcBase.zoom;
        if (entity.type === 'text' || entity.type === 'mtext') {
          const capPx = effectiveTextHeight(doc, entity, dcBase.paperSpaceEntity) * z;
          if (capPx < 1.4) {
            if (isSelected) {
              if (minX !== undefined && minY !== undefined && maxX !== undefined && maxY !== undefined) {
                batcher.tryAddSubpixelStub(ctx, entity, minX, minY, maxX, maxY, SELECTED_STROKE_COLOR, SELECTED_WIDTH_BOOST);
              } else {
                batcher.tryAddSubpixelStub(
                  ctx,
                  entity,
                  entity.position.x,
                  entity.position.y,
                  entity.position.x,
                  entity.position.y,
                  SELECTED_STROKE_COLOR,
                  SELECTED_WIDTH_BOOST,
                );
              }
            }
            return;
          }
        } else if (minX !== undefined && minY !== undefined && maxX !== undefined && maxY !== undefined) {
          const spanPx = Math.max(maxX - minX, maxY - minY) * z;
          if (entity.type === 'hatch' && spanPx < 1.2) {
            if (isSelected) {
              batcher.tryAddSubpixelStub(ctx, entity, minX, minY, maxX, maxY, SELECTED_STROKE_COLOR, SELECTED_WIDTH_BOOST);
            }
            return;
          }
          if (entity.type === 'dimension' && spanPx < 4.0) {
            const ds = resolveDimStyle(entity, doc);
            const sc = entity.dimScale ?? ds.scale ?? 1;
            const dimCapPx = Math.max(0.1, ds.textHeight * sc) * z;
            if (dimCapPx < 1.4) {
              if (spanPx >= 0.35 || isSelected) {
                batcher.tryAddSubpixelStub(
                  ctx,
                  entity,
                  minX,
                  minY,
                  maxX,
                  maxY,
                  isSelected ? SELECTED_STROKE_COLOR : undefined,
                  isSelected ? SELECTED_WIDTH_BOOST : 0,
                );
              }
              return;
            }
          }
        }
      }
    }

    batcher.flushAll(ctx);
    drawEntity(ctx, entity, doc, {
      ...dcBase,
      selected: isSelected,
      hovered: isHovered,
      ghost: false,
      bulkSelection,
    });
  };

  const drawMarks = () => {
    for (const mark of railMarks(doc)) {
      if (!isEntityVisible(mark, doc) || frozenLayers?.has(mark.layer.toLowerCase()) ||
          hiddenLayers?.has(mark.layer) || hiddenLayers?.has(mark.layer.toLowerCase()) ||
          (printableOnly && layerMap.get(mark.layer.toLowerCase())?.printable === false)) continue;
      drawEntity(ctx, mark, doc, { ...dcBase, selected: false, hovered: false, ghost: false, bulkSelection });
    }
  };

  if (sceneIdx) {
    const pad = 20 / Math.max(dcBase.zoom, 1e-6);
    const qMinX = viewMinX - pad;
    const qMinY = viewMinY - pad;
    const qMaxX = viewMaxX + pad;
    const qMaxY = viewMaxY + pad;
    const box = sceneIdx.docBBox;
    // At Zoom Extents the whole index is visible. Visit finite and infinite entries in
    // drawing order without allocating, querying and sorting a list of every object.
    if (isBBoxValid(box) && qMinX <= box.minX && qMinY <= box.minY && qMaxX >= box.maxX && qMaxY >= box.maxY) {
      let infinite = 0;
      for (let i = 0; i < doc.entities.length; i++) {
        if (sceneIdx.infiniteIndices[infinite] === i) infinite++;
        else if (Number.isNaN(sceneIdx.topBounds[i * 4])) continue;
        drawOneTopEntity(i);
      }
      batcher.flushAll(ctx);
      drawMarks();
      return;
    }
    const hitIndices = sceneIdx.topBvh.query(qMinX, qMinY, qMaxX, qMaxY);
    for (let k = 0; k < sceneIdx.infiniteIndices.length; k++) {
      hitIndices.push(sceneIdx.infiniteIndices[k]);
    }
    // Preserve exact CAD draw order!
    hitIndices.sort((a, b) => a - b);
    for (let k = 0; k < hitIndices.length; k++) {
      drawOneTopEntity(hitIndices[k]);
    }
  } else {
    for (let i = 0; i < doc.entities.length; i++) {
      drawOneTopEntity(i);
    }
  }

  batcher.flushAll(ctx);
  drawMarks();
}

/** DWG Compare: the "other drawing" view (its blocks + layers), cached per compare result. */
const compareDocBCache = new WeakMap<object, { doc: CadDocument; docB: CadDocument }>();
const compareDocACache = new WeakMap<object, { doc: CadDocument; docA: CadDocument }>();

function hideCompareOverlayLayers(layers: CadDocument['layers'], ignored: ReadonlySet<string>): CadDocument['layers'] {
  if (ignored.size === 0) return layers;
  return layers.map((layer) => (layer.visible && ignored.has(layer.name.toLowerCase()) ? { ...layer, visible: false } : layer));
}

/**
 * Render ONLY the static scene (background, grid, origin, entities, selection highlight, constraints, compare, traces, UCS, pane chrome).
 * Paired with `renderCadOverlay` for 120 FPS dual-layer canvas interaction where cursor movement never redraws scene geometry!
 */
export function renderCadScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  overlay: RenderOverlayState,
): void {
  renderCadInternal(ctx, width, height, doc, overlay, 'scene');
}

/**
 * Render ONLY the lightweight interactive overlay (hover highlight, command/grip previews, rubber bands, OSNAP guides/markers,
 * selected grips, quick measure, lasso/fence, selection box, crosshair, dynamic input HUD).
 * Caller should clear the transparent overlay canvas before calling.
 */
export function renderCadOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  overlay: RenderOverlayState,
): void {
  renderCadInternal(ctx, width, height, doc, overlay, 'overlay');
}

export function renderCadViewport(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  overlay: RenderOverlayState,
): void {
  renderCadInternal(ctx, width, height, doc, overlay, 'both');
}

// Set per render from the overlay state, so every drawEntity call of that render (scene and overlay
// passes, hover and highlight redraws) labels PDF underlays in the same language.
let canvasLabelLang: AppLanguage = 'en';

// sort-paa-moerkt-01: true only while Model Space is drawn on the screen canvas. Drawing colours are then shown with
// `screenInkColor` (black visible on the dark canvas, white on the light one). The paper sheet, the plot preview and
// every export draw outside it and keep the colours themselves (colour 7 still prints dark, as on paper).
let screenInk = false;

/**
 * An object's own colour as this renderer resolves it: the drawing colour in Model Space on the screen, otherwise as on
 * paper. This is what block children inherit (BYBLOCK), so the screen ink is applied once, never to a shown colour.
 */
function entityColor(entity: CadEntity, doc: CadDocument, theme: 'dark' | 'light', parentColor?: string): string {
  return resolveEntityColor(entity, doc, screenInk ? 'dark' : theme, parentColor);
}

/** The colour an object's own colour is drawn in: the screen ink in Model Space, otherwise as on paper. */
function inkOf(color: string, theme: 'dark' | 'light'): string {
  return screenInk ? screenInkColor(color, theme) : color;
}

/** An object's colour as drawn by this renderer: the screen ink in Model Space, otherwise as on paper. */
function entityInk(entity: CadEntity, doc: CadDocument, theme: 'dark' | 'light', parentColor?: string): string {
  return inkOf(entityColor(entity, doc, theme, parentColor), theme);
}

function renderCadInternal(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  overlay: RenderOverlayState,
  pass: 'scene' | 'overlay' | 'both',
): void {
  screenInk = doc.activeSpace === 'model' || !doc.layouts.some((l) => l.id === doc.activeSpace);
  try {
    renderCadPass(ctx, width, height, doc, overlay, pass);
  } finally {
    screenInk = false;
  }
}

function renderCadPass(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  overlay: RenderOverlayState,
  pass: 'scene' | 'overlay' | 'both',
): void {
  canvasLabelLang = overlay.uiLang ?? 'en';
  const activeLayout =
    doc.activeSpace !== 'model'
      ? doc.layouts.find((l) => l.id === doc.activeSpace) ?? null
      : null;

  if (activeLayout) {
    if (pass !== 'overlay') {
      renderPaperSpaceLayout(ctx, width, height, doc, activeLayout, overlay.paperView);
    }
    const hasSelection = overlay.selectedIds.size > 0 && (activeLayout.paperEntities?.length ?? 0) > 0;
    // Marks set for this sheet (e.g. the copy ATTEDIT is editing on a title block).
    const sheetUx = overlay.uxOverlay?.space === activeLayout.id ? overlay.uxOverlay : null;
    const drawing = !!overlay.paperDrawing;
    if (pass !== 'scene' && (overlay.previewEntities.length > 0 || hasSelection || overlay.paperMeasureVp || sheetUx || drawing || overlay.selectionBox || overlay.paperGrips?.length)) {
      const pl = paperSheetPlacement(width, height, activeLayout, overlay.paperView);
      const paperToScreen = (p: Point2D) => ({ x: pl.sx + p.x * pl.pxPerMm, y: pl.sy + pl.sheetH - p.y * pl.pxPerMm });
      // Selected objects on the sheet (e.g. a title block clicked before ATTEDIT / WBLOCK) are highlighted.
      if (hasSelection) {
        for (const pe of activeLayout.paperEntities!) {
          if (!overlay.selectedIds.has(pe.id)) continue;
          drawEntity(ctx, pe, doc, {
            toScreen: paperToScreen,
            zoom: pl.pxPerMm,
            theme: 'light',
            selected: true,
            hovered: false,
            ghost: false,
            paperSpaceEntity: true,
            fieldSpace: activeLayout,
            pointPlot: { pxPerMm: pl.pxPerMm, windowHeightMm: pl.ph },
            viewDiagWorld: Math.hypot(pl.pw, pl.ph) * 2,
          });
        }
      }
      if (overlay.paperMeasureVp) {
        const vp = overlay.paperMeasureVp;
        ctx.save();
        ctx.beginPath();
        if (vp.clipScreen && vp.clipScreen.length >= 3) {
          ctx.moveTo(vp.clipScreen[0].x, vp.clipScreen[0].y);
          for (let i = 1; i < vp.clipScreen.length; i++) ctx.lineTo(vp.clipScreen[i].x, vp.clipScreen[i].y);
          ctx.closePath();
        } else {
          ctx.rect(vp.rect.x, vp.rect.y, vp.rect.w, vp.rect.h);
        }
        ctx.clip();
        for (const ghost of overlay.previewEntities) {
          drawEntity(ctx, ghost, doc, {
            toScreen: vp.toScreen,
            zoom: vp.zoom,
            theme: 'light',
            selected: false,
            hovered: false,
            ghost: true,
            viewDiagWorld: Math.hypot(vp.rect.w, vp.rect.h) / Math.max(vp.zoom, 1e-6),
          });
        }
        for (const rb of overlay.rubberBands) {
          const a = vp.toScreen(rb.p1);
          const b = vp.toScreen(rb.p2);
          ctx.save();
          ctx.strokeStyle = rb.color ?? '#facc15';
          ctx.lineWidth = 1.5;
          if (rb.dashed) ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.restore();
        }
        if (overlay.quickMeasure) {
          drawQuickMeasureOverlay(
            ctx,
            overlay.quickMeasure,
            vp.toScreen,
            doc.settings.precision,
            doc.settings.units,
            trUi('Area', overlay.uiLang ?? 'en', 'option'),
          );
        }
        if (overlay.snap && overlay.snap.kind && overlay.snap.kind !== 'grid') {
          const sp = vp.toScreen(overlay.snap.point);
          drawOsnapMarker(ctx, sp, overlay.snap.kind, overlay.snapLabel ?? overlay.snap.label, width, height);
        }
        ctx.restore();
      } else {
        // Ghost of a command that places on the sheet (e.g. a block field on a title block), in paper millimetres.
        for (const ghost of overlay.previewEntities) {
          drawEntity(ctx, ghost, doc, {
            toScreen: paperToScreen,
            zoom: pl.pxPerMm,
            theme: 'light',
            selected: false,
            hovered: false,
            ghost: true,
            paperSpaceEntity: true,
            fieldSpace: activeLayout,
            pointPlot: { pxPerMm: pl.pxPerMm, windowHeightMm: pl.ph },
            viewDiagWorld: Math.hypot(pl.pw, pl.ph) * 2,
          });
        }
      }
      if (sheetUx) {
        const sheetDoc = { ...doc, entities: activeLayout.paperEntities ?? [] };
        drawUxCanvasOverlay(ctx, sheetDoc, sheetUx, paperToScreen, pl.pxPerMm, 'light', Math.hypot(pl.pw, pl.ph) * 2, width, height, activeLayout, overlay.uxSafeInsets);
      }
      if (drawing) drawPaperCommandGuides(ctx, overlay, paperToScreen, width, height);
      if (overlay.typedPoint) drawTypedPoint(ctx, paperToScreen(overlay.typedPoint), width, height);
      if (overlay.selectionBox) drawPaperSelectionBox(ctx, overlay.selectionBox, paperToScreen);
      if (overlay.paperGrips?.length) drawPaperGrips(ctx, overlay.paperGrips, paperToScreen);
    }
    return;
  }

  const isDark = overlay.theme === 'dark';
  const mode = doc.tiledVports ?? 'single';
  const panes = computeTiledViewportRects(mode, width, height, doc);
  const activeIdx = Math.min(overlay.activePaneIdx ?? 0, panes.length - 1);
  const isTiled = panes.length > 1;

  // Compute primary pane visible world bounds for the Extents Overview locator rectangle
  const activePane = panes[activeIdx] ?? panes[0];
  const activeCam =
    activePane.index === 0 ? doc.camera : (overlay.paneCameras?.[activePane.index] ?? activePane.defaultCamera);
  const activeMinW = screenToWorld({ x: 0, y: activePane.h }, activeCam, activePane.w, activePane.h);
  const activeMaxW = screenToWorld({ x: activePane.w, y: 0 }, activeCam, activePane.w, activePane.h);

  for (const pane of panes) {
    const cam = pane.index === 0 ? doc.camera : (overlay.paneCameras?.[pane.index] ?? pane.defaultCamera);
    const isActivePane = pane.index === activeIdx;
    const localCursorScreen =
      isActivePane && overlay.cursorScreen
        ? { x: overlay.cursorScreen.x - pane.x, y: overlay.cursorScreen.y - pane.y }
        : null;

    ctx.save();
    if (isTiled) {
      ctx.beginPath();
      ctx.rect(pane.x, pane.y, pane.w, pane.h);
      ctx.clip();
      ctx.translate(pane.x, pane.y);
    }

    if (pass === 'scene' || pass === 'both') {
      renderModelPaneScene(ctx, pane.w, pane.h, cam, doc, overlay, isDark, isActivePane, pass === 'both');
    }
    if (pass === 'overlay' || pass === 'both') {
      renderModelPaneOverlay(ctx, pane.w, pane.h, cam, doc, overlay, isDark, isActivePane, localCursorScreen, pass === 'overlay');
    }

    if (isTiled && (pass === 'scene' || pass === 'both')) {
      if (pane.showActiveRect && !isActivePane) {
        const toScr = (p: Point2D) => worldToScreen(p, cam, pane.w, pane.h);
        const a = toScr(activeMinW);
        const b = toScr(activeMaxW);
        ctx.save();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.restore();
      }

      // Pane border & active indicator badge
      ctx.strokeStyle = isActivePane ? '#38bdf8' : isDark ? '#334155' : '#94a3b8';
      ctx.lineWidth = isActivePane ? 2.5 : 1.5;
      ctx.strokeRect(0.75, 0.75, pane.w - 1.5, pane.h - 1.5);

      const badgeText = isActivePane ? `${pane.label} · Active` : pane.label;
      ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const bw = Math.max(96, ctx.measureText(badgeText).width + 14);
      ctx.fillStyle = isActivePane
        ? isDark
          ? 'rgba(14, 165, 233, 0.28)'
          : 'rgba(240, 249, 255, 0.96)'
        : isDark
          ? 'rgba(15, 23, 42, 0.82)'
          : 'rgba(255, 255, 255, 0.94)';
      ctx.fillRect(8, 8, bw, 20);
      if (isActivePane) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1;
        ctx.strokeRect(8, 8, bw, 20);
      }
      ctx.fillStyle = isActivePane ? (isDark ? '#7dd3fc' : '#0369a1') : isDark ? '#94a3b8' : '#334155';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, 14, 18);
    }

    ctx.restore();
  }
}

function renderModelPaneScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: CameraState,
  doc: CadDocument,
  overlay: RenderOverlayState,
  isDark: boolean,
  isActivePane: boolean,
  includeHoverInScene: boolean,
): void {
  // 1. Background
  ctx.fillStyle = isDark ? (isActivePane ? '#141820' : '#10141c') : isActivePane ? '#f8fafc' : '#f1f5f9';
  ctx.fillRect(0, 0, width, height);

  // 2. Adaptive CAD Grid (Standard or Isometric) & Origin/UCS Axes
  if (doc.settings.gridVisible) {
    if (doc.settings.isometricSnap) {
      drawIsometricGrid(ctx, width, height, camera, doc.settings.gridSpacing || 10, overlay.theme);
    } else {
      drawGrid(ctx, width, height, doc, isDark, camera);
    }
  }
  drawOriginAxes(ctx, width, height, camera, isDark, doc.ucs);

  // 3. Visible Entities (frustum-culled + style-batched + LOD!)
  const toScreen = (p: Point2D) => worldToScreen(p, camera, width, height);
  const viewMinWorld = screenToWorld({ x: 0, y: height }, camera, width, height);
  const viewMaxWorld = screenToWorld({ x: width, y: 0 }, camera, width, height);
  const viewDiagWorld = Math.hypot(viewMaxWorld.x - viewMinWorld.x, viewMaxWorld.y - viewMinWorld.y);

  drawDocumentEntitiesFast(
    ctx,
    doc,
    {
      toScreen,
      zoom: camera.zoom,
      theme: overlay.theme,
      viewDiagWorld,
      modelHeightPx: height,
      screenImageDim: true,
    },
    camera.x,
    camera.y,
    width * 0.5,
    height * 0.5,
    viewMinWorld.x,
    viewMinWorld.y,
    viewMaxWorld.x,
    viewMaxWorld.y,
    overlay.selectedIds,
    includeHoverInScene && isActivePane ? overlay.hoveredId : null,
  );
  if (doc.settings.clipFrame) drawClipFrames(ctx, doc, toScreen, isDark);

  // Parametric Constraint Badges (conflict-aware, layout-cached), DWG Compare, Trace Overlays & UCS Icon
  if (doc.settings.showConstraints !== false && (doc.constraints?.length ?? 0) > 0) {
    const dofInfo = getCachedDof(doc);
    const conflictSet =
      dofInfo && dofInfo.conflictingConstraintIds.length > 0 ? new Set(dofInfo.conflictingConstraintIds) : null;
    ctx.save();
    ctx.font = BADGE_FONT_SANS;
    const cachedBadgeHits = getCachedConstraintBadges(doc, camera, width, height, toScreen, (txt) =>
      ctx.measureText(txt).width,
    );
    ctx.restore();
    drawConstraintBadges(ctx, doc, toScreen, camera.zoom, {
      conflictIds: conflictSet,
      precomputedHits: cachedBadgeHits,
    });
  }

  const drawSimpleEntity = (ent: CadEntity, overrideColor?: string) => {
    drawEntity(ctx, ent, doc, {
      toScreen,
      zoom: camera.zoom,
      theme: overlay.theme,
      selected: false,
      hovered: false,
      ghost: false,
      viewDiagWorld,
      modelHeightPx: height,
      parentColor: overrideColor,
      forceColor: overrideColor,
    });
  };

  if (overlay.compareOverlay) {
    const co = overlay.compareOverlay;
    // Objects from drawing B are drawn with B's block definitions (and layers), not with this drawing's.
    // Built once per compare result + drawing, not per frame. Only B's own blocks: a block deleted in B
    // must not fall back to this drawing's definition.
    let docB: CadDocument = doc;
    if (co.comparedBlocks) {
      const cached = compareDocBCache.get(co);
      if (cached && cached.doc === doc) docB = cached.docB;
      else {
        const layers = hideCompareOverlayLayers(co.comparedLayers ?? doc.layers, new Set(co.ignoredLayers));
        docB = { ...doc, blocks: co.shownBlocks ?? co.comparedBlocks, layers };
        compareDocBCache.set(co, { doc, docB });
      }
    }
    const drawEntityB = (ent: CadEntity, overrideColor?: string) => {
      drawEntity(ctx, ent, docB, {
        toScreen,
        zoom: camera.zoom,
        theme: overlay.theme,
        selected: false,
        hovered: false,
        ghost: false,
        viewDiagWorld,
        modelHeightPx: height,
        parentColor: overrideColor,
        forceColor: overrideColor,
      });
    };
    // This drawing's side: block parts on ignored layers are not highlighted (same rule as the comparison).
    let docA: CadDocument = doc;
    if (co.ignoredLayers && co.ignoredLayers.length > 0) {
      const cachedA = compareDocACache.get(co);
      if (cachedA && cachedA.doc === doc) docA = cachedA.docA;
      else {
        const ignored = new Set(co.ignoredLayers);
        docA = { ...hideBlockPartsOnLayers(doc, ignored), layers: hideCompareOverlayLayers(doc.layers, ignored) };
        compareDocACache.set(co, { doc, docA });
      }
    }
    const drawEntityA = docA === doc ? drawSimpleEntity : (ent: CadEntity, overrideColor?: string) => {
      drawEntity(ctx, ent, docA, {
        toScreen,
        zoom: camera.zoom,
        theme: overlay.theme,
        selected: false,
        hovered: false,
        ghost: false,
        viewDiagWorld,
        modelHeightPx: height,
        parentColor: overrideColor,
        forceColor: overrideColor,
      });
    };
    drawCompareOverlay(ctx, co.onlyInA, co.onlyInB, co.revClouds, toScreen, drawEntityA, co.moved ?? [], {
      drawEntityB,
      currentIsNewer: co.currentIsNewer,
      changed: co.changed,
      changeBoxes: co.changeBoxes,
      focusKey: co.focusKey,
    });
  }

  if (doc.traces && doc.traces.length > 0) {
    for (const tr of doc.traces) {
      if (tr.visible) {
        const isActiveTrace = tr.id === doc.activeTraceId;
        const showCanvasPill = isActiveTrace && !isActivePane;
        drawTraceBannerAndOverlay(ctx, tr, toScreen, width, height, drawSimpleEntity, showCanvasPill, isActiveTrace);
      }
    }
  }

  // AutoCAD UCS Icon (bottom-left, rotated with active UCS!)
  drawUcsIcon(ctx, 42, height - 42, isDark, doc.ucs?.rotation ?? 0);
}

function renderModelPaneOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: CameraState,
  doc: CadDocument,
  overlay: RenderOverlayState,
  isDark: boolean,
  isActivePane: boolean,
  localCursorScreen: Point2D | null,
  drawHoverHighlight: boolean,
): void {
  const toScreen = (p: Point2D) => worldToScreen(p, camera, width, height);
  const viewMinWorld = screenToWorld({ x: 0, y: height }, camera, width, height);
  const viewMaxWorld = screenToWorld({ x: width, y: 0 }, camera, width, height);
  const viewDiagWorld = Math.hypot(viewMaxWorld.x - viewMinWorld.x, viewMaxWorld.y - viewMinWorld.y);

  // 3b. Hovered entity highlight on overlay canvas (never triggers a full scene redraw!)
  if (drawHoverHighlight && isActivePane && overlay.hoveredId && !overlay.selectedIds.has(overlay.hoveredId)) {
    const hoveredEnt = getEntityById(doc, overlay.hoveredId);
    if (hoveredEnt && isEntityVisible(hoveredEnt, doc)) {
      if (hoveredEnt.type === 'insert' && isLargeDocumentForIndex(doc)) {
        const compiled = getDocumentSceneIndex(doc).compiledInserts.get(hoveredEnt.id);
        if (compiled) {
          const batcher = new StrokeBatcher(camera.x, camera.y, width * 0.5, height * 0.5, camera.zoom, doc, overlay.theme, false);
          drawCompiledInsertCulled(
            ctx,
            hoveredEnt,
            compiled,
            doc,
            {
              toScreen,
              zoom: camera.zoom,
              theme: overlay.theme,
              selected: false,
              hovered: true,
              ghost: false,
              viewDiagWorld,
              modelHeightPx: height,
            },
            batcher,
            viewMinWorld.x,
            viewMinWorld.y,
            viewMaxWorld.x,
            viewMaxWorld.y,
          );
          batcher.flushAll(ctx);
        }
      } else {
        drawEntity(ctx, hoveredEnt, doc, {
          toScreen,
          zoom: camera.zoom,
          theme: overlay.theme,
          selected: false,
          hovered: true,
          ghost: false,
          viewDiagWorld,
          modelHeightPx: height,
          highlightOnly: true,
        });
      }
    }
  }

  // 3c. Highlight entities belonging to hovered or selected constraint badge + focus ring on badge!
  // An explicitly selected rule (badge or Parameters row — Delete acts on it) is always marked on its objects, even
  // with symbols / DOF colours switched off; a mere hover only while the badges are shown.
  const badgesShown = doc.settings.showConstraints !== false;
  const focusConstraintId = overlay.selectedConstraintId ?? (isActivePane && badgesShown ? overlay.hoveredConstraintId : null);
  if (focusConstraintId && (doc.constraints?.length ?? 0) > 0) {
    const targetCon = doc.constraints!.find((c) => c.id === focusConstraintId);
    if (targetCon) {
      for (const eid of targetCon.entityIds) {
        const ent = getEntityById(doc, eid);
        if (!ent || !isEntityVisible(ent, doc)) continue;
        drawEntity(ctx, ent, doc, {
          toScreen,
          zoom: camera.zoom,
          theme: overlay.theme,
          selected: false,
          hovered: true,
          ghost: false,
          viewDiagWorld,
          modelHeightPx: height,
          parentColor: '#facc15',
        });
      }
      // Ring around the rule's badge — or around the "+N" pill that holds it. Only while badges are drawn.
      if (badgesShown) {
        ctx.save();
        ctx.font = BADGE_FONT_SANS;
        const badgeHits = getCachedConstraintBadges(doc, camera, width, height, toScreen, (txt) =>
          ctx.measureText(txt).width,
        );
        for (const bh of badgeHits) {
          const holds = bh.constraint.id === focusConstraintId || Boolean(bh.overflowCount && bh.overflowConstraintIds?.includes(focusConstraintId));
          if (!holds) continue;
          ctx.strokeStyle = overlay.selectedConstraintId === focusConstraintId ? '#facc15' : '#ffffff';
          ctx.lineWidth = 2;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.roundRect?.(bh.x - 2, bh.y - 2, bh.w + 4, bh.h + 4, (bh.h + 4) / 2);
          if (!ctx.roundRect) ctx.rect(bh.x - 2, bh.y - 2, bh.w + 4, bh.h + 4);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  // 3c. Wave 1A non-mutating UX inspection markers, highlights, and post-action flashes (PASS 2 only)
  if (overlay.uxOverlay && (overlay.uxOverlay.space ?? 'model') === 'model') {
    drawUxCanvasOverlay(
      ctx,
      doc,
      overlay.uxOverlay,
      toScreen,
      camera.zoom,
      overlay.theme,
      viewDiagWorld,
      width,
      height,
      'model',
      overlay.uxSafeInsets,
    );
  }

  // 3d. STRETCH / MSTRETCH live selection highlight & caught-vertex markers (PASS 2)
  if (overlay.stretchOverlay) {
    const so = overlay.stretchOverlay;
    if (so.liveEntityIds && so.liveEntityIds.size > 0) {
      const LIVE_CAP = 500;
      const bulk = so.liveEntityIds.size > 150;
      let drawn = 0;
      for (const liveId of so.liveEntityIds) {
        if (overlay.selectedIds.has(liveId)) continue;
        const ent = getEntityById(doc, liveId);
        if (!ent || !isEntityVisible(ent, doc)) continue;
        drawEntity(ctx, ent, doc, {
          toScreen,
          zoom: camera.zoom,
          theme: overlay.theme,
          selected: true,
          hovered: false,
          ghost: false,
          viewDiagWorld,
          modelHeightPx: height,
          bulkSelection: bulk,
          highlightOnly: true,
        });
        if (++drawn >= LIVE_CAP) break;
      }
    }
    for (const ent of so.extraEntities ?? []) {
      drawEntity(ctx, ent, doc, {
        toScreen,
        zoom: camera.zoom,
        theme: overlay.theme,
        selected: true,
        hovered: false,
        ghost: false,
        viewDiagWorld,
        modelHeightPx: height,
      });
    }
    if (so.vertices && so.vertices.length > 0) {
      ctx.save();
      ctx.fillStyle = isDark ? '#22c55e' : '#16a34a';
      ctx.strokeStyle = isDark ? '#ffffff' : '#0f172a';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([]);
      const sz = 7;
      for (let i = 0; i < so.vertices.length; i++) {
        const sp = toScreen(so.vertices[i]);
        ctx.fillRect(sp.x - sz * 0.5, sp.y - sz * 0.5, sz, sz);
        ctx.strokeRect(sp.x - sz * 0.5, sp.y - sz * 0.5, sz, sz);
      }
      ctx.restore();
    }
  }

  if (overlay.curveEdit && isActivePane) {
    const { piece, stop } = overlay.curveEdit;
    const accent = stop ? (isDark ? '#34e6be' : '#007a61') : (isDark ? '#ff5757' : '#cb1515');
    drawEntity(ctx, piece, doc, {
      toScreen, zoom: camera.zoom, theme: overlay.theme, selected: false, hovered: false,
      ghost: true, editStroke: accent, viewDiagWorld, modelHeightPx: height,
    });
    if (stop) {
      const p = toScreen(stop);
      ctx.save();
      ctx.setLineDash([]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = accent;
      ctx.fillStyle = isDark ? '#101820' : '#fff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      ctx.restore();
    }
  }

  // 4. Ghost Preview Entities (during active Draw / Modify command)
  const ghostDoc = overlay.previewDimStyles ? {...doc, ...overlay.previewDimStyles} : doc;
  for (const ghost of overlay.previewEntities) {
    const controlPoints = overlay.activeCommand === 'SPLINECV' && ghost.type === 'spline' ? ghost.points : null;
    if (controlPoints && controlPoints.length > 1) {
      ctx.save();
      ctx.strokeStyle = isDark ? '#fbbf24' : '#92400e';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      for (let i = 0; i < controlPoints.length; i++) {
        const p = toScreen(controlPoints[i]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.restore();
    }
    drawEntity(ctx, ghost, ghostDoc, {
      toScreen,
      zoom: camera.zoom,
      theme: overlay.theme,
      selected: false,
      hovered: false,
      ghost: true,
      referenceDirection: overlay.referenceDirection,
      // Simplify Curves: the new line must stand out from the jagged old line it lies on.
      solidGhost: (ghost.type === 'line' && overlay.activeGrip?.entityId === ghost.id &&
        (overlay.activeGrip.gripId === 'p1' || overlay.activeGrip.gripId === 'p2')) ||
        controlPoints !== null || overlay.activeCommand === 'SIMPLIFYCURVES' || (overlay.activeCommand === 'ELLIPSEARC' && ghost.type === 'ellipse' && ghost.startAngle !== undefined && ghost.endAngle !== undefined),
      viewDiagWorld,
      modelHeightPx: height,
    });
    if (overlay.activeCommand === 'DIMANGULAR' && ghost.type === 'dimension' && ghost.dimType === 'angular' && overlay.cursorWorld) {
      const g = dimensionDisplayGeometry(ghost, ghostDoc);
      const ds = resolveDimStyle(ghost, ghostDoc);
      const th = ds.textHeight * (ghost.dimScale ?? ds.scale ?? 1);
      const tp = toScreen(computeDimensionTextPos(g, th));
      const cp = toScreen(overlay.cursorWorld);
      const offScreen = tp.x < 36 || tp.x > width - 36 || tp.y < 24 || tp.y > height - 24;
      if (offScreen || Math.hypot(tp.x - cp.x, tp.y - cp.y) > 110) {
        const isReflex = g.value > 180 + 1e-3;
        ctx.save();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.font = `600 12px ${CAD_SANS}`;
        const tw = ctx.measureText(g.label).width;
        const padX = 7;
        const boxW = tw + padX * 2;
        const boxH = 22;
        const bx = Math.min(Math.max(8, cp.x + 16), Math.max(8, width - boxW - 8));
        const by = Math.min(Math.max(8, cp.y - boxH - 12), Math.max(8, height - boxH - 8));
        ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.94)' : 'rgba(255, 255, 255, 0.96)';
        ctx.strokeStyle = isReflex ? (isDark ? '#fbbf24' : '#d97706') : (isDark ? '#38bdf8' : '#0284c7');
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(bx, by, boxW, boxH, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isReflex ? (isDark ? '#fde68a' : '#92400e') : (isDark ? '#e0f2fe' : '#0369a1');
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(g.label, bx + boxW * 0.5, by + boxH * 0.5 + 0.5);
        ctx.restore();
      }
    }
    if (overlay.activeCommand === 'PLACEBLOCK' && ghost.type === 'insert') {
      // The snapped insertion point can be outside the block's visible geometry.
      const anchor = toScreen(ghost.position);
      ctx.save();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, 10, 0, Math.PI * 2);
      ctx.strokeStyle = isDark ? '#111827' : '#fff';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = isDark ? '#fbbf24' : '#92400e';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
    if (controlPoints) {
      ctx.save();
      ctx.fillStyle = isDark ? '#fbbf24' : '#92400e';
      // The final point follows the cursor; mark only the points already placed.
      for (let i = 0; i < controlPoints.length - 1; i++) {
        const p = toScreen(controlPoints[i]);
        ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
      }
      ctx.restore();
    }
  }

  // 4b. Live Inferred Constraint Badges & Alignment Guides while drawing (CONSTRAINTINFER)
  if (isActivePane && overlay.inferredConstraints && overlay.inferredConstraints.length > 0) {
    drawInferredConstraintOverlay(ctx, overlay.inferredConstraints, toScreen, width, height);
  }

  // 5. Rubber-band guide segments
  for (const rb of overlay.rubberBands) {
    const a = toScreen(rb.p1);
    const b = toScreen(rb.p2);
    ctx.save();
    ctx.strokeStyle = rb.color ?? '#38bdf8';
    ctx.lineWidth = 1.25;
    if (rb.dashed !== false) ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  // 6. Polar / Ortho / OTrack / Extension / Parallel / Isoplane Guide Rays
  const guides = overlay.referenceAngleRad !== undefined && overlay.basePoint && doc.settings.polar
    ? [{ origin: overlay.basePoint, angleRad: overlay.referenceAngleRad }]
    : overlay.snap?.guides;
  if (isActivePane && guides?.length) {
    ctx.save();
    // Keep both strokes centred on the actual direction. The dark keyline
    // separates the green dashes from a coincident cyan reference preview.
    const polarReference = overlay.referenceDirection && (overlay.referenceAngleRad !== undefined || overlay.snap?.kind === 'polar');
    ctx.setLineDash(polarReference ? [9, 6] : [5, 5]);
    const far = Math.max(width, height) * 2;
    for (const g of guides) {
      const o = toScreen(g.origin);
      const dx = Math.cos(g.angleRad) * far;
      const dy = -Math.sin(g.angleRad) * far;
      ctx.beginPath();
      ctx.moveTo(o.x - dx, o.y - dy);
      ctx.lineTo(o.x + dx, o.y + dy);
      if (polarReference) {
        ctx.strokeStyle = isDark ? '#052e16' : '#dcfce7';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.strokeStyle = polarReference && !isDark ? '#166534' : '#4ade80';
      ctx.lineWidth = polarReference ? 1.75 : 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 7. Interactive Blue Grips & Cyan Dynamic Block Grips on Selected Entities
  if (overlay.selectedIds.size > 0 && overlay.selectedIds.size <= 40 && !overlay.activeCommand) {
    for (const selId of overlay.selectedIds) {
      const e = getEntityById(doc, selId);
      // A selected object on a locked layer gets no grips: they could not be used (laast-lag-besked-01).
      if (!e || isEntityLocked(e, doc)) continue;
      const grips = getEntityGrips(e, doc);
      for (const g of grips) {
        const sp = toScreen(g.point);
        const isActive =
          overlay.activeGrip?.entityId === g.entityId && overlay.activeGrip?.gripId === g.gripId;
        const isHov =
          isActivePane && overlay.hoveredGrip?.entityId === g.entityId && overlay.hoveredGrip?.gripId === g.gripId;
        const sz = isActive || isHov ? 9 : 7;
        ctx.save();
        ctx.fillStyle = isActive ? '#ef4444' : isHov ? '#f59e0b' : '#0ea5e9';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.fillRect(sp.x - sz * 0.5, sp.y - sz * 0.5, sz, sz);
        ctx.strokeRect(sp.x - sz * 0.5, sp.y - sz * 0.5, sz, sz);
        ctx.restore();
      }
      if (e.type === 'insert') {
        const dynGrips = getDynamicBlockGrips(e, doc);
        if (dynGrips.length > 0) {
          const label = overlay.gripLabel;
          drawDynamicBlockGrips(ctx, label ? dynGrips.map((g) => ({ ...g, label: label(g.label) })) : dynGrips, toScreen);
        }
      }
    }
  }

  if (isActivePane && overlay.quickMeasure) {
    drawQuickMeasureOverlay(
      ctx,
      overlay.quickMeasure,
      toScreen,
      doc.settings.precision,
      doc.settings.units,
      trUi('Area', overlay.uiLang ?? 'en', 'option'),
    );
  }

  if (isActivePane && overlay.lassoOrFence && overlay.lassoOrFence.points.length >= 2) {
    drawSelectionLassoOrFence(ctx, overlay.lassoOrFence.points, overlay.lassoOrFence.mode, toScreen);
  }

  // 8. Window / Crossing Selection Box
  if (isActivePane && overlay.selectionBox) {
    const a = toScreen(overlay.selectionBox.startWorld);
    const b = toScreen(overlay.selectionBox.endWorld);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    ctx.save();
    if (overlay.selectionBox.crossing) {
      ctx.fillStyle = 'rgba(74, 222, 128, 0.14)';
      ctx.strokeStyle = '#4ade80';
      ctx.setLineDash([6, 4]);
    } else {
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.strokeStyle = '#38bdf8';
      ctx.setLineDash([]);
    }
    ctx.lineWidth = 1.25;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  // 9. Neon-Green OSNAP Marker + Tooltip
  if (isActivePane && overlay.snap && overlay.snap.kind && overlay.snap.kind !== 'grid') {
    const sp = toScreen(overlay.snap.point);
    drawOsnapMarker(ctx, sp, overlay.snap.kind, overlay.snapLabel ?? overlay.snap.label, width, height);
  }

  // 11. Full CAD Crosshair + Pickbox + Dynamic Input HUD
  if (isActivePane && overlay.showCrosshair && localCursorScreen) {
    const cs = overlay.snap ? toScreen(overlay.snap.point) : localCursorScreen;
    drawCrosshair(ctx, cs, width, height, !overlay.activeCommand, isDark);
    if (doc.settings.dynInput && !overlay.suppressCanvasDynHud && overlay.basePoint && overlay.cursorWorld) {
      const targetPt = overlay.snap ? overlay.snap.point : overlay.cursorWorld;
      drawDynamicInputHud(ctx, cs, overlay.basePoint, targetPt, doc.settings.precision, isDark, width, height);
    }
  }
  if (isActivePane && overlay.typedPoint) drawTypedPoint(ctx, toScreen(overlay.typedPoint), width, height);
}

/** Intersect the ray from the pane centre with an inset rectangle. Keep the camera untouched. */
export function typedPointMarker(p: Point2D, width: number, height: number) {
  if (p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height) return { ...p, angle: null };
  const x = width / 2, y = height / 2;
  const dx = p.x - x, dy = p.y - y;
  const t = 1 / Math.max(Math.abs(dx) / Math.max(1, x - 14), Math.abs(dy) / Math.max(1, y - 14));
  return { x: x + t * dx, y: y + t * dy, angle: Math.atan2(dy, dx) };
}

function drawTypedPoint(ctx: CanvasRenderingContext2D, p: Point2D, width: number, height: number) {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  const marker = typedPointMarker(p, width, height);
  ctx.save();
  ctx.translate(marker.x, marker.y);
  ctx.setLineDash([]);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (marker.angle === null) {
    ctx.arc(0, 0, 6, 0, Math.PI * 2);
  } else {
    ctx.rotate(marker.angle);
    ctx.moveTo(9, 0);
    ctx.lineTo(-7, -7);
    ctx.lineTo(-4, 0);
    ctx.lineTo(-7, 7);
    ctx.closePath();
  }
  ctx.strokeStyle = '#172033';
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.strokeStyle = ctx.fillStyle = '#ffcb47';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  if (marker.angle === null) {
    ctx.beginPath();
    ctx.arc(0, 0, 2, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  isDark: boolean,
  camOverride?: CameraState,
): void {
  const camera = camOverride ?? doc.camera;
  if (!Number.isFinite(camera.zoom) || camera.zoom <= 1e-12 || camera.zoom > 1e12) return;
  if (!Number.isFinite(camera.x) || !Number.isFinite(camera.y)) return;
  const rawSpacing = doc.settings.gridSpacing;
  if (!Number.isFinite(rawSpacing) || rawSpacing <= 0) return;
  let step = Math.max(1e-4, Math.min(1e9, rawSpacing));
  const rawMajor = doc.settings.gridMajorEvery;
  const majorEvery = Number.isFinite(rawMajor) && rawMajor >= 2 && rawMajor <= 1000 ? Math.round(rawMajor) : 5;

  // Adaptive zoom step so minor grid stays between 12px and 80px (bounded iterations against extreme inputs)
  let pxStep = step * camera.zoom;
  let iter = 0;
  while (pxStep < 12 && iter++ < 64 && Number.isFinite(step) && step < 1e12) {
    step *= majorEvery;
    pxStep = step * camera.zoom;
  }
  iter = 0;
  while (pxStep > 90 && iter++ < 64 && Number.isFinite(step) && step > 1e-12) {
    step /= majorEvery;
    pxStep = step * camera.zoom;
  }
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(pxStep) || pxStep <= 0) return;

  const minW = screenToWorld({ x: 0, y: height }, camera, width, height);
  const maxW = screenToWorld({ x: width, y: 0 }, camera, width, height);

  const startX = Math.floor(minW.x / step);
  const endX = Math.ceil(maxW.x / step);
  const startY = Math.floor(minW.y / step);
  const endY = Math.ceil(maxW.y / step);

  // Guard against IEEE-754 integer precision loss (|ix| >= 2^53 where ix++ never advances!) and extreme cameras
  if (
    !Number.isFinite(startX) ||
    !Number.isFinite(endX) ||
    !Number.isFinite(startY) ||
    !Number.isFinite(endY) ||
    Math.abs(startX) > 1e14 ||
    Math.abs(endX) > 1e14 ||
    Math.abs(startY) > 1e14 ||
    Math.abs(endY) > 1e14 ||
    endX - startX > 300 ||
    endY - startY > 300
  ) {
    return;
  }

  const minorColor = isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.07)';
  const majorColor = isDark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(15, 23, 42, 0.16)';

  ctx.save();
  ctx.lineWidth = 1;

  // Minor lines
  ctx.strokeStyle = minorColor;
  ctx.beginPath();
  for (let ix = startX; ix <= endX; ix++) {
    if (ix % majorEvery === 0) continue;
    const sx = Math.round(worldToScreen({ x: ix * step, y: 0 }, camera, width, height).x) + 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
  }
  for (let iy = startY; iy <= endY; iy++) {
    if (iy % majorEvery === 0) continue;
    const sy = Math.round(worldToScreen({ x: 0, y: iy * step }, camera, width, height).y) + 0.5;
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();

  // Major lines
  ctx.strokeStyle = majorColor;
  ctx.beginPath();
  for (let ix = startX; ix <= endX; ix++) {
    if (ix % majorEvery !== 0) continue;
    const sx = Math.round(worldToScreen({ x: ix * step, y: 0 }, camera, width, height).x) + 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
  }
  for (let iy = startY; iy <= endY; iy++) {
    if (iy % majorEvery !== 0) continue;
    const sy = Math.round(worldToScreen({ x: 0, y: iy * step }, camera, width, height).y) + 0.5;
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();
  ctx.restore();
}

function drawOriginAxes(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: CameraState,
  isDark: boolean,
  ucs?: { origin: Point2D; rotation: number },
): void {
  const origin = ucs?.origin ?? { x: 0, y: 0 };
  const rot = ucs?.rotation ?? 0;
  const o = worldToScreen(origin, camera, width, height);
  const far = Math.max(width, height) * 2;
  ctx.save();
  ctx.lineWidth = 1;

  // X Axis (Red)
  ctx.strokeStyle = isDark ? 'rgba(239, 68, 68, 0.45)' : 'rgba(220, 38, 38, 0.35)';
  ctx.beginPath();
  ctx.moveTo(o.x - Math.cos(rot) * far, o.y + Math.sin(rot) * far);
  ctx.lineTo(o.x + Math.cos(rot) * far, o.y - Math.sin(rot) * far);
  ctx.stroke();

  // Y Axis (Green)
  ctx.strokeStyle = isDark ? 'rgba(34, 197, 94, 0.45)' : 'rgba(22, 163, 74, 0.35)';
  ctx.beginPath();
  ctx.moveTo(o.x + Math.sin(rot) * far, o.y + Math.cos(rot) * far);
  ctx.lineTo(o.x - Math.sin(rot) * far, o.y - Math.cos(rot) * far);
  ctx.stroke();
  ctx.restore();
}

function drawUcsIcon(ctx: CanvasRenderingContext2D, x: number, y: number, isDark: boolean, rotRad = 0): void {
  const len = 28;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-rotRad);
  ctx.lineWidth = 1.6;
  ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Consolas, monospace';

  // X axis (red)
  ctx.strokeStyle = '#ef4444';
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(len, 0);
  ctx.stroke();
  ctx.fillText('X', len + 4, 3);

  // Y axis (green)
  ctx.strokeStyle = '#22c55e';
  ctx.fillStyle = '#22c55e';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -len);
  ctx.stroke();
  ctx.fillText('Y', -3, -len - 5);

  // Origin square
  ctx.strokeStyle = isDark ? '#94a3b8' : '#475569';
  ctx.strokeRect(-3.5, -3.5, 7, 7);
  ctx.restore();
}

/**
 * XCLIP › Frame (blok-beskaering-01): the clip boundary of each clipped block, Xref and image in model space, dashed,
 * on screen only (plot, PDF and SVG never draw it).
 */
function drawClipFrames(ctx: CanvasRenderingContext2D, doc: CadDocument, toScreen: (p: Point2D) => Point2D, isDark: boolean): void {
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = isDark ? 'rgba(125, 211, 252, 0.9)' : 'rgba(2, 132, 199, 0.9)';
  for (const e of doc.entities) {
    if ((e.type !== 'insert' && e.type !== 'xref' && e.type !== 'image') || !e.clipPolygon || e.clipPolygon.length < 3) continue;
    if (!isEntityVisible(e, doc)) continue;
    ctx.beginPath();
    e.clipPolygon.forEach((p, i) => {
      const q = toScreen(p);
      if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
    });
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

interface DrawCtx {
  toScreen: (p: Point2D) => Point2D;
  zoom: number;
  theme: 'dark' | 'light';
  selected: boolean;
  hovered: boolean;
  ghost: boolean;
  /** Model Space on screen: raster images are dimmed so lines drawn over them stay visible (never in plot/PDF). */
  screenImageDim?: boolean;
  /** A highlight on the overlay canvas: a raster image draws only its frame, so it never covers the lines below. */
  highlightOnly?: boolean;
  solidGhost?: boolean;
  editStroke?: string;
  referenceDirection?: boolean;
  viewDiagWorld: number;
  monochrome?: boolean;
  /** Sheet plot rules (auto-darken, monochrome/grayscale, CTB/STB) shared with vector PDF export. */
  plotCtx?: SheetPlotColorContext;
  /** Screen pixels per paper millimetre in Paper Space / Plot Preview (scales CTB/STB pen widths). */
  paperPxPerMm?: number;
  parentColor?: string;
  parentIsColor7?: boolean;
  /** Overlay colour forced onto the object and every nested block child (DWG Compare red/green/blue). */
  forceColor?: string;
  isPaperSpace?: boolean;
  /** True only for entities placed directly on a paper layout (`layout.paperEntities`), never enlarged by model `annotativeScale`. */
  paperSpaceEntity?: boolean;
  /** Space where the entity (or its containing INSERT) stands for dynamic FIELD evaluation (`'model'` when omitted). */
  fieldSpace?: FieldEvalContext['space'];
  /** Where linetypes are drawn (sheet viewport, plotted sheet, sheet objects); model space when missing. */
  linetypeSpace?: LinetypeSpace;
  /**
   * Drawn as on paper (plot preview, sheet tab): point marks take their printed size, as in the PDF.
   * `windowHeightMm` is the height of the model area, viewport or sheet the point is printed in.
   */
  pointPlot?: { pxPerMm: number; windowHeightMm: number; fit?: boolean };
  modelHeightPx?: number;
  /**
   * The selection is large (`BULK_SELECTION_DRAW_THRESHOLD`+ objects, e.g. Ctrl+A on a huge drawing):
   * selected objects are highlighted in batched strokes without the per-object glow and spline
   * control polygons, which otherwise cost seconds to minutes per frame.
   */
  bulkSelection?: boolean;
}

/** Selection highlight colour (matches `drawEntity`). */
const SELECTED_STROKE_COLOR = '#60a5fa';
const wireLabelIds = new WeakMap<NonNullable<CadDocument['wireNets']>, Set<string>>();

function isWireLabel(doc: CadDocument, id: string): boolean {
  const nets = doc.wireNets;
  if (!nets?.length) return false;
  let labels = wireLabelIds.get(nets);
  if (!labels) {
    labels = new Set<string>();
    for (const net of nets) if (net.labelEntityId) labels.add(net.labelEntityId);
    wireLabelIds.set(nets, labels);
  }
  return labels.has(id);
}
/** Extra stroke width of a batched selection highlight (`drawEntity` widens selected strokes by ~1.1 px). */
const SELECTED_WIDTH_BOOST = 1.1;
/** From this many selected objects on, selection highlighting switches to the batched bulk style. */
export const BULK_SELECTION_DRAW_THRESHOLD = 2000;

/** FR-019 DOF colours: red = over-defined, green = fully defined, light blue = can still move. */
function dofStatusColor(status: 'under' | 'full' | 'over' | undefined): string | undefined {
  return status === 'over' ? '#ef4444' : status === 'full' ? '#22c55e' : status === 'under' ? '#38bdf8' : undefined;
}

function getCachedDof(doc: CadDocument): ParametricDofAnalysis | null {
  if (doc.settings.showConstraints === false || !doc.constraints || doc.constraints.length === 0) return null;
  return getCachedParametricDof(doc);
}

// The screen-only marker follows the live rule. Printed and exported labels remain purely numeric.
const drivingDimensionIds = new WeakMap<NonNullable<CadDocument['constraints']>, Set<string>>();
function isDrivingDimension(doc: CadDocument, id: string): boolean {
  const rules = doc.constraints;
  if (!rules?.length) return false;
  let ids = drivingDimensionIds.get(rules);
  if (!ids) {
    ids = new Set();
    for (const rule of rules) if (rule.dimensionId) ids.add(rule.dimensionId);
    drivingDimensionIds.set(rules, ids);
  }
  return ids.has(id);
}

type LabelRowMetrics = { width: number; left: number; right: number; ascent: number; descent: number };

// Ink extent of one dimension label row around its centred origin. Rows with ⌒
// are laid out as font runs plus a vector glyph (see drawDimLabelRow).
function measureDimLabelRow(ctx: CanvasRenderingContext2D, row: string, fontSize: number): LabelRowMetrics {
  if (!row.includes(ARC_LENGTH_SYMBOL)) {
    const m = ctx.measureText(row);
    return {
      width: m.width,
      left: Math.max(m.width / 2, m.actualBoundingBoxLeft ?? 0),
      right: Math.max(m.width / 2, m.actualBoundingBoxRight ?? 0),
      ascent: m.actualBoundingBoxAscent ?? fontSize,
      descent: m.actualBoundingBoxDescent ?? fontSize * 0.25,
    };
  }
  const align = ctx.textAlign;
  ctx.textAlign = 'left';
  const runs = splitArcSymbolRuns(row).map(run => {
    if (run.kind === 'arcSymbol') return { run, advance: ARC_SYMBOL_ADVANCE_EM * fontSize, m: null };
    const m = ctx.measureText(run.text);
    return { run, advance: m.width, m };
  });
  ctx.textAlign = align;
  const width = runs.reduce((sum, r) => sum + r.advance, 0);
  let x = -width / 2;
  let left = width / 2;
  let right = width / 2;
  let ascent = ARC_SYMBOL_ASCENT_EM * fontSize;
  let descent = 0;
  for (const { advance, m } of runs) {
    if (m) {
      left = Math.max(left, -(x - (m.actualBoundingBoxLeft ?? 0)));
      right = Math.max(right, x + Math.max(advance, m.actualBoundingBoxRight ?? 0));
      ascent = Math.max(ascent, m.actualBoundingBoxAscent ?? fontSize);
      descent = Math.max(descent, m.actualBoundingBoxDescent ?? fontSize * 0.25);
    }
    x += advance;
  }
  return { width, left, right, ascent, descent };
}

// Draw one centred label row at (0, y). ⌒ is stroked instead of taken from a
// font, so a platform without the glyph never shows an empty box.
function drawDimLabelRow(ctx: CanvasRenderingContext2D, row: string, y: number, fontSize: number): void {
  fillTextWithArcSymbol(ctx, row, 0, y, fontSize, 'center');
}

// fillText on an alphabetic baseline, but with ⌒ drawn as a stroke. Used for
// dimension rows and for TEXT entities (a DIMARC label reopened from DXF/DWG).
function fillTextWithArcSymbol(
  ctx: CanvasRenderingContext2D,
  row: string,
  x0: number,
  y: number,
  fontSize: number,
  align: 'left' | 'center' | 'right',
): void {
  if (!row.includes(ARC_LENGTH_SYMBOL)) {
    ctx.fillText(row, x0, y);
    return;
  }
  ctx.save();
  ctx.textAlign = 'left';
  const runs = splitArcSymbolRuns(row).map(run =>
    ({ run, advance: run.kind === 'arcSymbol' ? ARC_SYMBOL_ADVANCE_EM * fontSize : ctx.measureText(run.text).width }));
  const total = runs.reduce((sum, r) => sum + r.advance, 0);
  let x = x0 - (align === 'center' ? total / 2 : align === 'right' ? total : 0);
  const { cx, cy, radius } = ARC_SYMBOL_ARC_EM;
  for (const { run, advance } of runs) {
    if (run.kind === 'text') ctx.fillText(run.text, x, y);
    else {
      ctx.beginPath();
      // Upper semicircle in y-down canvas coordinates: angle PI (left) clockwise through -PI/2 (top) to 0 (right).
      ctx.arc(x + cx * fontSize, y - cy * fontSize, radius * fontSize, Math.PI, 0, false);
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = Math.max(1, ARC_SYMBOL_STROKE_EM * fontSize);
      ctx.lineCap = 'round';
      ctx.setLineDash([]);
      ctx.stroke();
    }
    x += advance;
  }
  ctx.restore();
}

// DIMARC uses a horizontal label even on a diagonal radius. Exclude its ink
// from this stroke only, without painting over the grid or other entities.
function clipArcLengthLabel(
  ctx: CanvasRenderingContext2D, center: Point2D, extent: number, baseline: Point2D,
  lines: string[], fontSize: number, lineStep: number,
): void {
  let left = 0;
  let right = 0;
  let ascent = 0;
  let descent = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const m = measureDimLabelRow(ctx, lines[i], fontSize);
    const above = (lines.length - 1 - i) * lineStep;
    left = Math.max(left, m.left);
    right = Math.max(right, m.right);
    ascent = Math.max(ascent, above + m.ascent);
    descent = Math.max(descent, m.descent - above);
  }
  const gap = Math.max(2, fontSize * 0.12);
  ctx.beginPath();
  ctx.rect(center.x - extent, center.y - extent, 2 * extent, 2 * extent);
  ctx.rect(baseline.x - left - gap, baseline.y - ascent - gap,
    left + right + 2 * gap, ascent + descent + 2 * gap);
  ctx.clip('evenodd');
}

/**
 * Stroke a path traced in screen px. A configured fill uses the path as traced (unchanged); the stroke goes through
 * ScreenPath, so a part far off screen at a high zoom is clipped in 64-bit numbers instead of moving or vanishing.
 * Inside the guard both are the same calls as before.
 */
function strokeWithFill(ctx: CanvasRenderingContext2D, fill: (() => void) | null, trace: (sink: PathSink) => void): void {
  if (fill) {
    ctx.beginPath();
    trace(ctx);
    fill();
  }
  ctx.beginPath();
  trace(new ScreenPath(ctx));
  ctx.stroke();
}

function drawEntity(
  ctx: CanvasRenderingContext2D,
  entity: CadEntity,
  doc: CadDocument,
  dc: DrawCtx,
  depth = 0,
): void {
  if (depth > MAX_BLOCK_RECURSION_DEPTH) return;
  const { toScreen, zoom } = dc;
  // FR-015: Resolve named Section / Graphic Style if assigned on entity
  const secStyle = entity.sectionStyleId
    ? doc.sectionStyles?.find((s) => s.id === entity.sectionStyleId || s.name === entity.sectionStyleId)
    : undefined;
  const rawOwnColor = secStyle?.strokeColor ?? resolveEntityColor(entity, doc, 'dark', dc.parentColor);
  const ownIsColor7 = !secStyle?.strokeColor && isAdaptiveColor7(entity, doc, dc.parentColor, dc.parentIsColor7);
  const rawLwMm = secStyle?.lineweight ?? resolveEntityLineweight(entity, doc);
  const plotResolved = dc.plotCtx
    ? resolvePlotEntityColorAndWeight(entity, doc, dc.plotCtx, rawOwnColor, rawLwMm, dc.parentColor, dc.parentIsColor7)
    : null;
  const ownColor = plotResolved
    ? rawOwnColor
    : (secStyle?.strokeColor ?? entityColor(entity, doc, dc.theme, dc.parentColor));
  const rawColor = plotResolved
    ? plotResolved.color
    : (secStyle?.strokeColor ?? inkOf(ownColor, dc.theme));
  // FR-019: Color-code constrained entities by parametric DOF status when showConstraints is enabled
  const dofReport = !dc.ghost && !dc.selected && !dc.monochrome ? getCachedDof(doc)?.entities[entity.id] : undefined;
  const dofColor = dofStatusColor(dofReport?.status);
  const color = dc.ghost
    ? '#38bdf8'
    : dc.selected
      ? '#60a5fa'
      : dc.forceColor
        ? dc.forceColor
        : plotResolved
          ? plotResolved.color
          : dc.monochrome
            ? '#111827'
            : dofColor ?? rawColor;

  const lt = resolveEntityLinetype(entity, doc);
  const lwMm = plotResolved ? plotResolved.lineweight : rawLwMm;
  const baseWidth = dc.plotCtx
    ? Math.max(0.7, lwMm * Math.max(dc.paperPxPerMm ?? 0, 5.4))
    : doc.settings.showLineweights
      ? Math.max(1, lwMm * 4.5)
      : 1.35;
  const strokeWidth = dc.selected ? Math.max(baseWidth + 1.1, 2.3) : dc.hovered ? baseWidth + 0.9 : baseWidth;

  const dashes = entityLinetypeDashes(entity, doc, lt);
  ctx.save();
  const layerObj = getLayerMap(doc).get(entity.layer.toLowerCase());
  if (dc.plotCtx) {
    ctx.globalAlpha *= resolvePlotEntityAlpha(entity, layerObj?.transparency, dc.plotCtx.pdfA);
  } else {
    const effTransparency = entity.transparency ?? layerObj?.transparency ?? 0;
    if (!dc.ghost && !dc.selected && effTransparency > 0) {
      ctx.globalAlpha *= Math.max(0.08, 1 - effTransparency);
    }
    if (!dc.ghost && !dc.selected && isEntityLocked(entity, doc)) {
      ctx.globalAlpha *= 0.52; // AutoCAD locked-layer visual fade!
    }
  }
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (dc.ghost) {
    if (dc.editStroke) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = dc.editStroke;
      ctx.lineWidth = Math.max(4, strokeWidth);
      ctx.setLineDash([9, 5]);
    } else if (dc.referenceDirection) {
      // Keep the result distinct from the dashed selection and the thin polar ray.
      ctx.globalAlpha = 1;
      ctx.strokeStyle = dc.theme === 'light' ? '#0369a1' : '#38bdf8';
      // Leave two pixels of cyan on each side of the 3px polar keyline,
      // even when a vertical preview straddles two device pixels.
      ctx.lineWidth = Math.max(entity.type === 'line' ? 7 : 3.5, strokeWidth);
      ctx.setLineDash([]);
    } else if (dc.solidGhost) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = dc.theme === 'light' ? '#0369a1' : '#7dd3fc';
      ctx.lineWidth = Math.max(2.4, strokeWidth);
      ctx.setLineDash([]);
    } else {
      ctx.globalAlpha = 0.78;
      ctx.setLineDash([6, 4]);
    }
  } else if (dc.selected) {
    ctx.setLineDash([7, 4]);
    if (!dc.bulkSelection) {
      ctx.shadowColor = 'rgba(56, 189, 248, 0.45)';
      ctx.shadowBlur = 4;
    }
  } else if (dashes.length > 0) {
    // linjetype-skala-02: the printed pattern relative to the geometry; too fine to show → a full line.
    const unitPx = linetypeUnitLength(doc, dc.linetypeSpace ?? MODEL_LINETYPE_SPACE) * entityLinetypeFactor(entity, doc.settings) * zoom;
    ctx.setLineDash(screenDashes(dashes, unitPx));
  } else {
    ctx.setLineDash([]);
  }

  const plotSecFill = dc.plotCtx ? resolvePlotSectionFillPaint(secStyle, dc.plotCtx) : null;
  const fillSectionPathIfConfigured = () => {
    if (dc.ghost || dc.monochrome) return;
    if (dc.plotCtx) {
      if (!plotSecFill) return;
      ctx.save();
      ctx.fillStyle = plotSecFill.color;
      if (plotSecFill.alpha < 0.999) ctx.globalAlpha = plotSecFill.alpha;
      ctx.fill();
      ctx.restore();
      return;
    }
    if (!secStyle?.fillColor) return;
    const op = secStyle.fillOpacity ?? 1;
    if (op <= 1e-4) return;
    ctx.save();
    ctx.fillStyle = secStyle.fillColor;
    ctx.globalAlpha *= Math.max(0, Math.min(1, op));
    ctx.fill();
    ctx.restore();
  };
  const sectionFill = !dc.ghost && !dc.monochrome && (dc.plotCtx ? Boolean(plotSecFill) : Boolean(secStyle?.fillColor))
    ? () => fillSectionPathIfConfigured()
    : null;

  switch (entity.type) {
    case 'line': {
      const a = toScreen(entity.p1);
      const b = toScreen(entity.p2);
      ctx.beginPath();
      const path = new ScreenPath(ctx);
      path.moveTo(a.x, a.y);
      path.lineTo(b.x, b.y);
      ctx.stroke();
      break;
    }

    case 'polyline': {
      const pieces = getCachedPolylinePieces(entity);
      if (pieces.length === 0) break;
      if (!dc.editStroke && polylineHasVertexWidths(entity)) {
        // Start and end width per segment (PLINE Width): filled outlines, a hairline where a segment has none.
        const { bands, hairlines } = polylineWidthBands(entity);
        ctx.save();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.setLineDash([]);
        const fillBand = () => ctx.fill();
        for (const band of bands) {
          strokeWithFill(ctx, fillBand, (sink) => {
            const p0 = toScreen(band[0]);
            sink.moveTo(p0.x, p0.y);
            for (let k = 1; k < band.length; k++) {
              const pk = toScreen(band[k]);
              sink.lineTo(pk.x, pk.y);
            }
            sink.closePath();
          });
        }
        ctx.restore();
        for (const [a, b, bulge] of hairlines) {
          ctx.beginPath();
          const path = new ScreenPath(ctx);
          const s0 = toScreen(a);
          path.moveTo(s0.x, s0.y);
          const arc = Math.abs(bulge) > 1e-9 ? bulgeToArc(a, b, bulge) : null;
          if (arc) {
            const c = toScreen(arc.center);
            path.arc(c.x, c.y, arc.radius * zoom, -arc.startAngle, -arc.endAngle, !arc.clockwise);
          } else {
            const s1 = toScreen(b);
            path.lineTo(s1.x, s1.y);
          }
          ctx.stroke();
        }
        break;
      }
      if (!dc.editStroke && entity.width && entity.width > 0) {
        ctx.lineWidth = Math.max(strokeWidth, entity.width * zoom);
      }
      const trace = (sink: PathSink) => {
        const first = toScreen(pieces[0].p1);
        sink.moveTo(first.x, first.y);
        for (const pc of pieces) {
          if (pc.kind === 'line') {
            const p2 = toScreen(pc.p2);
            sink.lineTo(p2.x, p2.y);
          } else {
            // Exact at any zoom; the arc starts where the previous piece ended, so the path stays continuous.
            const c = toScreen(pc.arc.center);
            sink.arc(c.x, c.y, pc.arc.radius * zoom, -pc.arc.startAngle, -pc.arc.endAngle, !pc.arc.clockwise);
          }
        }
        if (entity.closed) sink.closePath();
      };
      strokeWithFill(ctx, entity.closed ? sectionFill : null, trace);
      break;
    }

    case 'circle': {
      const c = toScreen(entity.center);
      const r = entity.radius * zoom;
      if (r < 0.3) break;
      strokeWithFill(ctx, sectionFill, (sink) => sink.arc(c.x, c.y, r, 0, Math.PI * 2));
      break;
    }

    case 'arc': {
      const c = toScreen(entity.center);
      const r = entity.radius * zoom;
      if (r < 0.3) break;
      // Note: screen Y is inverted -> negate angles and invert anticlockwise flag!
      const sAngle = -entity.startAngle;
      const eAngle = -entity.endAngle;
      const ccwScreen = !entity.clockwise; // CAD CCW = canvas anticlockwise=true!
      ctx.beginPath();
      new ScreenPath(ctx).arc(c.x, c.y, r, sAngle, eAngle, ccwScreen);
      ctx.stroke();
      break;
    }

    case 'ellipse': {
      const pts = getCachedEllipsePoints(entity, ellipseScreenSteps(Math.max(entity.rx, entity.ry) * 2 * zoom));
      if (pts.length < 2) break;
      const closed = entity.startAngle === undefined || entity.endAngle === undefined;
      strokeWithFill(ctx, closed ? sectionFill : null, (sink) => {
        const p0 = toScreen(pts[0]);
        sink.moveTo(p0.x, p0.y);
        for (let i = 1; i < pts.length; i++) {
          const sp = toScreen(pts[i]);
          sink.lineTo(sp.x, sp.y);
        }
        if (closed) sink.closePath();
      });
      break;
    }

    case 'spline': {
      const bb = getCachedSplineBBox(entity);
      const pts = getCachedSplinePoints(entity, splineScreenSegmentsPerSpan(Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) * zoom, entity));
      if (pts.length < 2) break;
      strokeWithFill(ctx, entity.closed ? sectionFill : null, (sink) => {
        const p0 = toScreen(pts[0]);
        sink.moveTo(p0.x, p0.y);
        for (let i = 1; i < pts.length; i++) {
          const sp = toScreen(pts[i]);
          sink.lineTo(sp.x, sp.y);
        }
        if (entity.closed) sink.closePath();
      });
      if (entity.mode === 'cv' && ((dc.selected && !dc.bulkSelection) || dc.hovered)) {
        drawSplineControlPolygon(ctx, entity, toScreen);
      }
      break;
    }

    case 'xline': {
      const far = Math.max(dc.viewDiagWorld * 2, 10000);
      const a = toScreen({ x: entity.origin.x - entity.dir.x * far, y: entity.origin.y - entity.dir.y * far });
      const b = toScreen({ x: entity.origin.x + entity.dir.x * far, y: entity.origin.y + entity.dir.y * far });
      ctx.beginPath();
      const path = new ScreenPath(ctx);
      path.moveTo(a.x, a.y);
      path.lineTo(b.x, b.y);
      ctx.stroke();
      break;
    }

    case 'ray': {
      const far = Math.max(dc.viewDiagWorld * 2, 10000);
      const a = toScreen(entity.origin);
      const b = toScreen({ x: entity.origin.x + entity.dir.x * far, y: entity.origin.y + entity.dir.y * far });
      ctx.beginPath();
      const path = new ScreenPath(ctx);
      path.moveTo(a.x, a.y);
      path.lineTo(b.x, b.y);
      ctx.stroke();
      break;
    }

    case 'point': {
      // Relative symbols follow the height of this pane, viewport or sheet.
      const shape = pointMarkerShape(doc.settings.pdmode);
      if (!shape) break;
      const p = toScreen(entity.position);
      const plot = dc.pointPlot;
      const sz = plot
        ? paperPointSizeMm(doc.settings.pdsize, zoom / plot.pxPerMm, plot.windowHeightMm, plot.fit) * plot.pxPerMm
        : plotPointMarkSizeMm(doc.settings.pdsize, zoom, dc.modelHeightPx ?? 0, POINT_SCREEN_MIN_PX);
      if (plot && !dc.selected && !dc.hovered) ctx.lineWidth = Math.max(0.3 * 25.4 / 72, lwMm) * plot.pxPerMm;
      ctx.setLineDash([]);
      ctx.beginPath();
      for (const [a, b] of shape.lines) {
        ctx.moveTo(p.x + a.x * sz, p.y - a.y * sz);
        ctx.lineTo(p.x + b.x * sz, p.y - b.y * sz);
      }
      if (shape.circle) {
        ctx.moveTo(p.x + shape.circle * sz, p.y);
        ctx.arc(p.x, p.y, shape.circle * sz, 0, Math.PI * 2);
      }
      if (shape.square) {
        const h = shape.square * sz;
        ctx.rect(p.x - h, p.y - h, 2 * h, 2 * h);
      }
      if (shape.lines.length || shape.circle || shape.square) ctx.stroke();
      if (shape.dot) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, plot ? Math.max(lwMm, POINT_DOT_MM) * plot.pxPerMm / 2 : 2, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'text': {
      const p = toScreen(entity.position);
      if (dc.selected && dc.theme === 'light' && !dc.ghost && isWireLabel(doc, entity.id)) {
        ctx.fillStyle = ctx.strokeStyle = '#075985';
        ctx.shadowBlur = 0;
      }
      const tStyle = entity.styleName
        ? doc.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase())
        : undefined;
      const effH = effectiveTextHeight(doc, entity, dc.paperSpaceEntity);
      // The text height is the height of the capitals.
      const capPx = effH * zoom;
      if (capPx < 1.4 && !(dc.isPaperSpace && entity.paperHeightMm)) {
        if (dc.selected || dc.hovered) {
          const bb = entityBBox(entity, doc);
          const a = isBBoxValid(bb) ? toScreen({ x: bb.minX, y: bb.minY }) : p;
          const b = isBBoxValid(bb) ? toScreen({ x: bb.maxX, y: bb.maxY }) : p;
          ctx.beginPath();
          if (Math.abs(b.x - a.x) < 2 && Math.abs(b.y - a.y) < 2) {
            ctx.moveTo(a.x - 1.5, a.y);
            ctx.lineTo(a.x + 1.5, a.y);
          } else {
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          }
          ctx.stroke();
        }
        break;
      }
      const effFam = entity.fontFamily ?? tStyle?.fontFamily ?? 'sans';
      const fam = effFam === 'mono' ? CAD_MONO : effFam === 'serif' ? CAD_SERIF : CAD_SANS;
      const weight = (entity.bold ?? tStyle?.bold) ? '700' : '500';
      const italic = (entity.italic ?? tStyle?.italic) ? 'italic ' : '';
      const wf = entity.widthFactor ?? tStyle?.widthFactor ?? 1;
      const obl = ((entity.obliqueDeg ?? tStyle?.obliqueDeg ?? 0) * Math.PI) / 180;
      const textStr = evaluateFieldText(entity.fieldExpr || entity.text, doc, entity, { space: dc.fieldSpace ?? 'model' });
      if (tStyle?.strokeFont && tStyle.strokeFont !== 'none') {
        const strokes = layoutStrokeTextSegments(
          textStr,
          entity.position,
          effH,
          entity.rotation,
          tStyle.strokeFont,
          wf,
          entity.align,
        );
        ctx.save();
        ctx.setLineDash([]);
        ctx.beginPath();
        for (const stroke of strokes) {
          if (stroke.length < 2) continue;
          const s0 = toScreen(stroke[0]);
          ctx.moveTo(s0.x, s0.y);
          for (let i = 1; i < stroke.length; i++) {
            const si = toScreen(stroke[i]);
            ctx.lineTo(si.x, si.y);
          }
        }
        ctx.stroke();
        ctx.restore();
        break;
      }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-entity.rotation);
      if (Math.abs(wf - 1) > 1e-3 || Math.abs(obl) > 1e-3) {
        ctx.transform(wf, 0, -Math.tan(obl), 1, 0, 0);
      }
      ctx.textBaseline = 'alphabetic';
      ctx.setLineDash([]);
      if (hasCjk(textStr)) {
        fillCadText(ctx, textStr, 0, 0, capPx, fam, weight, italic, entity.align);
      } else {
        const fontPx = setCadFont(ctx, capPx, fam, weight, italic);
        ctx.textAlign = entity.align;
        fillTextWithArcSymbol(ctx, textStr, 0, 0, fontPx, entity.align);
      }
      ctx.restore();
      break;
    }

    case 'mtext': {
      const p = toScreen(entity.position);
      const tStyle = entity.styleName
        ? doc.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase())
        : undefined;
      const effH = effectiveTextHeight(doc, entity, dc.paperSpaceEntity);
      const effW = effectiveMTextWidth(doc, entity, dc.paperSpaceEntity);
      // The text height is the height of the capitals; the first line's capitals start at the insertion corner.
      const capPx = effH * zoom;
      if (capPx < 1.4 && !(dc.isPaperSpace && entity.paperHeightMm)) {
        if (dc.selected || dc.hovered) {
          const bb = entityBBox(entity, doc);
          const a = isBBoxValid(bb) ? toScreen({ x: bb.minX, y: bb.minY }) : p;
          const b = isBBoxValid(bb) ? toScreen({ x: bb.maxX, y: bb.maxY }) : p;
          ctx.beginPath();
          if (Math.abs(b.x - a.x) < 2 && Math.abs(b.y - a.y) < 2) {
            ctx.moveTo(a.x - 1.5, a.y);
            ctx.lineTo(a.x + 1.5, a.y);
          } else {
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          }
          ctx.stroke();
        }
        break;
      }
      const effFam = entity.fontFamily ?? tStyle?.fontFamily ?? 'sans';
      const fam = effFam === 'mono' ? CAD_MONO : effFam === 'serif' ? CAD_SERIF : CAD_SANS;
      const weight = (entity.bold ?? tStyle?.bold) ? '700' : '500';
      const italic = (entity.italic ?? tStyle?.italic) ? 'italic ' : '';
      const textStr = evaluateFieldText(entity.fieldExpr || entity.text, doc, entity, { space: dc.fieldSpace ?? 'model' });
      const isRich = hasRichMTextCodes(textStr);
      const lines = textStr.split('\n');
      const lh = mtextLinePitch(capPx, entity.lineSpacing);
      const fontSize = cadFontPx(ctx, capPx, fam, weight);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-entity.rotation);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.setLineDash([]);
      if (isRich) {
        const richLines = parseRichMText(textStr, {
          bold: Boolean(entity.bold ?? tStyle?.bold),
          italic: Boolean(entity.italic ?? tStyle?.italic),
          height: entity.height,
        });
        const spanWidth = (sp: (typeof richLines)[number]['spans'][number], spCap: number): number => {
          const spWeight = sp.bold ? '700' : '500';
          const spItalic = sp.italic ? 'italic ' : '';
          if (!sp.stack) return measureCadText(ctx, sp.text, spCap, fam, spWeight, spItalic);
          const fracCap = spCap * MTEXT_STACK_CAP;
          const fracPx = cadFontPx(ctx, fracCap, fam, spWeight);
          const topW = measureCadText(ctx, sp.stack.top, fracCap, fam, spWeight, spItalic);
          const botW = measureCadText(ctx, sp.stack.bottom, fracCap, fam, spWeight, spItalic);
          return Math.max(topW, botW) + fracPx * 0.45;
        };
        if (entity.backgroundMask) {
          let maxLineW = effW * zoom;
          for (const rl of richLines) {
            let lineW = (rl.indentEm ?? 0) * fontSize + (rl.isBullet ? fontSize * 0.25 : 0);
            for (const sp of rl.spans) lineW += spanWidth(sp, capPx * sp.heightScale);
            if (lineW > maxLineW) maxLineW = lineW;
          }
          const mw = Math.max(maxLineW, 40) + 8;
          const mh = (richLines.length - 1) * lh + capPx * (1 + TEXT_DESCENT) + 6;
          ctx.save();
          ctx.fillStyle = entity.maskColor ?? (dc.theme === 'dark' ? '#141820' : '#ffffff');
          ctx.fillRect(-4, -3, mw, mh);
          ctx.restore();
        }
        for (let i = 0; i < richLines.length; i++) {
          const rLine = richLines[i];
          let xCur = (rLine.indentEm ?? 0) * fontSize + (rLine.isBullet ? fontSize * 0.25 : 0);
          // Runs of another height share the line's baseline.
          const baseline = capPx + i * lh;
          for (const sp of rLine.spans) {
            const spCap = capPx * sp.heightScale;
            const spWeight = sp.bold ? '700' : '500';
            const spItalic = sp.italic ? 'italic ' : '';
            const inlineColor = dc.selected || dc.monochrome || dc.forceColor ? undefined : sp.color;
            let spColor = inlineColor ?? color;
            // On a sheet (Paper Space, the PDF dialog's preview) a coloured run shows as the PDF prints it
            // (mtext-farver-udskrift-01); Model Space on screen is unchanged.
            if (sp.colorBy && !dc.selected && !dc.monochrome && !dc.forceColor && !dc.ghost) {
              // A `\C256;` / `\C0;` run shows like the text with the colour ByLayer / ByBlock (mtext-lagfarve-01).
              spColor = dc.plotCtx
                ? resolvePlotInlineTextColor(entity, doc, dc.plotCtx, sp, dc.parentColor, dc.parentIsColor7)
                : entityInk(inlineRunObject(entity, sp.colorBy), doc, dc.theme, dc.parentColor);
            } else if (sp.color && dc.plotCtx && !dc.selected && !dc.forceColor && !dc.ghost) {
              spColor = resolvePlotInlineTextColor(entity, doc, dc.plotCtx, sp as InlineTextColor);
            } else if (inlineColor && screenInk) spColor = screenInkColor(inlineColor, dc.theme);
            else if (inlineColor && dc.theme === 'light' && (spColor.toLowerCase() === '#e6edf3' || spColor.toLowerCase() === '#ffffff')) {
              spColor = '#111827';
            }
            ctx.fillStyle = spColor;
            ctx.strokeStyle = spColor;
            if (sp.stack) {
              // A stacked fraction: numerator above, denominator below the bar, each at half the line's height.
              const fracCap = spCap * MTEXT_STACK_CAP;
              const fracPx = cadFontPx(ctx, fracCap, fam, spWeight);
              const topW = measureCadText(ctx, sp.stack.top, fracCap, fam, spWeight, spItalic);
              const botW = measureCadText(ctx, sp.stack.bottom, fracCap, fam, spWeight, spItalic);
              const boxW = Math.max(topW, botW) + fracPx * 0.25;
              fillCadText(ctx, sp.stack.top, xCur + (boxW - topW) * 0.5, baseline - spCap * MTEXT_STACK_TOP, fracCap, fam, spWeight, spItalic, 'left');
              if (sp.stack.divider === '/' || sp.stack.divider === '#') {
                ctx.lineWidth = Math.max(0.8, fracCap * 0.1);
                ctx.beginPath();
                if (sp.stack.divider === '#') {
                  ctx.moveTo(xCur, baseline - spCap * 0.05);
                  ctx.lineTo(xCur + boxW, baseline - spCap * 0.95);
                } else {
                  ctx.moveTo(xCur, baseline - spCap * MTEXT_STACK_BAR);
                  ctx.lineTo(xCur + boxW, baseline - spCap * MTEXT_STACK_BAR);
                }
                ctx.stroke();
              }
              fillCadText(ctx, sp.stack.bottom, xCur + (boxW - botW) * 0.5, baseline + spCap * MTEXT_STACK_BOTTOM, fracCap, fam, spWeight, spItalic, 'left');
              xCur += boxW + fracPx * 0.2;
            } else {
              const w = measureCadText(ctx, sp.text, spCap, fam, spWeight, spItalic);
              fillCadText(ctx, sp.text, xCur, baseline, spCap, fam, spWeight, spItalic, 'left');
              if (sp.underline || sp.overline) {
                ctx.lineWidth = Math.max(0.8, spCap * 0.1);
                ctx.beginPath();
                if (sp.underline) {
                  ctx.moveTo(xCur, baseline + spCap * 0.2);
                  ctx.lineTo(xCur + w, baseline + spCap * 0.2);
                }
                if (sp.overline) {
                  ctx.moveTo(xCur, baseline - spCap * 1.15);
                  ctx.lineTo(xCur + w, baseline - spCap * 1.15);
                }
                ctx.stroke();
              }
              xCur += w;
            }
          }
        }
      } else {
        const cjkLines = hasCjk(textStr);
        setCadFont(ctx, capPx, fam, weight, italic);
        if (entity.backgroundMask) {
          let maxW = effW * zoom;
          for (const l of lines) maxW = Math.max(maxW, cjkLines ? measureCadText(ctx, l, capPx, fam, weight, italic) : ctx.measureText(l).width);
          const mh = (lines.length - 1) * lh + capPx * (1 + TEXT_DESCENT) + 6;
          ctx.save();
          ctx.fillStyle = entity.maskColor ?? (dc.theme === 'dark' ? '#141820' : '#ffffff');
          ctx.fillRect(-4, -3, maxW + 8, mh);
          ctx.restore();
        }
        for (let i = 0; i < lines.length; i++) {
          if (cjkLines) fillCadText(ctx, lines[i], 0, capPx + i * lh, capPx, fam, weight, italic, 'left');
          else ctx.fillText(lines[i], 0, capPx + i * lh);
        }
      }
      ctx.restore();
      break;
    }
    case 'hatch': {
      ctx.setLineDash([]);
      const hatchEntry = entity.pattern !== 'SOLID' && !entity.customPatternName ? getCachedHatchEntry(entity) : null;
      const effectiveScale = hatchEntry ? hatchEntry.effectiveScale : entity.scale;
      const densePatternFallback = !dc.plotCtx && entity.pattern !== 'SOLID' && effectiveScale * zoom * 6 < 1.2;
      if (entity.pattern === 'SOLID' || densePatternFallback) {
        ctx.save();
        ctx.globalAlpha = dc.ghost
          ? 0.25
          : dc.plotCtx
            ? ctx.globalAlpha
            : densePatternFallback
              ? 0.22
              : entity.solidOpacity ?? 0.3;
        ctx.beginPath();
        for (const loop of entity.loops) {
          if (loop.length < 3) continue;
          const p0 = toScreen(loop[0]);
          ctx.moveTo(p0.x, p0.y);
          for (let i = 1; i < loop.length; i++) {
            const sp = toScreen(loop[i]);
            ctx.lineTo(sp.x, sp.y);
          }
          ctx.closePath();
        }
        ctx.fill('evenodd');
        ctx.restore();
      } else if (entity.customPatternName) {
        const customDef = doc.customHatchPatterns?.find(
          (p) => p.name.toLowerCase() === entity.customPatternName!.toLowerCase(),
        );
        if (customDef) {
          const cKey = `${hatchGeomKey(entity)}:${customDef.lines.length}`;
          let cachedCustom = customHatchCache.get(entity);
          if (!cachedCustom || cachedCustom.key !== cKey) {
            cachedCustom = {
              key: cKey,
              segs: generateCustomPatSegments(
                entity.loops,
                { name: customDef.name, description: customDef.description ?? '', lines: customDef.lines },
                entity.scale,
                entity.angle,
              ),
            };
            customHatchCache.set(entity, cachedCustom);
          }
          const patSegs = cachedCustom.segs;
          ctx.lineWidth = Math.max(0.8, strokeWidth * 0.72);
          ctx.beginPath();
          for (const [p1, p2] of patSegs) {
            const a = toScreen(p1);
            const b = toScreen(p2);
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          }
          ctx.stroke();
        }
      } else {
        const segs = getCachedHatchSegments(entity, hatchEntry ?? undefined);
        ctx.lineWidth = Math.max(0.8, strokeWidth * 0.72);
        ctx.beginPath();
        for (const s of segs) {
          const a = toScreen(s.p1);
          const b = toScreen(s.p2);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
      }
      if (dc.selected || dc.hovered) {
        ctx.beginPath();
        for (const loop of entity.loops) {
          if (loop.length < 2) continue;
          const p0 = toScreen(loop[0]);
          ctx.moveTo(p0.x, p0.y);
          for (let i = 1; i < loop.length; i++) {
            const sp = toScreen(loop[i]);
            ctx.lineTo(sp.x, sp.y);
          }
          ctx.closePath();
        }
        ctx.stroke();
      }
      break;
    }

    case 'dimension': {
      const ds = resolveDimStyle(entity, doc);
      // One geometry for the screen, the plot preview, PDF and SVG (dimensionDisplay.ts).
      const g = dimensionDisplayGeometry(entity, doc);
      const sc = entity.dimScale ?? ds.scale ?? 1;
      const th = ds.textHeight * sc;
      const arr = ds.arrowSize * sc;
      const hasBreaks = !!entity.breaks?.length;
      const jogLine = dimensionJogLine(entity, g, doc);

      if (!dc.selected) ctx.setLineDash([]);
      ctx.lineWidth = Math.max(dc.plotCtx ? 0.65 : 1, strokeWidth * 0.9);

      if (!hasBreaks && g.ext1Start && g.ext1End) {
        const a = toScreen(g.ext1Start);
        const b = toScreen(g.ext1End);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      if (!hasBreaks && g.ext2Start && g.ext2End) {
        const a = toScreen(g.ext2Start);
        const b = toScreen(g.ext2End);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      // The extension arc of a radius or diameter beyond its arc, drawn as an extension line (maal-hjaelpebue-01).
      if (!hasBreaks && g.arcExtensions) {
        for (const arc of g.arcExtensions) {
          const c = toScreen(arc.center);
          ctx.beginPath();
          ctx.arc(c.x, c.y, arc.radius * zoom, -arc.startAngle, -arc.endAngle, true);
          ctx.stroke();
        }
      }

      const drawResolvedTicks = () => {
        for (const tk of computeDimensionTicks(entity, g, doc)) {
          if (tk.kind === 'archtick') {
            const p1 = toScreen(tk.p1);
            const p2 = toScreen(tk.p2);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
            if (tk.ext) {
              const e1 = toScreen(tk.ext[0]);
              const e2 = toScreen(tk.ext[1]);
              ctx.beginPath();
              ctx.moveTo(e1.x, e1.y);
              ctx.lineTo(e2.x, e2.y);
              ctx.stroke();
            }
          } else if (tk.kind === 'dot') {
            const tc = toScreen(tk.tip);
            ctx.beginPath();
            ctx.arc(tc.x, tc.y, Math.max(1.2, tk.radius * zoom), 0, Math.PI * 2);
            ctx.fill();
          } else {
            const t0 = toScreen(tk.triangle[0]);
            const t1 = toScreen(tk.triangle[1]);
            const t2 = toScreen(tk.triangle[2]);
            ctx.beginPath();
            ctx.moveTo(t0.x, t0.y);
            ctx.lineTo(t1.x, t1.y);
            ctx.lineTo(t2.x, t2.y);
            ctx.closePath();
            ctx.fill();
          }
        }
      };

      // The dimension text height is the height of the capitals.
      const dimFontPx = cadFontPx(ctx, th * zoom, CAD_SANS, '600');
      // A 1/8-inch label can be subpixel even when its 16-foot span fills the screen.
      // Keep the model-space reading aid off sheets, plots, moved text and crowded short spans.
      const readableSpan = !dc.isPaperSpace && !dc.plotCtx && enlargedSpanLabel(entity, g, ds, doc, th, zoom);
      const fontSize = dc.isPaperSpace ? (entity.paperHeightMm ? dimFontPx : Math.max(2.5, dimFontPx))
        : Math.max(readableSpan ? 15 : 6, dimFontPx);
      const tp = toScreen(computeDimensionTextPos(g, readableSpan ? Math.max(th, 10 / zoom) : th));
      const wrapW = ds.multilineWrapWidth && ds.multilineWrapWidth > 0 ? ds.multilineWrapWidth * sc : undefined;
      const wrappedLines = wrapDimLabel(g.label, wrapW, th);
      const lineStepPx = (fontSize / dimFontPx) * th * zoom * TEXT_LINE_PITCH;
      ctx.save();
      ctx.font = `600 ${fontSize}px ${CAD_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      const labelArc = entity.dimType === 'arcLength' && g.arc;
      if (labelArc) {
        ctx.save();
        const extent = (labelArc.radius + Math.abs(ds.extExtend * sc)) * zoom + ctx.lineWidth + 1;
        clipArcLengthLabel(ctx, toScreen(labelArc.center), extent, tp, wrappedLines, fontSize, lineStepPx);
      }
      if (hasBreaks) {
        // Draw only surviving stroke pieces. Background overpainting would also erase
        // the geometry crossing the dimension and make exports disagree with canvas.
        ctx.beginPath();
        for (const [start, end] of openJogGap(dimensionStrokeSegments(entity, g, doc), jogLine)) {
          const a = toScreen(start);
          const b = toScreen(end);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
        if (labelArc) ctx.restore();
        drawResolvedTicks();
      } else if (g.arc) {
        const c = toScreen(g.arc.center);
        ctx.beginPath();
        ctx.arc(c.x, c.y, g.arc.radius * zoom, -g.arc.startAngle, -g.arc.endAngle, true);
        ctx.stroke();
        if (labelArc) ctx.restore();
        // The leader to a moved value (maal-tekst-udenfor-01).
        if (g.extraLines?.length) {
          ctx.beginPath();
          for (const [start, end] of g.extraLines) {
            const a = toScreen(start);
            const b = toScreen(end);
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          }
          ctx.stroke();
        }
        drawResolvedTicks();
      } else if (!(entity.dimType === 'jogged' && entity.jogPoint)) {
        ctx.beginPath();
        for (const [start, end] of openJogGap(dimensionLinePieces(g), jogLine)) {
          const a = toScreen(start);
          const b = toScreen(end);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
        drawResolvedTicks();
      }

      if (dc.ghost || dc.isPaperSpace || dc.selected || dc.hovered || readableSpan || dimFontPx >= 1.4) {
        if (dc.ghost && entity.dimType === 'angular') {
          const previewPx = Math.max(12, fontSize);
          const isReflex = g.value > 180 + 1e-3;
          ctx.save();
          ctx.globalAlpha = 1;
          ctx.setLineDash([]);
          ctx.font = `600 ${previewPx}px ${CAD_SANS}`;
          const maxW = wrappedLines.reduce((m, r) => Math.max(m, ctx.measureText(r).width), 0);
          const padX = 6;
          const padY = 4;
          const stepPx = previewPx * TEXT_LINE_PITCH;
          const totalH = previewPx + (wrappedLines.length - 1) * stepPx;
          const bx = -maxW * 0.5 - padX;
          const by = -totalH - padY + previewPx * 0.12;
          const bw = maxW + padX * 2;
          const bh = totalH + padY * 2;
          ctx.translate(tp.x, tp.y);
          ctx.rotate(-g.textAngle);
          ctx.fillStyle = dc.theme === 'dark' ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';
          ctx.strokeStyle = isReflex
            ? (dc.theme === 'dark' ? '#fbbf24' : '#d97706')
            : (dc.theme === 'dark' ? '#38bdf8' : '#0284c7');
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, 4);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = isReflex
            ? (dc.theme === 'dark' ? '#fde68a' : '#92400e')
            : (dc.theme === 'dark' ? '#e0f2fe' : '#0369a1');
          for (let li = 0; li < wrappedLines.length; li++) {
            drawDimLabelRow(ctx, wrappedLines[li], (li - (wrappedLines.length - 1)) * stepPx, previewPx);
          }
          ctx.restore();
        } else {
          ctx.translate(tp.x, tp.y);
          ctx.rotate(-g.textAngle);
          if (!dc.plotCtx && !dc.isPaperSpace && !dc.ghost && !dc.monochrome && isDrivingDimension(doc, entity.id)) {
            const left = measureDimLabelRow(ctx, wrappedLines[0] ?? '', fontSize).left;
            ctx.save();
            ctx.fillStyle = dc.theme === 'dark' ? '#67e8f9' : '#075985';
            ctx.font = `bold 12px ${CAD_SANS}`;
            ctx.textAlign = 'right';
            ctx.fillText('ƒx', -left - 4, -(wrappedLines.length - 1) * lineStepPx);
            ctx.restore();
          }
          for (let li = 0; li < wrappedLines.length; li++) {
            drawDimLabelRow(ctx, wrappedLines[li], (li - (wrappedLines.length - 1)) * lineStepPx, fontSize);
          }
        }
      }
      ctx.restore();
      drawDimensionExtras(ctx, entity, toScreen, zoom, color, dc.theme, doc);
      break;
    }

    case 'leader': {
      const drawBranch = (pts: Point2D[]) => {
        if (pts.length < 2) return;
        ctx.beginPath();
        const p0 = toScreen(pts[0]);
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < pts.length; i++) {
          const sp = toScreen(pts[i]);
          ctx.lineTo(sp.x, sp.y);
        }
        ctx.stroke();
        drawDimTick(
          ctx,
          pts[0],
          angleBetweenPoints(pts[0], pts[1]),
          entity.arrowSize ?? doc.dimStyle.arrowSize,
          'arrow',
          toScreen,
        );
      };
      drawBranch(entity.points);
      if (entity.extraLeaders) {
        for (const branch of entity.extraLeaders) drawBranch(branch);
      }
      if (entity.text && entity.points.length > 0) {
        const rs = resolveLeaderTextStyle(doc, entity);
        const effH = effectiveLeaderTextHeight(doc, entity, dc.paperSpaceEntity);
        const { position: origin, rotation, align } = leaderTextPlacement(entity, effH)!;
        const textStr = evaluateFieldText(entity.text, doc, entity, { space: dc.fieldSpace ?? 'model' });
        if (rs.strokeFont) {
          const strokes = layoutStrokeTextSegments(textStr, origin, effH, rotation, rs.strokeFont, rs.widthFactor, align);
          ctx.save();
          ctx.setLineDash([]);
          ctx.beginPath();
          for (const stroke of strokes) {
            if (stroke.length < 2) continue;
            const s0 = toScreen(stroke[0]);
            ctx.moveTo(s0.x, s0.y);
            for (let i = 1; i < stroke.length; i++) {
              const si = toScreen(stroke[i]);
              ctx.lineTo(si.x, si.y);
            }
          }
          ctx.stroke();
          ctx.restore();
          break;
        }
        // Capitals of the text height, centred on the last point, 0.4 × height after it (as PDF, SVG and DXF).
        const at = toScreen(origin);
        const fam = rs.fontFamily === 'mono' ? CAD_MONO : rs.fontFamily === 'serif' ? CAD_SERIF : CAD_SANS;
        const weight = rs.bold ? '700' : '500';
        const italic = rs.italic ? 'italic ' : '';
        const capPx = effH * zoom;
        const minCap = (dc.isPaperSpace ? (entity.paperHeightMm ? 0 : 2.5) : 7) * cadFontMetrics(ctx, fam, weight).cap;
        const obl = (rs.obliqueDeg * Math.PI) / 180;
        const hasTx = Math.abs(rs.widthFactor - 1) > 1e-3 || Math.abs(obl) > 1e-3;
        ctx.save();
        ctx.translate(at.x, at.y);
        if (rotation) ctx.rotate(-rotation);
        if (hasTx) ctx.transform(rs.widthFactor, 0, -Math.tan(obl), 1, 0, 0);
        ctx.textBaseline = 'alphabetic';
        fillCadText(ctx, textStr, 0, 0, Math.max(minCap, capPx), fam, weight, italic, align);
        ctx.restore();
      }
      break;
    }

    case 'donut': {
      const c = toScreen(entity.center);
      const rMid = (entity.innerRadius + entity.outerRadius) * 0.5 * zoom;
      const thick = Math.max(1.5, (entity.outerRadius - entity.innerRadius) * zoom);
      ctx.lineWidth = thick;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, Math.max(0.5, rMid), 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'insert': {
      const hasClip = !!entity.clipPolygon && entity.clipPolygon.length >= 3;
      if (hasClip) {
        ctx.save();
        applyClipPolygon(ctx, entity.clipPolygon!, toScreen);
      }
      const children = resolveDynamicInsertEntities(entity, doc);
      for (const ch of children) {
        if (dc.plotCtx ? !isEntityPlotted(ch, doc) : !isEntityVisible(ch, doc)) continue;
        drawEntity(ctx, paperBlockChild(doc, ch), doc, { ...dc, parentColor: ownColor, parentIsColor7: ownIsColor7 }, depth + 1);
      }
      if (hasClip) {
        ctx.restore();
        if (depth === 0 && !dc.plotCtx && !dc.isPaperSpace && !dc.ghost && !isSuperHatchTile(entity, doc)) {
          drawInsertClipFrame(ctx, entity, toScreen, color, dc.selected, dc.hovered);
        }
      }
      break;
    }

    case 'gradient': {
      if (dc.plotCtx) {
        // Shared with vector PDF export (plotFillStyle.ts): flat mid-tone matching `multiPagePdf.ts`.
        const gradPaint = resolvePlotGradientPaint(entity, doc, dc.plotCtx);
        ctx.save();
        ctx.fillStyle = gradPaint.color;
        ctx.globalAlpha *= gradPaint.alpha;
        ctx.beginPath();
        for (const loop of entity.loops) {
          if (loop.length < 3) continue;
          const p0 = toScreen(loop[0]);
          ctx.moveTo(p0.x, p0.y);
          for (let i = 1; i < loop.length; i++) {
            const sp = toScreen(loop[i]);
            ctx.lineTo(sp.x, sp.y);
          }
          ctx.closePath();
        }
        ctx.fill('evenodd');
        ctx.restore();
      } else {
        drawGradientEntity(ctx, entity, toScreen, zoom, dc.selected, dc.hovered);
      }
      break;
    }

    case 'region': {
      drawRegionEntity(ctx, entity, toScreen, color, dc.selected, dc.hovered,
        regionFillPaint(entity, color, dc.ghost ? undefined : secStyle, dc.plotCtx));
      break;
    }

    case 'tolerance': {
      drawToleranceEntity(ctx, entity, toScreen, zoom, color, dc.selected);
      break;
    }

    case 'arctext': {
      drawArcTextEntity(ctx, { ...entity, text: evaluateFieldText(entity.text, doc, entity, { space: dc.fieldSpace ?? 'model' }) }, toScreen, zoom, color);
      break;
    }

    case 'xref': {
      ctx.save();
      if (!dc.plotCtx) ctx.globalAlpha *= Math.max(0.15, entity.opacity ?? 0.65);
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        applyClipPolygon(ctx, entity.clipPolygon, toScreen);
      }
      if (entity.loaded) {
        // The Xref's own layers and overrides (xbind-lagfarver-01).
        const xrefDoc = xrefChildDoc(doc, entity);
        const m = matBlockTransform(entity.position, entity.rotation, entity.scaleX, entity.scaleY, { x: 0, y: 0 });
        for (const ch of entity.entities) {
          if (dc.plotCtx ? !isEntityPlotted(ch, xrefDoc) : !isEntityVisible(ch, xrefDoc)) continue;
          const t = transformEntityByMatrix(ch, m);
          drawEntity(
            ctx,
            t,
            xrefDoc,
            { ...dc, parentColor: ownColor, parentIsColor7: ownIsColor7, selected: false, hovered: false },
            depth + 1,
          );
        }
      }
      ctx.restore();
      if (!dc.plotCtx && !dc.isPaperSpace) {
        drawXrefFrame(ctx, entity, toScreen, color, dc.selected, dc.hovered, doc);
      }
      break;
    }

    case 'wipeout': {
      if (entity.points.length < 3) break;
      ctx.save();
      ctx.beginPath();
      const p0 = toScreen(entity.points[0]);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < entity.points.length; i++) {
        const sp = toScreen(entity.points[i]);
        ctx.lineTo(sp.x, sp.y);
      }
      ctx.closePath();
      ctx.fillStyle = dc.theme === 'dark' ? '#141820' : '#ffffff';
      ctx.fill();
      if (entity.showFrame || doc.settings.wipeoutFrame || dc.selected || dc.hovered) {
        ctx.strokeStyle = dc.selected ? '#60a5fa' : color;
        ctx.setLineDash(dc.selected ? [6, 4] : [3, 3]);
        ctx.stroke();
      }
      ctx.restore();
      break;
    }

    case 'mline': {
      const { left, right } = computeMLineOutlines(entity.points, entity.width, entity.justification, entity.closed);
      if (entity.joints?.length || entity.openings?.length) {
        // FR-042: True geometric wall-opening split with jamb caps (zero background-color mismatch!)
        const splitSegs = wallSegments(entity, doc);
        ctx.beginPath();
        for (const [p1, p2] of splitSegs) {
          const a = toScreen(p1);
          const b = toScreen(p2);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
      } else {
        const drawLoop = (pts: Point2D[]) => {
          if (pts.length < 2) return;
          ctx.beginPath();
          const f = toScreen(pts[0]);
          ctx.moveTo(f.x, f.y);
          for (let i = 1; i < pts.length; i++) {
            const sp = toScreen(pts[i]);
            ctx.lineTo(sp.x, sp.y);
          }
          if (entity.closed) ctx.closePath();
          ctx.stroke();
        };
        drawLoop(left);
        drawLoop(right);
      }
      if (!entity.joints?.length && !entity.openings?.length && !entity.closed && entity.caps && left.length >= 2 && right.length >= 2) {
        const a0 = toScreen(left[0]), b0 = toScreen(right[0]);
        const a1 = toScreen(left[left.length - 1]), b1 = toScreen(right[right.length - 1]);
        ctx.beginPath();
        ctx.moveTo(a0.x, a0.y); ctx.lineTo(b0.x, b0.y);
        ctx.moveTo(a1.x, a1.y); ctx.lineTo(b1.x, b1.y);
        ctx.stroke();
      }
      break;
    }

    case 'table': {
      const totalW = entity.colWidths.reduce((a, b) => a + b, 0);
      const titleH = entity.title ? entity.textHeight * TABLE_TITLE_ROW : 0;
      const totalH = titleH + entity.rowHeights.reduce((a, b) => a + b, 0);
      const tl = toScreen(entity.position);
      const br = toScreen({ x: entity.position.x + totalW, y: entity.position.y - totalH });
      ctx.save();
      ctx.setLineDash(dc.selected ? [6, 4] : []);
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

      let cy = entity.position.y;
      if (entity.title) {
        const sRow = toScreen({ x: entity.position.x, y: cy - titleH });
        ctx.beginPath();
        ctx.moveTo(tl.x, sRow.y);
        ctx.lineTo(br.x, sRow.y);
        ctx.stroke();
        const titleCap = entity.textHeight * TABLE_TITLE_SCALE;
        const titleCapPx = titleCap * zoom;
        if (titleCapPx >= 1.4 || (dc.isPaperSpace && entity.paperHeightMm)) {
          setCadFont(ctx, titleCapPx, CAD_SANS, '700');
          ctx.textAlign = 'center';
          ctx.textBaseline = 'alphabetic';
          const titleBase = toScreen({ x: entity.position.x, y: tableTextBaseline(cy, titleH, titleCap) }).y;
          ctx.fillText(evaluateFieldText(entity.title, doc, entity, { space: dc.fieldSpace ?? 'model' }), (tl.x + br.x) * 0.5, titleBase, Math.max(8, br.x - tl.x - 10));
        }
        cy -= titleH;
      }

      // Cell text: capitals of the text height, centred in the row, inset like the PDF and DXF.
      const cellCapPx = entity.textHeight * zoom;
      for (let r = 0; r < entity.rows; r++) {
        const rh = entity.rowHeights[r] ?? entity.textHeight * 2;
        const yBot = toScreen({ x: entity.position.x, y: cy - rh }).y;
        ctx.beginPath();
        ctx.moveTo(tl.x, yBot);
        ctx.lineTo(br.x, yBot);
        ctx.stroke();

        if (cellCapPx >= 1.4 || (dc.isPaperSpace && entity.paperHeightMm)) {
          let cx = entity.position.x;
          const cellWeight = r === 0 ? '600' : '400';
          setCadFont(ctx, cellCapPx, CAD_SANS, cellWeight);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          const cellBase = toScreen({ x: cx, y: tableTextBaseline(cy, rh, entity.textHeight) }).y;
          for (let c = 0; c < entity.cols; c++) {
            const cw = entity.colWidths[c] ?? 60;
            const inset = tableCellInset(entity.textHeight, cw);
            const xL = toScreen({ x: cx + inset, y: cy }).x;
            const xR = toScreen({ x: cx + cw - inset, y: cy }).x;
            const maxCellW = Math.max(4, xR - xL);
            const val = entity.cells[r]?.[c] ?? '';
            if (val) {
              ctx.fillText(evaluateFieldText(val, doc, entity, { space: dc.fieldSpace ?? 'model' }), xL, cellBase, maxCellW);
            }
            cx += cw;
          }
        }
        cy -= rh;
      }

      // Vertical borders
      let vx = entity.position.x;
      const yStart = toScreen({ x: entity.position.x, y: entity.position.y - titleH }).y;
      for (let c = 1; c < entity.cols; c++) {
        vx += entity.colWidths[c - 1] ?? 60;
        const sx = toScreen({ x: vx, y: entity.position.y }).x;
        ctx.beginPath();
        ctx.moveTo(sx, yStart);
        ctx.lineTo(sx, br.y);
        ctx.stroke();
      }
      ctx.restore();
      break;
    }

    case 'image': {
      const p = toScreen(entity.position);
      const wPx = entity.width * zoom;
      const hPx = entity.height * zoom;
      ctx.save();
      if (entity.clipPolygon && entity.clipPolygon.length >= 3) {
        applyClipPolygon(ctx, entity.clipPolygon, toScreen);
      }
      ctx.translate(p.x, p.y);
      ctx.rotate(-entity.rotation);
      ctx.globalAlpha = (entity.opacity ?? 0.65) * (dc.screenImageDim && entity.underlay !== false ? SCREEN_IMAGE_DIM : 1);
      // The selection glow would shine through the whole semi-transparent picture; the frame below marks it instead.
      ctx.shadowBlur = 0;
      // A hover on the overlay draws only the frame below; the picture itself stays in the scene, under the lines.
      const img = dc.highlightOnly || !entity.dataUrl ? null : getCachedImage(entity.dataUrl);
      if (img) {
        ctx.drawImage(img, 0, -hPx, wPx, hPx);
      } else if (!dc.highlightOnly && !entity.dataUrl) {
        // billede-i-dxf-01: the picture file of a file's IMAGE was not found. A clear placeholder (a dashed, crossed
        // frame that names the missing file); it is a picture, never a cut line.
        ctx.globalAlpha = 1;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(0, -hPx, wPx, hPx);
        ctx.beginPath();
        ctx.moveTo(0, -hPx);
        ctx.lineTo(wPx, 0);
        ctx.moveTo(0, 0);
        ctx.lineTo(wPx, -hPx);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '11px Inter, sans-serif';
        ctx.fillText(imagePlaceholderLabel(entity, canvasLabelLang), 6, -hPx + 16);
      } else if (!dc.highlightOnly) {
        ctx.strokeRect(0, -hPx, wPx, hPx);
        ctx.font = '11px Inter, sans-serif';
        ctx.fillText(entity.name || 'Image', 6, -hPx + 16);
      }
      const clippedImage = Boolean(entity.clipPolygon && entity.clipPolygon.length >= 3);
      if ((dc.selected || dc.hovered) && !clippedImage) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(0, -hPx, wPx, hPx);
      }
      ctx.restore();
      if ((dc.selected || dc.hovered) && clippedImage) {
        // The frame of a clipped picture is its visible edge, where its grips are (billede-placering-01).
        const outline = underlayVisibleOutline(entity).map(toScreen);
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        outline.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
      break;
    }

    case 'pdfunderlay': {
      const p = toScreen(entity.position);
      const pageSize = getPdfUnderlayPageSize(entity);
      const wWorld = pageSize.width * entity.scale;
      const hWorld = pageSize.height * entity.scale;
      const wPx = wWorld * zoom;
      const hPx = hWorld * zoom;
      const ySign = entity.mirrored ? -1 : 1;
      const crop = entity.clipPolygon;
      ctx.save();
      const clipped = crop && applyClipPolygon(ctx, crop, toScreen);
      ctx.globalAlpha = Math.max(0.05, Math.min(1, entity.opacity ?? 0.8));
      if (entity.previewDataUrl) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(-entity.rotation);
        if (ySign < 0) ctx.scale(1, -1);
        const img = getCachedImage(entity.previewDataUrl);
        if (img) ctx.drawImage(img, 0, -hPx, wPx, hPx);
        ctx.restore();
      }
      if (depth < 3) {
        const cachedChildren = getPdfUnderlayWorldEntities(entity, false, doc);
        const viewW = ctx.canvas.width || 4096;
        const viewH = ctx.canvas.height || 4096;
        const childDc: DrawCtx = {
          ...dc,
          parentColor: dc.selected ? '#38bdf8' : color === rawColor ? ownColor : color,
        };
        for (const item of cachedChildren) {
          const bb = item.bbox;
          const s0 = toScreen({ x: bb.minX, y: bb.minY });
          const s1 = toScreen({ x: bb.maxX, y: bb.maxY });
          const sxMin = Math.min(s0.x, s1.x);
          const sxMax = Math.max(s0.x, s1.x);
          const syMin = Math.min(s0.y, s1.y);
          const syMax = Math.max(s0.y, s1.y);
          if (sxMax < -40 || sxMin > viewW + 40 || syMax < -40 || syMin > viewH + 40) continue;
          drawEntity(ctx, item.entity, doc, childDc, depth + 1);
        }
      }
      ctx.restore();
      if (entity.showFrame || dc.selected || dc.hovered) {
        ctx.save();
        ctx.globalAlpha = dc.selected || dc.hovered ? 1 : 0.65;
        ctx.strokeStyle = dc.selected || dc.hovered ? '#38bdf8' : color;
        ctx.lineWidth = dc.selected || dc.hovered ? 1.5 : 1;
        ctx.setLineDash([6, 4]);
        if (clipped) {
          drawPdfClipBoundary(ctx, getPdfUnderlayFrameCorners(entity), crop, toScreen);
          applyClipPolygon(ctx, crop, toScreen);
        }
        ctx.translate(p.x, p.y);
        ctx.rotate(-entity.rotation);
        ctx.strokeRect(0, ySign < 0 ? 0 : -hPx, wPx, hPx);
        ctx.setLineDash([]);
        ctx.font = '10px Inter, sans-serif';
        ctx.fillStyle = dc.selected || dc.hovered ? '#38bdf8' : color;
        ctx.fillText(pdfUnderlayLabel(entity.name, entity.pageNumber, entity.pageCount, canvasLabelLang), 6, (ySign < 0 ? 0 : -hPx) + 14);
        ctx.restore();
      }
      break;
    }
  }

  ctx.restore();
}

function drawDimTick(
  ctx: CanvasRenderingContext2D,
  tip: Point2D,
  dirAngle: number,
  sizeWorld: number,
  style: 'arrow' | 'archtick' | 'dot',
  toScreen: (p: Point2D) => Point2D,
  tickExtend = 0,
): void {
  const sTip = toScreen(tip);
  if (style === 'dot') {
    ctx.beginPath();
    ctx.arc(sTip.x, sTip.y, 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (style === 'archtick') {
    const a = toScreen(polarPoint(tip, sizeWorld * 0.5, dirAngle + Math.PI * 0.25));
    const b = toScreen(polarPoint(tip, sizeWorld * 0.5, dirAngle - Math.PI * 0.75));
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    if (tickExtend > 1e-5) {
      const extEnd = toScreen(polarPoint(tip, -tickExtend, dirAngle));
      ctx.moveTo(sTip.x, sTip.y);
      ctx.lineTo(extEnd.x, extEnd.y);
    }
    ctx.stroke();
    return;
  }
  const p1 = toScreen(polarPoint(tip, sizeWorld, dirAngle + 0.28));
  const p2 = toScreen(polarPoint(tip, sizeWorld, dirAngle - 0.28));
  ctx.beginPath();
  ctx.moveTo(sTip.x, sTip.y);
  ctx.lineTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.closePath();
  ctx.fill();
}

const SNAP_LABEL_HEIGHT = 17;
const LABEL_MARGIN = 6;

function snapLabelTop(y: number, height: number): number {
  const top = y - 22 >= LABEL_MARGIN ? y - 22 : y + 11;
  return Math.min(top, Math.max(LABEL_MARGIN, height - SNAP_LABEL_HEIGHT - LABEL_MARGIN));
}

function drawOsnapMarker(
  ctx: CanvasRenderingContext2D,
  sp: Point2D,
  kind: string,
  label: string,
  canvasWidth = 10000,
  canvasHeight = 10000,
): void {
  const r = 6;
  ctx.save();
  ctx.strokeStyle = '#4ade80';
  ctx.lineWidth = 2;
  ctx.setLineDash([]);

  switch (kind) {
    case 'endpoint':
      ctx.strokeRect(sp.x - r, sp.y - r, r * 2, r * 2);
      break;
    case 'midpoint':
      ctx.beginPath();
      ctx.moveTo(sp.x, sp.y - r - 1);
      ctx.lineTo(sp.x + r + 1, sp.y + r);
      ctx.lineTo(sp.x - r - 1, sp.y + r);
      ctx.closePath();
      ctx.stroke();
      break;
    case 'center':
    case 'geometricCenter':
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case 'quadrant':
      ctx.beginPath();
      ctx.moveTo(sp.x, sp.y - r - 1);
      ctx.lineTo(sp.x + r + 1, sp.y);
      ctx.lineTo(sp.x, sp.y + r + 1);
      ctx.lineTo(sp.x - r - 1, sp.y);
      ctx.closePath();
      ctx.stroke();
      break;
    case 'intersection':
      ctx.beginPath();
      ctx.moveTo(sp.x - r, sp.y - r);
      ctx.lineTo(sp.x + r, sp.y + r);
      ctx.moveTo(sp.x + r, sp.y - r);
      ctx.lineTo(sp.x - r, sp.y + r);
      ctx.stroke();
      break;
    case 'perpendicular':
      ctx.beginPath();
      ctx.moveTo(sp.x - r, sp.y + r);
      ctx.lineTo(sp.x + r, sp.y + r);
      ctx.moveTo(sp.x - r, sp.y + r);
      ctx.lineTo(sp.x - r, sp.y - r);
      ctx.moveTo(sp.x - r, sp.y);
      ctx.lineTo(sp.x, sp.y);
      ctx.lineTo(sp.x, sp.y + r);
      ctx.stroke();
      break;
    case 'tangent':
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, r - 1, 0, Math.PI * 2);
      ctx.moveTo(sp.x - r - 2, sp.y - r + 1);
      ctx.lineTo(sp.x + r + 2, sp.y - r + 1);
      ctx.stroke();
      break;
    case 'insertion':
      ctx.beginPath();
      ctx.strokeRect(sp.x - r, sp.y - r, r * 1.35, r * 1.35);
      ctx.strokeRect(sp.x - r * 0.35, sp.y - r * 0.35, r * 1.35, r * 1.35);
      break;
    case 'extension':
      ctx.beginPath();
      ctx.moveTo(sp.x - r - 2, sp.y);
      ctx.lineTo(sp.x + r + 2, sp.y);
      ctx.moveTo(sp.x, sp.y - r - 2);
      ctx.lineTo(sp.x, sp.y + r + 2);
      ctx.stroke();
      break;
    case 'parallel':
      ctx.beginPath();
      ctx.moveTo(sp.x - r, sp.y + r * 0.6);
      ctx.lineTo(sp.x + r * 0.3, sp.y - r);
      ctx.moveTo(sp.x - r * 0.3, sp.y + r);
      ctx.lineTo(sp.x + r, sp.y - r * 0.6);
      ctx.stroke();
      break;
    default:
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, r - 1, 0, Math.PI * 2);
      ctx.moveTo(sp.x - r, sp.y - r);
      ctx.lineTo(sp.x + r, sp.y + r);
      ctx.moveTo(sp.x + r, sp.y - r);
      ctx.lineTo(sp.x - r, sp.y + r);
      ctx.stroke();
      break;
  }

  // Tooltip pill — flip inward near canvas edges so labels are never clipped by side panels.
  if (label) {
    ctx.font = '600 10px "Inter", sans-serif';
    const tw = ctx.measureText(label).width;
    const boxW = tw + 10;
    const boxH = SNAP_LABEL_HEIGHT;
    const margin = LABEL_MARGIN;
    const prefX = sp.x + 11;
    const bx =
      prefX + boxW <= canvasWidth - margin
        ? Math.max(margin, prefX)
        : Math.max(margin, Math.min(sp.x - 11 - boxW, canvasWidth - boxW - margin));
    const by = snapLabelTop(sp.y, canvasHeight);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#bbf7d0';
    ctx.fillText(label, bx + 5, by + 12);
  }
  ctx.restore();
}

/** papirrum-skriv: guide lines, the OSNAP marker and the crosshair of a command drawing on the sheet (paper mm). */
function drawPaperCommandGuides(
  ctx: CanvasRenderingContext2D,
  overlay: RenderOverlayState,
  paperToScreen: (p: Point2D) => Point2D,
  width: number,
  height: number,
): void {
  for (const rb of overlay.rubberBands) {
    const a = paperToScreen(rb.p1);
    const b = paperToScreen(rb.p2);
    ctx.save();
    ctx.strokeStyle = rb.color ?? '#0284c7';
    ctx.lineWidth = 1.25;
    if (rb.dashed !== false) ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }
  if (overlay.snap && overlay.snap.kind && overlay.snap.kind !== 'grid') {
    drawOsnapMarker(ctx, paperToScreen(overlay.snap.point), overlay.snap.kind, overlay.snapLabel ?? overlay.snap.label, width, height);
  }
  const at = overlay.snap ? paperToScreen(overlay.snap.point) : overlay.cursorScreen;
  if (at) drawCrosshair(ctx, at, width, height, false, false);
}

/** papirrum-skriv: the selection window on the sheet (blue window, green crossing), as in Model Space. */
/** Grips of the selected sheet objects: blue squares, the hot one red, as in Model Space. */
function drawPaperGrips(ctx: CanvasRenderingContext2D, grips: { point: Point2D; hot?: boolean }[], paperToScreen: (p: Point2D) => Point2D): void {
  ctx.save();
  ctx.lineWidth = 1;
  for (const g of grips) {
    const p = paperToScreen(g.point);
    ctx.fillStyle = g.hot ? '#ef4444' : '#2563eb';
    ctx.strokeStyle = '#ffffff';
    ctx.fillRect(p.x - 4, p.y - 4, 8, 8);
    ctx.strokeRect(p.x - 4, p.y - 4, 8, 8);
  }
  ctx.restore();
}

function drawPaperSelectionBox(
  ctx: CanvasRenderingContext2D,
  box: NonNullable<RenderOverlayState['selectionBox']>,
  paperToScreen: (p: Point2D) => Point2D,
): void {
  const a = paperToScreen(box.startWorld);
  const b = paperToScreen(box.endWorld);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  ctx.save();
  ctx.fillStyle = box.crossing ? 'rgba(34, 197, 94, 0.12)' : 'rgba(59, 130, 246, 0.12)';
  ctx.strokeStyle = box.crossing ? '#16a34a' : '#2563eb';
  ctx.lineWidth = 1;
  if (box.crossing) ctx.setLineDash([5, 4]);
  ctx.fillRect(x, y, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  ctx.strokeRect(x, y, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  ctx.restore();
}

function drawCrosshair(
  ctx: CanvasRenderingContext2D,
  pos: Point2D,
  width: number,
  height: number,
  showPickbox: boolean,
  isDark: boolean,
): void {
  const x = Math.round(pos.x) + 0.5;
  const y = Math.round(pos.y) + 0.5;
  const arm = 36;
  const pb = 5;

  ctx.save();
  ctx.strokeStyle = isDark ? 'rgba(226, 232, 240, 0.65)' : 'rgba(15, 23, 42, 0.65)';
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x - arm, y);
  ctx.lineTo(x + arm, y);
  ctx.moveTo(x, y - arm);
  ctx.lineTo(x, y + arm);
  ctx.stroke();

  if (showPickbox) {
    ctx.strokeStyle = isDark ? '#e2e8f0' : '#0f172a';
    ctx.strokeRect(x - pb, y - pb, pb * 2, pb * 2);
  }
  ctx.restore();
}

function drawDynamicInputHud(
  ctx: CanvasRenderingContext2D,
  cursorScreen: Point2D,
  basePoint: Point2D,
  targetPoint: Point2D,
  precision: number,
  isDark: boolean,
  canvasWidth = 10000,
  canvasHeight = 10000,
): void {
  const d = dist(basePoint, targetPoint);
  const ang = ((angleBetweenPoints(basePoint, targetPoint) * RAD2DEG) % 360 + 360) % 360;
  const text = `${d.toFixed(precision)}  <  ${ang.toFixed(1)}°`;
  ctx.save();
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Consolas, monospace';
  const tw = ctx.measureText(text).width;
  const boxW = tw + 14;
  const boxH = 21;
  const gap = 18;
  const margin = 8;
  const x =
    cursorScreen.x + gap + boxW <= canvasWidth - margin
      ? Math.max(margin, cursorScreen.x + gap)
      : Math.max(margin, cursorScreen.x - gap - boxW);
  const y =
    cursorScreen.y + gap + boxH <= canvasHeight - margin
      ? Math.max(margin, cursorScreen.y + gap)
      : Math.max(margin, cursorScreen.y - gap - boxH);
  ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.94)';
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, boxW, boxH, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = isDark ? '#e0f2fe' : '#0369a1';
  ctx.fillText(text, x + 7, y + 14);
  ctx.restore();
}


/**
 * Extents of the model geometry visible in one paper viewport (frozen layers excluded), matching the
 * PDF plot's FIT rule. Cached per entity list + block table + styles/scale + frozen set + live layer state (on,
 * frozen, plot), so the render loop does not re-measure and editing a block (BSAVE) or toggling a layer refits at
 * once. The layers of an XREF live in the XREF object itself: a change there gives a new entity list.
 */
interface ViewportFitBox {
  size: { width: number; height: number };
  center: Point2D;
  points?: Pick<CadDocument['settings'], 'pdmode' | 'pdsize'>;
}
interface ViewportFitCacheEntry {
  textStyles: CadDocument['textStyles'];
  dimStyle: CadDocument['dimStyle'];
  dimStyles: CadDocument['dimStyles'];
  annotativeScale: number;
  byKey: Map<string, ViewportFitBox>;
}
const viewportFitCache = new WeakMap<readonly CadEntity[], WeakMap<CadDocument['blocks'], ViewportFitCacheEntry>>();
function viewportFitLayerKey(layers: CadDocument['layers']): string {
  let key = '';
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (!l.visible || l.frozen || l.printable === false) {
      key += `${l.name.length}:${l.name}:${l.visible ? '' : 'o'}${l.frozen ? 'f' : ''}${l.printable === false ? 'p' : ''};`;
    }
  }
  return key;
}
export function viewportFitBox(doc: CadDocument, frozenLayers: readonly string[]): ViewportFitBox {
  const key = `${doc.settings.pdmode}/${doc.settings.pdsize}#${frozenLayers.map((n) => n.toLowerCase()).sort().join('|')}#${viewportFitLayerKey(doc.layers)}`;
  const annotativeScale = doc.settings.annotativeScale ?? 1;
  let byBlocks = viewportFitCache.get(doc.entities);
  if (!byBlocks) {
    byBlocks = new WeakMap();
    viewportFitCache.set(doc.entities, byBlocks);
  }
  let entry = byBlocks.get(doc.blocks);
  if (
    !entry ||
    entry.textStyles !== doc.textStyles ||
    entry.dimStyle !== doc.dimStyle ||
    entry.dimStyles !== doc.dimStyles ||
    entry.annotativeScale !== annotativeScale
  ) {
    entry = {
      textStyles: doc.textStyles,
      dimStyle: doc.dimStyle,
      dimStyles: doc.dimStyles,
      annotativeScale,
      byKey: new Map(),
    };
    byBlocks.set(doc.blocks, entry);
  }
  const hit = entry.byKey.get(key);
  if (hit) return hit;
  // What this viewport prints (the PDF's rule): no Plot-off or viewport-frozen layers.
  const bb = plotExtents(doc, doc.entities, { frozenLayers }) ?? { minX: -50, minY: -50, maxX: 50, maxY: 50 };
  const out = { size: bboxSize(bb), center: bboxCenter(bb), points: plotPointSettings(doc, lowerLayerSet(frozenLayers)) };
  entry.byKey.set(key, out);
  return out;
}

function sheetModelView(doc: CadDocument, scale: number, drawW: number, drawH: number, pxPerMm: number, windowBox?: BBox) {
  const bb = windowBox ?? (scale > 0 ? modelPlotExtents(doc) : plotExtents(doc)) ?? { minX: -50, minY: -50, maxX: 50, maxY: 50 };
  const sz = bboxSize(bb);
  const ctr = bboxCenter(bb);
  const zoom = computeViewportModelTransform(
    { x: 0, y: 0, width: drawW / pxPerMm, height: drawH / pxPerMm, scale, camera: doc.camera },
    doc.settings.units,
    { size: sz, center: ctr, points: scale > 0 ? undefined : plotPointSettings(doc) },
  ).paperMmPerModelUnit * pxPerMm;
  return { sz, ctr, zoom };
}

/**
 * Paper Space / Plot Layout WYSIWYG Preview Sheet!
 */
/**
 * Screen placement of a layout's paper sheet (the same math `renderPaperSpaceLayout` draws with),
 * so the canvas can map a click on the sheet to paper millimetres.
 */
export interface PaperViewportScreenTransform {
  id: string;
  rect: { x: number; y: number; w: number; h: number };
  clipScreen?: Point2D[];
  toScreen: (modelPt: Point2D) => Point2D;
  toModel: (screenPt: Point2D) => Point2D;
  zoom: number;
  frozenLayers: readonly string[];
}

function pointInPolygon2D(pt: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const intersect =
      a.y > pt.y !== b.y > pt.y &&
      pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Resolve all Paper Space viewports on screen with their exact model<->screen transforms
 * (identical to `renderPaperSpaceLayout`), so MEASUREGEOM / DIST / AREA / ID measure true model scale.
 */
export function listPaperViewportTransforms(
  width: number,
  height: number,
  doc: CadDocument,
  layout: LayoutConfig,
  paperView?: PaperViewTransform,
): PaperViewportScreenTransform[] {
  const { pw, ph, pxPerMm, sx, sy } = computePaperSheetTransform(width, height, layout, paperView);
  const sheetW = pw * pxPerMm;
  const sheetH = ph * pxPerMm;
  if (layout.viewports && layout.viewports.length > 0) {
    const out: PaperViewportScreenTransform[] = [];
    for (const vp of layout.viewports) {
      const fit = vp.scale > 0 ? null : viewportFitBox(doc, vp.frozenLayers);
      const vx = sx + vp.x * pxPerMm;
      const vy = sy + sheetH - (vp.y + vp.height) * pxPerMm;
      const vw = vp.width * pxPerMm;
      const vh = vp.height * pxPerMm;
      const vpZoom = computeViewportModelTransform(vp, doc.settings.units, fit).paperMmPerModelUnit * pxPerMm;
      const vpCenter = vp.scale > 0 ? { x: vp.camera.x, y: vp.camera.y } : fit!.center;
      const cx = vx + vw * 0.5;
      const cy = vy + vh * 0.5;
      const safeZoom = Math.max(vpZoom, 1e-9);
      const clipScreen =
        vp.clipPolygon && vp.clipPolygon.length >= 3
          ? vp.clipPolygon.map((p) => ({ x: sx + p.x * pxPerMm, y: sy + sheetH - p.y * pxPerMm }))
          : undefined;
      out.push({
        id: vp.id,
        rect: { x: vx, y: vy, w: vw, h: vh },
        clipScreen,
        zoom: safeZoom,
        frozenLayers: vp.frozenLayers,
        toScreen: (p) => ({ x: cx + (p.x - vpCenter.x) * safeZoom, y: cy - (p.y - vpCenter.y) * safeZoom }),
        toModel: (s) => ({ x: vpCenter.x + (s.x - cx) / safeZoom, y: vpCenter.y - (s.y - cy) / safeZoom }),
      });
    }
    return out;
  }

  // Default single full-sheet viewport
  const margin = layout.pageMargin === 'full' ? 0 : 10 * pxPerMm;
  const tbH = layout.showTitleBlock ? 22 * pxPerMm : 0;
  const inset = layout.pageMargin === 'full' ? 0 : (4 / 72) * 25.4 * pxPerMm;
  const drawX = sx + margin + inset;
  const drawY = sy + margin + inset;
  const drawW = sheetW - margin * 2 - 2 * inset;
  const drawH = sheetH - margin * 2 - tbH - 2 * inset;
  const { ctr, zoom } = sheetModelView(doc, layout.scale, drawW, drawH, pxPerMm);
  const safeZoom = Math.max(zoom, 1e-9);
  const drawCx = drawX + drawW * 0.5;
  const drawCy = drawY + drawH * 0.5;
  return [
    {
      id: '__default__',
      rect: { x: drawX, y: drawY, w: drawW, h: drawH },
      zoom: safeZoom,
      frozenLayers: [],
      toScreen: (p) => ({ x: drawCx + (p.x - ctr.x) * safeZoom, y: drawCy - (p.y - ctr.y) * safeZoom }),
      toModel: (s) => ({ x: ctr.x + (s.x - drawCx) / safeZoom, y: ctr.y - (s.y - drawCy) / safeZoom }),
    },
  ];
}

export function resolvePaperViewportAtScreen(
  screenPt: Point2D,
  width: number,
  height: number,
  doc: CadDocument,
  layout: LayoutConfig,
  paperView?: PaperViewTransform,
  preferredId?: string | null,
): PaperViewportScreenTransform | null {
  const list = listPaperViewportTransforms(width, height, doc, layout, paperView);
  const hit = (vp: PaperViewportScreenTransform) => {
    if (vp.clipScreen && vp.clipScreen.length >= 3) return pointInPolygon2D(screenPt, vp.clipScreen);
    return (
      screenPt.x >= vp.rect.x &&
      screenPt.x <= vp.rect.x + vp.rect.w &&
      screenPt.y >= vp.rect.y &&
      screenPt.y <= vp.rect.y + vp.rect.h
    );
  };
  if (preferredId) {
    const pref = list.find((vp) => vp.id === preferredId);
    if (pref && hit(pref)) return pref;
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (hit(list[i])) return list[i];
  }
  return null;
}

export function paperSheetPlacement(
  width: number,
  height: number,
  layout: LayoutConfig,
  paperView?: PaperViewTransform,
): { sx: number; sy: number; sheetW: number; sheetH: number; pxPerMm: number; pw: number; ph: number } {
  // Same transform as the drawn sheet and MVIEW placement (core/paperSheet), plus the sheet size in pixels.
  const { pw, ph, pxPerMm, sx, sy } = computePaperSheetTransform(width, height, layout, paperView);
  return { sx, sy, sheetW: pw * pxPerMm, sheetH: ph * pxPerMm, pxPerMm, pw, ph };
}

export function renderPaperSpaceLayout(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  layout: LayoutConfig,
  paperView?: PaperViewTransform,
  plotArea?: PlotAreaChoice,
  /** The PDF dialog's preview: viewport frames as the PDF prints them (none when Print border is off), no labels. */
  forPlot = false,
): void {
  // Desk backdrop
  ctx.fillStyle = '#242933';
  ctx.fillRect(0, 0, width, height);

  // Shared with MVIEW mouse placement so clicks map 1:1 onto the drawn sheet (top pad keeps the banner clear).
  const { pw, ph, pxPerMm, sx, sy } = computePaperSheetTransform(width, height, layout, paperView);
  const sheetW = pw * pxPerMm;
  const sheetH = ph * pxPerMm;

  // Sheet shadow & crisp white paper
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(sx, sy, sheetW, sheetH);
  ctx.restore();

  const isFullPage = layout.pageMargin === 'full';
  const margin = isFullPage ? 0 : 10 * pxPerMm;
  // The sheet exactly as the PDF lays it out, on the canvas and in the PDF dialog's preview alike: a 22 mm title block
  // and the model window 4 pt inside the border (or edge-to-edge in Full page mode), also when zoomed out.
  const tbH = layout.showTitleBlock ? 22 * pxPerMm : 0;
  const inset = isFullPage ? 0 : (4 / 72) * 25.4 * pxPerMm;
  const drawX = sx + margin + inset;
  const drawY = sy + margin + inset;
  const drawW = sheetW - margin * 2 - 2 * inset;
  const drawH = sheetH - margin * 2 - tbH - 2 * inset;

  // The sheet frames what prints, exactly as the PDF does (a DEFPOINTS frame far away does not shrink the part).
  const hasViewports = Boolean(layout.viewports && layout.viewports.length > 0);
  const resolvedArea = hasViewports ? { doc, windowBox: undefined } : resolvePlotArea(doc, plotArea);
  const windowBox = resolvedArea.windowBox;
  const areaDoc = windowBox
    ? {
        ...resolvedArea.doc,
        entities: resolvedArea.doc.entities.filter((e) => {
          if (e.type === 'xline' || e.type === 'ray' || e.type === 'point') return true;
          const eb = entityBBox(e, resolvedArea.doc);
          return !isBBoxValid(eb) || (eb.maxX >= windowBox.minX && eb.minX <= windowBox.maxX && eb.maxY >= windowBox.minY && eb.minY <= windowBox.maxY);
        }),
      }
    : resolvedArea.doc;
  const { sz, ctr, zoom } = sheetModelView(areaDoc, layout.scale, drawW, drawH, pxPerMm, windowBox);
  const drawCx = drawX + drawW * 0.5;
  const drawCy = drawY + drawH * 0.5;
  const toScreen = (p: Point2D) => ({
    x: drawCx + (p.x - ctr.x) * zoom,
    y: drawCy - (p.y - ctr.y) * zoom,
  });

  const sheetPlotCtx = buildSheetPlotColorContext(doc, layout);

  // Multi-Viewport Paper Space (`MVIEW`) or Default Full-Sheet Viewport
  if (layout.viewports && layout.viewports.length > 0) {
    for (let index = 0; index < layout.viewports.length; index++) {
      const source = layout.viewports[index];
      const vp = paperView ? source : fitPlotViewport(layout, source, tbH / pxPerMm);
      // FIT viewports frame what is visible in THIS viewport (same rule and factor as the PDF plot).
      // The viewport's layer overrides, and its `x|A` freezes and colours on the Xrefs (xref-lag-i-laglisten-01).
      const vpDoc = viewportDocument(doc, vp);
      const fit = vp.scale > 0 ? null : viewportFitBox(vpDoc, vp.frozenLayers);
      const vpt = computeViewportModelTransform(vp, doc.settings.units, fit);
      const vx = sx + vp.x * pxPerMm;
      const vy = sy + sheetH - (vp.y + vp.height) * pxPerMm;
      const vw = vp.width * pxPerMm;
      const vh = vp.height * pxPerMm;
      const vcx = sx + vpt.paperCx * pxPerMm;
      const vcy = sy + sheetH - vpt.paperCy * pxPerMm;
      const vpZoom = vpt.paperMmPerModelUnit * pxPerMm;
      const vpCenter = { x: vpt.modelCx, y: vpt.modelCy };
      const vpToScreen = (p: Point2D) => ({
        x: vcx + (p.x - vpCenter.x) * vpZoom,
        y: vcy - (p.y - vpCenter.y) * vpZoom,
      });
      const frozenSet = new Set(vp.frozenLayers.map((n) => n.toLowerCase()));
      ctx.save();
      ctx.beginPath();
      if (vp.clipPolygon && vp.clipPolygon.length >= 3) {
        ctx.moveTo(sx + vp.clipPolygon[0].x * pxPerMm, sy + sheetH - vp.clipPolygon[0].y * pxPerMm);
        for (let i = 1; i < vp.clipPolygon.length; i++) {
          ctx.lineTo(sx + vp.clipPolygon[i].x * pxPerMm, sy + sheetH - vp.clipPolygon[i].y * pxPerMm);
        }
        ctx.closePath();
      } else {
        ctx.rect(vx, vy, vw, vh);
      }
      ctx.clip();
      // View twist rotates the model CCW on the sheet (+Y up => -twistRad in Canvas2D +Y down) around the viewport centre.
      if (vpt.twistRad !== 0) {
        ctx.translate(vcx, vcy);
        ctx.rotate(-vpt.twistRad);
        ctx.translate(-vcx, -vcy);
      }
      const cull = viewportModelCullBounds(vp, vpt);
      drawDocumentEntitiesFast(
        ctx,
        forPaper(vpDoc, vpt.paperMmPerModelUnit),
        {
          toScreen: vpToScreen,
          zoom: vpZoom,
          theme: 'light',
          viewDiagWorld: Math.hypot(sz.width, sz.height) * 2,
          monochrome: sheetPlotCtx.monochrome,
          plotCtx: sheetPlotCtx,
          paperPxPerMm: pxPerMm,
          isPaperSpace: true,
          linetypeSpace: { kind: 'viewport', paperMmPerUnit: vpt.paperMmPerModelUnit },
          pointPlot: { pxPerMm, windowHeightMm: vh / pxPerMm, fit: vp.scale <= 0 },
        },
        vpCenter.x,
        vpCenter.y,
        vcx,
        vcy,
        cull.minX,
        cull.minY,
        cull.maxX,
        cull.maxY,
        EMPTY_SELECTED_SET,
        null,
        frozenSet,
        true,
      );
      ctx.restore();
      const prints = viewportPrintsBorder(doc, vp);
      ctx.save();
      if (forPlot) {
        // Exactly the PDF: a 0.35 pt grey frame when it prints, nothing otherwise.
        if (prints) {
          ctx.strokeStyle = '#8c949e';
          ctx.lineWidth = Math.max(0.5, (0.35 / 72) * 25.4 * pxPerMm);
          ctx.strokeRect(vx, vy, vw, vh);
        }
      } else {
        // On the sheet the frame always shows so the viewport can be seen and picked: solid when it prints, a faint
        // dashed line when it does not (Print border off, or a layer such as DEFPOINTS that does not print).
        ctx.strokeStyle = vp.locked ? '#0284c7' : prints ? '#64748b' : '#a3adbb';
        ctx.lineWidth = 1;
        ctx.setLineDash(prints ? [] : [4, 3]);
        ctx.strokeRect(vx, vy, vw, vh);
        ctx.setLineDash([]);
        ctx.fillStyle = '#0284c7';
        ctx.font = '600 9px Inter, sans-serif';
        if (paperView) {
          const scale = vp.scale > 0 ? formatDrawingScale(vp.scale) : trUi('Fit (auto)', canvasLabelLang);
          ctx.fillText(`${trUi('Viewport', canvasLabelLang)} ${index + 1} · ${scale}`, vx + 4, vy + 11, Math.max(1, vw - 8));
        }
      }
      ctx.restore();
    }
  } else {
    // Clip & draw default single viewport geometry on paper
    ctx.save();
    ctx.beginPath();
    ctx.rect(drawX, drawY, drawW, drawH);
    ctx.clip();
    if (windowBox) {
      const w0 = toScreen({ x: windowBox.minX, y: windowBox.maxY });
      const w1 = toScreen({ x: windowBox.maxX, y: windowBox.minY });
      ctx.beginPath();
      ctx.rect(Math.min(w0.x, w1.x), Math.min(w0.y, w1.y), Math.abs(w1.x - w0.x), Math.abs(w1.y - w0.y));
      ctx.clip();
    }

    const pMinW = {
      x: windowBox ? Math.max(ctr.x - (drawW * 0.5) / Math.max(zoom, 1e-9), windowBox.minX) : ctr.x - (drawW * 0.5) / Math.max(zoom, 1e-9),
      y: windowBox ? Math.max(ctr.y - (drawH * 0.5) / Math.max(zoom, 1e-9), windowBox.minY) : ctr.y - (drawH * 0.5) / Math.max(zoom, 1e-9),
    };
    const pMaxW = {
      x: windowBox ? Math.min(ctr.x + (drawW * 0.5) / Math.max(zoom, 1e-9), windowBox.maxX) : ctr.x + (drawW * 0.5) / Math.max(zoom, 1e-9),
      y: windowBox ? Math.min(ctr.y + (drawH * 0.5) / Math.max(zoom, 1e-9), windowBox.maxY) : ctr.y + (drawH * 0.5) / Math.max(zoom, 1e-9),
    };
    drawDocumentEntitiesFast(
      ctx,
      forPaper(areaDoc, zoom / pxPerMm),
      {
        toScreen,
        zoom,
        theme: 'light',
        viewDiagWorld: Math.hypot(sz.width, sz.height) * 2,
        monochrome: sheetPlotCtx.monochrome,
        plotCtx: sheetPlotCtx,
        paperPxPerMm: pxPerMm,
        isPaperSpace: true,
        linetypeSpace: { kind: 'plot', paperMmPerUnit: zoom / pxPerMm },
        pointPlot: { pxPerMm, windowHeightMm: drawH / pxPerMm, fit: layout.scale <= 0 },
      },
      ctr.x,
      ctr.y,
      drawCx,
      drawCy,
      pMinW.x,
      pMinW.y,
      pMaxW.x,
      pMaxW.y,
      EMPTY_SELECTED_SET,
      null,
      undefined,
      true,
    );
    ctx.restore();
  }

  // Render paper-space entities (drawn directly on the sheet in mm)
  if (layout.paperEntities && layout.paperEntities.length > 0) {
    const paperToScreen = (p: Point2D) => ({ x: sx + p.x * pxPerMm, y: sy + sheetH - p.y * pxPerMm });
    for (const pe of layout.paperEntities) {
      if (!isEntityPlotted(pe, doc)) continue;
      drawEntity(ctx, pe, doc, {
        toScreen: paperToScreen,
        zoom: pxPerMm,
        theme: 'light',
        selected: false,
        hovered: false,
        ghost: false,
        viewDiagWorld: Math.hypot(pw, ph) * 2,
        monochrome: sheetPlotCtx.monochrome,
        plotCtx: sheetPlotCtx,
        paperPxPerMm: pxPerMm,
        paperSpaceEntity: true,
        fieldSpace: layout,
        linetypeSpace: { kind: 'paper' },
        pointPlot: { pxPerMm, windowHeightMm: ph },
      });
    }
  }

  // Outer engineering border (as on paper: none in Full page mode or on a sheet with its own title block and frame)
  ctx.save();
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1.4;
  if (sheetPrintsBorder(doc, layout)) {
    ctx.strokeRect(sx + margin, sy + margin, sheetW - margin * 2, sheetH - margin * 2);
  }

  // Title Block
  if (layout.showTitleBlock) {
    const tbY = sy + sheetH - margin - tbH;
    const tbW = sheetW - margin * 2;
    ctx.lineWidth = 1;
    ctx.strokeRect(sx + margin, tbY, tbW, tbH);

    const cols = titleBlockColumns(layout);
    const at = (f: number) => sx + margin + tbW * f;
    ctx.beginPath();
    for (const f of [cols.number, cols.material, cols.scale, cols.sheet]) {
      if (f === undefined) continue;
      ctx.moveTo(at(f), tbY); ctx.lineTo(at(f), tbY + tbH);
    }
    for (const [a, b] of cols.middle) {
      ctx.moveTo(at(a), tbY + tbH * 0.5); ctx.lineTo(at(b), tbY + tbH * 0.5);
    }
    ctx.stroke();

    // The same texts as the PDF, at the same place on the paper, with capitals as tall as the PDF's (pdf-alle-ark-01,
    // tekst-hoejde-versal-02): the sheet on screen is the title block on paper.
    const ptToPx = (25.4 / 72) * pxPerMm;
    ctx.save();
    ctx.beginPath();
    ctx.rect(sx + margin, tbY, tbW, tbH);
    ctx.clip();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const item of titleBlockTexts(doc, layout, pw * (72 / 25.4), 'Desk2D - ' + layout.name, canvasLabelLang)) {
      const capPx = item.sizePt * HELVETICA_CAP_EM * ptToPx;
      if (!item.text) continue;
      ctx.fillStyle = item.role === 'label' ? '#475569' : item.role === 'footer' ? '#64748b' : '#0f172a';
      setCadFont(ctx, capPx, TITLE_BLOCK_FONT, item.bold ? '700' : '400');
      ctx.fillText(item.text, sx + item.x * ptToPx, sy + sheetH - item.y * ptToPx);
    }
    ctx.restore();
  }
  ctx.restore();
}

const UX_OVERLAY_ENTITY_CAP = 150;
const UX_OVERLAY_MARKER_CAP = 200;

/**
 * Place a canvas inspection marker label cleanly inside the visible safe area (flipping left when near the right
 * edge or a side panel, and clamping inside window edges and floating panel insets).
 */
export function placeClampedMarkerLabel(
  sp: Point2D,
  markerRadius: number,
  labelWidth: number,
  labelHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  safeInsets?: UxSafeInsets,
  terminal = false,
): { x: number; y: number; width: number; height: number } {
  const margin = Math.max(LABEL_MARGIN, 8);
  const insetL = Math.max(0, safeInsets?.left ?? 0);
  const insetR = Math.max(0, safeInsets?.right ?? 0);
  const insetT = Math.max(0, safeInsets?.top ?? 0);
  const insetB = Math.max(0, safeInsets?.bottom ?? 0);
  const minLx = insetL + margin;
  const maxLx = Math.max(minLx + labelWidth, canvasWidth - insetR - margin);
  const minLy = insetT + margin;
  const maxLy = Math.max(minLy + labelHeight, canvasHeight - insetB - margin);

  const offset = markerRadius + 5;
  let bx = terminal ? sp.x - labelWidth / 2 : sp.x + offset;
  let by = terminal ? sp.y + markerRadius + 4 : sp.y - labelHeight / 2;
  if (!terminal && bx + labelWidth > maxLx) {
    bx = sp.x - offset - labelWidth;
  }
  bx = Math.max(minLx, Math.min(maxLx - labelWidth, bx));
  by = Math.max(minLy, Math.min(maxLy - labelHeight, by));
  return { x: bx, y: by, width: labelWidth, height: labelHeight };
}

function drawUxCanvasOverlay(
  ctx: CanvasRenderingContext2D,
  doc: CadDocument,
  ux: UxCanvasOverlay,
  toScreen: (p: Point2D) => Point2D,
  zoom: number,
  theme: 'dark' | 'light',
  viewDiagWorld: number,
  width: number,
  height: number,
  fieldSpace: FieldEvalContext['space'] = 'model',
  safeInsets?: UxSafeInsets,
): void {
  const isDark = theme === 'dark';
  const accentCyan = isDark ? '#38bdf8' : '#0284c7';
  const accentAmber = isDark ? '#fbbf24' : '#d97706';
  const accentRemoved = isDark ? '#fb923c' : '#ea580c';

  const drawBox = (
    box: { minX: number; minY: number; maxX: number; maxY: number },
    color: string,
    lineWidth: number,
    dashed: boolean,
    badge?: string,
  ) => {
    const a = toScreen({ x: box.minX, y: box.maxY });
    const b = toScreen({ x: box.maxX, y: box.minY });
    const x = Math.min(a.x, b.x) - 5;
    const y = Math.min(a.y, b.y) - 5;
    const w = Math.max(12, Math.abs(b.x - a.x) + 10);
    const h = Math.max(12, Math.abs(b.y - a.y) + 10);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dashed ? [6, 4] : []);
    ctx.strokeRect(x, y, w, h);
    if (badge) {
      ctx.font = '700 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(badge).width + 10;
      const bh = 18;
      const bx = x;
      const by = Math.max(4, y - bh - 3);
      ctx.fillStyle = color;
      ctx.fillRect(bx, by, tw, bh);
      ctx.fillStyle = '#0b1220';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge, bx + 5, by + bh / 2);
    }
    ctx.restore();
  };

  // 1. Highlighted entities (Find, Pre-Export, Count, Spell, etc.)
  if (ux.highlightIds && ux.highlightIds.size > 0) {
    let drawn = 0;
    for (const ent of doc.entities) {
      if (!ux.highlightIds.has(ent.id)) continue;
      if (drawn >= UX_OVERLAY_ENTITY_CAP && ent.id !== ux.activeHighlightId) continue;
      const isActive = ent.id === ux.activeHighlightId;
      drawEntity(ctx, ent, doc, {
        toScreen,
        zoom,
        theme,
        selected: false,
        hovered: isActive,
        ghost: false,
        viewDiagWorld,
        modelHeightPx: height,
        fieldSpace,
        parentColor: isActive ? accentAmber : accentCyan,
        forceColor: isActive ? accentAmber : accentCyan,
      });
      if (isActive && !ux.hideActiveHighlightBox) {
        const bb = entityBBox(ent, doc);
        if (bb) drawBox(bb, accentAmber, 2.5, false);
      }
      drawn++;
    }
  }

  // 1b. Non-mutating live preview ghosts (e.g. modeless Array preview, capped at 250 entities for 120 FPS)
  if (ux.ghostEntities && ux.ghostEntities.length > 0) {
    const GHOST_CAP = 250;
    const count = Math.min(ux.ghostEntities.length, GHOST_CAP);
    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.setLineDash([5, 3]);
    for (let i = 0; i < count; i++) {
      drawEntity(ctx, ux.ghostEntities[i], doc, {
        toScreen,
        zoom,
        theme,
        selected: false,
        hovered: false,
        ghost: true,
        viewDiagWorld,
        modelHeightPx: height,
        fieldSpace,
        parentColor: accentCyan,
        forceColor: accentCyan,
      });
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 2. Transient post-action canvas flash (OVERKILL, JOIN, FLATTEN, BURST, Pre-Export Fix)
  if (ux.flash) {
    const fl = ux.flash;
    const elapsed = Math.max(0, performance.now() - fl.startedAt);
    if (elapsed < fl.durationMs) {
      const reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const holdMs = Math.min(fl.durationMs * 0.6, 900);
      const alpha = reducedMotion
        ? 0.85
        : elapsed <= holdMs
          ? 0.92
          : Math.max(0, 0.92 * (1 - (elapsed - holdMs) / Math.max(1, fl.durationMs - holdMs)));

      ctx.save();
      ctx.globalAlpha = alpha;
      const totalItems = (fl.removedEntities?.length ?? 0) + (fl.changedIds?.length ?? 0);
      if (totalItems > UX_OVERLAY_ENTITY_CAP && fl.bounds) {
        drawBox(fl.bounds, accentCyan, 2.5, true, `${totalItems}`);
      } else {
        if (fl.removedEntities && fl.removedEntities.length > 0) {
          ctx.setLineDash([6, 4]);
          for (let i = 0; i < Math.min(fl.removedEntities.length, UX_OVERLAY_ENTITY_CAP); i++) {
            drawEntity(ctx, fl.removedEntities[i], doc, {
              toScreen,
              zoom,
              theme,
              selected: false,
              hovered: true,
              ghost: true,
              viewDiagWorld,
              parentColor: accentRemoved,
              forceColor: accentRemoved,
            });
          }
          ctx.setLineDash([]);
        }
        if (fl.changedIds && fl.changedIds.length > 0) {
          const idSet = new Set(fl.changedIds);
          let drawn = 0;
          for (const ent of doc.entities) {
            if (!idSet.has(ent.id)) continue;
            drawEntity(ctx, ent, doc, {
              toScreen,
              zoom,
              theme,
              selected: false,
              hovered: true,
              ghost: false,
              viewDiagWorld,
              parentColor: accentCyan,
              forceColor: accentCyan,
            });
            if (++drawn >= UX_OVERLAY_ENTITY_CAP) break;
          }
        }
      }
      if (fl.gapPoints && fl.gapPoints.length > 0) {
        for (let i = 0; i < Math.min(fl.gapPoints.length, 40); i++) {
          const sp = toScreen(fl.gapPoints[i]);
          ctx.strokeStyle = accentAmber;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 9, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  // 3. Draw inspection markers last so a highlighted edge cannot cross its own gap label.
  if (ux.markers && ux.markers.length > 0) {
    const totalMarkers = ux.markers.length;
    const crowded = totalMarkers > 24;
    const MAX_GAP_LABELS = 12;
    const reservedRects: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    const placedDots: Array<{ x: number; y: number }> = [];
    let gapLabelsDrawn = 0;

    // Draw the active marker first so it always receives priority for its full highlight & label.
    const drawOrder: number[] = [];
    const limit = Math.min(totalMarkers, UX_OVERLAY_MARKER_CAP);
    const activeIdx =
      ux.activeIndex !== undefined && ux.activeIndex >= 0 && ux.activeIndex < totalMarkers ? ux.activeIndex : -1;
    if (activeIdx >= 0) drawOrder.push(activeIdx);
    for (let i = 0; i < limit; i++) {
      if (i !== activeIdx) drawOrder.push(i);
    }

    // JOIN can label just one end of a measured gap. Reserve both rings before drawing
    // the first label, including the ring without a label and any later open contours.
    const gapRadius = crowded ? 5 : 8;
    const joinGaps = ux.gapFor?.command === 'JOIN';
    if (joinGaps) {
      for (const i of drawOrder) {
        const marker = ux.markers[i];
        if (marker.kind !== 'gap' || !marker.point) continue;
        const { x, y } = toScreen(marker.point);
        const r = i === activeIdx ? 11 : gapRadius;
        reservedRects.push({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });
      }
    }

    const overlapsReserved = (x0: number, y0: number, x1: number, y1: number): boolean => {
      for (let k = 0; k < reservedRects.length; k++) {
        const b = reservedRects[k];
        if (x0 < b.x1 + 3 && x1 > b.x0 - 3 && y0 < b.y1 + 3 && y1 > b.y0 - 3) return true;
      }
      return false;
    };

    const margin = Math.max(LABEL_MARGIN, 8);
    const minLx = Math.max(0, safeInsets?.left ?? 0) + margin;
    const maxLx = Math.max(minLx + 20, width - Math.max(0, safeInsets?.right ?? 0) - margin);
    const minLy = Math.max(0, safeInsets?.top ?? 0) + margin;
    const maxLy = Math.max(minLy + 20, height - Math.max(0, safeInsets?.bottom ?? 0) - margin);

    for (let oi = 0; oi < drawOrder.length; oi++) {
      const i = drawOrder[oi];
      const m = ux.markers[i];
      const isActive = i === activeIdx;
      const color =
        m.kind === 'gap' || m.kind === 'issue'
          ? accentAmber
          : m.kind === 'removed'
            ? accentRemoved
            : accentCyan;
      if (m.box) {
        drawBox(m.box, isActive ? accentAmber : color, isActive ? 2.5 : 1.5, m.kind === 'removed', m.label);
      } else if (m.point) {
        const sp = toScreen(m.point);
        // Cull markers clearly outside the canvas viewport
        if (sp.x < -30 || sp.x > width + 30 || sp.y < -30 || sp.y > height + 30) continue;

        // Under heavy clutter (50+ gaps zoomed out), skip nearly-coincident inactive dots so the screen stays readable
        if (crowded && !isActive && m.kind === 'gap') {
          let nearExisting = false;
          for (let k = 0; k < placedDots.length; k++) {
            const dx = placedDots[k].x - sp.x;
            const dy = placedDots[k].y - sp.y;
            if (dx * dx + dy * dy < 100) {
              nearExisting = true;
              break;
            }
          }
          if (nearExisting) continue;
        }
        placedDots.push(sp);

        const r = isActive ? 11 : m.kind === 'gap' ? gapRadius : 8;
        ctx.save();
        // When zoomed in, draw the exact opening span [p1, p2] as a crisp dashed accent segment
        if (m.span) {
          const sa = toScreen(m.span[0]);
          const sb = toScreen(m.span[1]);
          const spanPx = Math.hypot(sb.x - sa.x, sb.y - sa.y);
          if (spanPx >= 4) {
            ctx.strokeStyle = isActive ? accentAmber : color;
            ctx.lineWidth = isActive ? 2.5 : 2;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(sa.x, sa.y);
            ctx.lineTo(sb.x, sb.y);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
        ctx.strokeStyle = isActive ? accentAmber : color;
        ctx.lineWidth = isActive ? 2.5 : crowded && m.kind === 'gap' ? 1.75 : 2;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
        ctx.stroke();
        // Leave the grip visible inside a terminal ring.
        if (!m.terminal) {
          // Distinct cross inside circle for color-blind accessibility
          ctx.beginPath();
          ctx.moveTo(sp.x - r * 0.55, sp.y - r * 0.55);
          ctx.lineTo(sp.x + r * 0.55, sp.y + r * 0.55);
          ctx.moveTo(sp.x + r * 0.55, sp.y - r * 0.55);
          ctx.lineTo(sp.x - r * 0.55, sp.y + r * 0.55);
          ctx.stroke();
        }
        if (m.label && (!crowded || m.kind !== 'gap' || isActive || gapLabelsDrawn < MAX_GAP_LABELS)) {
          ctx.font = '700 11px Inter, system-ui, sans-serif';
          const tw = ctx.measureText(m.label).width + 10;
          const bh = 18;
          const offset = r + 5;
          let bx: number;
          let by: number;
          if (m.stackWithSnap) {
            bx = m.terminal ? sp.x - tw / 2 : sp.x + offset;
            if (bx + tw > maxLx) bx = Math.max(minLx, sp.x - offset - tw);
            const top = snapLabelTop(sp.y, height);
            const below = Math.max(sp.y + 5, top + SNAP_LABEL_HEIGHT + 5);
            by = below + bh <= maxLy ? below : top - 5 - bh;
            bx = Math.max(minLx, Math.min(maxLx - tw, bx));
            by = Math.max(minLy, Math.min(maxLy - bh, by));
          } else {
            const placed = placeClampedMarkerLabel(sp, r, tw, bh, width, height, safeInsets, Boolean(m.terminal));
            bx = placed.x;
            by = placed.y;
          }
          let skipForOverlap = m.kind === 'gap' && (joinGaps || !isActive) && overlapsReserved(bx, by, bx + tw, by + bh);
          if (skipForOverlap && joinGaps) {
            // Prefer the other side, then above or below when close to a panel.
            const opposite = bx > sp.x ? sp.x - offset - tw : sp.x + offset;
            const center = Math.max(minLx, Math.min(maxLx - tw, sp.x - tw / 2));
            for (let side = 0; side < 3; side++) {
              const x = side === 0 ? opposite : center;
              const y = side === 0 ? by : side === 1 ? sp.y - offset - bh : sp.y + offset;
              if (x < minLx || x + tw > maxLx || y < minLy || y + bh > maxLy) continue;
              if (overlapsReserved(x, y, x + tw, y + bh)) continue;
              bx = x;
              by = y;
              skipForOverlap = false;
              break;
            }
          }
          if (!skipForOverlap) {
            reservedRects.push({ x0: bx, y0: by, x1: bx + tw, y1: by + bh });
            if (m.kind === 'gap') gapLabelsDrawn++;
            ctx.fillStyle = isDark ? 'rgba(11,18,32,0.92)' : 'rgba(255,255,255,0.95)';
            ctx.fillRect(bx, by, tw, bh);
            ctx.strokeStyle = isActive ? accentAmber : color;
            ctx.lineWidth = isActive ? 1.5 : 1;
            ctx.strokeRect(bx, by, tw, bh);
            ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
            ctx.textBaseline = 'middle';
            ctx.fillText(m.label, bx + 5, by + bh / 2);
          }
        }
        ctx.restore();
      }
    }
  }
}

export interface PlotPreviewTileGrid {
  cols: number;
  rows: number;
  totalSheets: number;
  sheetW: number;
  sheetH: number;
  overlapMm: number;
  scale: number;
}

/**
 * Wave 1B: Live paper & tiled-poster preview for Plot PDF modal.
 * Shares `renderPaperSpaceLayout` and `plotDocForSheet` so preview matches vector PDF output 1:1.
 */
export function renderPlotPreview(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  doc: CadDocument,
  layout: LayoutConfig,
  tileGrid?: PlotPreviewTileGrid | null,
  plotArea?: PlotAreaChoice,
): void {
  if (!layout.tiledPrint || !tileGrid) {
    renderPaperSpaceLayout(ctx, width, height, doc, layout, undefined, plotArea, true);
    return;
  }
  const resolvedArea = resolvePlotArea(doc, plotArea);
  const windowBox = resolvedArea.windowBox;
  const areaDoc = windowBox
    ? {
        ...resolvedArea.doc,
        entities: resolvedArea.doc.entities.filter((e) => {
          if (e.type === 'xline' || e.type === 'ray' || e.type === 'point') return true;
          const eb = entityBBox(e, resolvedArea.doc);
          return !isBBoxValid(eb) || (eb.maxX >= windowBox.minX && eb.minX <= windowBox.maxX && eb.maxY >= windowBox.minY && eb.minY <= windowBox.maxY);
        }),
      }
    : resolvedArea.doc;
  const sheetPlotCtx = buildSheetPlotColorContext(areaDoc, layout);

  // Multi-sheet tiled poster preview
  ctx.fillStyle = '#1e2430';
  ctx.fillRect(0, 0, width, height);

  const stepX = Math.max(10, tileGrid.sheetW - tileGrid.overlapMm);
  const stepY = Math.max(10, tileGrid.sheetH - tileGrid.overlapMm);
  const totalPaperW = tileGrid.sheetW + Math.max(0, tileGrid.cols - 1) * stepX;
  const totalPaperH = tileGrid.sheetH + Math.max(0, tileGrid.rows - 1) * stepY;

  const pad = 22;
  const pxPerMm = Math.min(
    (width - pad * 2) / Math.max(1, totalPaperW),
    (height - pad * 2) / Math.max(1, totalPaperH),
  );
  const gridPxW = totalPaperW * pxPerMm;
  const gridPxH = totalPaperH * pxPerMm;
  const ox = (width - gridPxW) * 0.5;
  const oy = (height - gridPxH) * 0.5;

  // White combined poster surface
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(ox, oy, gridPxW, gridPxH);
  ctx.restore();

  // Draw model geometry scaled at 1:tileGrid.scale centered on tiled poster
  // Same extents as computeTiledPdfGrid and the tiled PDF.
  const bb = windowBox ?? plotExtents(areaDoc) ?? { minX: -50, minY: -50, maxX: 50, maxY: 50 };
  const sz = bboxSize(bb);
  const ctr = bboxCenter(bb);
  const unitToMm =
    areaDoc.settings.units === 'in'
      ? 25.4
      : areaDoc.settings.units === 'ft'
        ? 304.8
        : areaDoc.settings.units === 'cm'
          ? 10
          : areaDoc.settings.units === 'm'
            ? 1000
            : 1;
  const zoom = (unitToMm * pxPerMm) / Math.max(1e-4, tileGrid.scale);
  const cx = ox + gridPxW * 0.5;
  const cy = oy + gridPxH * 0.5;
  const toScreen = (p: Point2D) => ({
    x: cx + (p.x - ctr.x) * zoom,
    y: cy - (p.y - ctr.y) * zoom,
  });

  ctx.save();
  ctx.beginPath();
  ctx.rect(ox, oy, gridPxW, gridPxH);
  ctx.clip();
  if (windowBox) {
    const w0 = toScreen({ x: windowBox.minX, y: windowBox.maxY });
    const w1 = toScreen({ x: windowBox.maxX, y: windowBox.minY });
    ctx.beginPath();
    ctx.rect(Math.min(w0.x, w1.x), Math.min(w0.y, w1.y), Math.abs(w1.x - w0.x), Math.abs(w1.y - w0.y));
    ctx.clip();
  }
  const minW = {
    x: windowBox ? Math.max(ctr.x - (gridPxW * 0.5) / Math.max(zoom, 1e-9), windowBox.minX) : ctr.x - (gridPxW * 0.5) / Math.max(zoom, 1e-9),
    y: windowBox ? Math.max(ctr.y - (gridPxH * 0.5) / Math.max(zoom, 1e-9), windowBox.minY) : ctr.y - (gridPxH * 0.5) / Math.max(zoom, 1e-9),
  };
  const maxW = {
    x: windowBox ? Math.min(ctr.x + (gridPxW * 0.5) / Math.max(zoom, 1e-9), windowBox.maxX) : ctr.x + (gridPxW * 0.5) / Math.max(zoom, 1e-9),
    y: windowBox ? Math.min(ctr.y + (gridPxH * 0.5) / Math.max(zoom, 1e-9), windowBox.maxY) : ctr.y + (gridPxH * 0.5) / Math.max(zoom, 1e-9),
  };
  drawDocumentEntitiesFast(
    ctx,
    areaDoc,
    {
      toScreen,
      zoom,
      theme: 'light',
      viewDiagWorld: Math.hypot(sz.width, sz.height) * 2,
      monochrome: sheetPlotCtx.monochrome,
      plotCtx: sheetPlotCtx,
      paperPxPerMm: pxPerMm,
      isPaperSpace: true,
      linetypeSpace: { kind: 'plot', paperMmPerUnit: zoom / pxPerMm },
      // The printable height of one tile (10 mm margins, as computeTiledPdfGrid uses by default).
      pointPlot: { pxPerMm, windowHeightMm: Math.max(20, tileGrid.sheetH - 20) },
    },
    ctr.x,
    ctr.y,
    cx,
    cy,
    minW.x,
    minW.y,
    maxW.x,
    maxW.y,
    EMPTY_SELECTED_SET,
    null,
    undefined,
    true,
  );
  ctx.restore();

  // Draw individual sheet boundaries, overlap strips & tile labels
  ctx.save();
  for (let r = 0; r < tileGrid.rows; r++) {
    for (let c = 0; c < tileGrid.cols; c++) {
      const tx = ox + c * stepX * pxPerMm;
      const ty = oy + r * stepY * pxPerMm;
      const tw = tileGrid.sheetW * pxPerMm;
      const th = tileGrid.sheetH * pxPerMm;
      ctx.strokeStyle = 'rgba(2, 132, 199, 0.85)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(tx, ty, tw, th);
      ctx.setLineDash([]);

      if (tileGrid.overlapMm > 0 && c > 0) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
        ctx.fillRect(tx, ty, tileGrid.overlapMm * pxPerMm, th);
      }
      if (tileGrid.overlapMm > 0 && r > 0) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
        ctx.fillRect(tx, ty, tw, tileGrid.overlapMm * pxPerMm);
      }

      if (layout.tileCropMarks !== false && tw >= 36 && th >= 18) {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.font = '600 10px Inter, system-ui, sans-serif';
        ctx.fillText(`R${r + 1}·C${c + 1}`, tx + 5, ty + 13);
      }
    }
  }
  ctx.restore();
}
