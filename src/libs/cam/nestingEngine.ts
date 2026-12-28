import { panelSize } from '@core/panelSize';
import { includedKerf, isKerfToolpath, nestSourceIds } from './kerfSources';
import {
  bboxFromPoints,
  bboxSize,
  booleanLoops2D,
  bulgeToArc,
  decomposePolyline,
  dist,
  distPointToSegment,
  isFullEllipseSweep,
  normalizeAngle,
  Point2D,
  pointInPolygon,
  polygonArea,
  polygonBooleanArea,
  PolylineVertex,
  pt,
  rotatePoint,
  sampleEllipticalArc,
  samplePolyline,
} from '@geom/index';
import { removePolylineSpikes } from './nestPrep';
import { addLeftOut, addLeftOutLayers, entityCentre, isNestSheetFrameTrace, marksOnParts, nestLayerName, NO_LEFT_OUT, partLocator, type NestLeftOut } from './nestLeftOut';
import { parsePartTextNameAndQty } from './nestMaterials';
import { fitPartLabelInContour } from './nestSheetOverview';
import {
  formatNestSheetTitle,
  layoutNestSheetTitle,
  measureNestTitleCapUnits,
  measureNestTitleWidth,
  fitMaterialAndSheetTag,
  truncateTextByWidth,
  defaultNestSheetTitleHeight,
  type NestSheetTitleLayout,
  type NestSheetTitleOptions,
  type NestSheetTitleSheet,
} from './nestSheetTitle';
export {
  formatNestSheetTitle,
  layoutNestSheetTitle,
  measureNestTitleCapUnits,
  measureNestTitleWidth,
  fitMaterialAndSheetTag,
  truncateTextByWidth,
  defaultNestSheetTitleHeight,
  type NestSheetTitleLayout,
  type NestSheetTitleOptions,
  type NestSheetTitleSheet,
};
import { classifyCadName, isMarkLayerName, nestLayerQuestion } from '../laser/layerRoles';
import { nestSheetSuffix } from './nestSheetFiles';
import { nestSheetKey, nestSheetNumbers } from './nestSheetCut';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import {
  ArcEntity,
  CadDocument,
  CadEntity,
  CadUnit,
  closedEntityMeasure,
  createBlankDocument,
  createId,
  EllipseEntity,
  entityBBox,
  explodeEntity,
  explodeTextToPolylines,
  isEntityVisible,
  NON_PART_LAYER_RE,
  makeBaseProps,
  NestCopyTag,
  PolylineEntity,
  rotateEntity,
  sampleSplineEntity,
  TextEntity,
  translateEntity,
  isDrawingNoteLayer,
} from '@core/index';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

/** Default endpoint chaining tolerance (0.05 mm in document units), shared by 2D Nesting and CNC/CAM contours. */
export const DEFAULT_CHAIN_TOLERANCE_MM = 0.05;

export type NestSheetGrain = 'x' | 'y';

/** The part's fixed grain (degrees in the drawing, 0 = along X, folded to 0–180), or undefined when it has none. */
export function nestPartGrainDeg(part: Pick<ExtractedNestPart, 'outerEntities'>): number | undefined {
  const found = new Set<number>();
  for (const e of part.outerEntities) {
    const g = e.cutListMeta?.grainAngleDeg;
    if (typeof g === 'number' && Number.isFinite(g)) found.add(Math.round((((g % 180) + 180) % 180) * 1e6) / 1e6 % 180);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/** Kerf already in the part's outline (drawing units, Box Maker plates), or undefined. */
export function nestPartKerf(part: Pick<ExtractedNestPart, 'outerEntities'>): number | undefined {
  return includedKerf(part.outerEntities);
}

/** The part's own stock thickness from its cut-list data (drawing units), when its outline names exactly one. */
export function nestPartThickness(part: Pick<ExtractedNestPart, 'outerEntities'>): number | undefined {
  const found = new Set<number>();
  for (const e of part.outerEntities) {
    const t = e.cutListMeta?.thickness;
    if (typeof t === 'number' && Number.isFinite(t) && t > 0) found.add(t);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/** The two turns that lay a part's grain parallel to the sheet grain (the second is the first + 180°). */
export function grainRotationsDeg(grainDeg: number, sheetGrain: NestSheetGrain = 'x'): number[] {
  const norm = (d: number) => Math.round((((d % 360) + 360) % 360) * 1e6) / 1e6 % 360;
  const first = norm((sheetGrain === 'y' ? 90 : 0) - grainDeg);
  return [first, norm(first + 180)];
}

export function defaultChainTolerance(units: CadUnit): number {
  return DEFAULT_CHAIN_TOLERANCE_MM / (UNIT_TO_MM[units] ?? 1);
}

/** Layers that never hold parts (dimensions, centre lines, text, title block …): the same list as CNC / CAM Studio. */
const NON_CUTTING_LAYER_RE = NON_PART_LAYER_RE;

/** Whether a layer name marks non-cutting linework (dimensions, centre lines, hatch, text, construction). */
export function isNonCuttingLayer(name: string): boolean {
  return NON_CUTTING_LAYER_RE.test(name);
}


/**
 * Whether a layer holds marking (bend, fold, score, engrave …) by its name: the shared laser rule `isMarkLayerName`,
 * the same one the cutting-file SVG uses, so 2D Nesting, Laser Studio and the exports agree. A cut word always wins.
 */
export function isMarkingLayer(name: string): boolean {
  return isMarkLayerName(nestLayerName(name));
}

/** How Nesting Studio treats a layer it asked about: cut it (closed shapes are holes) or carry it as marking. */
export type NestLayerChoice = 'cut' | 'mark';

/**
 * A layer whose name says neither cut nor mark, holding closed shapes inside parts drawn on another layer, or text
 * and open lines on parts (an engraving frame on layer GRAVYR, bend lines on PIEGA). Nesting Studio asks about it.
 */
export interface NestDoubtfulLayerPartCount {
  partId: string;
  closed: number;
  open: number;
  texts: number;
}

export interface NestDoubtfulLayer {
  layer: string;
  /** Closed shapes that would be holes of a part on another layer. */
  closed: number;
  /** Open lines and arcs on parts. */
  open: number;
  /** Texts on parts. */
  texts: number;
  /** The answer given (`layerChoices`), undefined while not answered. */
  choice?: NestLayerChoice;
  /** Per-part counts so the UI can scale live counters when part quantities change. */
  byPart?: NestDoubtfulLayerPartCount[];
}

export type NestQuality = 'fast' | 'balanced' | 'high';
export type NestGravity = 'bottom-left' | 'left-bottom';
export type NestPlacementMode = 'next-to-drawing' | 'origin' | 'replace-originals';
export type NestFillStopReason = 'sheet-full' | 'max-copies' | 'time-budget';

/** Copies of one part the Parts sheet accepts and the engine nests. */
export const NEST_MAX_PART_QTY = 9999;
/** Fill Sheet stops here unless the caller asks for more; far above what fits on a real sheet with real parts. */
export const NEST_FILL_DEFAULT_LIMIT = 10000;
/** Hard ceiling for `maxFillCopies`, to bound memory and the size of the generated drawing. */
export const NEST_FILL_MAX_LIMIT = 100000;
/** Recent parts used as placement seeds while filling; see `tryPlaceOnSheet`. */
const FILL_SEED_WINDOW = 128;
/** Fill Sheet's first time budget in the Nesting Studio; each "Continue filling" doubles it. */
export const NEST_FILL_BASE_BUDGET_MS = 15000;
/** "Continue filling" doubles budget and copy limit at most this many times (15 s → 240 s). */
export const NEST_FILL_MAX_ROUND = 4;

/** Soft budget for the nesting strategies at a quality level, as the Nesting Studio runs them. */
export function nestTimeBudgetMs(quality: NestQuality): number {
  return quality === 'high' ? 5000 : quality === 'balanced' ? 3000 : 1500;
}

/** Hard worker timeout for one nesting run: both soft budgets plus room to build the result. */
export function nestWorkerTimeoutMs(options: Pick<NestOptions, 'timeBudgetMs' | 'fillSheet' | 'fillTimeBudgetMs'>): number {
  const main = options.timeBudgetMs ?? 4500;
  const fill = options.fillSheet ? options.fillTimeBudgetMs ?? main : 0;
  return main + fill + 15000;
}

// A second pass is speculative. Run it only on small, complete, ordinary sheet jobs.
export function highQualityProbeOptions(options: NestOptions, current: NestResult, requested: number): NestOptions | null {
  if (
    options.quality === 'high' || options.fillSheet || options.sheetContour ||
    current.sheetsUsed < 2 || current.timedOut || current.unplacedIds.length ||
    requested > 32 || current.placedCount !== requested || current.addedEntities.length > 256 ||
    current.extractedParts.length > 32 || current.durationMs > 250
  ) return null;
  return { ...options, quality: 'high', timeBudgetMs: 200 };
}

export function savesWholeSheet(current: NestResult, high: NestResult): boolean {
  return high.sheetsUsed > 0 && high.sheetsUsed < current.sheetsUsed &&
    high.placedCount === current.placedCount && !high.unplacedIds.length && !high.timedOut &&
    high.utilizationPct <= 100 && high.sheets.every((sheet) => sheet.utilizationPct <= 100);
}

export interface NestSheetPreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

export interface NestOptions {
  sheetWidth: number;
  sheetHeight: number;
  /** Minimum clearance gap between parts (in document units). */
  spacing?: number;
  /** Optional independent margin around sheet border. Defaults to `spacing` for backwards compatibility. */
  sheetMargin?: number;
  /** Extra kerf clearance added to spacing between parts (in document units). Default 0. */
  kerfAllowance?: number;
  /** Allowed rotation angles in degrees. Default `[0, 90, 180, 270]`. */
  allowedRotationsDeg?: number[];
  /** Per-part rotation override keyed by partId or source entityId. The user's own choice: it wins over the grain. */
  partRotationsDeg?: Record<string, number[]>;
  /**
   * Grain direction of the stock sheet (default `'x'`, along the sheet width). A part with a fixed grain
   * (`cutListMeta.grainAngleDeg`) only lies with its grain parallel to it, whatever `allowedRotationsDeg` says.
   */
  sheetGrain?: NestSheetGrain;
  /** Quantity per partId or source entityId. Default 1. */
  quantities?: Record<string, number>;
  /** Draw dashed sheet boundary rectangles on DEFPOINTS layer. Default true. */
  drawSheetFrames?: boolean;
  /** Draw text header above each sheet showing dimensions, part count, and utilization. Default false. */
  drawSheetLabels?: boolean;
  /** Horizontal gap between consecutive sheets. */
  sheetGap?: number;
  /** Bottom-left origin for Sheet 0. Defaults to `{ x: 0, y: 0 }`. */
  origin?: Point2D;
  /** Back-compat alias for `origin`. */
  originOffset?: Point2D;
  /** Packing optimization quality (`fast` | `balanced` | `high`). Default `balanced`. */
  quality?: NestQuality;
  /** Gravity compaction direction (`bottom-left` | `left-bottom`). Default `bottom-left`. */
  gravity?: NestGravity;
  /** Allow nesting smaller parts inside holes of larger parts. Default true. */
  allowPartInHole?: boolean;
  /** Group interior hole contours with their parent outer contour so parts move/rotate intact. Default true. */
  groupHoles?: boolean;
  /**
   * Carry marking (engraving, bend and fold lines and their texts) with the part it lies on, on its own layer, never
   * cut and never a hole; layers are read with the shared laser layer rule. Off for generic contour analysis.
   */
  attachMarkings?: boolean;
  /** With `attachMarkings`: the answer per layer Nesting Studio asked about (see `NestDoubtfulLayer`), by layer name. */
  layerChoices?: Record<string, NestLayerChoice>;
  /**
   * With `attachMarkings`: a layer that would be asked about but has no answer yet. `cut` (default: API, CLI and
   * agents nest as before) or `mark` (Nesting Studio: nothing on it is cut before the user has chosen).
   */
  undecidedLayers?: NestLayerChoice;
  /** Studio's answer for untagged CAM_KERF loops in a mixed drawing. Other callers retain their existing policy. */
  legacyKerf?: 'omit' | 'pack';
  /** Text that travels with a part as marking: as text (default) or as the lines of its letters. */
  markTextAs?: 'text' | 'strokes';
  /** Automatically chain touching open LINE / ARC / open POLYLINE entities into closed parts. Default true. */
  autoChainOpenContours?: boolean;
  /** Tolerance for chaining open endpoints (in document units). Default 0.05 mm equivalent. */
  chainTolerance?: number;
  /** Explode INSERT block references into nestable contours. Default true. */
  resolveBlocks?: boolean;
  /** Exclude DEFPOINTS / DIMENSIONS / CENTER / HATCH / hidden layers when auto-extracting. Default false for explicit API calls; true in UI. */
  excludeNonCuttingLayers?: boolean;
  /** Optional layer name to place all nested output part entities on. */
  outputLayer?: string;
  /** Auto-fill Sheet 1 with additional copies of the supplied parts until no more fit. Default false. */
  fillSheet?: boolean;
  /**
   * Maximum extra copies added in Auto-Fill Sheet mode. Default: as many as the free sheet area could ever hold
   * (free area ÷ smallest part area), at most `NEST_FILL_DEFAULT_LIMIT`. Never more than `NEST_FILL_MAX_LIMIT`.
   */
  maxFillCopies?: number;
  /** Soft wall-clock budget in milliseconds to keep interactive nesting responsive. Default 4500. */
  timeBudgetMs?: number;
  /**
   * Separate wall-clock budget for the Fill Sheet phase, counted from when it starts. Default: `timeBudgetMs`.
   * A fill that runs out of time stops with `fillStopReason: 'time-budget'` and can be rerun with a larger budget.
   */
  fillTimeBudgetMs?: number;
  /**
   * Clock for both soft budgets, in milliseconds. Default `Date.now`. Tests pass a clock that counts the engine's own
   * budget checks, so a result never depends on how busy the PC is.
   */
  clock?: () => number;
  /**
   * Remnant nesting (Preview): nest on ONE sheet shaped like this closed contour instead of a W × H rectangle.
   * Parts keep `sheetMargin` clearance to the outline and to every hole, are placed at the contour's own
   * world position, and never spill onto extra sheets. `sheetWidth` / `sheetHeight` / `origin` are ignored.
   */
  sheetContour?: NestSheetContour;
  /** UI language for generated sheet title labels (defaults to `'en'`). */
  lang?: AppLanguage;
  /** Optional user-edited part names keyed by `partId` (reflected in sheet titles, labels, and `nestCopy.partName`). */
  partNameOverrides?: Record<string, string>;
  /**
   * Separate-sheets-per-material groups: each group is nested independently onto its own sheets so materials are
   * never mixed on the same sheet and no part is ever counted twice (nesting-materialer-01).
   */
  materialGroups?: ReadonlyArray<{ name: string; partIds: readonly string[] }>;
  /** Optional single-material label for sheet headers and `nestCopy.material` (e.g. remnant nested for one material). */
  materialLabel?: string;
}

/** Dedicated non-cutting DXF layer for sheet boundary frames in Sheet DXF exports. */
export const NEST_SHEET_FRAME_LAYER = 'NEST_SHEET';
/** Dedicated non-cutting DXF layer for sheet titles and part labels in Sheet DXF exports. */
export const NEST_SHEET_LABEL_LAYER = 'NEST_LABELS';

function minDistToRing(p: Point2D, ring: readonly Point2D[]): number {
  let best = Infinity;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const d = distPointToSegment(p, ring[i], ring[(i + 1) % n]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Returns a clean interior label anchor point inside `outer` and outside every hole in `holes`.
 * Prevents part labels on L-shapes, U-shapes, and rings from landing outside the part or colliding
 * with a neighboring part tucked into a concave notch.
 */
export function computePartLabelPoint(
  outer: readonly Point2D[],
  holes: readonly (readonly Point2D[])[] = [],
): Point2D {
  const b = bboxFromPoints(outer);
  const center: Point2D = { x: (b.minX + b.maxX) * 0.5, y: (b.minY + b.maxY) * 0.5 };
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  if (outer.length < 3 || w <= 1e-9 || h <= 1e-9) return center;

  const clearance = (p: Point2D): number => {
    if (!pointInPolygon(p, outer)) return -1;
    for (const hole of holes) {
      if (hole.length >= 3 && pointInPolygon(p, hole)) return -1;
    }
    let d = minDistToRing(p, outer);
    for (const hole of holes) {
      if (hole.length >= 3) {
        const hd = minDistToRing(p, hole);
        if (hd < d) d = hd;
      }
    }
    return d;
  };

  const centerClear = clearance(center);
  if (centerClear >= Math.min(w, h) * 0.2) return center;

  let bestPt = center;
  let bestClear = centerClear;
  const steps = 9;
  for (let ix = 1; ix < steps; ix++) {
    const x = b.minX + (w * ix) / steps;
    for (let iy = 1; iy < steps; iy++) {
      const y = b.minY + (h * iy) / steps;
      const cand = { x, y };
      const c = clearance(cand);
      if (c > bestClear) {
        bestClear = c;
        bestPt = cand;
      }
    }
  }
  return bestClear > 0 ? bestPt : center;
}

/** A closed remnant outline (world coordinates) with forbidden cut-out zones inside it. */
export interface NestSheetContour {
  sourceEntityIds?: readonly string[];
  outer: Point2D[];
  holes: Point2D[][];
  /** Chordal sagitta of curved remnant edges (sampled arcs/circles), added to the edge clearance. */
  curvePad?: number;
}

export interface ExtractedNestHole {
  id: string;
  sourceEntityIds: string[];
  polygon: Point2D[];
  area: number;
  curvePad: number;
  entities: CadEntity[];
  /**
   * Source LINE / open POLYLINE ids whose drafting overshoot was cut off to close the contour, with the kept points.
   * Top-level entities only: lines inside a resolved block are not reported.
   */
  trimmedSourceGeometry?: Record<string, Point2D[]>;
}

export interface ExtractedNestPart {
  /** Stable unique part ID (source entity ID for direct closed contours, or deterministic unique ID). */
  id: string;
  /** Human-friendly label shown in the Nesting Studio part table. */
  label: string;
  /** Own part name discovered from marking text inside the part, block name, or inner label text (absent if unnamed). */
  partName?: string;
  /** Quantity suggested from drawing text near/inside the part (e.g. "ST-01 x2", "2 x ST-01", "2 stk."). */
  suggestedQty?: number;
  /** Raw text snippet that supplied `suggestedQty`, shown in UI tooltips so the user sees where it came from. */
  suggestedQtySource?: string;
  /** Matching untagged parts count once each unless the user opts into their repeated text quantity. */
  repeatedQty?: { groupId: string; qty: number };
  /** Competing counts or no unique owner for a nearby quantity. */
  ambiguousQty?: boolean;
  /** Original entity IDs from `doc.entities` that belong to this part (outer + holes). */
  sourceEntityIds: string[];
  /** Primary entity type / origin tag (`polyline`, `circle`, `ellipse`, `spline`, `chained`, `block`). */
  sourceKind: 'polyline' | 'circle' | 'ellipse' | 'spline' | 'chained' | 'block';
  layer: string;
  color: string;
  /** Closed outer polygon (world coordinates as extracted). */
  outerPolygon: Point2D[];
  /** Hole polygons strictly inside this outer contour (world coordinates). */
  holes: ExtractedNestHole[];
  /** Exact CAD entities making up the outer contour (transformed rigidly on placement). */
  outerEntities: CadEntity[];
  markingEntities?: CadEntity[];
  /**
   * Source LINE / open POLYLINE ids (outer + holes) whose drafting overshoot was cut off to close the contour,
   * with the points of the part that is kept. Top-level entities only: lines inside a resolved block are not reported.
   */
  trimmedSourceGeometry?: Record<string, Point2D[]>;
  /** Reported dimensions, separate from the packing bounds. */
  cutSize?: { width: number; height: number };
  /** Width and height of the unrotated conservative bounding box. */
  width: number;
  height: number;
  /** Gross area of outer contour. */
  grossArea: number;
  /** Net solid area (outer area minus union of hole areas). */
  netArea: number;
  /** Maximum outward chordal sagitta for curved contours so emitted true curves NEVER overlap or protrude. */
  curvePad: number;
  /** Analytic circle metadata when outer contour is an exact circle (enables O(1) exact circle-circle & exact cardinal bounds). */
  exactCircle?: { center: Point2D; radius: number };
  /**
   * Names of the blocks (and their insert layers), outermost first, that every object of the outer contour comes
   * from; absent for geometry outside blocks. A title block drawn as a block's lines is recognised by them.
   */
  blockNames?: readonly string[];
}

export interface SkippedNestEntity {
  entityId: string;
  entityType: CadEntity['type'];
  layer: string;
  reason: string;
}

export interface PartExtractionResult {
  parts: ExtractedNestPart[];
  skipped: SkippedNestEntity[];
  /** With `attachMarkings`: the layers Nesting Studio asks about, in drawing order. */
  doubtfulLayers?: NestDoubtfulLayer[];
  /** When `groupHoles` is false: number of interior contours that would be holes of another part. */
  detachedHoleCount: number;
  legacyKerfCount?: number;
  /** Already accounted for by the toolpath question, not unassigned marks. */
  omittedKerfIds?: Set<string>;
}

export interface NestedPartPlacement {
  sourceId: string;
  /** Unique Part ID from extraction. */
  partId: string;
  partLabel: string;
  placedEntityId: string;
  /** All entity IDs emitted for this placed part (outer + holes). */
  placedEntityIds: string[];
  sheetIndex: number;
  /** World X of placement bbox minX. */
  x: number;
  /** World Y of placement bbox minY. */
  y: number;
  /** Sheet-local X (0..sheetW). */
  localX: number;
  /** Sheet-local Y (0..sheetH). */
  localY: number;
  width: number;
  height: number;
  rotationDeg: number;
  /** True when placed inside a hole of another part on the same sheet. */
  nestedInHole?: boolean;
  /** Sheet-local outer polygon (0..sheetW, 0..sheetH) for fast SVG preview rendering. */
  previewOuter: Point2D[];
  /** Sheet-local hole polygons for fast SVG preview rendering. */
  previewHoles: Point2D[][];
  /** Sheet-local marking paths (engraving, bend lines; a text as its box), drawn dashed in the preview. */
  previewMarks?: Point2D[][];
}

export interface NestSheetPartCount {
  partId: string;
  label: string;
  width: number;
  height: number;
  count: number;
  /** Kerf already in the part's outline (`cutListMeta.kerf`, Box Maker): width / height are then the cut size. */
  kerf?: number;
}

export interface NestSheetSummary {
  sheetIndex: number;
  /** Material/layer group name when sheets are separated per material (nesting-materialer-01). */
  material?: string;
  /** 0-based sheet index within this material group (0 = Sheet 1 of this material). */
  materialSheetIndex?: number;
  /** Total sheet count for this material group. */
  materialSheetCount?: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
  placedCount: number;
  /** Per-part counts placed on this sheet, in the parts' original drawing/file order. */
  parts: NestSheetPartCount[];
  usedArea: number;
  utilizationPct: number;
  wastePct: number;
  /** Text objects on the parts of this sheet (engraving) that its cutting file does not hold. */
  textsLeft: number;
  /** Lines on the parts of this sheet that are neither cut nor marking, which its cutting file does not hold. */
  linesLeft: number;
  /** Dimensions and other annotation on the parts of this sheet that its cutting file does not hold. */
  otherLeft: number;
  /** What this sheet's cutting file leaves out, per layer. */
  leftByLayer: NonNullable<NestLeftOut['byLayer']>;
}

export interface NestResult {
  doc: CadDocument;
  sheetsUsed: number;
  utilizationPct: number;
  wastePct: number;
  placedCount: number;
  unplacedIds: string[];
  /** Detailed per-part unplaced reasons keyed by partId. */
  unplacedReasons: Record<string, string>;
  /** Parts laid with their fixed grain along the sheet grain (no own rotation choice in `partRotationsDeg`). */
  grainLockedPartIds?: string[];
  /** What the cutting files leave out: parts that did not fit, and text and open lines on the placed parts. */
  leftOut: NestLeftOut;
  placements: NestedPartPlacement[];
  sheets: NestSheetSummary[];
  addedEntities: CadEntity[];
  /** Explicitly tracked sheet frame entity IDs (never confuses user DEFPOINTS parts with frames). */
  frameEntityIds: string[];
  /** Explicitly tracked sheet title label entity IDs. */
  labelEntityIds: string[];
  /** Effective sheet dimensions & clearances used to produce this result (for exact preview sync). */
  effectiveSheetWidth: number;
  effectiveSheetHeight: number;
  effectiveSpacing: number;
  effectiveMargin: number;
  /** Extracted parts metadata (useful for UI inspection). */
  extractedParts: ExtractedNestPart[];
  skippedEntities: SkippedNestEntity[];
  /** Layers Nesting Studio asks about (with `attachMarkings`), with the answer used. */
  doubtfulLayers: NestDoubtfulLayer[];
  /** Strategy that won multi-pass optimization. */
  strategyUsed: string;
  /** True if the soft time budget was reached and fast fallback completed remaining placements. */
  timedOut: boolean;
  /** Auto-fill stopping metadata when `fillSheet: true`. */
  fillCapped?: boolean;
  fillStopReason?: NestFillStopReason;
  /** Copies Fill Sheet added on top of the requested quantities. */
  fillAdded?: number;
  /** The copy limit the fill ran with (see `maxFillCopies`). */
  fillLimit?: number;
  /** The fill phase's time budget in ms (see `fillTimeBudgetMs`). */
  fillTimeBudgetMs?: number;
  /** Total elapsed wall-clock compute time in ms. */
  durationMs: number;
  /**
   * Set when `sheetContour` was used: the remnant outline and cut-outs in sheet-local coordinates
   * (same frame as `previewOuter`) and its net area (outline minus cut-outs) that utilization is measured against.
   */
  remnant?: {
    outerLocal: Point2D[];
    holesLocal: Point2D[][];
    netArea: number;
    /** The remnant outline and its cut-outs in the drawing (for the reference outline in a sheet DXF). */
    sourceEntityIds?: string[];
  };
}

/** Unit-aware standard industrial sheet presets (metal, wood, laser, CNC). */
export function getSheetPresetsForUnits(units: CadUnit): NestSheetPreset[] {
  const fromMm = (mm: number) => {
    const val = mm / (UNIT_TO_MM[units] ?? 1);
    return Number(val.toFixed(units === 'm' ? 3 : units === 'ft' ? 3 : units === 'in' ? 2 : 1));
  };
  if (units === 'in') {
    return [
      { id: '48x96', label: '48 × 96 in (4×8 ft Standard)', width: 96, height: 48 },
      { id: '60x120', label: '60 × 120 in (5×10 ft Metal)', width: 120, height: 60 },
      { id: '48x48', label: '48 × 48 in (4×4 ft CNC)', width: 48, height: 48 },
      { id: '36x24', label: '36 × 24 in (Laser Bed)', width: 36, height: 24 },
      { id: '24x16', label: '24 × 16 in (Compact Laser)', width: 24, height: 16 },
    ];
  }
  if (units === 'ft') {
    return [
      { id: '8x4', label: '8 × 4 ft (Standard Sheet)', width: 8, height: 4 },
      { id: '10x5', label: '10 × 5 ft (Metal Sheet)', width: 10, height: 5 },
      { id: '4x4', label: '4 × 4 ft (CNC Table)', width: 4, height: 4 },
      { id: '3x2', label: '3 × 2 ft (Laser Bed)', width: 3, height: 2 },
    ];
  }
  return [
    { id: '2500x1250', label: '2500 × 1250 mm (Euro Metal)', width: fromMm(2500), height: fromMm(1250) },
    { id: '3000x1500', label: '3000 × 1500 mm (Large Metal)', width: fromMm(3000), height: fromMm(1500) },
    { id: '2440x1220', label: '2440 × 1220 mm (Plywood / MDF)', width: fromMm(2440), height: fromMm(1220) },
    { id: '2000x1000', label: '2000 × 1000 mm (Small Metal)', width: fromMm(2000), height: fromMm(1000) },
    { id: '900x600', label: '900 × 600 mm (Laser Bed)', width: fromMm(900), height: fromMm(600) },
    { id: '600x400', label: '600 × 400 mm (Desktop Laser)', width: fromMm(600), height: fromMm(400) },
  ];
}

// ============================================================================
// Low-level Exact Polygon & Curve Geometry Helpers
// ============================================================================

interface Box2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface PolyMeta {
  pts: Point2D[];
  bbox: Box2D;
  edgeBoxes: Float64Array; // [minX, minY, maxX, maxY] per edge
  /** Lazily computed strictly-interior point for zero-clearance overlap & hole-fit tests. */
  interior?: { x: number; y: number; clearance: number } | null;
}

function buildPolyMeta(pts: Point2D[]): PolyMeta {
  const n = pts.length;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const edgeBoxes = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (a.x < minX) minX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.x > maxX) maxX = a.x;
    if (a.y > maxY) maxY = a.y;
    const o = i * 4;
    edgeBoxes[o] = a.x < b.x ? a.x : b.x;
    edgeBoxes[o + 1] = a.y < b.y ? a.y : b.y;
    edgeBoxes[o + 2] = a.x > b.x ? a.x : b.x;
    edgeBoxes[o + 3] = a.y > b.y ? a.y : b.y;
  }
  return { pts, bbox: { minX, minY, maxX, maxY }, edgeBoxes };
}

function signedPolygonArea(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function dedupeRing(pts: Point2D[], tol = 1e-6): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || dist(out[out.length - 1], p) > tol) out.push(p);
  }
  while (out.length > 2 && dist(out[0], out[out.length - 1]) <= tol) out.pop();
  return out;
}

function distSqPointToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

function segmentsIntersectInclusiveXY(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number,
  eps = 1e-9,
): boolean {
  const adx = ax2 - ax1;
  const ady = ay2 - ay1;
  const bdx = bx2 - bx1;
  const bdy = by2 - by1;
  const o1 = adx * (by1 - ay1) - ady * (bx1 - ax1);
  const o2 = adx * (by2 - ay1) - ady * (bx2 - ax1);
  const o3 = bdx * (ay1 - by1) - bdy * (ax1 - bx1);
  const o4 = bdx * (ay2 - by1) - bdy * (ax2 - bx1);

  // Scale collinearity tolerance by segment length (o^2 <= eps^2 * len^2 <=> perpDist <= eps)
  // so micrometer-scale NURBS curve segments near extreme weights never false-positive!
  const epsSq = eps * eps;
  const tolASq = epsSq * (adx * adx + ady * ady);
  const tolBSq = epsSq * (bdx * bdx + bdy * bdy);

  const s1 = o1 * o1 <= tolASq ? 0 : o1 > 0 ? 1 : -1;
  const s2 = o2 * o2 <= tolASq ? 0 : o2 > 0 ? 1 : -1;
  const s3 = o3 * o3 <= tolBSq ? 0 : o3 > 0 ? 1 : -1;
  const s4 = o4 * o4 <= tolBSq ? 0 : o4 > 0 ? 1 : -1;

  if (s1 * s2 < 0 && s3 * s4 < 0) return true;

  const onSeg = (qx: number, qy: number, p1x: number, p1y: number, p2x: number, p2y: number) =>
    qx <= (p1x > p2x ? p1x : p2x) + eps &&
    qx >= (p1x < p2x ? p1x : p2x) - eps &&
    qy <= (p1y > p2y ? p1y : p2y) + eps &&
    qy >= (p1y < p2y ? p1y : p2y) - eps;

  if (s1 === 0 && onSeg(bx1, by1, ax1, ay1, ax2, ay2)) return true;
  if (s2 === 0 && onSeg(bx2, by2, ax1, ay1, ax2, ay2)) return true;
  if (s3 === 0 && onSeg(ax1, ay1, bx1, by1, bx2, by2)) return true;
  if (s4 === 0 && onSeg(ax2, ay2, bx1, by1, bx2, by2)) return true;
  return false;
}

/**
 * Exact O(N log N) Shamos-Hoey sweep-line self-intersection test backed by an allocation-free
 * parent-pointer randomized Treap (flat typed arrays).
 * Guaranteed O(N log N) worst-case on EVERY simple polygon: circles, 48k-100k-vertex vertical
 * or horizontal combs, vertically subdivided rectangles, spirals, and dense DXF contours.
 */
function hasSelfIntersection(pts: readonly Point2D[]): boolean {
  const n = pts.length;
  if (n < 4) return false;

  // Small-polygon fast path (zero overhead for typical <= 48-vertex parts)
  if (n <= 48) {
    for (let i = 0; i < n; i++) {
      const a1 = pts[i];
      const a2 = pts[(i + 1) % n];
      const aMinX = a1.x < a2.x ? a1.x : a2.x;
      const aMaxX = a1.x > a2.x ? a1.x : a2.x;
      const aMinY = a1.y < a2.y ? a1.y : a2.y;
      const aMaxY = a1.y > a2.y ? a1.y : a2.y;
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const b1 = pts[j];
        const b2 = pts[(j + 1) % n];
        if (
          aMaxX < (b1.x < b2.x ? b1.x : b2.x) - 1e-9 ||
          (b1.x > b2.x ? b1.x : b2.x) < aMinX - 1e-9 ||
          aMaxY < (b1.y < b2.y ? b1.y : b2.y) - 1e-9 ||
          (b1.y > b2.y ? b1.y : b2.y) < aMinY - 1e-9
        ) {
          continue;
        }
        if (segmentsIntersectInclusiveXY(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y, b2.x, b2.y)) return true;
      }
    }
    return false;
  }

  // Oriented edge geometry:
  // - Non-vertical: lx < rx, ly = y(lx), ry = y(rx), invDx = 1/(rx-lx), slope = (ry-ly)*invDx
  // - Vertical (|x2-x1| <= 1e-12): lx = rx = midX, ly = minY, ry = maxY
  const lx = new Float64Array(n);
  const ly = new Float64Array(n);
  const rx = new Float64Array(n);
  const ry = new Float64Array(n);
  const minYs = new Float64Array(n);
  const maxYs = new Float64Array(n);
  const invDx = new Float64Array(n);
  const slope = new Float64Array(n);

  const evX = new Float64Array(n * 2);
  const evType = new Uint8Array(n * 2); // 0 = INSERT non-vert, 1 = QUERY vertical, 2 = DELETE non-vert
  const evEdge = new Int32Array(n * 2);
  const vertEdges: number[] = [];
  let evCount = 0;

  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    const loY = a1.y < a2.y ? a1.y : a2.y;
    const hiY = a1.y > a2.y ? a1.y : a2.y;
    minYs[i] = loY;
    maxYs[i] = hiY;
    const dx = a2.x - a1.x;
    if (Math.abs(dx) <= 1e-12) {
      const mx = (a1.x + a2.x) * 0.5;
      lx[i] = mx;
      rx[i] = mx;
      ly[i] = loY;
      ry[i] = hiY;
      vertEdges.push(i);
      evX[evCount] = mx;
      evType[evCount] = 1;
      evEdge[evCount] = i;
      evCount++;
    } else {
      if (a1.x < a2.x) {
        lx[i] = a1.x;
        ly[i] = a1.y;
        rx[i] = a2.x;
        ry[i] = a2.y;
      } else {
        lx[i] = a2.x;
        ly[i] = a2.y;
        rx[i] = a1.x;
        ry[i] = a1.y;
      }
      const id = 1 / (rx[i] - lx[i]);
      invDx[i] = id;
      slope[i] = (ry[i] - ly[i]) * id;
      evX[evCount] = lx[i];
      evType[evCount] = 0;
      evEdge[evCount] = i;
      evCount++;
      evX[evCount] = rx[i];
      evType[evCount] = 2;
      evEdge[evCount] = i;
      evCount++;
    }
  }

  const evOrder = new Int32Array(evCount);
  for (let k = 0; k < evCount; k++) evOrder[k] = k;
  evOrder.sort((a, b) => {
    const dx = evX[a] - evX[b];
    if (dx !== 0) return dx;
    const dt = evType[a] - evType[b];
    if (dt !== 0) return dt;
    if (evType[a] === 1) {
      const dy = ly[evEdge[a]] - ly[evEdge[b]];
      if (dy !== 0) return dy;
    }
    return evEdge[a] - evEdge[b];
  });

  const edgesIntersect = (i: number, j: number): boolean => {
    if (i === j || i < 0 || j < 0) return false;
    const diff = i > j ? i - j : j - i;
    if (diff <= 1 || diff === n - 1) return false;
    if (
      rx[i] < lx[j] - 1e-9 ||
      rx[j] < lx[i] - 1e-9 ||
      maxYs[i] < minYs[j] - 1e-9 ||
      maxYs[j] < minYs[i] - 1e-9
    ) {
      return false;
    }
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    const b1 = pts[j];
    const b2 = pts[(j + 1) % n];
    return segmentsIntersectInclusiveXY(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y, b2.x, b2.y);
  };

  // Allocation-free parent-pointer randomized Treap keyed by yAtX(edge, sweepX)
  const tLeft = new Int32Array(n).fill(-1);
  const tRight = new Int32Array(n).fill(-1);
  const tParent = new Int32Array(n).fill(-1);
  const tPrio = new Uint32Array(n);
  let seed = 0x9e3779b9;
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    tPrio[i] = seed >>> 0;
  }
  let root = -1;

  const yAtX = (e: number, x: number): number => {
    const t = (x - lx[e]) * invDx[e];
    const tc = t <= 0 ? 0 : t >= 1 ? 1 : t;
    return ly[e] + (ry[e] - ly[e]) * tc;
  };

  const cmpEdge = (a: number, b: number, x: number): number => {
    const dy = yAtX(a, x) - yAtX(b, x);
    if (dy < -1e-11 || dy > 1e-11) return dy;
    const ds = slope[a] - slope[b];
    if (ds < -1e-11 || ds > 1e-11) return ds;
    return a - b;
  };

  const rotateRight = (u: number): void => {
    const l = tLeft[u];
    const p = tParent[u];
    const lr = tRight[l];
    tLeft[u] = lr;
    if (lr !== -1) tParent[lr] = u;
    tRight[l] = u;
    tParent[u] = l;
    tParent[l] = p;
    if (p === -1) root = l;
    else if (tLeft[p] === u) tLeft[p] = l;
    else tRight[p] = l;
  };

  const rotateLeft = (u: number): void => {
    const r = tRight[u];
    const p = tParent[u];
    const rl = tLeft[r];
    tRight[u] = rl;
    if (rl !== -1) tParent[rl] = u;
    tLeft[r] = u;
    tParent[u] = r;
    tParent[r] = p;
    if (p === -1) root = r;
    else if (tLeft[p] === u) tLeft[p] = r;
    else tRight[p] = r;
  };

  const treePred = (u: number): number => {
    if (tLeft[u] !== -1) {
      let c = tLeft[u];
      while (tRight[c] !== -1) c = tRight[c];
      return c;
    }
    let c = u;
    let p = tParent[c];
    while (p !== -1 && tLeft[p] === c) {
      c = p;
      p = tParent[p];
    }
    return p;
  };

  const treeSucc = (u: number): number => {
    if (tRight[u] !== -1) {
      let c = tRight[u];
      while (tLeft[c] !== -1) c = tLeft[c];
      return c;
    }
    let c = u;
    let p = tParent[c];
    while (p !== -1 && tRight[p] === c) {
      c = p;
      p = tParent[p];
    }
    return p;
  };

  const treeMax = (u: number): number => {
    let c = u;
    while (c !== -1 && tRight[c] !== -1) c = tRight[c];
    return c;
  };

  const treeInsert = (u: number, sx: number): boolean => {
    tLeft[u] = -1;
    tRight[u] = -1;
    tParent[u] = -1;
    if (root === -1) {
      root = u;
      return false;
    }
    let cur = root;
    let parent = -1;
    let goLeft = false;
    const yu = yAtX(u, sx);
    while (cur !== -1) {
      parent = cur;
      const dy = yu - yAtX(cur, sx);
      if (dy >= -1e-9 && dy <= 1e-9 && edgesIntersect(u, cur)) return true;
      if (cmpEdge(u, cur, sx) < 0) {
        goLeft = true;
        cur = tLeft[cur];
      } else {
        goLeft = false;
        cur = tRight[cur];
      }
    }
    tParent[u] = parent;
    if (goLeft) tLeft[parent] = u;
    else tRight[parent] = u;

    // Restore heap property via rotations
    while (tParent[u] !== -1 && tPrio[u] > tPrio[tParent[u]]) {
      const p = tParent[u];
      if (tLeft[p] === u) rotateRight(p);
      else rotateLeft(p);
    }

    // Verify immediate +-2 neighbors in active vertical order
    const p1 = treePred(u);
    if (p1 !== -1) {
      if (edgesIntersect(u, p1)) return true;
      const p2 = treePred(p1);
      if (p2 !== -1 && edgesIntersect(u, p2)) return true;
    }
    const s1 = treeSucc(u);
    if (s1 !== -1) {
      if (edgesIntersect(u, s1)) return true;
      const s2 = treeSucc(s1);
      if (s2 !== -1 && edgesIntersect(u, s2)) return true;
    }
    return false;
  };

  const treeDelete = (u: number): boolean => {
    const p1 = treePred(u);
    const s1 = treeSucc(u);
    if (p1 !== -1 && s1 !== -1 && edgesIntersect(p1, s1)) return true;

    // Rotate u down to a leaf using priority (O(1) direct node lookup, immune to FP key drift!)
    while (tLeft[u] !== -1 || tRight[u] !== -1) {
      if (tLeft[u] === -1) {
        rotateLeft(u);
      } else if (tRight[u] === -1) {
        rotateRight(u);
      } else if (tPrio[tLeft[u]] > tPrio[tRight[u]]) {
        rotateRight(u);
      } else {
        rotateLeft(u);
      }
    }
    const p = tParent[u];
    if (p === -1) root = -1;
    else if (tLeft[p] === u) tLeft[p] = -1;
    else tRight[p] = -1;
    tParent[u] = -1;
    return false;
  };

  const queryVertical = (v: number, vx: number): boolean => {
    if (root === -1) return false;
    const targetLo = ly[v] - 1e-9;
    const targetHi = ry[v] + 1e-9;
    // Lower bound: first node with yAtX(node, vx) >= targetLo
    let cur = root;
    let lb = -1;
    while (cur !== -1) {
      if (yAtX(cur, vx) >= targetLo) {
        lb = cur;
        cur = tLeft[cur];
      } else {
        cur = tRight[cur];
      }
    }
    let node = lb !== -1 ? treePred(lb) : treeMax(root);
    if (node === -1) node = lb;
    while (node !== -1) {
      if (edgesIntersect(v, node)) return true;
      if (yAtX(node, vx) > targetHi) break;
      node = treeSucc(node);
    }
    return false;
  };

  // Main X-sweep: non-vertical vs non-vertical AND vertical vs non-vertical in guaranteed O(N log N)
  for (let k = 0; k < evCount; k++) {
    const idx = evOrder[k];
    const type = evType[idx];
    const edge = evEdge[idx];
    const sx = evX[idx];

    if (type === 0) {
      if (treeInsert(edge, sx)) return true;
    } else if (type === 1) {
      if (queryVertical(edge, sx)) return true;
    } else {
      if (treeDelete(edge)) return true;
    }
  }

  // Dedicated O(V log V) vertical-vs-vertical Y-sweep using a constant-key lx-Treap:
  // Handles 48k+ collinear or sub-nanometer drifting vertical edges in strict O(V log V) with zero quadratic fallback!
  if (vertEdges.length >= 2) {
    const vCount = vertEdges.length;
    const vEvCount = vCount * 2;
    const vEvY = new Float64Array(vEvCount);
    const vEvType = new Uint8Array(vEvCount); // 0 = INSERT at ly - 1e-9, 1 = DELETE at ry + 1e-9
    const vEvEdge = new Int32Array(vEvCount);
    let vc = 0;
    for (let i = 0; i < vCount; i++) {
      const e = vertEdges[i];
      vEvY[vc] = ly[e] - 1e-9;
      vEvType[vc] = 0;
      vEvEdge[vc] = e;
      vc++;
      vEvY[vc] = ry[e] + 1e-9;
      vEvType[vc] = 1;
      vEvEdge[vc] = e;
      vc++;
    }
    const vOrder = new Int32Array(vEvCount);
    for (let k = 0; k < vEvCount; k++) vOrder[k] = k;
    vOrder.sort((a, b) => {
      const dy = vEvY[a] - vEvY[b];
      if (dy !== 0) return dy;
      const dt = vEvType[a] - vEvType[b];
      if (dt !== 0) return dt;
      return vEvEdge[a] - vEvEdge[b];
    });

    // Reuse existing flat Treap arrays with constant key (lx[e], e)
    root = -1;
    const vTreeInsert = (u: number): boolean => {
      tLeft[u] = -1;
      tRight[u] = -1;
      tParent[u] = -1;
      if (root === -1) {
        root = u;
        return false;
      }
      const xu = lx[u];
      let cur = root;
      let parent = -1;
      let goLeft = false;
      while (cur !== -1) {
        parent = cur;
        const xc = lx[cur];
        if (xu < xc || (xu === xc && u < cur)) {
          goLeft = true;
          cur = tLeft[cur];
        } else {
          goLeft = false;
          cur = tRight[cur];
        }
      }
      tParent[u] = parent;
      if (goLeft) tLeft[parent] = u;
      else tRight[parent] = u;

      while (tParent[u] !== -1 && tPrio[u] > tPrio[tParent[u]]) {
        const p = tParent[u];
        if (tLeft[p] === u) rotateRight(p);
        else rotateLeft(p);
      }

      // Check all currently Y-overlapping vertical edges within |dx| <= 1e-9
      let p = treePred(u);
      while (p !== -1 && xu - lx[p] <= 1e-9) {
        if (edgesIntersect(u, p)) return true;
        p = treePred(p);
      }
      let s = treeSucc(u);
      while (s !== -1 && lx[s] - xu <= 1e-9) {
        if (edgesIntersect(u, s)) return true;
        s = treeSucc(s);
      }
      return false;
    };

    const vTreeDelete = (u: number): void => {
      while (tLeft[u] !== -1 || tRight[u] !== -1) {
        if (tLeft[u] === -1) rotateLeft(u);
        else if (tRight[u] === -1) rotateRight(u);
        else if (tPrio[tLeft[u]] > tPrio[tRight[u]]) rotateRight(u);
        else rotateLeft(u);
      }
      const p = tParent[u];
      if (p === -1) root = -1;
      else if (tLeft[p] === u) tLeft[p] = -1;
      else tRight[p] = -1;
      tParent[u] = -1;
    };

    for (let k = 0; k < vEvCount; k++) {
      const idx = vOrder[k];
      const edge = vEvEdge[idx];
      if (vEvType[idx] === 0) {
        if (vTreeInsert(edge)) return true;
      } else {
        vTreeDelete(edge);
      }
    }
  }

  return false;
}

/** 2D Monotone-Chain Convex Hull (O(n log n)). */
export function smallConvexHull(points: readonly Point2D[]): Point2D[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point2D, a: Point2D, b: Point2D) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) lower.pop();
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function maxPointSetToPolylineDist(
  coarse: readonly Point2D[],
  dense: readonly Point2D[],
  closed: boolean,
  forceFullScan = false,
): number {
  const cn = coarse.length;
  const dn = dense.length;
  if (cn < 2 || dn < 2) return 0;
  const segCount = closed ? cn : cn - 1;
  let maxDevSq = 0;
  const fullScan = forceFullScan || cn <= 200;
  const ratio = dn / Math.max(1, segCount);
  const windowHalf = 10;
  for (let k = 0; k < dn; k++) {
    const dp = dense[k];
    let bestSq = Infinity;
    if (fullScan) {
      for (let sIdx = 0; sIdx < segCount; sIdx++) {
        const p1 = coarse[sIdx];
        const p2 = coarse[(sIdx + 1) % cn];
        const dSq = distSqPointToSegment(dp.x, dp.y, p1.x, p1.y, p2.x, p2.y);
        if (dSq < bestSq) bestSq = dSq;
      }
    } else {
      const estSeg = Math.floor(k / Math.max(1e-6, ratio));
      for (let off = -windowHalf; off <= windowHalf; off++) {
        let sIdx = estSeg + off;
        if (closed) {
          sIdx = ((sIdx % segCount) + segCount) % segCount;
        } else if (sIdx < 0 || sIdx >= segCount) {
          continue;
        }
        const p1 = coarse[sIdx];
        const p2 = coarse[(sIdx + 1) % cn];
        const dSq = distSqPointToSegment(dp.x, dp.y, p1.x, p1.y, p2.x, p2.y);
        if (dSq < bestSq) bestSq = dSq;
      }
    }
    if (bestSq > maxDevSq) maxDevSq = bestSq;
  }
  return Math.sqrt(maxDevSq);
}

/**
 * Certified rational Bézier / de Casteljau adaptive NURBS sampler (`mode: 'cv'`).
 * Extracts each active knot span `[K[k], K[k+1]]` into its exact homogeneous rational Bézier control
 * polygon via Ramshaw blossom evaluation, then subdivides using Möbius-balanced homogeneous de Casteljau
 * until the exact Convex-Hull Flatness Certificate holds (`max_{1<=i<p} dist(Q_i, seg(Q_0, Q_p)) <= sagTol`).
 *
 * MATHEMATICAL GUARANTEE: For all positive weights `w in (0, inf)`, every point of the true continuous
 * NURBS curve lies strictly within `sagTol + (hitCap ? maxUncert : 0)` of the returned polyline!
 */
function sampleNurbsAdaptive(
  ent: Parameters<typeof sampleSplineEntity>[0],
  closed: boolean,
  sagTol: number,
  maxPoints = 3072,
): { pts: Point2D[]; hitCap: boolean; maxUncert: number; hadNormFailure: boolean } {
  const ctrl = ent.points;
  const n = ctrl.length;
  if (n < 2) return { pts: ctrl.map((p) => ({ x: p.x, y: p.y })), hitCap: false, maxUncert: 0, hadNormFailure: false };
  const p = Math.max(1, Math.min(Math.round(ent.degree ?? 3), n - 1));
  const hasKnots = Boolean(ent.knots && ent.knots.length >= n + p + 1);
  let W: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const wi = ent.weights && i < ent.weights.length ? ent.weights[i] : 1;
    W[i] = Number.isFinite(wi) && wi > 1e-12 ? wi : 1;
  }

  let ptsIn: readonly Point2D[] = ctrl;
  let K: number[];
  let m = n;
  if (hasKnots && ent.knots) {
    K = ent.knots.slice(0, n + p + 1);
  } else if (closed && n >= 3) {
    const baseCount = dist(ctrl[0], ctrl[n - 1]) < 1e-6 ? n - 1 : n;
    const basePts = ctrl.slice(0, baseCount);
    const baseW = W.slice(0, baseCount);
    const pClosed = Math.max(1, Math.min(p, baseCount - 1));
    ptsIn = [...basePts, ...basePts.slice(0, pClosed)];
    W = [...baseW, ...baseW.slice(0, pClosed)];
    m = ptsIn.length;
    K = new Array(m + pClosed + 1);
    for (let i = 0; i <= m + pClosed; i++) K[i] = i;
  } else {
    K = [];
    const interior = n - p;
    for (let i = 0; i <= p; i++) K.push(0);
    for (let i = 1; i < interior; i++) K.push(i);
    for (let i = 0; i <= p; i++) K.push(Math.max(1, interior));
  }

  const degEff = Math.min(p, Math.max(1, K.length - m - 1));
  const tmpX = new Float64Array(degEff + 1);
  const tmpY = new Float64Array(degEff + 1);
  const tmpW = new Float64Array(degEff + 1);

  // Ramshaw blossom evaluation: (degEff - mIdx) copies of u0 and mIdx copies of u1 yields exact Bézier control point B_{mIdx}
  const evalBlossom = (span: number, u0: number, u1: number, mIdx: number): [number, number, number] => {
    // Normalize span weights before homogeneous multiplication so w = 1e307 never overflows x * w!
    let spanMaxW = 0;
    for (let j = 0; j <= degEff; j++) {
      const idx = Math.max(0, Math.min(m - 1, j + span - degEff));
      if (W[idx] > spanMaxW) spanMaxW = W[idx];
    }
    const invSpanMaxW = spanMaxW > 0 ? 1 / spanMaxW : 1;
    for (let j = 0; j <= degEff; j++) {
      const idx = Math.max(0, Math.min(m - 1, j + span - degEff));
      const w = W[idx] * invSpanMaxW;
      tmpX[j] = ptsIn[idx].x * w;
      tmpY[j] = ptsIn[idx].y * w;
      tmpW[j] = w;
    }
    for (let r = 1; r <= degEff; r++) {
      const uVal = r <= degEff - mIdx ? u0 : u1;
      for (let j = degEff; j >= r; j--) {
        const left = K[j + span - degEff];
        const right = K[j + 1 + span - r];
        const denom = right - left;
        const alpha = Math.abs(denom) > 1e-15 ? (uVal - left) / denom : 0;
        // Cancellation-free convex combination: exact at alpha=0/1 even for w_ratio = 1e16+!
        const oma = 1 - alpha;
        tmpX[j] = tmpX[j - 1] * oma + tmpX[j] * alpha;
        tmpY[j] = tmpY[j - 1] * oma + tmpY[j] * alpha;
        tmpW[j] = tmpW[j - 1] * oma + tmpW[j] * alpha;
      }
    }
    return [tmpX[degEff], tmpY[degEff], tmpW[degEff]];
  };

  const activeSpans: number[] = [];
  for (let k = degEff; k < m; k++) {
    if (K[k + 1] - K[k] > 1e-12) activeSpans.push(k);
  }
  if (activeSpans.length === 0) return { pts: sampleSplineEntity(ent, 32), hitCap: false, maxUncert: 0, hadNormFailure: false };

  const out: Point2D[] = [];
  const sagSq = sagTol * sagTol;
  let hitCap = false;
  let maxUncert = 0;
  let hadNormFailure = false;

  const normalizeHomog = (ax: Float64Array, ay: Float64Array, aw: Float64Array): boolean => {
    let maxW = 0;
    for (let i = 0; i <= degEff; i++) {
      if (aw[i] > maxW) maxW = aw[i];
    }
    if (!(maxW > 0) || !Number.isFinite(maxW)) return false;
    const inv = 1 / maxW;
    for (let i = 0; i <= degEff; i++) {
      ax[i] *= inv;
      ay[i] *= inv;
      aw[i] *= inv;
      if (!(aw[i] > 0) || !Number.isFinite(ax[i] / aw[i]) || !Number.isFinite(ay[i] / aw[i])) return false;
    }
    return true;
  };

  const subdivideBezier = (hx: Float64Array, hy: Float64Array, hw: Float64Array, depth: number): void => {
    const w0 = hw[0];
    const wp = hw[degEff];
    const x0 = hx[0] / w0;
    const y0 = hy[0] / w0;
    const xp = hx[degEff] / wp;
    const yp = hy[degEff] / wp;

    // Exact Convex-Hull Flatness Certificate: sup_{t in [0,1]} dist(C(t), seg(Q0, Qp)) <= max_{1<=i<p} dist(Qi, seg(Q0, Qp))
    let maxDevSq = 0;
    for (let i = 1; i < degEff; i++) {
      const wi = hw[i];
      const dSq = distSqPointToSegment(hx[i] / wi, hy[i] / wi, x0, y0, xp, yp);
      if (dSq > maxDevSq) maxDevSq = dSq;
    }
    if (maxDevSq <= sagSq) {
      out.push({ x: xp, y: yp });
      return;
    }
    if (depth >= 40 || out.length >= maxPoints) {
      hitCap = true;
      const err = Math.sqrt(maxDevSq);
      if (err > maxUncert) maxUncert = err;
      out.push({ x: xp, y: yp });
      return;
    }

    // Möbius-balanced split parameter jumps straight to rational weight spikes (e.g. w = [1, 100, 1e9] -> t = 3.16e-5!)
    let t = 0.5;
    const ratio = wp / Math.max(w0, 1e-300);
    if (ratio > 16 || ratio < 1 / 16) {
      t = 1 / (1 + Math.pow(ratio, 1 / degEff));
      if (t < 1e-9) t = 1e-9;
      else if (t > 1 - 1e-9) t = 1 - 1e-9;
    }

    const bx = new Float64Array(hx);
    const by = new Float64Array(hy);
    const bw = new Float64Array(hw);
    const lx = new Float64Array(degEff + 1);
    const ly = new Float64Array(degEff + 1);
    const lw = new Float64Array(degEff + 1);
    const rx = new Float64Array(degEff + 1);
    const ry = new Float64Array(degEff + 1);
    const rw = new Float64Array(degEff + 1);
    lx[0] = bx[0];
    ly[0] = by[0];
    lw[0] = bw[0];
    rx[degEff] = bx[degEff];
    ry[degEff] = by[degEff];
    rw[degEff] = bw[degEff];

    const omt = 1 - t;
    for (let r = 1; r <= degEff; r++) {
      const limit = degEff - r;
      for (let j = 0; j <= limit; j++) {
        bx[j] = bx[j] * omt + bx[j + 1] * t;
        by[j] = by[j] * omt + by[j + 1] * t;
        bw[j] = bw[j] * omt + bw[j + 1] * t;
      }
      lx[r] = bx[0];
      ly[r] = by[0];
      lw[r] = bw[0];
      rx[limit] = bx[limit];
      ry[limit] = by[limit];
      rw[limit] = bw[limit];
    }

    if (!normalizeHomog(lx, ly, lw) || !normalizeHomog(rx, ry, rw)) {
      hitCap = true;
      const err = Math.sqrt(maxDevSq);
      if (err > maxUncert) maxUncert = err;
      out.push({ x: xp, y: yp });
      return;
    }
    subdivideBezier(lx, ly, lw, depth + 1);
    subdivideBezier(rx, ry, rw, depth + 1);
  };

  for (let si = 0; si < activeSpans.length; si++) {
    const k = activeSpans[si];
    const u0 = K[k];
    const u1 = K[k + 1];
    const hx = new Float64Array(degEff + 1);
    const hy = new Float64Array(degEff + 1);
    const hw = new Float64Array(degEff + 1);
    for (let r = 0; r <= degEff; r++) {
      const [bx, by, bw] = evalBlossom(k, u0, u1, r);
      hx[r] = bx;
      hy[r] = by;
      hw[r] = bw;
    }
    if (!normalizeHomog(hx, hy, hw)) {
      // Extreme subnormal underflow fallback: mark unbounded uncertainty without injecting raw control points
      // into self-intersection checks (control polygons can self-cross even when the curve itself does not!).
      hitCap = true;
      hadNormFailure = true;
      maxUncert = Infinity;
      const startPt =
        hw[0] > 0 && Number.isFinite(hx[0] / hw[0]) && Number.isFinite(hy[0] / hw[0])
          ? { x: hx[0] / hw[0], y: hy[0] / hw[0] }
          : ptsIn[Math.max(0, Math.min(m - 1, k - degEff))];
      const endPt =
        hw[degEff] > 0 && Number.isFinite(hx[degEff] / hw[degEff]) && Number.isFinite(hy[degEff] / hw[degEff])
          ? { x: hx[degEff] / hw[degEff], y: hy[degEff] / hw[degEff] }
          : ptsIn[Math.max(0, Math.min(m - 1, k))];
      if (out.length === 0) out.push({ x: startPt.x, y: startPt.y });
      out.push({ x: endPt.x, y: endPt.y });
      continue;
    }
    if (out.length === 0) out.push({ x: hx[0] / hw[0], y: hy[0] / hw[0] });
    subdivideBezier(hx, hy, hw, 0);
  }
  return { pts: out, hitCap, maxUncert, hadNormFailure };
}

/** Fast O(N log N) X-sweep check for whether any two non-adjacent edges come within `nearTol` of each other. */
function hasNearEdgeApproach(pts: readonly Point2D[], nearTol: number): boolean {
  const n = pts.length;
  if (n < 4 || !(nearTol > 0) || !Number.isFinite(nearTol)) return false;
  const tolSq = nearTol * nearTol;
  const minXs = new Float64Array(n);
  const maxXs = new Float64Array(n);
  const minYs = new Float64Array(n);
  const maxYs = new Float64Array(n);
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    minXs[i] = a.x < b.x ? a.x : b.x;
    maxXs[i] = a.x > b.x ? a.x : b.x;
    minYs[i] = a.y < b.y ? a.y : b.y;
    maxYs[i] = a.y > b.y ? a.y : b.y;
    order[i] = i;
  }
  order.sort((a, b) => minXs[a] - minXs[b]);
  for (let ai = 0; ai < n; ai++) {
    const i = order[ai];
    const iMaxX = maxXs[i] + nearTol;
    const iMinY = minYs[i] - nearTol;
    const iMaxY = maxYs[i] + nearTol;
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let bi = ai + 1; bi < n; bi++) {
      const j = order[bi];
      if (minXs[j] > iMaxX) break;
      const diff = i > j ? i - j : j - i;
      if (diff <= 1 || diff === n - 1) continue;
      if (maxYs[j] < iMinY || minYs[j] > iMaxY) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (
        distSqPointToSegment(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y) <= tolSq ||
        distSqPointToSegment(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y) <= tolSq ||
        distSqPointToSegment(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y) <= tolSq ||
        distSqPointToSegment(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y) <= tolSq
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Adaptive spline chord-error & topology safety analysis:
 * - Standard splines & rational conics/circles (weight ratio <= 10 & converged): adaptively refines
 *   until deviation converges within 5%, returning tight 1.35x safe padding (~0.2-0.36mm on an R=50 DXF circle!).
 * - All rational/knotted NURBS (uncapped `n`): runs certified rational Bézier / de Casteljau subdivision
 *   (`sampleNurbsAdaptive`) with exact Convex-Hull Flatness Certificate so sharp weight spikes (e.g. [1,100,1e9])
 *   can NEVER hide self-crossings or parent-plate protrusions!
 * - Extreme-weight or unconverged rational NURBS: unions every span's exact positive-weight control-polygon
 *   convex hull into `collisionPts` for outer contours (or O(N log N) global convex hull when >64 spans),
 *   guaranteeing ZERO overlap or sheet-edge overrun at infinite evaluation density!
 */
function analyzeSplineSafety(
  ent: Parameters<typeof sampleSplineEntity>[0],
  coarse: Point2D[],
  closed: boolean,
  baseSegsPerSpan: number,
  coarseDedupedHeavy = false,
): {
  collisionPts?: Point2D[];
  topoPts?: Point2D[];
  topoSagPad: number;
  selfIntersects: boolean;
  topoCertifiedClean: boolean;
  curvePad: number;
  holeCurvePad: number;
} {
  const n = ent.points.length;
  const p = n >= 2 ? Math.max(1, Math.min(Math.round(ent.degree ?? 3), n - 1)) : 1;
  const hasWeights = Boolean(ent.mode === 'cv' && ent.weights && ent.weights.length >= n);
  const hasKnots = Boolean(ent.mode === 'cv' && ent.knots && ent.knots.length >= n + p + 1);
  let weightRatio = 1;
  if (hasWeights && ent.weights) {
    let minW = Infinity;
    let maxW = 0;
    for (let i = 0; i < n; i++) {
      const w = ent.weights[i];
      const effW = Number.isFinite(w) && w > 1e-12 ? w : 1;
      if (effW < minW) minW = effW;
      if (effW > maxW) maxW = effW;
    }
    weightRatio = maxW / Math.max(minW, 1e-12);
  }

  // Cap dense evaluation budget for huge multi-hundred-CP splines while keeping >=2 aligned refinement steps
  // when weightRatio <= 10 so dense knotted B-splines (n >= 86) converge cleanly without midpoint aliasing!
  const maxRefSegs = Math.max(baseSegsPerSpan * 2, Math.min(256, Math.ceil(4096 / Math.max(1, n))));
  let refSteps: number[];
  if (weightRatio > 10 && n > 64) {
    refSteps = [Math.max(baseSegsPerSpan * 2, Math.min(32, maxRefSegs))];
  } else if (maxRefSegs <= 48) {
    const hiAligned = Math.max(baseSegsPerSpan * 4, Math.ceil(maxRefSegs / (baseSegsPerSpan * 2)) * baseSegsPerSpan * 2);
    const hiStep = Math.min(48, hiAligned);
    const midStep = Math.max(baseSegsPerSpan * 2, Math.floor(hiStep / (baseSegsPerSpan * 2)) * baseSegsPerSpan);
    refSteps = midStep < hiStep ? [midStep, hiStep] : [baseSegsPerSpan * 2, baseSegsPerSpan * 4];
  } else {
    refSteps = [
      Math.min(maxRefSegs, Math.max(48, baseSegsPerSpan * 4)),
      Math.min(maxRefSegs, 128),
      maxRefSegs,
    ].filter((v, idx, arr) => idx === 0 || v > arr[idx - 1]);
  }

  let prevDev = 0;
  let maxDev = 0;
  let converged = false;
  let lastDense: Point2D[] = coarse;
  const forceRefFullScan = coarseDedupedHeavy && coarse.length <= 1024;
  for (let i = 0; i < refSteps.length; i++) {
    const dense = sampleSplineEntity(ent, refSteps[i]);
    lastDense = dense;
    const dev = maxPointSetToPolylineDist(coarse, dense, closed, forceRefFullScan);
    if (dev > maxDev) maxDev = dev;
    if (i > 0 && (Math.max(dev, prevDev) <= 1e-7 || Math.abs(dev - prevDev) / prevDev < 0.05)) {
      converged = true;
      break;
    }
    prevDev = dev;
  }

  // For ALL rational or knotted NURBS (no n <= 256 cutoff!), run certified rational Bézier de Casteljau subdivision
  // so every point on the continuous curve is mathematically proven within `topoSagPad` of `topoPts`!
  // Straight spans terminate in O(1) at depth 0, so even 2,000-CP splines finish in ~10 ms.
  let topoPts: Point2D[] | undefined;
  let topoSagPad = 0;
  let adaptiveHitCap = true;
  let adaptDevComputed = false;
  let adaptNormFailed = false;
  if (ent.mode === 'cv' && (weightRatio > 1 + 1e-6 || hasKnots)) {
    const ctrlBox = bboxFromPoints(ent.points);
    const coarseBox = bboxFromPoints(coarse);
    const ctrlDiag = Math.hypot(ctrlBox.maxX - ctrlBox.minX, ctrlBox.maxY - ctrlBox.minY);
    const coarseDiag = Math.hypot(coarseBox.maxX - coarseBox.minX, coarseBox.maxY - coarseBox.minY);
    const effDiag = Math.max(1e-3, Math.min(ctrlDiag > 1e-3 ? ctrlDiag : coarseDiag, coarseDiag > 1e-3 ? coarseDiag : ctrlDiag));
    const minDim = Math.min(
      Math.max(ctrlBox.maxX - ctrlBox.minX, coarseBox.maxX - coarseBox.minX),
      Math.max(ctrlBox.maxY - ctrlBox.minY, coarseBox.maxY - coarseBox.minY),
    );
    let sagTol = Math.max(
      1e-8,
      Math.min(1e-3, effDiag * 1e-5, minDim > 1e-6 ? minDim * 0.01 : effDiag * 1e-5),
    );
    const adaptCap = Math.max(3072, Math.min(24000, n * 6));
    const adapt = sampleNurbsAdaptive(ent, closed, sagTol, adaptCap);
    adaptNormFailed = adapt.hadNormFailure;
    const cleaned = closed ? dedupeRing(adapt.pts, Math.min(1e-7, sagTol * 0.1)) : adapt.pts;
    if (cleaned.length >= 3) {
      topoPts = cleaned;
      topoSagPad = sagTol + (adapt.hitCap ? adapt.maxUncert : 0);
      adaptiveHitCap = adapt.hitCap;
      // Full scan whenever O(|coarse|*|cleaned|) is fast (<= 2M ops, covers all n <= ~300 without index desync!)
      if (coarse.length * cleaned.length <= 2_000_000) {
        const adaptDev = maxPointSetToPolylineDist(coarse, cleaned, closed, true);
        if (adaptDev > maxDev) maxDev = adaptDev;
        adaptDevComputed = true;
      }
    }

    // If two non-adjacent segments approach within `2 * topoSagPad`, refine locally (up to 2 passes down to 1e-8)
    // so even a sub-sagTol arch crossing a nearby edge on a huge part can NEVER hide from self-intersection detection!
    if (closed && topoPts && !adaptNormFailed && !hasSelfIntersection(topoPts) && Number.isFinite(topoSagPad) && topoSagPad > 1e-8) {
      for (let pass = 0; pass < 2; pass++) {
        if (!hasNearEdgeApproach(topoPts, topoSagPad * 2)) break;
        const nextSag = Math.max(1e-8, sagTol * 0.01);
        if (nextSag >= sagTol * 0.5) break;
        sagTol = nextSag;
        const refAdapt = sampleNurbsAdaptive(ent, closed, sagTol, Math.max(6144, adaptCap * 2));
        const refCleaned = dedupeRing(refAdapt.pts, Math.min(1e-8, sagTol * 0.1));
        if (refCleaned.length >= 3 && !refAdapt.hadNormFailure) {
          const refSagPad = sagTol + (refAdapt.hitCap ? refAdapt.maxUncert : 0);
          const refCrosses = hasSelfIntersection(refCleaned);
          // Only adopt refinement if it catches a crossing OR yields a strictly tighter certified error bound!
          if (refCrosses || refSagPad < topoSagPad) {
            topoPts = refCleaned;
            topoSagPad = refSagPad;
            adaptiveHitCap = refAdapt.hitCap;
            if (coarse.length * refCleaned.length <= 2_000_000) {
              const refDev = maxPointSetToPolylineDist(coarse, refCleaned, closed, true);
              if (refDev > maxDev) maxDev = refDev;
              adaptDevComputed = true;
            } else if (!refCrosses) {
              adaptDevComputed = false;
            }
          } else {
            break;
          }
          if (refCrosses) break;
        } else {
          break;
        }
      }
    }
  } else if (closed && lastDense !== coarse && lastDense.length <= 2048) {
    const cleaned = dedupeRing(lastDense, 1e-7);
    if (cleaned.length >= 3) {
      topoPts = cleaned;
      topoSagPad = Math.max(1e-5, maxDev * 0.15);
    }
  }

  // Verify self-intersection on high-fidelity `topoPts` (O(N log N) Shamos-Hoey takes < 1.5 ms!)
  const selfIntersects = closed && topoPts && !adaptNormFailed ? hasSelfIntersection(topoPts) : false;
  const topoCertifiedClean = Boolean(closed && topoPts && !adaptiveHitCap && !adaptNormFailed && !selfIntersects);

  let collisionPts: Point2D[] | undefined;
  let pad = Math.max(maxDev * 1.35, maxDev + (Number.isFinite(topoSagPad) ? topoSagPad : 0));
  let holeCurvePad = pad;

  if (ent.mode === 'cv' && n >= 2 && (weightRatio > 10 || (!converged && (weightRatio > 1 + 1e-6 || hasKnots)))) {
    // Enumerate exact span control-point subsets matching `sampleNurbsCurve`
    const spanCtrlLists: Point2D[][] = [];
    if (hasKnots || !closed || n < 3) {
      const spanCount = Math.max(1, n - p);
      for (let s = 0; s < spanCount; s++) {
        const spanCtrl: Point2D[] = [];
        for (let k = 0; k <= p && s + k < n; k++) spanCtrl.push(ent.points[s + k]);
        spanCtrlLists.push(spanCtrl);
      }
    } else {
      const baseCount = dist(ent.points[0], ent.points[n - 1]) < 1e-6 ? n - 1 : n;
      const pClosed = Math.max(1, Math.min(p, baseCount - 1));
      for (let s = 0; s < baseCount; s++) {
        const spanCtrl: Point2D[] = [];
        for (let k = 0; k <= pClosed; k++) spanCtrl.push(ent.points[(s + k) % baseCount]);
        spanCtrlLists.push(spanCtrl);
      }
    }

    if (closed && !adaptiveHitCap && topoPts && adaptDevComputed) {
      // Adaptive bisection converged everywhere within `topoSagPad` on the TRUE curve ->
      // exact, tight, safe hole padding (avoids 59mm over-padding when a light CP sits far outside!)
      holeCurvePad = Math.max(maxDev * 1.35 + topoSagPad, topoSagPad * 2);
    } else if (spanCtrlLists.length <= 64) {
      // Exact tight per-span hull deviation relative to `coarse` (for open curves & capped holes)
      const segCountCoarse = closed ? coarse.length : Math.max(1, coarse.length - 1);
      let maxHullToCoarseSq = 0;
      for (const sc of spanCtrlLists) {
        for (let a = 0; a < sc.length; a++) {
          const pa = sc[a];
          let bestSq = Infinity;
          for (let k = 0; k < segCountCoarse; k++) {
            const p1 = coarse[k];
            const p2 = coarse[(k + 1) % coarse.length];
            const dSq = distSqPointToSegment(pa.x, pa.y, p1.x, p1.y, p2.x, p2.y);
            if (dSq < bestSq) bestSq = dSq;
          }
          if (bestSq > maxHullToCoarseSq) maxHullToCoarseSq = bestSq;
          for (let b = a + 1; b < sc.length; b++) {
            const mx = (pa.x + sc[b].x) * 0.5;
            const my = (pa.y + sc[b].y) * 0.5;
            let bestMidSq = Infinity;
            for (let k = 0; k < segCountCoarse; k++) {
              const p1 = coarse[k];
              const p2 = coarse[(k + 1) % coarse.length];
              const dSq = distSqPointToSegment(mx, my, p1.x, p1.y, p2.x, p2.y);
              if (dSq < bestMidSq) bestMidSq = dSq;
            }
            if (bestMidSq > maxHullToCoarseSq) maxHullToCoarseSq = bestMidSq;
          }
        }
      }
      holeCurvePad = Math.max(pad, Math.sqrt(maxHullToCoarseSq));
    } else {
      // O(N * p^2) exact span-diameter upper bound for huge 600-2000 CP extreme-weight splines!
      let maxSpanDiamSq = 0;
      for (const sc of spanCtrlLists) {
        for (let a = 0; a < sc.length; a++) {
          for (let b = a + 1; b < sc.length; b++) {
            const dx = sc[a].x - sc[b].x;
            const dy = sc[a].y - sc[b].y;
            const dSq = dx * dx + dy * dy;
            if (dSq > maxSpanDiamSq) maxSpanDiamSq = dSq;
          }
        }
      }
      holeCurvePad = Math.max(pad, Math.sqrt(maxSpanDiamSq));
    }

    if (closed && n >= 3) {
      if (spanCtrlLists.length <= 64) {
        // Union every span's local positive-weight control convex hull into `collisionPts`
        let unionLoops: Point2D[][] = [coarse];
        for (const sc of spanCtrlLists) {
          const hull = smallConvexHull(sc);
          if (hull.length >= 3 && Math.abs(polygonArea(hull)) > 1e-9) {
            unionLoops = booleanLoops2D(unionLoops, [hull], 'union');
          }
        }
        let bestOuter = coarse;
        let bestArea = Math.abs(polygonArea(coarse));
        for (const loop of unionLoops) {
          const a = Math.abs(polygonArea(loop));
          if (a >= bestArea - 1e-6 && loop.length >= 3) {
            bestArea = a;
            bestOuter = dedupeRing(loop);
          }
        }
        collisionPts = bestOuter;

        // Verify zero residual protrusion (covers degenerate collinear spans skipped by boolean union!)
        let maxResidualSq = 0;
        const cnOut = collisionPts.length;
        for (const sc of spanCtrlLists) {
          for (const cp of sc) {
            if (pointInPolygon(cp, collisionPts)) continue;
            let bestSq = Infinity;
            for (let k = 0; k < cnOut; k++) {
              const p1 = collisionPts[k];
              const p2 = collisionPts[(k + 1) % cnOut];
              const dSq = distSqPointToSegment(cp.x, cp.y, p1.x, p1.y, p2.x, p2.y);
              if (dSq < bestSq) bestSq = dSq;
            }
            if (bestSq > maxResidualSq) maxResidualSq = bestSq;
          }
        }
        pad = Math.max(pad, Math.sqrt(maxResidualSq), 1e-3);
      } else {
        // O(N log N) global NURBS convex hull for huge (>64 span) extreme-weight splines (< 5 ms for 2000 CPs!)
        const globalHull = smallConvexHull([...coarse, ...ent.points]);
        if (globalHull.length >= 3 && Math.abs(polygonArea(globalHull)) > 1e-9) {
          collisionPts = dedupeRing(globalHull);
          pad = Math.max(pad, 1e-3);
        } else {
          pad = holeCurvePad;
        }
      }
    } else {
      pad = holeCurvePad;
    }
  }

  return { collisionPts, topoPts, topoSagPad, selfIntersects, topoCertifiedClean, curvePad: pad, holeCurvePad };
}

/** Fixed-segment circle sampler (N divisible by 4 so cardinal ±R extrema are exact!). */
function sampleCircleFixed(center: Point2D, radius: number, segments = 64): { pts: Point2D[]; curvePad: number } {
  const n = Math.max(16, Math.round(segments / 4) * 4);
  const pts: Point2D[] = new Array(n);
  const step = (Math.PI * 2) / n;
  for (let i = 0; i < n; i++) {
    const a = i * step;
    pts[i] = pt(center.x + Math.cos(a) * radius, center.y + Math.sin(a) * radius);
  }
  // Exact outward chordal sagitta = r * (1 - cos(pi / n))
  const curvePad = radius * (1 - Math.cos(Math.PI / n));
  return { pts, curvePad };
}

/** Fixed-segment circular arc sampler with exact chordal sagitta calculation. */
function sampleArcFixed(
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise: boolean,
  fullCircleSegments = 48,
): { pts: Point2D[]; curvePad: number } {
  let sweep: number;
  if (clockwise) {
    sweep = normalizeAngle(startAngle - endAngle);
    if (sweep <= 1e-9) sweep = Math.PI * 2;
    sweep = -sweep;
  } else {
    sweep = normalizeAngle(endAngle - startAngle);
    if (sweep <= 1e-9) sweep = Math.PI * 2;
  }
  const absSweep = Math.abs(sweep);
  const steps = Math.max(8, Math.min(fullCircleSegments, Math.ceil((absSweep / (Math.PI * 2)) * fullCircleSegments)));
  const pts: Point2D[] = new Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (sweep * i) / steps;
    pts[i] = pt(center.x + Math.cos(a) * radius, center.y + Math.sin(a) * radius);
  }
  const halfStep = absSweep / (2 * steps);
  const sinQuarter = Math.sin(halfStep * 0.5);
  const curvePad = 2 * radius * sinQuarter * sinQuarter;
  return { pts, curvePad };
}

/** Fixed-segment full ellipse sampler (N=72, divisible by 4) with conservative sagitta bound. */
function sampleFullEllipseFixed(
  center: Point2D,
  rx: number,
  ry: number,
  rotation: number,
  segments = 72,
): { pts: Point2D[]; curvePad: number } {
  const n = Math.max(24, Math.round(segments / 4) * 4);
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  const pts: Point2D[] = new Array(n);
  const step = (Math.PI * 2) / n;
  for (let i = 0; i < n; i++) {
    const t = i * step;
    const lx = Math.cos(t) * rx;
    const ly = Math.sin(t) * ry;
    pts[i] = pt(center.x + lx * cosR - ly * sinR, center.y + lx * sinR + ly * cosR);
  }
  const maxR = Math.max(rx, ry);
  const curvePad = maxR * (1 - Math.cos(Math.PI / n));
  return { pts, curvePad };
}

/** Sample closed polyline with exact per-arc sagitta computation for bulge segments. */
function sampleClosedPolylineWithPad(vertices: readonly PolylineVertex[]): { pts: Point2D[]; curvePad: number } {
  const n = vertices.length;
  if (n < 2) return { pts: [], curvePad: 0 };
  const pts: Point2D[] = [];
  let maxSagitta = 0;
  for (let i = 0; i < n; i++) {
    const v1 = vertices[i];
    const v2 = vertices[(i + 1) % n];
    const p1 = pt(v1.x, v1.y);
    const p2 = pt(v2.x, v2.y);
    const chord = dist(p1, p2);
    if (chord <= 1e-12) continue;
    const bulge = v1.bulge ?? 0;
    const arc = Math.abs(bulge) > 0 ? bulgeToArc(p1, p2, bulge) : null;
    if (!arc) {
      if (pts.length === 0) pts.push(p1);
      pts.push(p2);
    } else if (Math.abs(bulge) < 0.05) {
      // Cancellation-free chord-relative sampler for very shallow large-radius bulge arcs (R >> chord)
      const absB = Math.abs(bulge);
      const h = 2 * Math.atan(absB);
      const sinH = Math.sin(h);
      const steps = 8;
      const sign = arc.clockwise ? -1 : 1; // CCW (+bulge) bulges to the right of p1 -> p2
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const tx = (p2.x - p1.x) / chord;
      const ty = (p2.y - p1.y) / chord;
      const rx = ty;
      const ry = -tx;
      const halfStep = (2 * h) / (2 * steps);
      const sinQ = Math.sin(halfStep * 0.5);
      const segPad = 2 * arc.radius * sinQ * sinQ;
      if (segPad > maxSagitta) maxSagitta = segPad;
      if (pts.length === 0) pts.push(p1);
      for (let k = 1; k < steps; k++) {
        const t = -h + (2 * h * k) / steps;
        const along = (chord * 0.5) * (Math.sin(t) / sinH);
        const perp = sign * (chord * 0.5) * ((2 * Math.sin((h - t) * 0.5) * Math.sin((h + t) * 0.5)) / sinH);
        pts.push(pt(midX + tx * along + rx * perp, midY + ty * along + ry * perp));
      }
      pts.push(p2);
    } else {
      const arcSampled = sampleArcFixed(
        arc.center,
        arc.radius,
        arc.startAngle,
        arc.endAngle,
        Boolean(arc.clockwise),
        48,
      );
      if (arcSampled.pts.length >= 2) {
        arcSampled.pts[0] = p1;
        arcSampled.pts[arcSampled.pts.length - 1] = p2;
      }
      if (arcSampled.curvePad > maxSagitta) maxSagitta = arcSampled.curvePad;
      const startIdx = pts.length === 0 ? 0 : 1;
      for (let k = startIdx; k < arcSampled.pts.length; k++) pts.push(arcSampled.pts[k]);
    }
  }
  return { pts: dedupeRing(pts), curvePad: maxSagitta };
}

const ZERO_GAP_TOL = 1e-6;
const ZERO_GAP_TOL_SQ = ZERO_GAP_TOL * ZERO_GAP_TOL;
const zeroGapSplitTs: number[] = [];

function segmentsCrossProperlyXY(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number,
  eps = ZERO_GAP_TOL,
): boolean {
  const adx = ax2 - ax1;
  const ady = ay2 - ay1;
  const bdx = bx2 - bx1;
  const bdy = by2 - by1;
  const o1 = adx * (by1 - ay1) - ady * (bx1 - ax1);
  const o2 = adx * (by2 - ay1) - ady * (bx2 - ax1);
  const o3 = bdx * (ay1 - by1) - bdy * (ax1 - bx1);
  const o4 = bdx * (ay2 - by1) - bdy * (ax2 - bx1);
  const epsSq = eps * eps;
  const tolASq = epsSq * (adx * adx + ady * ady);
  const tolBSq = epsSq * (bdx * bdx + bdy * bdy);
  const s1 = o1 * o1 <= tolASq ? 0 : o1 > 0 ? 1 : -1;
  const s2 = o2 * o2 <= tolASq ? 0 : o2 > 0 ? 1 : -1;
  const s3 = o3 * o3 <= tolBSq ? 0 : o3 > 0 ? 1 : -1;
  const s4 = o4 * o4 <= tolBSq ? 0 : o4 > 0 ? 1 : -1;
  return s1 * s2 < 0 && s3 * s4 < 0;
}

function pointOnPolyBoundaryXY(px: number, py: number, poly: PolyMeta, tol: number, tolSq: number): boolean {
  const bb = poly.bbox;
  if (px < bb.minX - tol || px > bb.maxX + tol || py < bb.minY - tol || py > bb.maxY + tol) return false;
  const pts = poly.pts;
  const n = pts.length;
  const eb = poly.edgeBoxes;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (px < eb[o] - tol || px > eb[o + 2] + tol || py < eb[o + 1] - tol || py > eb[o + 3] + tol) continue;
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (distSqPointToSegment(px, py, a.x, a.y, b.x, b.y) <= tolSq) return true;
  }
  return false;
}

function pointStrictlyInsidePolyXY(px: number, py: number, poly: PolyMeta, tol: number): boolean {
  const bb = poly.bbox;
  if (px <= bb.minX + tol || px >= bb.maxX - tol || py <= bb.minY + tol || py >= bb.maxY - tol) return false;
  if (pointOnPolyBoundaryXY(px, py, poly, tol, tol * tol)) return false;
  return pointInRingXY(px, py, poly.pts);
}

function pointInsideOrOnPolyXY(px: number, py: number, poly: PolyMeta, tol: number): boolean {
  const bb = poly.bbox;
  if (px < bb.minX - tol || px > bb.maxX + tol || py < bb.minY - tol || py > bb.maxY + tol) return false;
  if (pointOnPolyBoundaryXY(px, py, poly, tol, tol * tol)) return true;
  return pointInRingXY(px, py, poly.pts);
}

/** Lazily computes and caches a guaranteed strictly-interior point of any simple closed polygon. */
function getPolyInteriorPoint(poly: PolyMeta): { x: number; y: number; clearance: number } | null {
  if (poly.interior !== undefined) return poly.interior;
  const pts = poly.pts;
  const n = pts.length;
  const h = poly.bbox.maxY - poly.bbox.minY;
  if (n < 3 || h <= 1e-12) {
    poly.interior = null;
    return null;
  }

  const tryScanY = (scanY: number): { x: number; y: number } | null => {
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if ((a.y < scanY) !== (b.y < scanY)) {
        xs.push(a.x + ((scanY - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    if (xs.length < 2) return null;
    xs.sort((u, v) => u - v);
    let bestSpan = 0;
    let bestX = 0;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k];
      if (span > bestSpan) {
        bestSpan = span;
        bestX = (xs[k] + xs[k + 1]) * 0.5;
      }
    }
    return bestSpan > 1e-12 ? { x: bestX, y: scanY } : null;
  };

  // Fast O(n) open y-slab straddling the bbox midpoint (guaranteed vertex-free inside (maxLow, minHigh))
  const midY = (poly.bbox.minY + poly.bbox.maxY) * 0.5;
  let maxLow = -Infinity;
  let minHigh = Infinity;
  for (let i = 0; i < n; i++) {
    const y = pts[i].y;
    if (y <= midY) {
      if (y > maxLow) maxLow = y;
    } else if (y < minHigh) {
      minHigh = y;
    }
  }
  let hit: { x: number; y: number } | null = null;
  if (Number.isFinite(maxLow) && Number.isFinite(minHigh) && minHigh - maxLow > h * 1e-7) {
    hit = tryScanY((maxLow + minHigh) * 0.5);
  }

  if (!hit) {
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) ys[i] = pts[i].y;
    ys.sort();
    let bestGap = 0;
    let bestY = midY;
    for (let i = 0; i + 1 < n; i++) {
      const g = ys[i + 1] - ys[i];
      if (g > bestGap) {
        bestGap = g;
        bestY = (ys[i] + ys[i + 1]) * 0.5;
      }
    }
    if (bestGap > 1e-12) hit = tryScanY(bestY);
  }

  if (!hit) {
    poly.interior = null;
    return null;
  }

  let minDistSq = Infinity;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dSq = distSqPointToSegment(hit.x, hit.y, a.x, a.y, b.x, b.y);
    if (dSq < minDistSq) minDistSq = dSq;
  }
  const clearance = Math.sqrt(minDistSq);
  poly.interior = clearance > 0 ? { x: hit.x, y: hit.y, clearance } : null;
  return poly.interior;
}

/** True when any open sub-segment of (ax1,ay1)-(ax2,ay2), split at vertices of `target`, lies strictly inside `target`. */
function edgeSubsegmentEntersPolyXY(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  target: PolyMeta,
  tol: number,
  tolSq: number,
): boolean {
  const dx = ax2 - ax1;
  const dy = ay2 - ay1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) return false;
  const eMinX = ax1 < ax2 ? ax1 : ax2;
  const eMaxX = ax1 > ax2 ? ax1 : ax2;
  const eMinY = ay1 < ay2 ? ay1 : ay2;
  const eMaxY = ay1 > ay2 ? ay1 : ay2;

  const bPts = target.pts;
  const nb = bPts.length;
  zeroGapSplitTs.length = 0;
  for (let j = 0; j < nb; j++) {
    const bx = bPts[j].x;
    const by = bPts[j].y;
    if (bx < eMinX - tol || bx > eMaxX + tol || by < eMinY - tol || by > eMaxY + tol) continue;
    if (distSqPointToSegment(bx, by, ax1, ay1, ax2, ay2) <= tolSq) {
      const t = ((bx - ax1) * dx + (by - ay1) * dy) / lenSq;
      if (t > 1e-9 && t < 1 - 1e-9) zeroGapSplitTs.push(t);
    }
  }

  if (zeroGapSplitTs.length === 0) {
    return pointStrictlyInsidePolyXY((ax1 + ax2) * 0.5, (ay1 + ay2) * 0.5, target, tol);
  }

  zeroGapSplitTs.sort((u, v) => u - v);
  let prevT = 0;
  for (let k = 0; k <= zeroGapSplitTs.length; k++) {
    const nextT = k < zeroGapSplitTs.length ? zeroGapSplitTs[k] : 1;
    if (nextT - prevT > 1e-9) {
      const midT = (prevT + nextT) * 0.5;
      if (pointStrictlyInsidePolyXY(ax1 + dx * midT, ay1 + dy * midT, target, tol)) return true;
    }
    prevT = nextT;
  }
  return false;
}

/** True when any open sub-segment of (ax1,ay1)-(ax2,ay2), split at vertices of `container`, lies strictly outside `container`. */
function edgeSubsegmentExitsPolyXY(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  container: PolyMeta,
  tol: number,
  tolSq: number,
): boolean {
  const dx = ax2 - ax1;
  const dy = ay2 - ay1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) return false;
  const eMinX = ax1 < ax2 ? ax1 : ax2;
  const eMaxX = ax1 > ax2 ? ax1 : ax2;
  const eMinY = ay1 < ay2 ? ay1 : ay2;
  const eMaxY = ay1 > ay2 ? ay1 : ay2;

  const bPts = container.pts;
  const nb = bPts.length;
  zeroGapSplitTs.length = 0;
  for (let j = 0; j < nb; j++) {
    const bx = bPts[j].x;
    const by = bPts[j].y;
    if (bx < eMinX - tol || bx > eMaxX + tol || by < eMinY - tol || by > eMaxY + tol) continue;
    if (distSqPointToSegment(bx, by, ax1, ay1, ax2, ay2) <= tolSq) {
      const t = ((bx - ax1) * dx + (by - ay1) * dy) / lenSq;
      if (t > 1e-9 && t < 1 - 1e-9) zeroGapSplitTs.push(t);
    }
  }

  if (zeroGapSplitTs.length === 0) {
    return !pointInsideOrOnPolyXY((ax1 + ax2) * 0.5, (ay1 + ay2) * 0.5, container, tol);
  }

  zeroGapSplitTs.sort((u, v) => u - v);
  let prevT = 0;
  for (let k = 0; k <= zeroGapSplitTs.length; k++) {
    const nextT = k < zeroGapSplitTs.length ? zeroGapSplitTs[k] : 1;
    if (nextT - prevT > 1e-9) {
      const midT = (prevT + nextT) * 0.5;
      if (!pointInsideOrOnPolyXY(ax1 + dx * midT, ay1 + dy * midT, container, tol)) return true;
    }
    prevT = nextT;
  }
  return false;
}

/**
 * Exact zero-clearance polygon interior overlap test: allows shared edges and touching vertices
 * (common-line cutting), while catching every positive-area overlap (identical stacked shapes,
 * partial overlaps, concave interlocking violations, and vertex-grazing cuts).
 */
function shiftedPolyCollidesZeroGap(a: PolyMeta, ox: number, oy: number, b: PolyMeta): boolean {
  const baMinX = a.bbox.minX + ox;
  const baMinY = a.bbox.minY + oy;
  const baMaxX = a.bbox.maxX + ox;
  const baMaxY = a.bbox.maxY + oy;
  const bb = b.bbox;

  if (
    baMaxX <= bb.minX + ZERO_GAP_TOL ||
    bb.maxX <= baMinX + ZERO_GAP_TOL ||
    baMaxY <= bb.minY + ZERO_GAP_TOL ||
    bb.maxY <= baMinY + ZERO_GAP_TOL
  ) {
    return false;
  }

  // O(n) early-out for identical/stacked or contained polygons before any O(N*M) edge pass
  const intA = getPolyInteriorPoint(a);
  if (intA) {
    const tolA = Math.min(ZERO_GAP_TOL, intA.clearance * 0.25);
    if (pointStrictlyInsidePolyXY(intA.x + ox, intA.y + oy, b, tolA)) return true;
  }
  const intB = getPolyInteriorPoint(b);
  if (intB) {
    const tolB = Math.min(ZERO_GAP_TOL, intB.clearance * 0.25);
    if (pointStrictlyInsidePolyXY(intB.x - ox, intB.y - oy, a, tolB)) return true;
  }

  const aPts = a.pts;
  const bPts = b.pts;
  const na = aPts.length;
  const nb = bPts.length;
  for (let i = 0; i < na; i++) {
    if (pointStrictlyInsidePolyXY(aPts[i].x + ox, aPts[i].y + oy, b, ZERO_GAP_TOL)) return true;
  }
  for (let j = 0; j < nb; j++) {
    if (pointStrictlyInsidePolyXY(bPts[j].x - ox, bPts[j].y - oy, a, ZERO_GAP_TOL)) return true;
  }

  const aEB = a.edgeBoxes;
  const bEB = b.edgeBoxes;
  for (let i = 0; i < na; i++) {
    const ao = i * 4;
    const eMinX = aEB[ao] + ox;
    const eMinY = aEB[ao + 1] + oy;
    const eMaxX = aEB[ao + 2] + ox;
    const eMaxY = aEB[ao + 3] + oy;
    if (
      eMaxX < bb.minX - ZERO_GAP_TOL ||
      bb.maxX < eMinX - ZERO_GAP_TOL ||
      eMaxY < bb.minY - ZERO_GAP_TOL ||
      bb.maxY < eMinY - ZERO_GAP_TOL
    ) {
      continue;
    }
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    const ax1 = a1.x + ox;
    const ay1 = a1.y + oy;
    const ax2 = a2.x + ox;
    const ay2 = a2.y + oy;
    for (let j = 0; j < nb; j++) {
      const bo = j * 4;
      if (
        eMaxX < bEB[bo] - ZERO_GAP_TOL ||
        bEB[bo + 2] < eMinX - ZERO_GAP_TOL ||
        eMaxY < bEB[bo + 1] - ZERO_GAP_TOL ||
        bEB[bo + 3] < eMinY - ZERO_GAP_TOL
      ) {
        continue;
      }
      const b1 = bPts[j];
      const b2 = bPts[(j + 1) % nb];
      if (segmentsCrossProperlyXY(ax1, ay1, ax2, ay2, b1.x, b1.y, b2.x, b2.y, ZERO_GAP_TOL)) {
        return true;
      }
    }
  }

  for (let i = 0; i < na; i++) {
    const ao = i * 4;
    if (
      aEB[ao + 2] + ox < bb.minX - ZERO_GAP_TOL ||
      bb.maxX < aEB[ao] + ox - ZERO_GAP_TOL ||
      aEB[ao + 3] + oy < bb.minY - ZERO_GAP_TOL ||
      bb.maxY < aEB[ao + 1] + oy - ZERO_GAP_TOL
    ) {
      continue;
    }
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    if (edgeSubsegmentEntersPolyXY(a1.x + ox, a1.y + oy, a2.x + ox, a2.y + oy, b, ZERO_GAP_TOL, ZERO_GAP_TOL_SQ)) {
      return true;
    }
  }
  for (let j = 0; j < nb; j++) {
    const bo = j * 4;
    if (
      bEB[bo + 2] < baMinX - ZERO_GAP_TOL ||
      baMaxX < bEB[bo] - ZERO_GAP_TOL ||
      bEB[bo + 3] < baMinY - ZERO_GAP_TOL ||
      baMaxY < bEB[bo + 1] - ZERO_GAP_TOL
    ) {
      continue;
    }
    const b1 = bPts[j];
    const b2 = bPts[(j + 1) % nb];
    if (edgeSubsegmentEntersPolyXY(b1.x - ox, b1.y - oy, b2.x - ox, b2.y - oy, a, ZERO_GAP_TOL, ZERO_GAP_TOL_SQ)) {
      return true;
    }
  }

  return false;
}

/**
 * Exact zero-clearance polygon containment test: allows `cand + (ox, oy)` to touch or match `hole`
 * along shared edges/vertices while rejecting any protrusion outside `hole`.
 */
function shiftedPolyFitsInsideHoleZeroGap(cand: PolyMeta, ox: number, oy: number, hole: PolyMeta): boolean {
  const cMinX = cand.bbox.minX + ox;
  const cMinY = cand.bbox.minY + oy;
  const cMaxX = cand.bbox.maxX + ox;
  const cMaxY = cand.bbox.maxY + oy;
  const hb = hole.bbox;

  if (
    cMinX < hb.minX - ZERO_GAP_TOL ||
    cMaxX > hb.maxX + ZERO_GAP_TOL ||
    cMinY < hb.minY - ZERO_GAP_TOL ||
    cMaxY > hb.maxY + ZERO_GAP_TOL
  ) {
    return false;
  }

  const intC = getPolyInteriorPoint(cand);
  if (!intC) return false;
  const tolC = Math.min(ZERO_GAP_TOL, intC.clearance * 0.25);
  if (!pointStrictlyInsidePolyXY(intC.x + ox, intC.y + oy, hole, tolC)) return false;

  const aPts = cand.pts;
  const bPts = hole.pts;
  const na = aPts.length;
  const nb = bPts.length;
  for (let i = 0; i < na; i++) {
    if (!pointInsideOrOnPolyXY(aPts[i].x + ox, aPts[i].y + oy, hole, ZERO_GAP_TOL)) return false;
  }
  for (let j = 0; j < nb; j++) {
    if (pointStrictlyInsidePolyXY(bPts[j].x - ox, bPts[j].y - oy, cand, ZERO_GAP_TOL)) return false;
  }

  const aEB = cand.edgeBoxes;
  const bEB = hole.edgeBoxes;
  for (let i = 0; i < na; i++) {
    const ao = i * 4;
    const eMinX = aEB[ao] + ox;
    const eMinY = aEB[ao + 1] + oy;
    const eMaxX = aEB[ao + 2] + ox;
    const eMaxY = aEB[ao + 3] + oy;
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    const ax1 = a1.x + ox;
    const ay1 = a1.y + oy;
    const ax2 = a2.x + ox;
    const ay2 = a2.y + oy;
    for (let j = 0; j < nb; j++) {
      const bo = j * 4;
      if (
        eMaxX < bEB[bo] - ZERO_GAP_TOL ||
        bEB[bo + 2] < eMinX - ZERO_GAP_TOL ||
        eMaxY < bEB[bo + 1] - ZERO_GAP_TOL ||
        bEB[bo + 3] < eMinY - ZERO_GAP_TOL
      ) {
        continue;
      }
      const b1 = bPts[j];
      const b2 = bPts[(j + 1) % nb];
      if (segmentsCrossProperlyXY(ax1, ay1, ax2, ay2, b1.x, b1.y, b2.x, b2.y, ZERO_GAP_TOL)) {
        return false;
      }
    }
  }

  for (let i = 0; i < na; i++) {
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    if (edgeSubsegmentExitsPolyXY(a1.x + ox, a1.y + oy, a2.x + ox, a2.y + oy, hole, ZERO_GAP_TOL, ZERO_GAP_TOL_SQ)) {
      return false;
    }
  }
  for (let j = 0; j < nb; j++) {
    const bo = j * 4;
    if (
      bEB[bo + 2] < cMinX - ZERO_GAP_TOL ||
      cMaxX < bEB[bo] - ZERO_GAP_TOL ||
      bEB[bo + 3] < cMinY - ZERO_GAP_TOL ||
      cMaxY < bEB[bo + 1] - ZERO_GAP_TOL
    ) {
      continue;
    }
    const b1 = bPts[j];
    const b2 = bPts[(j + 1) % nb];
    if (edgeSubsegmentEntersPolyXY(b1.x - ox, b1.y - oy, b2.x - ox, b2.y - oy, cand, ZERO_GAP_TOL, ZERO_GAP_TOL_SQ)) {
      return false;
    }
  }

  return true;
}

/**
 * Exact O(N*M) with fast AABB + edge-AABB culling polygon overlap & minimum clearance test.
 * Tests shifted polygon A `(a.pts + (ox, oy))` against stationary placed polygon B `b` with zero allocations.
 */
function shiftedPolyCollides(
  a: PolyMeta,
  ox: number,
  oy: number,
  b: PolyMeta,
  minClearance: number,
): boolean {
  if (minClearance <= ZERO_GAP_TOL) {
    return shiftedPolyCollidesZeroGap(a, ox, oy, b);
  }
  const pad = Math.max(0, minClearance) - 1e-6;
  const baMinX = a.bbox.minX + ox;
  const baMinY = a.bbox.minY + oy;
  const baMaxX = a.bbox.maxX + ox;
  const baMaxY = a.bbox.maxY + oy;
  const bb = b.bbox;

  if (baMaxX + pad < bb.minX || bb.maxX + pad < baMinX || baMaxY + pad < bb.minY || bb.maxY + pad < baMinY) {
    return false;
  }

  const aPts = a.pts;
  const bPts = b.pts;
  const na = aPts.length;
  const nb = bPts.length;
  const aEB = a.edgeBoxes;
  const bEB = b.edgeBoxes;
  const checkPad = pad > 1e-6;
  const padSq = pad * pad;

  for (let i = 0; i < na; i++) {
    const ao = i * 4;
    const eMinX = aEB[ao] + ox;
    const eMinY = aEB[ao + 1] + oy;
    const eMaxX = aEB[ao + 2] + ox;
    const eMaxY = aEB[ao + 3] + oy;
    if (eMaxX + pad < bb.minX || bb.maxX + pad < eMinX || eMaxY + pad < bb.minY || bb.maxY + pad < eMinY) {
      continue;
    }
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    const ax1 = a1.x + ox;
    const ay1 = a1.y + oy;
    const ax2 = a2.x + ox;
    const ay2 = a2.y + oy;

    for (let j = 0; j < nb; j++) {
      const bo = j * 4;
      if (
        eMaxX + pad < bEB[bo] ||
        bEB[bo + 2] + pad < eMinX ||
        eMaxY + pad < bEB[bo + 1] ||
        bEB[bo + 3] + pad < eMinY
      ) {
        continue;
      }
      const b1 = bPts[j];
      const b2 = bPts[(j + 1) % nb];
      if (segmentsIntersectInclusiveXY(ax1, ay1, ax2, ay2, b1.x, b1.y, b2.x, b2.y)) {
        return true;
      }
      if (checkPad) {
        if (
          distSqPointToSegment(ax1, ay1, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(ax2, ay2, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(b1.x, b1.y, ax1, ay1, ax2, ay2) < padSq ||
          distSqPointToSegment(b2.x, b2.y, ax1, ay1, ax2, ay2) < padSq
        ) {
          return true;
        }
      }
    }
  }

  // Jordan Curve Theorem: no edges intersect, so 1 vertex test each way is necessary & sufficient
  if (pointInPolygon({ x: aPts[0].x + ox, y: aPts[0].y + oy }, bPts)) return true;
  if (pointInPolygon({ x: bPts[0].x - ox, y: bPts[0].y - oy }, aPts)) return true;
  return false;
}

/**
 * Exact test whether shifted polygon `cand` sits strictly INSIDE `hole` with minimum clearance `minClearance`.
 */
function shiftedPolyFitsInsideHole(
  cand: PolyMeta,
  ox: number,
  oy: number,
  hole: PolyMeta,
  minClearance: number,
): boolean {
  if (minClearance <= ZERO_GAP_TOL) {
    return shiftedPolyFitsInsideHoleZeroGap(cand, ox, oy, hole);
  }
  const pad = Math.max(0, minClearance) - 1e-6;
  const cMinX = cand.bbox.minX + ox;
  const cMinY = cand.bbox.minY + oy;
  const cMaxX = cand.bbox.maxX + ox;
  const cMaxY = cand.bbox.maxY + oy;
  const hb = hole.bbox;

  if (cMinX < hb.minX + pad || cMaxX > hb.maxX - pad || cMinY < hb.minY + pad || cMaxY > hb.maxY - pad) {
    return false;
  }

  const aPts = cand.pts;
  const bPts = hole.pts;
  const na = aPts.length;
  const nb = bPts.length;
  const aEB = cand.edgeBoxes;
  const bEB = hole.edgeBoxes;
  const checkPad = pad > 1e-6;
  const padSq = pad * pad;

  if (!pointInPolygon({ x: aPts[0].x + ox, y: aPts[0].y + oy }, bPts)) return false;

  for (let i = 0; i < na; i++) {
    const ao = i * 4;
    const eMinX = aEB[ao] + ox;
    const eMinY = aEB[ao + 1] + oy;
    const eMaxX = aEB[ao + 2] + ox;
    const eMaxY = aEB[ao + 3] + oy;
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    const ax1 = a1.x + ox;
    const ay1 = a1.y + oy;
    const ax2 = a2.x + ox;
    const ay2 = a2.y + oy;

    for (let j = 0; j < nb; j++) {
      const bo = j * 4;
      if (
        eMaxX + pad < bEB[bo] ||
        bEB[bo + 2] + pad < eMinX ||
        eMaxY + pad < bEB[bo + 1] ||
        bEB[bo + 3] + pad < eMinY
      ) {
        continue;
      }
      const b1 = bPts[j];
      const b2 = bPts[(j + 1) % nb];
      if (segmentsIntersectInclusiveXY(ax1, ay1, ax2, ay2, b1.x, b1.y, b2.x, b2.y)) {
        return false;
      }
      if (checkPad) {
        if (
          distSqPointToSegment(ax1, ay1, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(ax2, ay2, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(b1.x, b1.y, ax1, ay1, ax2, ay2) < padSq ||
          distSqPointToSegment(b2.x, b2.y, ax1, ay1, ax2, ay2) < padSq
        ) {
          return false;
        }
      }
    }
  }

  return true;
}

function ringStrictlyInsideMeta(inner: PolyMeta, outer: PolyMeta, minClearance = 0): boolean {
  if (inner.pts.length < 3 || outer.pts.length < 3) return false;
  const pad = Math.max(0, minClearance);
  if (
    inner.bbox.minX <= outer.bbox.minX + pad - 1e-6 ||
    inner.bbox.maxX >= outer.bbox.maxX - pad + 1e-6 ||
    inner.bbox.minY <= outer.bbox.minY + pad - 1e-6 ||
    inner.bbox.maxY >= outer.bbox.maxY - pad + 1e-6
  ) {
    return false;
  }
  const aPts = inner.pts;
  const bPts = outer.pts;
  const checkPad = pad > 1e-9;
  const padSq = pad * pad;
  for (let i = 0; i < aPts.length; i++) {
    const ao = i * 4;
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % aPts.length];
    for (let j = 0; j < bPts.length; j++) {
      const bo = j * 4;
      if (
        inner.edgeBoxes[ao + 2] + pad < outer.edgeBoxes[bo] - 1e-9 ||
        outer.edgeBoxes[bo + 2] + pad < inner.edgeBoxes[ao] - 1e-9 ||
        inner.edgeBoxes[ao + 3] + pad < outer.edgeBoxes[bo + 1] - 1e-9 ||
        outer.edgeBoxes[bo + 3] + pad < inner.edgeBoxes[ao + 1] - 1e-9
      ) {
        continue;
      }
      const b1 = bPts[j];
      const b2 = bPts[(j + 1) % bPts.length];
      if (segmentsIntersectInclusiveXY(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y, b2.x, b2.y)) {
        return false;
      }
      if (checkPad) {
        if (
          distSqPointToSegment(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y) < padSq ||
          distSqPointToSegment(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y) < padSq
        ) {
          return false;
        }
      }
    }
  }
  return pointInPolygon(aPts[0], bPts);
}

function boxesOverlap(a: Box2D, b: Box2D): boolean {
  return !(a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY);
}

// ============================================================================
// Part Extraction, Half-Edge Planar Chaining & Parent-Hole Grouping
// ============================================================================

interface DirectClosedResult {
  pts: Point2D[];
  collisionPts?: Point2D[];
  topoPts?: Point2D[];
  topoSagPad?: number;
  selfIntersects?: boolean;
  topoCertifiedClean?: boolean;
  curvePad: number;
  holeCurvePad?: number;
  normalizedEntity: CadEntity;
  exactCircle?: { center: Point2D; radius: number };
  isConvexGuaranteed?: boolean;
}

/** Geometry only. Callers apply their own size and area limits. */
export function ellipseHasClosedContour({ startAngle, endAngle }: EllipseEntity): boolean {
  return startAngle === undefined || endAngle === undefined ||
    Math.abs(endAngle - startAngle) < 1e-12 || isFullEllipseSweep(startAngle, endAngle);
}

function directClosedEntityToPoints(ent: CadEntity, chainTol: number): DirectClosedResult | null {
  if (ent.type === 'circle' && ent.radius > 1e-6) {
    const { pts, curvePad } = sampleCircleFixed(ent.center, ent.radius, 64);
    return {
      pts,
      curvePad,
      normalizedEntity: ent,
      exactCircle: { center: ent.center, radius: ent.radius },
      isConvexGuaranteed: true,
    };
  }
  if (ent.type === 'ellipse' && ent.rx > 1e-6 && ent.ry > 1e-6) {
    if (!ellipseHasClosedContour(ent)) return null;
    const { pts, curvePad } = sampleFullEllipseFixed(ent.center, ent.rx, ent.ry, ent.rotation, 72);
    return { pts, curvePad, normalizedEntity: ent, isConvexGuaranteed: true };
  }
  if (ent.type === 'polyline' && ent.vertices.length >= 2) {
    const first = ent.vertices[0];
    const last = ent.vertices[ent.vertices.length - 1];
    const closeTol = Math.max(1e-3, chainTol);
    const isNearClosed = !ent.closed && dist(first, last) <= closeTol;
    if (!ent.closed && !isNearClosed) return null;

    // Normalize near-closed polylines so emitted CAD output is strictly `closed: true` (no dangling open seam!)
    let normVerts = ent.vertices;
    if (isNearClosed && normVerts.length > 2 && dist(first, last) <= closeTol) {
      normVerts = normVerts.slice(0, -1);
    }
    const normalizedEntity: PolylineEntity = ent.closed
      ? ent
      : { ...ent, closed: true, vertices: normVerts.map((v) => ({ ...v })) };

    const { pts, curvePad } = sampleClosedPolylineWithPad(normalizedEntity.vertices);
    return pts.length >= 3 ? { pts, curvePad, normalizedEntity } : null;
  }
  if (ent.type === 'spline' && ent.points.length >= 3) {
    const closeTol = Math.max(1e-3, chainTol);
    const isClosed = ent.closed || dist(ent.points[0], ent.points[ent.points.length - 1]) <= closeTol;
    if (!isClosed) return null;
    const normalizedEntity = ent.closed ? ent : { ...ent, closed: true };
    // Bound total sampled spline vertices so 20+ control-point splines never blow up to 800+ vertices!
    const spans = Math.max(1, normalizedEntity.points.length);
    const segsPerSpan = Math.max(4, Math.min(16, Math.ceil(64 / spans)));
    const rawCoarse = sampleSplineEntity(normalizedEntity, segsPerSpan);
    const coarsePts = dedupeRing(rawCoarse);
    if (coarsePts.length < 3) return null;
    const { collisionPts, topoPts, topoSagPad, selfIntersects, topoCertifiedClean, curvePad, holeCurvePad } =
      analyzeSplineSafety(
        normalizedEntity,
        coarsePts,
        true,
        segsPerSpan,
        rawCoarse.length - coarsePts.length > 2,
      );
    // Keep true sampled `coarsePts` in `pts`, high-fidelity `topoPts` for exact self-intersection
    // & parent-hole containment, and optional outer `collisionPts` for extreme-weight NURBS placement safety!
    return {
      pts: coarsePts,
      collisionPts,
      topoPts,
      topoSagPad,
      selfIntersects,
      topoCertifiedClean,
      curvePad,
      holeCurvePad,
      normalizedEntity,
    };
  }
  return null;
}

interface OpenChainEdge {
  id: string;
  sourceEntityId: string;
  entity: CadEntity;
  layer: string;
  color: string;
  start: Point2D;
  end: Point2D;
  sampled: Point2D[];
  curvePad: number;
  forwardVerts: PolylineVertex[];
  backwardVerts: PolylineVertex[];
  /** Block names and insert layers (outermost first) when the edge comes from a resolved block. */
  blockNames?: readonly string[];
}

function arcToPolylineVerts(arc: ArcEntity): {
  start: Point2D;
  end: Point2D;
  forwardVerts: PolylineVertex[];
  backwardVerts: PolylineVertex[];
} {
  const start = pt(arc.center.x + Math.cos(arc.startAngle) * arc.radius, arc.center.y + Math.sin(arc.startAngle) * arc.radius);
  const end = pt(arc.center.x + Math.cos(arc.endAngle) * arc.radius, arc.center.y + Math.sin(arc.endAngle) * arc.radius);
  let sweep: number;
  if (arc.clockwise) {
    sweep = normalizeAngle(arc.startAngle - arc.endAngle);
    if (sweep <= 1e-9) sweep = Math.PI * 2;
    sweep = -sweep;
  } else {
    sweep = normalizeAngle(arc.endAngle - arc.startAngle);
    if (sweep <= 1e-9) sweep = Math.PI * 2;
  }
  // Split near-360° arcs into 2 half-arcs so tan(sweep / 4) never blows up toward infinity!
  if (Math.abs(sweep) > Math.PI * 1.5) {
    const half = sweep * 0.5;
    const midAngle = arc.startAngle + half;
    const mid = pt(arc.center.x + Math.cos(midAngle) * arc.radius, arc.center.y + Math.sin(midAngle) * arc.radius);
    const halfBulge = Math.tan(half / 4);
    return {
      start,
      end,
      forwardVerts: [
        { x: start.x, y: start.y, bulge: halfBulge },
        { x: mid.x, y: mid.y, bulge: halfBulge },
      ],
      backwardVerts: [
        { x: end.x, y: end.y, bulge: -halfBulge },
        { x: mid.x, y: mid.y, bulge: -halfBulge },
      ],
    };
  }
  const bulge = Math.tan(sweep / 4);
  return {
    start,
    end,
    forwardVerts: [{ x: start.x, y: start.y, bulge }],
    backwardVerts: [{ x: end.x, y: end.y, bulge: -bulge }],
  };
}

function reversePolylineVertsOpen(verts: readonly PolylineVertex[]): PolylineVertex[] {
  const n = verts.length;
  const out: PolylineVertex[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const prevBulge = i > 0 ? -(verts[i - 1].bulge ?? 0) : 0;
    out.push(
      Math.abs(prevBulge) > 1e-9
        ? { x: verts[i].x, y: verts[i].y, bulge: prevBulge }
        : { x: verts[i].x, y: verts[i].y },
    );
  }
  return out;
}

function sampleArcForChordTol(
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise: boolean,
  chordTol: number,
): { pts: Point2D[]; curvePad: number } {
  let sweep = clockwise ? normalizeAngle(startAngle - endAngle) : normalizeAngle(endAngle - startAngle);
  if (sweep <= 1e-9) sweep = Math.PI * 2;
  const step = radius > chordTol ? 2 * Math.acos(Math.max(-1, 1 - chordTol / radius)) : Math.PI / 4;
  const segs = Math.min(20000, Math.max(8, Math.ceil(sweep / Math.max(1e-6, step))));
  const dir = clockwise ? -1 : 1;
  const pts: Point2D[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = startAngle + dir * ((sweep * i) / segs);
    pts.push({ x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius });
  }
  const dTheta = sweep / segs;
  const curvePad = radius * (1 - Math.cos(dTheta * 0.5));
  return { pts, curvePad };
}

function entityToOpenEdge(ent: CadEntity, originId: string, curveChordTol?: number): OpenChainEdge | null {
  if (ent.type === 'line') {
    if (dist(ent.p1, ent.p2) <= 1e-7) return null;
    return {
      id: ent.id,
      sourceEntityId: originId,
      entity: ent,
      layer: ent.layer,
      color: ent.color,
      start: ent.p1,
      end: ent.p2,
      sampled: [ent.p1, ent.p2],
      curvePad: 0,
      forwardVerts: [{ x: ent.p1.x, y: ent.p1.y }],
      backwardVerts: [{ x: ent.p2.x, y: ent.p2.y }],
    };
  }
  if (ent.type === 'arc' && ent.radius > 1e-6) {
    const { start, end, forwardVerts, backwardVerts } = arcToPolylineVerts(ent);
    const { pts: sampled, curvePad } = curveChordTol
      ? sampleArcForChordTol(ent.center, ent.radius, ent.startAngle, ent.endAngle, Boolean(ent.clockwise), curveChordTol)
      : sampleArcFixed(ent.center, ent.radius, ent.startAngle, ent.endAngle, Boolean(ent.clockwise), 48);
    if (sampled.length < 2) return null;
    return {
      id: ent.id,
      sourceEntityId: originId,
      entity: ent,
      layer: ent.layer,
      color: ent.color,
      start,
      end,
      sampled,
      curvePad,
      forwardVerts,
      backwardVerts,
    };
  }
  if (ent.type === 'polyline' && !ent.closed && ent.vertices.length >= 2) {
    const pieces = decomposePolyline(ent.vertices, false);
    const sampled: Point2D[] = [];
    let maxPad = 0;
    for (const pc of pieces) {
      if (pc.kind === 'line') {
        if (sampled.length === 0) sampled.push(pc.p1);
        sampled.push(pc.p2);
      } else {
        const aRes = curveChordTol
          ? sampleArcForChordTol(pc.arc.center, pc.arc.radius, pc.arc.startAngle, pc.arc.endAngle, Boolean(pc.arc.clockwise), curveChordTol)
          : sampleArcFixed(pc.arc.center, pc.arc.radius, pc.arc.startAngle, pc.arc.endAngle, Boolean(pc.arc.clockwise), 48);
        if (aRes.curvePad > maxPad) maxPad = aRes.curvePad;
        for (let k = sampled.length === 0 ? 0 : 1; k < aRes.pts.length; k++) sampled.push(aRes.pts[k]);
      }
    }
    if (sampled.length < 2) return null;
    const rev = reversePolylineVertsOpen(ent.vertices);
    return {
      id: ent.id,
      sourceEntityId: originId,
      entity: ent,
      layer: ent.layer,
      color: ent.color,
      start: ent.vertices[0],
      end: ent.vertices[ent.vertices.length - 1],
      sampled,
      curvePad: maxPad,
      forwardVerts: ent.vertices.slice(0, -1).map((v) => ({ ...v })),
      backwardVerts: rev.slice(0, -1),
    };
  }
  if (ent.type === 'spline' && !ent.closed && ent.points.length >= 2) {
    let sampled: Point2D[];
    let curvePad = 0;
    if (curveChordTol) {
      sampled = [];
      for (let segs = 32; segs <= 1024; segs *= 2) {
        sampled = sampleSplineEntity(ent, segs);
        let deviation = 0;
        for (let k = 1; k < sampled.length - 1; k += 2) {
          deviation = Math.max(deviation, distPointToSegment(sampled[k], sampled[k - 1], sampled[k + 1]));
        }
        curvePad = deviation;
        if (deviation <= curveChordTol) break;
      }
    } else {
      const spans = Math.max(1, ent.points.length - 1);
      const segsPerSpan = Math.max(4, Math.min(12, Math.ceil(48 / spans)));
      sampled = sampleSplineEntity(ent, segsPerSpan);
      if (sampled.length < 2) return null;
      curvePad = analyzeSplineSafety(ent, sampled, false, segsPerSpan).curvePad;
    }
    if (sampled.length < 2) return null;
    const revSampled = [...sampled].reverse();
    return {
      id: ent.id,
      sourceEntityId: originId,
      entity: ent,
      layer: ent.layer,
      color: ent.color,
      start: sampled[0],
      end: sampled[sampled.length - 1],
      sampled,
      curvePad,
      forwardVerts: sampled.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
      backwardVerts: revSampled.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
    };
  }
  if (ent.type === 'ellipse' && ent.startAngle !== undefined && ent.endAngle !== undefined && !ellipseHasClosedContour(ent)) {
    let segs = 32;
    if (curveChordTol) {
      const radius = Math.max(ent.rx, ent.ry);
      let sweep = normalizeAngle(ent.endAngle - ent.startAngle);
      if (sweep <= 1e-9) sweep = Math.PI * 2;
      const step = radius > curveChordTol ? 4 * Math.asin(Math.sqrt(curveChordTol / (2 * radius))) : Math.PI / 4;
      segs = Math.min(20000, Math.max(8, Math.ceil(sweep / Math.max(1e-6, step))));
    }
    const sampled = sampleEllipticalArc(ent, segs);
    if (sampled.length < 2) return null;
    const revSampled = [...sampled].reverse();
    const curvePad = Math.max(ent.rx, ent.ry) * (1 - Math.cos(Math.PI / segs));
    return {
      id: ent.id,
      sourceEntityId: originId,
      entity: ent,
      layer: ent.layer,
      color: ent.color,
      start: sampled[0],
      end: sampled[sampled.length - 1],
      sampled,
      curvePad,
      forwardVerts: sampled.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
      backwardVerts: revSampled.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
    };
  }
  return null;
}

interface RawExtractedLoop {
  id: string;
  sourceEntityIds: string[];
  sourceKind: ExtractedNestPart['sourceKind'];
  layer: string;
  color: string;
  polygon: Point2D[];
  collisionPolygon?: Point2D[];
  meta: PolyMeta;
  topoMeta?: PolyMeta;
  topoSagPad?: number;
  area: number;
  curvePad: number;
  holeCurvePad?: number;
  exactCircle?: { center: Point2D; radius: number };
  entities: CadEntity[];
  /** Source LINE / open POLYLINE ids whose overshoot was cut off, with the kept points. */
  trimmedSourceGeometry?: Record<string, Point2D[]>;
  blockNames?: readonly string[];
  /** Extraction order prior to area-descending hole-grouping sort (tie-breaker for preserving file order). */
  extractOrder?: number;
}

/**
 * True for a LINE or a bulge-free open POLYLINE, whose `sampled` points are its exact vertices. Sampled curves
 * (open ellipses, splines) are excluded: their chords are not the real geometry.
 */
function isStraightOpenEdge(e: OpenChainEdge): boolean {
  if (e.entity.type !== 'line' && e.entity.type !== 'polyline') return false;
  if (e.sampled.length < 2 || e.forwardVerts.length !== e.sampled.length - 1) return false;
  return e.forwardVerts.every((v) => !v.bulge);
}

function straightEdgePiece(parent: OpenChainEdge, rawPts: Point2D[], index: number): OpenChainEdge {
  const pts = rawPts.filter((p, i) => i === 0 || dist(p, rawPts[i - 1]) > 1e-12);
  const rev = [...pts].reverse();
  return {
    ...parent,
    id: `${parent.id}#t${index}`,
    start: pts[0],
    end: pts[pts.length - 1],
    sampled: pts,
    curvePad: 0,
    forwardVerts: pts.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
    backwardVerts: rev.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
  };
}

/**
 * Repair drafting overshoots at T-junctions: a dangling endpoint (touching no other endpoint) that lies on
 * the interior of a straight edge which itself has a dangling end (an overshoot past the corner) splits that
 * edge there, so the overshoot becomes a spur that the face tracer prunes and the outline closes.
 *
 * Narrow by design:
 * - Only LINE / bulge-free open POLYLINE edges with a dangling end are split; edges whose ends are all
 *   connected never are.
 * - A T-point only counts when its source edge lies on a cycle of the graph that includes every T-link
 *   (it is not a bridge), so a stray line touching an overshoot is ignored, even when its far end is
 *   attached to other closed geometry.
 * - Only the ends that do not themselves lie on another edge are overshoots; the stem of a T is never trimmed.
 * - Edges on non-cutting layers (DIM, CENTER, HATCH, TEXT, ...) are left out of the repair entirely (they neither
 *   join, block nor validate it), so an exploded dimension whose extension lines start on a part's corners never
 *   closes a phantom face.
 * - The cut-off overshoot stubs are dropped from the graph.
 * - Known limits (the outline then stays open, visible as unused edges, rather than being closed wrongly): two
 *   separate lines that form a small closed shape on an overshoot win over the real corner, and parts that share
 *   one long overshooting line are not separated from each other; another line ending exactly at a T-corner makes
 *   that stem end look connected, so the overshoot there is not repaired.
 * - Per dangling end only the nearest valid T-point is used, which cuts off exactly the overshoot; bend,
 *   etch or hatch lines ending on the outline never become internal bridges that cut a part into pieces.
 */
interface TJunctionRepair {
  edges: OpenChainEdge[];
  parentOf: Map<OpenChainEdge, OpenChainEdge>;
  /** Source edges whose overshoot was cut off, with the points of the part that is kept. */
  trimmed?: Map<OpenChainEdge, Point2D[]>;
}

function splitDanglingTJunctions(
  edges: readonly OpenChainEdge[],
  tol: number,
  tightTol: number,
  maxCrossStub: number,
): TJunctionRepair {
  // Non-cutting edges neither join, block nor validate a repair; they pass through unchanged.
  const cutting = edges.filter((e) => !NON_CUTTING_LAYER_RE.test(e.layer));
  const repairCutting = (list: readonly OpenChainEdge[]): TJunctionRepair => {
    const crossRep = trimCrossingCornerOverhangsOnCuttingEdges(list, tightTol, maxCrossStub);
    const tRep = splitDanglingTJunctionsOnCuttingEdges(crossRep.edges, tol);
    if (crossRep.parentOf.size === 0) return tRep;
    if (tRep.parentOf.size === 0) return crossRep;
    const parentOf = new Map<OpenChainEdge, OpenChainEdge>();
    for (const piece of tRep.edges) {
      const mid = tRep.parentOf.get(piece) ?? piece;
      const root = crossRep.parentOf.get(mid) ?? mid;
      if (root !== piece) parentOf.set(piece, root);
    }
    const trimmed = new Map<OpenChainEdge, Point2D[]>(crossRep.trimmed);
    for (const [k, pts] of tRep.trimmed ?? []) {
      trimmed.set(crossRep.parentOf.get(k) ?? k, pts);
    }
    return { edges: tRep.edges, parentOf, trimmed };
  };
  if (cutting.length === edges.length) return repairCutting(edges);
  const repaired = repairCutting(cutting);
  if (repaired.parentOf.size === 0) return { edges: [...edges], parentOf: repaired.parentOf };
  const piecesOf = new Map<OpenChainEdge, OpenChainEdge[]>();
  for (const piece of repaired.edges) {
    const source = repaired.parentOf.get(piece) ?? piece;
    const list = piecesOf.get(source);
    if (list) list.push(piece);
    else piecesOf.set(source, [piece]);
  }
  const out: OpenChainEdge[] = [];
  for (const e of edges) out.push(...(piecesOf.get(e) ?? [e]));
  return { edges: out, parentOf: repaired.parentOf, trimmed: repaired.trimmed };
}

/**
 * Trim small crossing corner overhangs where two straight cutting edges both run slightly past their
 * corner intersection (up to `maxCrossStub` and < 25% of each edge's length). Uses tight endpoint clustering
 * so large chaining tolerances never pull two crossed tips into a skewed oversized corner, and verifies via
 * Tarjan bridges that both trimmed edges close a real loop rather than being a loose X.
 */
function trimCrossingCornerOverhangsOnCuttingEdges(
  edges: readonly OpenChainEdge[],
  tightTol: number,
  maxCrossStub: number,
): TJunctionRepair {
  const parentOf = new Map<OpenChainEdge, OpenChainEdge>();
  if (edges.length < 2 || !(tightTol > 0) || !(maxCrossStub > tightTol)) {
    return { edges: [...edges], parentOf };
  }

  // 1. Cluster endpoints at tightTol to find genuinely dangling tips.
  const cell = Math.max(tightTol, 1e-9);
  const ends: Point2D[] = [];
  for (const e of edges) ends.push(e.start, e.end);
  const nodePoints: Point2D[] = [];
  const nodeGrid = new Map<string, number[]>();
  const nodeOfEnd = new Int32Array(ends.length);
  ends.forEach((p, i) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const n of nodeGrid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (dist(nodePoints[n], p) <= tightTol) {
            nodeOfEnd[i] = n;
            return;
          }
        }
      }
    }
    nodeOfEnd[i] = nodePoints.length;
    const k = `${cx},${cy}`;
    const list = nodeGrid.get(k);
    if (list) list.push(nodePoints.length);
    else nodeGrid.set(k, [nodePoints.length]);
    nodePoints.push(p);
  });
  const clusterSize = new Int32Array(nodePoints.length);
  for (let i = 0; i < ends.length; i++) clusterSize[nodeOfEnd[i]]++;

  interface StubTip {
    edgeIdx: number;
    isEnd: boolean; // false = start (pts[0]), true = end (pts[n-1])
    endIdx: number;
    tip: Point2D;
    next: Point2D;
    segLen: number;
    limit: number;
    stubEnd: Point2D;
  }

  const stubs: StubTip[] = [];
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    if (!isStraightOpenEdge(e)) continue;
    if (dist(e.start, e.end) <= tightTol) continue;
    const pts = e.sampled;
    let totalLen = 0;
    for (let k = 1; k < pts.length; k++) totalLen += dist(pts[k - 1], pts[k]);
    if (!Number.isFinite(totalLen) || totalLen <= tightTol * 4) continue;
    const maxEdgeStub = Math.min(maxCrossStub, totalLen * 0.25);
    if (maxEdgeStub <= tightTol) continue;

    for (const isEnd of [false, true]) {
      const endIdx = isEnd ? ei * 2 + 1 : ei * 2;
      if (clusterSize[nodeOfEnd[endIdx]] !== 1) continue;
      const tip = isEnd ? pts[pts.length - 1] : pts[0];
      const next = isEnd ? pts[pts.length - 2] : pts[1];
      if (!Number.isFinite(tip.x) || !Number.isFinite(tip.y) || !Number.isFinite(next.x) || !Number.isFinite(next.y)) continue;
      const segLen = dist(tip, next);
      const limit = Math.min(maxEdgeStub, segLen - tightTol);
      if (!(limit > tightTol)) continue;
      const frac = limit / segLen;
      stubs.push({
        edgeIdx: ei,
        isEnd,
        endIdx,
        tip,
        next,
        segLen,
        limit,
        stubEnd: { x: tip.x + (next.x - tip.x) * frac, y: tip.y + (next.y - tip.y) * frac },
      });
    }
  }
  if (stubs.length < 2) return { edges: [...edges], parentOf };

  // 2. Spatial hash grid over only the short stub sub-segments (bounded 3x3 cells per stub).
  const gridCell = Math.max(maxCrossStub, 1e-6);
  const cellKeyOf = (cx: number, cy: number) => cx * 1_000_003 + cy;
  const stubGrid = new Map<number, number[]>();
  const stubCells = (s: StubTip): number[] => {
    const minX = Math.min(s.tip.x, s.stubEnd.x) - tightTol;
    const maxX = Math.max(s.tip.x, s.stubEnd.x) + tightTol;
    const minY = Math.min(s.tip.y, s.stubEnd.y) - tightTol;
    const maxY = Math.max(s.tip.y, s.stubEnd.y) + tightTol;
    const x0 = Math.floor(minX / gridCell);
    const y0 = Math.floor(minY / gridCell);
    const nx = Math.min(Math.floor(maxX / gridCell) - x0, 2);
    const ny = Math.min(Math.floor(maxY / gridCell) - y0, 2);
    const keys: number[] = [];
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) keys.push(cellKeyOf(x0 + i, y0 + j));
    return keys;
  };
  stubs.forEach((s, si) => {
    for (const k of stubCells(s)) {
      const list = stubGrid.get(k);
      if (list) list.push(si);
      else stubGrid.set(k, [si]);
    }
  });

  // 3. Find the best crossing partner for each stub (strictly interior crossing on both stubs).
  interface CrossCandidate {
    other: number;
    point: Point2D;
    cost: number;
  }
  const bestFor = new Array<CrossCandidate | null>(stubs.length).fill(null);
  const tested = new Set<number>();
  for (let i = 0; i < stubs.length; i++) {
    const a = stubs[i];
    const adx = a.next.x - a.tip.x;
    const ady = a.next.y - a.tip.y;
    for (const k of stubCells(a)) {
      const bucket = stubGrid.get(k);
      if (!bucket) continue;
      for (const j of bucket) {
        if (j <= i) continue;
        const b = stubs[j];
        if (a.edgeIdx === b.edgeIdx) continue;
        const pairCode = i * stubs.length + j;
        if (tested.has(pairCode)) continue;
        tested.add(pairCode);
        const bdx = b.next.x - b.tip.x;
        const bdy = b.next.y - b.tip.y;
        const denom = adx * bdy - ady * bdx;
        if (Math.abs(denom) <= 1e-6 * a.segLen * b.segLen) continue;
        const dx = b.tip.x - a.tip.x;
        const dy = b.tip.y - a.tip.y;
        const ta = (dx * bdy - dy * bdx) / denom;
        const tb = (dx * ady - dy * adx) / denom;
        const da = ta * a.segLen;
        const db = tb * b.segLen;
        if (!(da > tightTol && da <= a.limit && db > tightTol && db <= b.limit)) continue;
        const point: Point2D = { x: a.tip.x + ta * adx, y: a.tip.y + ta * ady };
        const cost = da + db;
        if (!bestFor[i] || cost < bestFor[i]!.cost) bestFor[i] = { other: j, point, cost };
        if (!bestFor[j] || cost < bestFor[j]!.cost) bestFor[j] = { other: i, point, cost };
      }
    }
  }

  // Mutual best pairs only (clean 1-to-1 corner intersections).
  const pairs: Array<{ a: number; b: number; point: Point2D; nodeId: number }> = [];
  const nextNodeBase = nodePoints.length;
  for (let i = 0; i < stubs.length; i++) {
    const cand = bestFor[i];
    if (!cand || cand.other <= i) continue;
    if (bestFor[cand.other]?.other !== i) continue;
    pairs.push({ a: i, b: cand.other, point: cand.point, nodeId: nextNodeBase + pairs.length });
  }
  if (pairs.length === 0) return { edges: [...edges], parentOf };

  // 4. Tarjan bridge check: accept a crossing corner only when both edges lie on a closed cycle through it.
  const endNode = new Int32Array(nodeOfEnd);
  const pairOfEnd = new Map<number, number>();
  pairs.forEach((p, pi) => {
    const sa = stubs[p.a];
    const sb = stubs[p.b];
    endNode[sa.endIdx] = p.nodeId;
    endNode[sb.endIdx] = p.nodeId;
    pairOfEnd.set(sa.endIdx, pi);
    pairOfEnd.set(sb.endIdx, pi);
  });

  const totalNodes = nextNodeBase + pairs.length;
  const adj: number[][] = Array.from({ length: totalNodes }, () => []);
  const subU: number[] = [];
  const subV: number[] = [];
  const edgeToSub = new Int32Array(edges.length).fill(-1);
  for (let ei = 0; ei < edges.length; ei++) {
    const u = endNode[ei * 2];
    const v = endNode[ei * 2 + 1];
    if (u === v) continue;
    const si = subU.length;
    edgeToSub[ei] = si;
    subU.push(u);
    subV.push(v);
    adj[u].push(si);
    adj[v].push(si);
  }

  const isBridge = new Uint8Array(subU.length);
  const disc = new Int32Array(totalNodes).fill(-1);
  const low = new Int32Array(totalNodes);
  let time = 0;
  const stackNode: number[] = [];
  const stackParentSub: number[] = [];
  const stackIter: number[] = [];
  for (let root = 0; root < totalNodes; root++) {
    if (disc[root] >= 0 || adj[root].length === 0) continue;
    disc[root] = low[root] = time++;
    stackNode.push(root);
    stackParentSub.push(-1);
    stackIter.push(0);
    while (stackNode.length > 0) {
      const top = stackNode.length - 1;
      const n = stackNode[top];
      const list = adj[n];
      if (stackIter[top] < list.length) {
        const si = list[stackIter[top]++];
        if (si === stackParentSub[top]) continue;
        const other = subU[si] === n ? subV[si] : subU[si];
        if (disc[other] < 0) {
          disc[other] = low[other] = time++;
          stackNode.push(other);
          stackParentSub.push(si);
          stackIter.push(0);
        } else if (disc[other] < low[n]) {
          low[n] = disc[other];
        }
      } else {
        stackNode.pop();
        stackIter.pop();
        const parentSub = stackParentSub.pop()!;
        if (stackNode.length > 0) {
          const parent = stackNode[stackNode.length - 1];
          if (low[n] < low[parent]) low[parent] = low[n];
          if (low[n] > disc[parent]) isBridge[parentSub] = 1;
        }
      }
    }
  }

  // 5. Trim accepted crossing ends to the exact corner point.
  const trimStart = new Map<number, Point2D>();
  const trimEnd = new Map<number, Point2D>();
  for (const p of pairs) {
    const sa = stubs[p.a];
    const sb = stubs[p.b];
    const subA = edgeToSub[sa.edgeIdx];
    const subB = edgeToSub[sb.edgeIdx];
    if (subA < 0 || subB < 0 || isBridge[subA] === 1 || isBridge[subB] === 1) continue;
    if (sa.isEnd) trimEnd.set(sa.edgeIdx, p.point);
    else trimStart.set(sa.edgeIdx, p.point);
    if (sb.isEnd) trimEnd.set(sb.edgeIdx, p.point);
    else trimStart.set(sb.edgeIdx, p.point);
  }
  if (trimStart.size === 0 && trimEnd.size === 0) return { edges: [...edges], parentOf };

  const out: OpenChainEdge[] = [];
  const trimmed = new Map<OpenChainEdge, Point2D[]>();
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const sPt = trimStart.get(ei);
    const ePt = trimEnd.get(ei);
    if (!sPt && !ePt) {
      out.push(e);
      continue;
    }
    const kept = e.sampled.map((q) => ({ x: q.x, y: q.y }));
    if (sPt) kept[0] = sPt;
    if (ePt) kept[kept.length - 1] = ePt;
    const piece = straightEdgePiece(e, kept, 0);
    if (piece.sampled.length < 2) {
      out.push(e);
      continue;
    }
    parentOf.set(piece, e);
    out.push(piece);
    trimmed.set(e, piece.sampled);
  }
  return { edges: out, parentOf, trimmed };
}

function splitDanglingTJunctionsOnCuttingEdges(
  edges: readonly OpenChainEdge[],
  tol: number,
): TJunctionRepair {
  const parentOf = new Map<OpenChainEdge, OpenChainEdge>();
  if (edges.length < 2 || !(tol > 0)) return { edges: [...edges], parentOf };

  // 1. Snap endpoints to nodes within `tol`, the same greedy way the face extraction below does: an endpoint
  // joins the first existing node within `tol`, otherwise it starts a new one. Nodes stay `tol` apart, so each
  // neighbourhood holds only a few of them and joints shared by thousands of (nearly) coinciding endpoints stay
  // linear.
  const cell = Math.max(tol, 1e-9);
  const ends: Point2D[] = [];
  for (const e of edges) ends.push(e.start, e.end);
  const nodePoints: Point2D[] = [];
  const nodeGrid = new Map<string, number[]>();
  const nodeOfEnd = new Int32Array(ends.length);
  ends.forEach((p, i) => {
    const cx = Math.floor(p.x / cell);
    const cy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const n of nodeGrid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (dist(nodePoints[n], p) <= tol) {
            nodeOfEnd[i] = n;
            return;
          }
        }
      }
    }
    nodeOfEnd[i] = nodePoints.length;
    const k = `${cx},${cy}`;
    const list = nodeGrid.get(k);
    if (list) list.push(nodePoints.length);
    else nodeGrid.set(k, [nodePoints.length]);
    nodePoints.push(p);
  });
  const findEnd = (endIdx: number): number => nodeOfEnd[endIdx];
  const clusterSize = new Int32Array(ends.length);
  for (let i = 0; i < ends.length; i++) clusterSize[nodeOfEnd[i]]++;
  const nodeOf = findEnd;
  const isNearClosed = (ei: number) => dist(edges[ei].start, edges[ei].end) <= tol;

  const dangling: Array<{ p: Point2D; edgeIdx: number; endIdx: number }> = [];
  const hasDanglingEnd = new Uint8Array(edges.length);
  for (let ei = 0; ei < edges.length; ei++) {
    if (isNearClosed(ei)) continue;
    for (const endIdx of [ei * 2, ei * 2 + 1]) {
      const p = ends[endIdx];
      if (clusterSize[findEnd(endIdx)] === 1 && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        dangling.push({ p, edgeIdx: ei, endIdx });
        hasDanglingEnd[ei] = 1;
      }
    }
  }
  if (dangling.length === 0) return { edges: [...edges], parentOf };
  const isTarget = (ei: number) => hasDanglingEnd[ei] === 1 && isStraightOpenEdge(edges[ei]);

  // 2. Find every dangling point on the interior of a target with a two-level grid. Each dangling point is
  // registered in every fine cell its `tol` disk overlaps; the fine cell follows the local point density
  // (refined from the bounding box by the share of occupied cells, so a far-away outlier cannot inflate it). Each
  // target segment walks the coarse cells it crosses (grid DDA; the coarse cell grows with the total target
  // length, so the walk stays linear), clips itself to the extent of the points registered in each occupied
  // coarse cell, and only there walks the fine cells, testing the points it meets against that segment only.
  let dMinX = Infinity, dMaxX = -Infinity, dMinY = Infinity, dMaxY = -Infinity;
  for (const { p } of dangling) {
    if (p.x < dMinX) dMinX = p.x;
    if (p.x > dMaxX) dMaxX = p.x;
    if (p.y < dMinY) dMinY = p.y;
    if (p.y > dMaxY) dMaxY = p.y;
  }
  let totalTargetLen = 0;
  for (let ei = 0; ei < edges.length; ei++) {
    if (!isTarget(ei)) continue;
    const s = edges[ei].sampled;
    for (let k = 1; k < s.length; k++) {
      const len = dist(s[k - 1], s[k]);
      if (Number.isFinite(len)) totalTargetLen += len;
    }
  }
  const minFineCell = 4 * tol;
  let densityCell = Math.sqrt(((dMaxX - dMinX) * (dMaxY - dMinY)) / dangling.length);
  // Refine until the cell stops shrinking noticeably (each pass is linear; far-away junk needs a few more).
  for (let pass = 0; pass < 64 && densityCell > minFineCell; pass++) {
    const occupied = new Set<string>();
    for (const { p } of dangling) occupied.add(`${Math.floor(p.x / densityCell)},${Math.floor(p.y / densityCell)}`);
    const shrink = Math.sqrt(occupied.size / dangling.length);
    densityCell *= shrink;
    if (shrink > 0.7) break;
  }
  const fineCell = Number.isFinite(densityCell) ? Math.max(minFineCell, densityCell) : minFineCell;
  const coarseCell = Math.max(fineCell, totalTargetLen / 2e6);
  // Numeric cell keys; a hash collision only adds candidates (or widens a box), never loses one.
  const cellKeyOf = (cx: number, cy: number) => cx * 1_000_003 + cy;
  const fineGrid = new Map<number, number[]>();
  const coarseBox = new Map<number, [number, number, number, number]>();
  // Visit the cells a box overlaps by a bounded count, never by incrementing an index: at huge coordinates
  // `cx + 1 === cx`. Every cell is at least 4·tol wide, so a 2·tol box overlaps at most 2 per axis (3 for slack);
  // repeated keys at huge coordinates only repeat a candidate, which the per-target stamp deduplicates.
  const forBoxCells = (minX: number, maxX: number, minY: number, maxY: number, size: number, visit: (k: number) => void) => {
    const x0 = Math.floor(minX / size);
    const y0 = Math.floor(minY / size);
    const nx = Math.min(Math.floor(maxX / size) - x0, 2);
    const ny = Math.min(Math.floor(maxY / size) - y0, 2);
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) visit(cellKeyOf(x0 + i, y0 + j));
  };
  dangling.forEach(({ p }, di) => {
    const minX = p.x - tol, maxX = p.x + tol, minY = p.y - tol, maxY = p.y + tol;
    forBoxCells(minX, maxX, minY, maxY, fineCell, (k) => {
      const list = fineGrid.get(k);
      if (list) list.push(di);
      else fineGrid.set(k, [di]);
    });
    forBoxCells(minX, maxX, minY, maxY, coarseCell, (k) => {
      const box = coarseBox.get(k);
      if (!box) coarseBox.set(k, [minX, minY, maxX, maxY]);
      else {
        if (minX < box[0]) box[0] = minX;
        if (minY < box[1]) box[1] = minY;
        if (maxX > box[2]) box[2] = maxX;
        if (maxY > box[3]) box[3] = maxY;
      }
    });
  });
  // Grid DDA over the part t ∈ [t0, t1] of the segment a + t·(dx, dy), reporting each cell with its t-range.
  const walkCells = (
    a: Point2D, dx: number, dy: number, t0: number, t1: number, size: number,
    visit: (cx: number, cy: number, tIn: number, tOut: number) => void,
  ) => {
    let cx = Math.floor((a.x + t0 * dx) / size);
    let cy = Math.floor((a.y + t0 * dy) / size);
    const endCx = Math.floor((a.x + t1 * dx) / size);
    const endCy = Math.floor((a.y + t1 * dy) / size);
    const stepX = dx > 0 ? 1 : -1;
    const stepY = dy > 0 ? 1 : -1;
    const tDeltaX = dx !== 0 ? size / Math.abs(dx) : Infinity;
    const tDeltaY = dy !== 0 ? size / Math.abs(dy) : Infinity;
    let tMaxX = dx !== 0 ? ((cx + (dx > 0 ? 1 : 0)) * size - a.x) / dx : Infinity;
    let tMaxY = dy !== 0 ? ((cy + (dy > 0 ? 1 : 0)) * size - a.y) / dy : Infinity;
    const maxSteps = Math.abs(endCx - cx) + Math.abs(endCy - cy);
    if (!Number.isFinite(maxSteps)) return;
    let tIn = t0;
    for (let step = 0; ; step++) {
      visit(cx, cy, tIn, Math.min(tMaxX, tMaxY, t1));
      if ((cx === endCx && cy === endCy) || !(step < maxSteps)) break;
      if (tMaxX < tMaxY) {
        tIn = tMaxX;
        tMaxX += tDeltaX;
        cx += stepX;
      } else {
        tIn = tMaxY;
        tMaxY += tDeltaY;
        cy += stepY;
      }
    }
    if (cx !== endCx || cy !== endCy) visit(endCx, endCy, tIn, t1);
  };

  type TPoint = { seg: number; t: number; di: number };
  const tPointsByEdge = new Map<number, TPoint[]>();
  const acceptedBy = new Int32Array(dangling.length).fill(-1);
  for (let ei = 0; ei < edges.length; ei++) {
    if (!isTarget(ei)) continue;
    const target = edges[ei];
    const pts = target.sampled;
    const found: TPoint[] = [];
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      if (!(lenSq > 1e-24) || !Number.isFinite(lenSq)) continue;
      const testFineCell = (fx: number, fy: number) => {
        const bucket = fineGrid.get(cellKeyOf(fx, fy));
        if (!bucket) return;
        for (const di of bucket) {
          if (acceptedBy[di] === ei) continue;
          const { p, edgeIdx } = dangling[di];
          if (edgeIdx === ei) continue;
          const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
          if (t < 0 || t > 1) continue;
          if (Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) > tol) continue;
          if (dist(p, target.start) <= tol || dist(p, target.end) <= tol) continue;
          acceptedBy[di] = ei;
          found.push({ seg: s, t, di });
        }
      };
      walkCells(a, dx, dy, 0, 1, coarseCell, (cx, cy, tIn, tOut) => {
        const box = coarseBox.get(cellKeyOf(cx, cy));
        if (!box) return;
        // Clip the part of the segment inside this coarse cell to the extent of its registered points.
        let lo = tIn;
        let hi = tOut;
        if (dx !== 0) {
          const ta = (box[0] - a.x) / dx;
          const tb = (box[2] - a.x) / dx;
          lo = Math.max(lo, Math.min(ta, tb));
          hi = Math.min(hi, Math.max(ta, tb));
        } else if (a.x < box[0] || a.x > box[2]) return;
        if (dy !== 0) {
          const ta = (box[1] - a.y) / dy;
          const tb = (box[3] - a.y) / dy;
          lo = Math.max(lo, Math.min(ta, tb));
          hi = Math.min(hi, Math.max(ta, tb));
        } else if (a.y < box[1] || a.y > box[3]) return;
        if (lo > hi) return;
        walkCells(a, dx, dy, lo, hi, fineCell, testFineCell);
      });
    }
    if (found.length > 0) {
      found.sort((p, q) => p.seg - q.seg || p.t - q.t);
      tPointsByEdge.set(ei, found);
    }
  }
  if (tPointsByEdge.size === 0) return { edges: [...edges], parentOf };

  // 3. Find the bridges of the graph with every T-link in place (iterative Tarjan on the multigraph). A
  // T-point is valid only when the edge it comes from is not a bridge, i.e. it lies on a cycle and belongs to
  // a closed structure rather than being a stray line (dangling, or only linking two separate shapes).
  const subU: number[] = [];
  const subV: number[] = [];
  const firstSub = new Int32Array(edges.length).fill(-1);
  const lastSub = new Int32Array(edges.length).fill(-1);
  for (let ei = 0; ei < edges.length; ei++) {
    if (isNearClosed(ei)) continue;
    const seq = [nodeOf(ei * 2), ...(tPointsByEdge.get(ei) ?? []).map((tp) => nodeOf(dangling[tp.di].endIdx)), nodeOf(ei * 2 + 1)];
    for (let k = 0; k < seq.length - 1; k++) {
      if (seq[k] === seq[k + 1]) continue;
      if (firstSub[ei] < 0) firstSub[ei] = subU.length;
      lastSub[ei] = subU.length;
      subU.push(seq[k]);
      subV.push(seq[k + 1]);
    }
  }
  const adjacency = new Map<number, number[]>();
  for (let si = 0; si < subU.length; si++) {
    for (const n of [subU[si], subV[si]]) {
      const list = adjacency.get(n);
      if (list) list.push(si);
      else adjacency.set(n, [si]);
    }
  }
  const isBridge = new Uint8Array(subU.length);
  const disc = new Int32Array(ends.length).fill(-1);
  const low = new Int32Array(ends.length);
  let time = 0;
  const stackNode: number[] = [];
  const stackParentSub: number[] = [];
  const stackIter: number[] = [];
  for (const root of adjacency.keys()) {
    if (disc[root] >= 0) continue;
    disc[root] = low[root] = time++;
    stackNode.push(root);
    stackParentSub.push(-1);
    stackIter.push(0);
    while (stackNode.length > 0) {
      const top = stackNode.length - 1;
      const n = stackNode[top];
      const adj = adjacency.get(n)!;
      if (stackIter[top] < adj.length) {
        const si = adj[stackIter[top]++];
        if (si === stackParentSub[top]) continue;
        const other = subU[si] === n ? subV[si] : subU[si];
        if (disc[other] < 0) {
          disc[other] = low[other] = time++;
          stackNode.push(other);
          stackParentSub.push(si);
          stackIter.push(0);
        } else if (disc[other] < low[n]) {
          low[n] = disc[other];
        }
      } else {
        stackNode.pop();
        stackIter.pop();
        const parentSub = stackParentSub.pop()!;
        if (stackNode.length > 0) {
          const parent = stackNode[stackNode.length - 1];
          if (low[n] < low[parent]) low[parent] = low[n];
          if (low[n] > disc[parent]) isBridge[parentSub] = 1;
        }
      }
    }
  }
  const sourceAlive = (di: number): boolean => {
    const { edgeIdx, endIdx } = dangling[di];
    const si = endIdx === edgeIdx * 2 ? firstSub[edgeIdx] : lastSub[edgeIdx];
    return si >= 0 && isBridge[si] === 0;
  };

  // An end that is itself a valid T-point lies on another edge (the stem of a T), so it is not an overshoot;
  // only the remaining dangling ends are trimmed. This keeps a bend line from becoming a closing edge when a
  // side edge overshoots and the top/bottom edges end on it.
  const isStemEnd = new Uint8Array(ends.length);
  for (const list of tPointsByEdge.values()) {
    for (const tp of list) if (sourceAlive(tp.di)) isStemEnd[dangling[tp.di].endIdx] = 1;
  }
  const isOvershootEnd = (endIdx: number) => clusterSize[findEnd(endIdx)] === 1 && isStemEnd[endIdx] === 0;

  // 4. Split each target at the nearest valid T-point to each of its overshooting ends.
  const out: OpenChainEdge[] = [];
  const trimmed = new Map<OpenChainEdge, Point2D[]>();
  for (let ei = 0; ei < edges.length; ei++) {
    const target = edges[ei];
    const valid = (tPointsByEdge.get(ei) ?? []).filter((tp) => sourceAlive(tp.di));
    if (valid.length === 0) {
      out.push(target);
      continue;
    }
    const startSplit = isOvershootEnd(ei * 2);
    const endSplit = isOvershootEnd(ei * 2 + 1) && (!startSplit || valid.length > 1);
    const splits: TPoint[] = [];
    if (startSplit) splits.push(valid[0]);
    if (endSplit) splits.push(valid[valid.length - 1]);
    if (splits.length === 0) {
      out.push(target);
      continue;
    }
    // The cut-off overshoot stubs are dropped, so no other line (e.g. on a non-cutting layer) can close a new
    // face through them.
    const pts = target.sampled;
    let current: Point2D[] = [pts[0]];
    let nextSeg = 1;
    let pieceIdx = 0;
    const kept: Point2D[] = [];
    for (const sp of splits) {
      const p = dangling[sp.di].p;
      for (; nextSeg <= sp.seg; nextSeg++) current.push(pts[nextSeg]);
      current.push(p);
      const isStartStub = startSplit && pieceIdx === 0;
      const piece = straightEdgePiece(target, current, pieceIdx++);
      if (!isStartStub) {
        parentOf.set(piece, target);
        out.push(piece);
        for (const q of current) if (kept.length === 0 || dist(kept[kept.length - 1], q) > 1e-12) kept.push(q);
      }
      current = [p];
    }
    if (!endSplit) {
      for (; nextSeg < pts.length; nextSeg++) current.push(pts[nextSeg]);
      const last = straightEdgePiece(target, current, pieceIdx);
      parentOf.set(last, target);
      out.push(last);
      for (const q of current) if (kept.length === 0 || dist(kept[kept.length - 1], q) > 1e-12) kept.push(q);
    }
    if (kept.length >= 2) trimmed.set(target, kept);
  }
  return { edges: out, parentOf, trimmed };
}

/** O(E) spatial-hash endpoint clusterer within `tol` — shared by Nesting and strict CAM contour chaining. */
function createEndpointClusterer(tol: number): { nodes: Point2D[]; findOrCreateNode: (p: Point2D) => number } {
  const cellSize = Math.max(tol, 1e-6);
  const grid = new Map<string, number[]>();
  const nodes: Point2D[] = [];
  const cellKey = (cx: number, cy: number) => `${cx},${cy}`;
  const findOrCreateNode = (p: Point2D): number => {
    const cx = Math.floor(p.x / cellSize);
    const cy = Math.floor(p.y / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const nIdx of bucket) {
          if (dist(nodes[nIdx], p) <= tol) return nIdx;
        }
      }
    }
    const idx = nodes.length;
    nodes.push({ x: p.x, y: p.y });
    const k = cellKey(cx, cy);
    const list = grid.get(k);
    if (list) list.push(idx);
    else grid.set(k, [idx]);
    return idx;
  };
  return { nodes, findOrCreateNode };
}

/** Exact O(|A|+|B|) bidirectional arc-length equivalence check within `tol` — shared by Nesting and CAM chaining. */
function polylineMatchesWithinTolShared(aRaw: readonly Point2D[], bRaw: readonly Point2D[], tol: number): boolean {
  if (aRaw.length < 2 || bRaw.length < 2) return false;
  const tolSq = tol * tol;
  const dSame = dist(aRaw[0], bRaw[0]) + dist(aRaw[aRaw.length - 1], bRaw[bRaw.length - 1]);
  const dFlip = dist(aRaw[0], bRaw[bRaw.length - 1]) + dist(aRaw[aRaw.length - 1], bRaw[0]);
  const b = dFlip < dSame ? [...bRaw].reverse() : bRaw;

  const arcLens = (poly: readonly Point2D[]): { cum: number[]; total: number } => {
    const cum: number[] = new Array(poly.length);
    cum[0] = 0;
    let acc = 0;
    for (let i = 1; i < poly.length; i++) {
      acc += dist(poly[i - 1], poly[i]);
      cum[i] = acc;
    }
    return { cum, total: acc };
  };
  const interp = (poly: readonly Point2D[], cum: readonly number[], segIdx: number, targetLen: number): Point2D => {
    const lo = segIdx;
    const hi = Math.min(poly.length - 1, segIdx + 1);
    const segLen = cum[hi] - cum[lo];
    if (segLen <= 1e-12) return poly[lo];
    const t = Math.max(0, Math.min(1, (targetLen - cum[lo]) / segLen));
    return { x: poly[lo].x + (poly[hi].x - poly[lo].x) * t, y: poly[lo].y + (poly[hi].y - poly[lo].y) * t };
  };

  const la = arcLens(aRaw);
  const lb = arcLens(b);
  if (Math.abs(la.total - lb.total) > Math.max(tol * 2, Math.min(la.total, lb.total) * 0.01) + tol) {
    return false;
  }
  const invA = la.total > 1e-12 ? 1 / la.total : 0;
  const invB = lb.total > 1e-12 ? 1 / lb.total : 0;
  let ia = 0;
  let ib = 0;
  const na = la.cum.length;
  const nb = lb.cum.length;
  while (ia < na || ib < nb) {
    const fa = ia < na ? la.cum[ia] * invA : 2;
    const fb = ib < nb ? lb.cum[ib] * invB : 2;
    const f = fa <= fb ? fa : fb;
    if (fa <= fb) ia++;
    if (fb <= fa) ib++;
    const segA = Math.max(0, Math.min(na - 2, ia - 1));
    const segB = Math.max(0, Math.min(nb - 2, ib - 1));
    const pa = interp(aRaw, la.cum, segA, f * la.total);
    const pb = interp(b, lb.cum, segB, f * lb.total);
    const dx = pa.x - pb.x;
    const dy = pa.y - pb.y;
    if (dx * dx + dy * dy > tolSq) return false;
  }
  return true;
}

export type ChainedOpenIssueKind = 'open' | 'branched' | 'duplicate' | 'self-intersecting';

export interface ChainedOpenIssue {
  kind: ChainedOpenIssueKind;
  entityIds: string[];
  /** Representative locations in document units (open endpoints, branch junctions, duplicate midpoint, or crossing center). */
  points: Point2D[];
  /** Sampled polylines of all edges in this component (used to protect enclosed holes from being classified as outer). */
  edgePolylines: Point2D[][];
  /** For single open chains (2 degree-1 endpoints), the ordered chain points from one open end to the other. */
  openChainPts?: Point2D[];
  bbox: Box2D;
}

export interface ChainedOpenLoop {
  /** Source spans in traversal order. The sorted IDs alone cannot identify a reversed wall. */
  spans: { id: string; first: number; count: number; forward: boolean }[];
  /** Deterministic ID: `sourceEntityIds[0]` for a single near-closed entity, or `chain:${sourceEntityIds[0]}` for 2+ pieces. */
  id: string;
  sourceEntityIds: string[];
  layer: string;
  color: string;
  /** High-precision closed ring. */
  ring: Point2D[];
  area: number;
  /** Virtual closed PolylineEntity preserving true circular arcs via bulge. */
  polyline: PolylineEntity;
}

export interface StrictOpenChainResult {
  loops: ChainedOpenLoop[];
  issues: ChainedOpenIssue[];
}

/**
 * Strict, no-guess loose-contour chaining for CNC / CAM / Laser-Kerf, reusing Nesting's exact edge conversion,
 * spatial endpoint clustering, polyline equivalence and default 0.05 mm tolerance:
 * - Only unambiguous simple degree-2 cycles become closed contours (each piece used at most once).
 * - Never guesses at branches (degree >= 3, T-junctions, crossings) or duplicate overlapping edges.
 * - Reports every unclosed, branched, duplicate, or self-intersecting component with entity IDs and coordinates.
 */
export function chainLooseEntitiesStrict(
  entities: readonly CadEntity[],
  doc: CadDocument,
  options?: { tolerance?: number; curveChordTol?: number },
): StrictOpenChainResult {
  const tol = options?.tolerance ?? defaultChainTolerance(doc.settings.units);
  const mmToDocLocal = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const minArea = Math.pow(mmToDocLocal(0.01), 2);
  const openEdges: OpenChainEdge[] = [];
  for (const ent of entities) {
    const edge = entityToOpenEdge(ent, ent.id, options?.curveChordTol);
    if (edge) openEdges.push(edge);
  }
  if (openEdges.length === 0) return { loops: [], issues: [] };

  const { nodes, findOrCreateNode } = createEndpointClusterer(tol);
  const uOf = new Int32Array(openEdges.length);
  const vOf = new Int32Array(openEdges.length);
  for (let i = 0; i < openEdges.length; i++) {
    uOf[i] = findOrCreateNode(openEdges[i].start);
    vOf[i] = findOrCreateNode(openEdges[i].end);
  }

  const adj: number[][] = Array.from({ length: nodes.length }, () => []);
  const deg = new Int32Array(nodes.length);
  for (let i = 0; i < openEdges.length; i++) {
    const u = uOf[i];
    const v = vOf[i];
    adj[u].push(i);
    deg[u]++;
    if (v !== u) {
      adj[v].push(i);
      deg[v]++;
    } else {
      // Self-loop contributes 2 to its vertex degree
      deg[u]++;
    }
  }

  const visitedEdge = new Uint8Array(openEdges.length);
  const base = makeBaseProps(doc);

  const bboxOfEdges = (edgeIdxs: readonly number[]): Box2D => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ei of edgeIdxs) {
      for (const p of openEdges[ei].sampled) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    return { minX, minY, maxX, maxY };
  };

  const midpointOf = (pts: readonly Point2D[]): Point2D => {
    if (pts.length === 0) return { x: 0, y: 0 };
    if (pts.length === 1) return pts[0];
    const midIdx = Math.floor(pts.length / 2);
    if (pts.length === 2) return { x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5 };
    return pts[midIdx];
  };

  interface CandLoop {
    loop: ChainedOpenLoop;
    edgeIdxs: number[];
    bbox: Box2D;
    demoted: boolean;
  }

  const candidates: CandLoop[] = [];
  const issues: ChainedOpenIssue[] = [];
  const nonLoopEdgeIdxs: number[] = [];

  for (let seed = 0; seed < openEdges.length; seed++) {
    if (visitedEdge[seed]) continue;
    // BFS connected component of edges & nodes
    const compEdges: number[] = [];
    const compNodeSet = new Set<number>();
    const nodeQ: number[] = [uOf[seed]];
    compNodeSet.add(uOf[seed]);
    if (vOf[seed] !== uOf[seed]) {
      compNodeSet.add(vOf[seed]);
      nodeQ.push(vOf[seed]);
    }
    for (let qi = 0; qi < nodeQ.length; qi++) {
      const n = nodeQ[qi];
      for (const ei of adj[n]) {
        if (visitedEdge[ei]) continue;
        visitedEdge[ei] = 1;
        compEdges.push(ei);
        const a = uOf[ei];
        const b = vOf[ei];
        if (!compNodeSet.has(a)) {
          compNodeSet.add(a);
          nodeQ.push(a);
        }
        if (!compNodeSet.has(b)) {
          compNodeSet.add(b);
          nodeQ.push(b);
        }
      }
    }

    // 1. Detect duplicate overlapping edges sharing the same endpoint pair within `tol`
    const pairMap = new Map<string, number[]>();
    const dupPoints: Point2D[] = [];
    let hasDuplicate = false;
    for (const ei of compEdges) {
      const u = uOf[ei];
      const v = vOf[ei];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      const list = pairMap.get(key);
      if (list) {
        if (list.some((prev) => polylineMatchesWithinTolShared(openEdges[ei].sampled, openEdges[prev].sampled, tol))) {
          hasDuplicate = true;
          dupPoints.push(midpointOf(openEdges[ei].sampled));
        }
        list.push(ei);
      } else {
        pairMap.set(key, [ei]);
      }
    }

    let maxDeg = 0;
    let minDeg = Infinity;
    const branchPts: Point2D[] = [];
    const openPts: Point2D[] = [];
    for (const n of compNodeSet) {
      const d = deg[n];
      if (d > maxDeg) maxDeg = d;
      if (d < minDeg) minDeg = d;
      if (d > 2) branchPts.push(nodes[n]);
      else if (d === 1) openPts.push(nodes[n]);
    }

    const compIds = [...new Set(compEdges.map((ei) => openEdges[ei].sourceEntityId))];
    const compPolys = compEdges.map((ei) => openEdges[ei].sampled);
    const compBox = bboxOfEdges(compEdges);

    if (hasDuplicate) {
      issues.push({ kind: 'duplicate', entityIds: compIds, points: dupPoints, edgePolylines: compPolys, bbox: compBox });
      nonLoopEdgeIdxs.push(...compEdges);
      continue;
    }

    if (maxDeg > 2) {
      issues.push({ kind: 'branched', entityIds: compIds, points: branchPts, edgePolylines: compPolys, bbox: compBox });
      nonLoopEdgeIdxs.push(...compEdges);
      continue;
    }

    if (minDeg < 2) {
      // Single open chain (2 degree-1 ends, all internal nodes degree 2): trace ordered points for enclosed-hole check
      let openChainPts: Point2D[] | undefined;
      if (openPts.length === 2) {
        const startNode = [...compNodeSet].find((n) => deg[n] === 1)!;
        const usedInWalk = new Set<number>();
        const ordered: Point2D[] = [];
        let curr = startNode;
        while (true) {
          const nextEi = adj[curr].find((ei) => !usedInWalk.has(ei));
          if (nextEi === undefined) break;
          usedInWalk.add(nextEi);
          const forward = uOf[nextEi] === curr;
          const pts = forward ? openEdges[nextEi].sampled : [...openEdges[nextEi].sampled].reverse();
          for (let k = ordered.length === 0 ? 0 : 1; k < pts.length; k++) ordered.push(pts[k]);
          curr = forward ? vOf[nextEi] : uOf[nextEi];
        }
        if (ordered.length >= 2) openChainPts = ordered;
      }
      issues.push({
        kind: 'open',
        entityIds: compIds,
        points: openPts,
        edgePolylines: compPolys,
        openChainPts,
        bbox: compBox,
      });
      nonLoopEdgeIdxs.push(...compEdges);
      continue;
    }

    // Every vertex has degree EXACTLY 2: mathematically one simple cycle using every edge exactly once!
    const orderedEdges: Array<{ ei: number; forward: boolean }> = [];
    if (compEdges.length === 1) {
      orderedEdges.push({ ei: compEdges[0], forward: true });
    } else {
      const usedInCycle = new Set<number>();
      let currEi = compEdges[0];
      let currNode = uOf[currEi];
      for (let step = 0; step < compEdges.length; step++) {
        usedInCycle.add(currEi);
        const forward = uOf[currEi] === currNode;
        orderedEdges.push({ ei: currEi, forward });
        const nextNode = forward ? vOf[currEi] : uOf[currEi];
        const nextEi = adj[nextNode].find((ei) => !usedInCycle.has(ei));
        if (nextEi === undefined) break;
        currEi = nextEi;
        currNode = nextNode;
      }
    }

    if (orderedEdges.length !== compEdges.length) {
      issues.push({ kind: 'open', entityIds: compIds, points: [nodes[uOf[compEdges[0]]]], edgePolylines: compPolys, bbox: compBox });
      nonLoopEdgeIdxs.push(...compEdges);
      continue;
    }

    const rawPts: Point2D[] = [];
    const polyVerts: PolylineVertex[] = [];
    const spans: ChainedOpenLoop['spans'] = [];
    for (const { ei, forward } of orderedEdges) {
      const edge = openEdges[ei];
      const segPts = forward ? edge.sampled : [...edge.sampled].reverse();
      for (let k = 0; k < segPts.length - 1; k++) rawPts.push(segPts[k]);
      const segVerts = forward ? edge.forwardVerts : edge.backwardVerts;
      spans.push({ id: edge.sourceEntityId, first: polyVerts.length, count: segVerts.length, forward });
      for (const v of segVerts) polyVerts.push(v);
    }

    const ring = dedupeRing(rawPts);
    const area = ring.length >= 3 ? Math.abs(signedPolygonArea(ring)) : 0;
    if (ring.length < 3 || area <= minArea) {
      issues.push({
        kind: compEdges.length === 2 ? 'duplicate' : 'open',
        entityIds: compIds,
        points: [midpointOf(openEdges[compEdges[0]].sampled)],
        edgePolylines: compPolys,
        bbox: compBox,
      });
      nonLoopEdgeIdxs.push(...compEdges);
      continue;
    }

    if (hasSelfIntersection(ring)) {
      const center = { x: (compBox.minX + compBox.maxX) * 0.5, y: (compBox.minY + compBox.maxY) * 0.5 };
      issues.push({ kind: 'self-intersecting', entityIds: compIds, points: [center], edgePolylines: compPolys, bbox: compBox });
      nonLoopEdgeIdxs.push(...compEdges);
      continue;
    }

    const sortedIds = [...compIds].sort();
    const firstEdge = openEdges[orderedEdges[0].ei];
    const loopId = sortedIds.length === 1 ? sortedIds[0] : `chain:${sortedIds[0]}`;
    const polyline: PolylineEntity = {
      ...base,
      id: loopId,
      layer: firstEdge.layer,
      color: firstEdge.color,
      type: 'polyline',
      closed: true,
      vertices: polyVerts.length >= 2 ? polyVerts : ring.map((p) => ({ x: p.x, y: p.y })),
    };

    candidates.push({
      loop: {
        id: loopId,
        spans,
        sourceEntityIds: sortedIds,
        layer: firstEdge.layer,
        color: firstEdge.color,
        ring,
        area,
        polyline,
      },
      edgeIdxs: compEdges,
      bbox: compBox,
      demoted: false,
    });
  }

  // 2. Cross-component T-junction / crossing / partial-duplicate check against non-loop loose edges:
  //    if a loose divider ends on or crosses a candidate loop's boundary, or duplicates part of an edge, do NOT guess!
  if (nonLoopEdgeIdxs.length > 0 && candidates.length > 0) {
    const pointOnRing = (p: Point2D, ring: readonly Point2D[]): boolean => {
      for (let i = 0; i < ring.length; i++) {
        if (distPointToSegment(p, ring[i], ring[(i + 1) % ring.length]) <= tol) return true;
      }
      return false;
    };
    const polyCrossesRing = (poly: readonly Point2D[], ring: readonly Point2D[]): Point2D | null => {
      for (let i = 0; i + 1 < poly.length; i++) {
        const a1 = poly[i], a2 = poly[i + 1];
        const aMinX = Math.min(a1.x, a2.x) - tol, aMaxX = Math.max(a1.x, a2.x) + tol;
        const aMinY = Math.min(a1.y, a2.y) - tol, aMaxY = Math.max(a1.y, a2.y) + tol;
        for (let j = 0; j < ring.length; j++) {
          const b1 = ring[j], b2 = ring[(j + 1) % ring.length];
          if (Math.max(b1.x, b2.x) < aMinX || Math.min(b1.x, b2.x) > aMaxX || Math.max(b1.y, b2.y) < aMinY || Math.min(b1.y, b2.y) > aMaxY) continue;
          if (segmentsIntersectInclusiveXY(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y, b2.x, b2.y, tol)) {
            return { x: (a1.x + a2.x) * 0.5, y: (a1.y + a2.y) * 0.5 };
          }
        }
      }
      return null;
    };

    for (const cand of candidates) {
      if (cand.demoted) continue;
      const cb = cand.bbox;
      let hitKind: 'duplicate' | 'branched' | null = null;
      const hitPoints: Point2D[] = [];
      for (const ei of nonLoopEdgeIdxs) {
        const e = openEdges[ei];
        const eb = bboxOfEdges([ei]);
        if (eb.maxX + tol < cb.minX || eb.minX - tol > cb.maxX || eb.maxY + tol < cb.minY || eb.minY - tol > cb.maxY) continue;
        const startOn = pointOnRing(e.start, cand.loop.ring);
        const endOn = pointOnRing(e.end, cand.loop.ring);
        const midOn = pointOnRing(midpointOf(e.sampled), cand.loop.ring);
        if (startOn && endOn && midOn) {
          hitKind = 'duplicate';
          hitPoints.push(midpointOf(e.sampled));
        } else if (startOn || endOn) {
          if (hitKind !== 'duplicate') hitKind = 'branched';
          if (startOn) hitPoints.push(e.start);
          if (endOn) hitPoints.push(e.end);
        } else {
          const crossPt = polyCrossesRing(e.sampled, cand.loop.ring);
          if (crossPt) {
            if (hitKind !== 'duplicate') hitKind = 'branched';
            hitPoints.push(crossPt);
          }
        }
      }
      if (hitKind) {
        cand.demoted = true;
        issues.push({
          kind: hitKind,
          entityIds: cand.loop.sourceEntityIds,
          points: hitPoints,
          edgePolylines: cand.edgeIdxs.map((ei) => openEdges[ei].sampled),
          bbox: cand.bbox,
        });
      }
    }
  }

  return {
    loops: candidates.filter((c) => !c.demoted).map((c) => c.loop),
    issues,
  };
}

/**
 * Deterministic, orientation-independent half-edge planar face extraction with O(E) spatial hashing:
 * - Reversing any input edge NEVER changes the extracted parts.
 * - Duplicate overlapping open edges are cleanly deduplicated instead of destroying valid loops.
 * - Shared divider lines between adjacent parts extract BOTH faces cleanly!
 * - Single near-closed open arcs/polylines/splines are handled directly.
 */
function chainOpenEdgesIntoLoops(
  inputEdges: OpenChainEdge[],
  doc: CadDocument,
  tol: number,
  minArea: number,
  makeUniqueId: (baseId: string) => string,
): { loops: RawExtractedLoop[]; unusedEdges: OpenChainEdge[]; invalidSelfCrossing: OpenChainEdge[] } {
  if (inputEdges.length === 0) return { loops: [], unusedEdges: [], invalidSelfCrossing: [] };

  const mmToDocLocal = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const tightTol = Math.min(tol, mmToDocLocal(0.05));
  const maxCrossStub = mmToDocLocal(5);
  const repaired = splitDanglingTJunctions(inputEdges, tol, tightTol, maxCrossStub);
  const edges = repaired.edges;
  const toSource = (e: OpenChainEdge): OpenChainEdge => repaired.parentOf.get(e) ?? e;

  // O(E) Spatial Hash Grid for endpoint clustering within `tol`
  const { nodes, findOrCreateNode } = createEndpointClusterer(tol);

  interface UndirectedEdge {
    idx: number;
    edge: OpenChainEdge;
    u: number;
    v: number;
    pruned: boolean;
    usedInFace: boolean;
  }

  const loops: RawExtractedLoop[] = [];
  const unusedEdges: OpenChainEdge[] = [];
  // Sources (pre-split edges) that closed a face; a split piece never reports a used source as unused.
  const usedSources = new Set<OpenChainEdge>();
  const unusedCandidates: OpenChainEdge[] = [];
  const finishUnused = () => {
    const reported = new Set<OpenChainEdge>();
    for (const src of unusedCandidates) {
      if (usedSources.has(src) || reported.has(src)) continue;
      reported.add(src);
      unusedEdges.push(src);
    }
  };
  const invalidSelfCrossing: OpenChainEdge[] = [];
  const base = makeBaseProps(doc);
  const uEdges: UndirectedEdge[] = [];
  const edgesByEndpointPair = new Map<string, Point2D[][]>();
  const polylineMatchesWithinTol = (aRaw: readonly Point2D[], bRaw: readonly Point2D[]): boolean =>
    polylineMatchesWithinTolShared(aRaw, bRaw, tol);

  for (const e of edges) {
    const u = findOrCreateNode(e.start);
    const v = findOrCreateNode(e.end);

    // Handle single self-loop edge (e.g. near-closed open arc/polyline/spline) immediately!
    if (u === v) {
      const ring = dedupeRing(e.sampled);
      const area = Math.abs(polygonArea(ring));
      if (ring.length >= 3 && area > minArea) {
        if (hasSelfIntersection(ring)) {
          invalidSelfCrossing.push(toSource(e));
        } else {
          const polyEnt: PolylineEntity = {
            ...base,
            id: createId(),
            layer: e.layer,
            color: e.color,
            type: 'polyline',
            closed: true,
            vertices: e.forwardVerts.length >= 2 ? e.forwardVerts : ring.map((p) => ({ x: p.x, y: p.y })),
          };
          loops.push({
            id: makeUniqueId(`chain:${e.sourceEntityId}`),
            sourceEntityIds: [e.sourceEntityId],
            sourceKind: 'chained',
            layer: e.layer,
            color: e.color,
            polygon: ring,
            meta: buildPolyMeta(ring),
            area,
            curvePad: e.curvePad,
            entities: [polyEnt],
            blockNames: e.blockNames,
          });
          usedSources.add(toSource(e));
        }
      } else {
        unusedCandidates.push(toSource(e));
      }
      continue;
    }

    // Exact bidirectional polyline deduplication for edges sharing the same endpoint pair `(lo, hi)`
    const lo = u < v ? u : v;
    const hi = u < v ? v : u;
    const pairKey = `${lo}:${hi}`;
    const existingPolys = edgesByEndpointPair.get(pairKey);
    if (existingPolys && existingPolys.some((prev) => polylineMatchesWithinTol(e.sampled, prev))) {
      continue;
    }
    if (existingPolys) existingPolys.push(e.sampled);
    else edgesByEndpointPair.set(pairKey, [e.sampled]);
    uEdges.push({ idx: uEdges.length, edge: e, u, v, pruned: false, usedInFace: false });
  }

  if (uEdges.length < 2) {
    for (const ue of uEdges) unusedCandidates.push(toSource(ue.edge));
    finishUnused();
    return { loops, unusedEdges, invalidSelfCrossing };
  }

  // Iteratively prune degree-1 dangling spurs
  const adjEdges: number[][] = Array.from({ length: nodes.length }, () => []);
  for (const ue of uEdges) {
    adjEdges[ue.u].push(ue.idx);
    adjEdges[ue.v].push(ue.idx);
  }
  const degree = adjEdges.map((l) => l.length);
  const queue: number[] = [];
  for (let n = 0; n < degree.length; n++) {
    if (degree[n] === 1) queue.push(n);
  }
  while (queue.length > 0) {
    const n = queue.pop()!;
    for (const ei of adjEdges[n]) {
      const ue = uEdges[ei];
      if (ue.pruned) continue;
      ue.pruned = true;
      const other = ue.u === n ? ue.v : ue.u;
      degree[n]--;
      degree[other]--;
      if (degree[other] === 1) queue.push(other);
    }
  }

  // Build directed half-edges for all unpruned edges
  interface HalfEdge {
    id: number;
    twinId: number;
    edgeIdx: number;
    from: number;
    to: number;
    forward: boolean;
    outAngle: number;
    visited: boolean;
  }

  const halfEdges: HalfEdge[] = [];
  const outgoing: number[][] = Array.from({ length: nodes.length }, () => []);

  const edgeOutAngle = (e: OpenChainEdge, forward: boolean): number => {
    const s = e.sampled;
    const p0 = forward ? s[0] : s[s.length - 1];
    const p1 = forward ? s[Math.min(1, s.length - 1)] : s[Math.max(0, s.length - 2)];
    return Math.atan2(p1.y - p0.y, p1.x - p0.x);
  };

  for (const ue of uEdges) {
    if (ue.pruned) continue;
    const hFwdId = halfEdges.length;
    const hRevId = hFwdId + 1;
    halfEdges.push({
      id: hFwdId,
      twinId: hRevId,
      edgeIdx: ue.idx,
      from: ue.u,
      to: ue.v,
      forward: true,
      outAngle: edgeOutAngle(ue.edge, true),
      visited: false,
    });
    halfEdges.push({
      id: hRevId,
      twinId: hFwdId,
      edgeIdx: ue.idx,
      from: ue.v,
      to: ue.u,
      forward: false,
      outAngle: edgeOutAngle(ue.edge, false),
      visited: false,
    });
    outgoing[ue.u].push(hFwdId);
    outgoing[ue.v].push(hRevId);
  }

  // Sort outgoing half-edges at every vertex by CCW angle (strictly deterministic!)
  for (let n = 0; n < outgoing.length; n++) {
    outgoing[n].sort((a, b) => halfEdges[a].outAngle - halfEdges[b].outAngle);
  }

  // Build next-half-edge pointer for every half-edge:
  // Arriving along `h` (u -> v), find its twin (v -> u) in `outgoing[v]` and step -1 mod deg (sharpest left turn -> minimal CCW interior face!).
  const nextHe = new Int32Array(halfEdges.length).fill(-1);
  for (const h of halfEdges) {
    const outList = outgoing[h.to];
    const twinPos = outList.indexOf(h.twinId);
    if (twinPos >= 0 && outList.length > 0) {
      const nextPos = (twinPos - 1 + outList.length) % outList.length;
      nextHe[h.id] = outList[nextPos];
    }
  }

  // Trace all planar half-edge cycles; keep minimal interior faces (strictly positive CCW signed area, non-self-intersecting)
  for (const startH of halfEdges) {
    if (startH.visited) continue;
    const cycle: HalfEdge[] = [];
    let curr: HalfEdge | undefined = startH;
    const maxSteps = halfEdges.length + 2;
    let closed = false;
    for (let step = 0; step < maxSteps && curr; step++) {
      if (curr.visited) {
        closed = curr.id === startH.id;
        break;
      }
      curr.visited = true;
      cycle.push(curr);
      const nextId: number = nextHe[curr.id];
      curr = nextId >= 0 ? halfEdges[nextId] : undefined;
    }
    if (!closed || cycle.length < 2) continue;

    // Reject cycles that immediately backtrack along an edge and its twin (degenerate slit)
    const usedEdgeInCycle = new Set<number>();
    let hasBacktrack = false;
    for (const h of cycle) {
      if (usedEdgeInCycle.has(h.edgeIdx)) {
        hasBacktrack = true;
        break;
      }
      usedEdgeInCycle.add(h.edgeIdx);
    }
    if (hasBacktrack) continue;

    const rawPts: Point2D[] = [];
    const polyVerts: PolylineVertex[] = [];
    const srcIds = new Set<string>();
    let maxPad = 0;

    let trimmedSourceGeometry: Record<string, Point2D[]> | undefined;
    for (const h of cycle) {
      const ue = uEdges[h.edgeIdx];
      srcIds.add(ue.edge.sourceEntityId);
      // Only a top-level entity is keyed by its own id; block children all carry their INSERT's id, so their
      // trimmed spans would overwrite each other and are not reported.
      const keptPts = ue.edge.entity.id === ue.edge.sourceEntityId ? repaired.trimmed?.get(toSource(ue.edge)) : undefined;
      if (keptPts) {
        trimmedSourceGeometry = trimmedSourceGeometry ?? {};
        trimmedSourceGeometry[ue.edge.sourceEntityId] = keptPts;
      }
      if (ue.edge.curvePad > maxPad) maxPad = ue.edge.curvePad;
      const segPts = h.forward ? ue.edge.sampled : [...ue.edge.sampled].reverse();
      for (let k = 0; k < segPts.length - 1; k++) rawPts.push(segPts[k]);
      const segVerts = h.forward ? ue.edge.forwardVerts : ue.edge.backwardVerts;
      for (const v of segVerts) polyVerts.push(v);
    }

    const ring = dedupeRing(rawPts);
    if (ring.length < 3) continue;
    const sArea = signedPolygonArea(ring);
    // Keep strictly positive (CCW) interior faces! The single outer infinite face has negative (CW) area and is skipped!
    if (sArea <= minArea) continue;
    if (hasSelfIntersection(ring)) {
      for (const h of cycle) invalidSelfCrossing.push(toSource(uEdges[h.edgeIdx].edge));
      continue;
    }

    for (const h of cycle) uEdges[h.edgeIdx].usedInFace = true;
    // The block names every edge of the face shares (a face of a block's lines and loose lines has none).
    let blockNames: readonly string[] | undefined = uEdges[cycle[0].edgeIdx].edge.blockNames;
    for (let k = 1; k < cycle.length && blockNames; k++) {
      const other = uEdges[cycle[k].edgeIdx].edge.blockNames;
      if (other !== blockNames) blockNames = other ? blockNames.filter((n) => other.includes(n)) : undefined;
    }
    const sortedIds = [...srcIds].sort();
    const firstEdge = uEdges[cycle[0].edgeIdx].edge;
    const polyEnt: PolylineEntity = {
      ...base,
      id: createId(),
      layer: firstEdge.layer,
      color: firstEdge.color,
      type: 'polyline',
      closed: true,
      vertices: polyVerts.length >= 2 ? polyVerts : ring.map((p) => ({ x: p.x, y: p.y })),
    };

    loops.push({
      id: makeUniqueId(`chain:${sortedIds[0]}`),
      sourceEntityIds: sortedIds,
      sourceKind: 'chained',
      layer: firstEdge.layer,
      color: firstEdge.color,
      polygon: ring,
      meta: buildPolyMeta(ring),
      area: sArea,
      curvePad: maxPad,
      entities: [polyEnt],
      trimmedSourceGeometry,
      blockNames: blockNames?.length ? blockNames : undefined,
    });
  }

  // A split overshoot is reported unused only when none of its pieces closed a face.
  for (const ue of uEdges) {
    if (ue.usedInFace) usedSources.add(toSource(ue.edge));
    else unusedCandidates.push(toSource(ue.edge));
  }
  finishUnused();

  return { loops, unusedEdges, invalidSelfCrossing };
}

function makePartLabel(
  kind: ExtractedNestPart['sourceKind'],
  index: number,
  width: number,
  height: number,
  holeCount: number,
  units: CadUnit,
): string {
  const kindMap: Record<ExtractedNestPart['sourceKind'], string> = {
    polyline: 'Part',
    circle: 'Disc',
    ellipse: 'Ellipse',
    spline: 'Spline',
    chained: 'Contour',
    block: 'Block',
  };
  const prec = units === 'm' || units === 'ft' ? 3 : units === 'in' || units === 'cm' ? 2 : 1;
  const dims = `${width.toFixed(prec)}×${height.toFixed(prec)}`;
  return `${kindMap[kind]} #${index + 1} (${dims}${holeCount > 0 ? `, ${holeCount}H` : ''})`;
}

const BEND_LAYER_NAME_RE = /\b(buk|bukke|bend|fold|crease|kante|bieg|pli|plie|dobr|pieg|vouw|bock|buig)\b/i;
/** A bend annotation is a machining instruction. Carry it, but never infer a name or quantity from it. */
export function isBendInstruction(e: CadEntity): boolean {
  return (e.type === 'text' || e.type === 'mtext') && nestLayerName(e.layer).toUpperCase() === 'BEND'
    && /^\s*\d+\s+[\d.,]+°\s+.+\s+R[\d.,e+-]+\s*$/i.test(e.text);
}
const BEND_OR_DIM_TEXT_RE = /^(?:(?:buk|bend|fold|up|down|op|ned)\s*)?\d+(?:[.,]\d+)?\s*(?:°|deg|mm|cm|m|in|ft)?$|^[røØ∅d]\s*\d+(?:[.,]\d+)?(?:\s*(?:mm|cm|m|in|ft))?(?:\s*[/×x]\s*[røØ∅d]?\s*\d+(?:[.,]\d+)?(?:\s*(?:mm|cm|m|in|ft))?)?$/i;
const ANON_BLOCK_NAME_RE = /^(?:\*|a\$c|_)/i;
const MAX_PART_NAME_LEN = 48;

function cleanPartNameText(raw: string): string | undefined {
  if (!raw) return undefined;
  let s = raw
    .replace(/\\P/gi, ' ')
    .replace(/\\~/g, ' ')
    .replace(/\\[fFHWCQAaT][^;]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .replace(/\\\\/g, '\\')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length > MAX_PART_NAME_LEN) return undefined;
  // Strip wrapping quotes if any
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s || undefined;
}

function textStringOfEntity(ent: CadEntity): string | undefined {
  if (ent.type === 'text' || ent.type === 'mtext' || ent.type === 'arctext') {
    return cleanPartNameText(ent.text);
  }
  return undefined;
}

function resolveBlockPartName(blockNames?: readonly string[]): string | undefined {
  if (!blockNames || blockNames.length === 0) return undefined;
  // `blockNames` stores [blockName0, insertLayer0, blockName1, insertLayer1, ...] outermost first.
  const lastEven = (blockNames.length - 1) & ~1;
  for (let i = lastEven; i >= 0; i -= 2) {
    const raw = blockNames[i];
    if (!raw) continue;
    const stripped = raw.replace(/^__nfb:[^:]+:/, '').trim();
    if (!stripped || ANON_BLOCK_NAME_RE.test(stripped)) continue;
    const clean = cleanPartNameText(stripped);
    if (clean) return clean;
  }
  return undefined;
}

const SKIP_NAME_TEXT_LAYER_RE = /(?:^|[\s_\-.])(dim|dims|dimension|dimensions|title|titleblock|border|frame|defpoints|viewport|hatch|nest_labels|nest_sheet)(?:$|[\s_\-.])/i;

/**
 * Extract all nestable 2D parts (with O(E) half-edge LINE/ARC loop chaining, resolved INSERT blocks,
 * topology validation, exact curve sagitta padding, and parent-hole grouping) from a CAD document.
 */
type NestExtractOptions = Pick<
  NestOptions,
  | 'attachMarkings'
  | 'groupHoles'
  | 'autoChainOpenContours'
  | 'chainTolerance'
  | 'resolveBlocks'
  | 'excludeNonCuttingLayers'
  | 'layerChoices'
  | 'undecidedLayers'
  | 'legacyKerf'
> & { exchangeSources?: ReadonlySet<string> };

/**
 * Closed outlines (with their holes) that 2D Nesting can pack. With `attachMarkings`, marking travels with the part it
 * lies on: closed shapes, open lines and texts on a marking layer (by name, shared laser layer rule) or on a layer the
 * user chose to mark. A layer whose name says neither is returned in `doubtfulLayers` when it holds closed shapes
 * inside a part on another layer (or text and lines on parts); until answered it follows `undecidedLayers`.
 */
export function extractNestableParts(
  doc: CadDocument,
  entityIds?: readonly string[],
  options?: NestExtractOptions,
): PartExtractionResult {
  if (!options?.attachMarkings) return extractPartsOnce(doc, entityIds, options, null).result;
  const first = extractPartsOnce(doc, entityIds, options, null);
  const choices = options.layerChoices ?? {};
  const undecided = options.undecidedLayers ?? 'cut';
  const doubtfulLayers = findDoubtfulLayers(doc, first).map((d) => ({ ...d, choice: choices[d.layer] }));
  // Only closed shapes wait for an answer (`undecidedLayers`); text and open lines alone stay left out (and named)
  // until the user keeps them as marking, so nothing new lands in a cutting file without a choice.
  const marked = new Set(
    doubtfulLayers.filter((d) => (d.choice ?? (d.closed > 0 ? undecided : 'cut')) === 'mark').map((d) => d.layer),
  );
  const final = marked.size === 0 ? first : extractPartsOnce(doc, entityIds, options, marked);
  return { ...final.result, doubtfulLayers };
}

interface PartsOnce {
  result: PartExtractionResult;
  /** Layer (own name) → closed shapes that are holes of a part drawn on another layer. */
  holeLayers: Map<string, number>;
  /** Layer (own name) → partId → closed hole count on that part. */
  holeLayersByPart: Map<string, Map<string, number>>;
  /** Layers (own name) that hold a part outline. */
  outlineLayers: Set<string>;
}

/** See `NestDoubtfulLayer`: layer 0, layers with part outlines and layers whose name decides are never asked about. */
function findDoubtfulLayers(doc: CadDocument, once: PartsOnce): NestDoubtfulLayer[] {
  const asked = (layer: string, closedHole: boolean): boolean => {
    if (once.outlineLayers.has(layer)) return false;
    // Notes, dimensions, centre lines, hatch, hidden lines …: the name says what they are, so their text and lines are
    // left out by name; only a closed shape inside a part is asked about.
    const q = nestLayerQuestion(layer);
    return q === 'always' || (q === 'closed' && closedHole);
  };
  const rows = new Map<string, NestDoubtfulLayer>();
  const byPartMaps = new Map<string, Map<string, NestDoubtfulLayerPartCount>>();
  const row = (layer: string) => {
    let r = rows.get(layer);
    if (!r) {
      r = { layer, closed: 0, open: 0, texts: 0 };
      rows.set(layer, r);
      byPartMaps.set(layer, new Map());
    }
    return r;
  };
  const partRow = (layer: string, partId: string) => {
    row(layer);
    const pm = byPartMaps.get(layer)!;
    let pr = pm.get(partId);
    if (!pr) {
      pr = { partId, closed: 0, open: 0, texts: 0 };
      pm.set(partId, pr);
    }
    return pr;
  };
  for (const [layer, n] of once.holeLayers) {
    if (!asked(layer, true)) continue;
    row(layer).closed += n;
    const perPart = once.holeLayersByPart.get(layer);
    if (perPart) {
      for (const [partId, cnt] of perPart) partRow(layer, partId).closed += cnt;
    }
  }
  for (const [partId, m] of marksOnParts(doc, once.result.parts, once.result.omittedKerfIds)) {
    for (const l of m.byLayer) {
      const layer = nestLayerName(l.layer);
      if (!asked(layer, false) || l.lines + l.texts === 0) continue;
      const r = row(layer);
      r.open += l.lines;
      r.texts += l.texts;
      const pr = partRow(layer, partId);
      pr.open += l.lines;
      pr.texts += l.texts;
    }
  }
  for (const [layer, r] of rows) {
    const pm = byPartMaps.get(layer);
    if (pm && pm.size > 0) r.byPart = [...pm.values()];
  }
  return [...rows.values()];
}

const NEST_TEXT_TYPES = new Set<CadEntity['type']>(['text', 'mtext', 'arctext']);

function isLegacyKerfLoop(loop: RawExtractedLoop): boolean {
  return nestLayerName(loop.layer).toUpperCase() === 'CAM_KERF' &&
    loop.entities.every(e => nestLayerName(e.layer).toUpperCase() === 'CAM_KERF' && !e.nestCopy);
}

function collectNestLoops(
  doc: CadDocument,
  entityIds: readonly string[] | undefined,
  options: NestExtractOptions | undefined,
  markedLayers: ReadonlySet<string> | null,
) {
  const attach = options?.attachMarkings ?? false;
  const markMemo = new Map<string, boolean>();
  const isMarkLayer = (layer: string): boolean => {
    if (!attach) return false;
    let v = markMemo.get(layer);
    if (v === undefined) {
      v = isMarkingLayer(layer) || Boolean(markedLayers?.has(nestLayerName(layer)));
      markMemo.set(layer, v);
    }
    return v;
  };
  /** Open lines and texts on a marking layer: they travel with the part they lie on. */
  const looseMarks: Array<{ ent: CadEntity; originId: string }> = [];
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const groupHoles = options?.groupHoles ?? true;
  const autoChain = options?.autoChainOpenContours ?? true;
  const chainTol = options?.chainTolerance ?? defaultChainTolerance(doc.settings.units);
  const resolveBlocks = options?.resolveBlocks ?? true;
  const excludeNonCutting = options?.excludeNonCuttingLayers ?? false;
  const minArea = Math.pow(mmToDoc(0.01), 2);

  const idSet = entityIds ? new Set(entityIds) : null;
  const skipped: SkippedNestEntity[] = [];
  const rawLoops: RawExtractedLoop[] = [];
  const openEdges: OpenChainEdge[] = [];

  // Globally unique deterministic ID allocator (guarantees zero collisions across multi-part blocks & chains!)
  const usedIds = new Set<string>();
  const makeUniqueId = (baseId: string): string => {
    if (!usedIds.has(baseId)) {
      usedIds.add(baseId);
      return baseId;
    }
    let idx = 1;
    while (usedIds.has(`${baseId}:${idx}`)) idx++;
    const unique = `${baseId}:${idx}`;
    usedIds.add(unique);
    return unique;
  };

  const collectEntity = (ent: CadEntity, originId: string, fromBlock: boolean, blockNames?: readonly string[]): void => {
    if (ent.isoLinkId || isKerfToolpath(ent)) return;
    // Drawing notes are never parts, whatever the non-cutting setting.
    if (isDrawingNoteLayer(ent.layer)) {
      skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: `Non-cutting layer (${ent.layer})` });
      return;
    }
    if (excludeNonCutting) {
      if (!isEntityVisible(ent, doc)) {
        skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: 'Hidden or frozen layer' });
        return;
      }
      if (NON_CUTTING_LAYER_RE.test(ent.layer)) {
        skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: `Non-cutting layer (${ent.layer})` });
        return;
      }
    }

    if (ent.type === 'insert') {
      if (!resolveBlocks) {
        skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: 'Block insert (block resolution disabled)' });
        return;
      }
      const nestedPaths = new Map<CadEntity, readonly string[]>();
      const exploded = explodeEntity(ent, doc, { blockPaths: nestedPaths });
      if (!exploded || exploded.length === 0) {
        skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: 'Empty block reference' });
        return;
      }
      const inner = [...(blockNames ?? []), ent.blockName, ent.layer];
      for (const child of exploded) {
        const nested = nestedPaths.get(child);
        collectEntity(child, originId, true, nested ? [...inner, ...nested] : inner);
      }
      return;
    }

    if (NEST_TEXT_TYPES.has(ent.type) && isMarkLayer(ent.layer)) {
      if (isEntityVisible(ent, doc)) looseMarks.push({ ent, originId });
      return;
    }

    if (ent.type === 'donut' && ent.outerRadius > 1e-6) {
      const { pts: outerPts, curvePad: outerPad } = sampleCircleFixed(ent.center, ent.outerRadius, 64);
      const outerArea = Math.abs(polygonArea(outerPts));
      if (outerPts.length >= 3 && outerArea > minArea) {
        rawLoops.push({
          id: makeUniqueId(originId),
          sourceEntityIds: [originId],
          sourceKind: fromBlock ? 'block' : 'circle',
          layer: ent.layer,
          color: ent.color,
          polygon: outerPts,
          meta: buildPolyMeta(outerPts),
          area: Math.PI * ent.outerRadius * ent.outerRadius,
          curvePad: outerPad,
          exactCircle: { center: { ...ent.center }, radius: ent.outerRadius },
          entities: [
            {
              ...makeBaseProps(doc),
              id: createId(),
              layer: ent.layer,
              color: ent.color,
              type: 'circle',
              center: { ...ent.center },
              radius: ent.outerRadius,
            },
          ],
        });
      }
      if (ent.innerRadius > 1e-6 && ent.innerRadius < ent.outerRadius - 1e-6) {
        const { pts: innerPts, curvePad: innerPad } = sampleCircleFixed(ent.center, ent.innerRadius, 64);
        const innerArea = Math.abs(polygonArea(innerPts));
        if (innerPts.length >= 3 && innerArea > minArea) {
          rawLoops.push({
            id: makeUniqueId(`${originId}:inner`),
            sourceEntityIds: [originId],
            sourceKind: fromBlock ? 'block' : 'circle',
            layer: ent.layer,
            color: ent.color,
            polygon: innerPts,
            meta: buildPolyMeta(innerPts),
            area: Math.PI * ent.innerRadius * ent.innerRadius,
            curvePad: innerPad,
            exactCircle: { center: { ...ent.center }, radius: ent.innerRadius },
            entities: [
              {
                ...makeBaseProps(doc),
                id: createId(),
                layer: ent.layer,
                color: ent.color,
                type: 'circle',
                center: { ...ent.center },
                radius: ent.innerRadius,
              },
            ],
          });
        }
      }
      return;
    }

    // A closed polyline that runs straight back over itself (an old JOIN over an overlap, then Closed in
    // Properties) is cut along its real outline, once.
    if (ent.type === 'polyline' && ent.closed) {
      const clean = removePolylineSpikes(ent.vertices, true, Math.max(1e-9, chainTol * 1e-4));
      if (clean) ent = { ...ent, vertices: clean };
    }
    const closedRes = directClosedEntityToPoints(ent, chainTol);
    if (closedRes) {
      if (
        !closedRes.isConvexGuaranteed &&
        (closedRes.selfIntersects || (!closedRes.topoCertifiedClean && hasSelfIntersection(closedRes.pts)))
      ) {
        skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: 'Self-intersecting contour' });
        return;
      }
      const sampledArea = Math.abs(polygonArea(closedRes.topoPts ?? closedRes.pts));
      if (sampledArea <= minArea) {
        skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: 'Zero or degenerate area' });
        return;
      }
      // Part area (utilization) along the exact arcs, not the sampled chords (area-polylinjebuer-01).
      const exact = closedEntityMeasure(closedRes.normalizedEntity);
      const area = exact ? Math.abs(exact.signedArea) : sampledArea;
      const kind: ExtractedNestPart['sourceKind'] = fromBlock
        ? 'block'
        : ent.type === 'circle'
          ? 'circle'
          : ent.type === 'ellipse'
            ? 'ellipse'
            : ent.type === 'spline'
              ? 'spline'
              : 'polyline';
      const loopId = makeUniqueId(fromBlock ? `${originId}:blk` : ent.id);
      const baseMeta = buildPolyMeta(closedRes.pts);
      rawLoops.push({
        id: loopId,
        sourceEntityIds: [originId],
        sourceKind: kind,
        layer: ent.layer,
        color: ent.color,
        polygon: closedRes.pts,
        collisionPolygon: closedRes.collisionPts,
        meta: baseMeta,
        topoMeta: closedRes.topoPts ? buildPolyMeta(closedRes.topoPts) : undefined,
        topoSagPad: closedRes.topoSagPad,
        area,
        curvePad: closedRes.curvePad,
        holeCurvePad: closedRes.holeCurvePad,
        exactCircle: closedRes.exactCircle,
        entities: [closedRes.normalizedEntity],
        blockNames,
      });
      return;
    }

    // An open line on a marking layer (a bend line) is never chained into an outline: it travels with its part.
    if (isMarkLayer(ent.layer) && entityToOpenEdge(ent, originId)) {
      if (isEntityVisible(ent, doc)) looseMarks.push({ ent, originId });
      return;
    }

    if (autoChain) {
      const edge = entityToOpenEdge(ent, originId);
      if (edge) {
        if (blockNames) edge.blockNames = blockNames;
        openEdges.push(edge);
        return;
      }
    }

    const reasonMap: Partial<Record<CadEntity['type'], string>> = {
      text: 'Annotation text',
      mtext: 'Multiline text',
      arctext: 'Arc text',
      dimension: 'Dimension annotation',
      leader: 'Leader annotation',
      hatch: 'Hatch fill',
      gradient: 'Gradient fill',
      point: 'Point entity',
      xline: 'Infinite construction line',
      ray: 'Construction ray',
      image: 'Raster image',
      wipeout: 'Wipeout mask',
      table: 'Table annotation',
    };
    skipped.push({
      entityId: originId,
      entityType: ent.type,
      layer: ent.layer,
      reason: reasonMap[ent.type] ?? (autoChain ? 'Unsupported geometry for nesting' : 'Open curve (enable auto-chaining)'),
    });
  };

  const sourceBoundaryKey = (entityId: string): string => {
    if (!entityId.startsWith('__nf:')) return '__base__';
    const colon = entityId.indexOf(':', 5);
    return colon > 5 ? entityId.slice(0, colon) : '__base__';
  };

  const docOrderById = new Map<string, number>();
  for (let i = 0; i < doc.entities.length; i++) docOrderById.set(doc.entities[i].id, i);

  let omittedKerfIds: Set<string> | undefined;
  for (const ent of doc.entities) {
    if (idSet && !idSet.has(ent.id)) {
      // marksOnParts scans the whole drawing. Don't ask about offsets outside the current selection.
      if (options?.legacyKerf && nestLayerName(ent.layer).toUpperCase() === 'CAM_KERF') {
        (omittedKerfIds ??= new Set()).add(ent.id);
      }
      continue;
    }
    collectEntity(ent, ent.id, false);
  }

  // Chain open LINE / ARC / POLYLINE / SPLINE curves strictly WITHIN each source boundary
  // so open lines from separate external files or the base drawing NEVER accidentally stitch together!
  if (autoChain && openEdges.length > 0) {
    const edgesBySource = new Map<string, OpenChainEdge[]>();
    for (const edge of openEdges) {
      const sk = sourceBoundaryKey(edge.sourceEntityId);
      const list = edgesBySource.get(sk) ?? [];
      list.push(edge);
      edgesBySource.set(sk, list);
    }

    const seenCross = new Set<string>();
    const seenUnused = new Set<string>();
    for (const srcEdges of edgesBySource.values()) {
      const { loops: chainedLoops, unusedEdges, invalidSelfCrossing } = chainOpenEdgesIntoLoops(
        srcEdges,
        doc,
        chainTol,
        minArea,
        makeUniqueId,
      );
      for (const cl of chainedLoops) rawLoops.push(cl);

      for (const ic of invalidSelfCrossing) {
        if (seenCross.has(ic.sourceEntityId)) continue;
        seenCross.add(ic.sourceEntityId);
        skipped.push({
          entityId: ic.sourceEntityId,
          entityType: ic.entity.type,
          layer: ic.layer,
          reason: 'Self-intersecting contour',
        });
      }
      for (const ue of unusedEdges) {
        if (seenUnused.has(ue.sourceEntityId) || seenCross.has(ue.sourceEntityId)) continue;
        seenUnused.add(ue.sourceEntityId);
        skipped.push({
          entityId: ue.sourceEntityId,
          entityType: ue.entity.type,
          layer: ue.layer,
          reason: 'Open curve (does not form a closed loop)',
        });
      }
    }
  }

  // Decide before containment. An old offset outside the outline would otherwise turn the part into a hole.
  // Count loops (including chains and block contents), independently for each drawing in a batch.
  let legacyKerfCount = 0;
  if (options?.legacyKerf && rawLoops.some(isLegacyKerfLoop)) {
    const mixed = new Set<string>();
    for (const loop of rawLoops) {
      const layer = nestLayerName(loop.layer);
      if (layer.toUpperCase() !== 'CAM_KERF' && !isMarkingLayer(layer) && !isNonCuttingLayer(layer)) {
        mixed.add(sourceBoundaryKey(loop.sourceEntityIds[0]));
      }
    }
    let kept = 0;
    for (const loop of rawLoops) {
      if (isLegacyKerfLoop(loop) && mixed.has(sourceBoundaryKey(loop.sourceEntityIds[0]))) {
        legacyKerfCount++;
        if (options.legacyKerf === 'omit') {
          omittedKerfIds ??= new Set();
          for (const id of loop.sourceEntityIds) omittedKerfIds.add(id);
          continue;
        }
      }
      rawLoops[kept++] = loop;
    }
    rawLoops.length = kept;
  }

  // Record extraction order before area-descending sort (which is only needed for parent-hole containment)
  for (let i = 0; i < rawLoops.length; i++) rawLoops[i].extractOrder = i;

  // Build parent-hole containment hierarchy (sorted by area desc so parents always precede potential children)
  rawLoops.sort((a, b) => b.area - a.area);
  const parentIdx = new Int32Array(rawLoops.length).fill(-1);
  const depth = new Int32Array(rawLoops.length).fill(0);

  // Marking paths travel with the part, but never make a cavity for another part.
  const markings = new Map<number, RawExtractedLoop[]>();
  const markIndices = new Set<number>();
  if (attach) {
    for (let i = 0; i < rawLoops.length; i++) {
      if (isMarkLayer(rawLoops[i].layer)) markIndices.add(i);
    }
  }
  const attached = new Set<number>();
  let detachedHoleCount = 0;
  if (rawLoops.length > 1) {
    const isLoopStrictlyInside = (inner: RawExtractedLoop, outer: RawExtractedLoop): boolean => {
      const innerTopo = inner.topoMeta ?? inner.meta;
      const outerTopo = outer.topoMeta ?? outer.meta;
      const innerClear = inner.topoMeta
        ? (inner.topoSagPad ?? 0)
        : inner.exactCircle
          ? 0
          : (inner.holeCurvePad ?? inner.curvePad);
      const outerClear = outer.topoMeta
        ? (outer.topoSagPad ?? 0)
        : outer.exactCircle
          ? 0
          : (outer.holeCurvePad ?? outer.curvePad);
      if (!Number.isFinite(innerClear) || !Number.isFinite(outerClear)) return false;

      // 1. Exact circle inside exact circle: analytic distance
      if (inner.exactCircle && outer.exactCircle) {
        return (
          dist(inner.exactCircle.center, outer.exactCircle.center) + inner.exactCircle.radius <
          outer.exactCircle.radius - 1e-6
        );
      }
      // 2. Exact circle inside arbitrary contour: analytic center-to-edge distance > R + outerClear
      if (inner.exactCircle) {
        const c = inner.exactCircle.center;
        const req = inner.exactCircle.radius + outerClear + 1e-6;
        if (
          c.x - req < outerTopo.bbox.minX ||
          c.x + req > outerTopo.bbox.maxX ||
          c.y - req < outerTopo.bbox.minY ||
          c.y + req > outerTopo.bbox.maxY
        ) {
          return false;
        }
        const reqSq = req * req;
        const bPts = outerTopo.pts;
        for (let k = 0; k < bPts.length; k++) {
          const b1 = bPts[k];
          const b2 = bPts[(k + 1) % bPts.length];
          if (distSqPointToSegment(c.x, c.y, b1.x, b1.y, b2.x, b2.y) <= reqSq) return false;
        }
        return pointInPolygon(c, bPts);
      }
      // 3. Arbitrary contour inside exact circle: every inner vertex strictly inside disk(R - innerClear)
      if (outer.exactCircle) {
        const c = outer.exactCircle.center;
        const maxR = outer.exactCircle.radius - innerClear - 1e-6;
        if (maxR <= 0) return false;
        const maxRSq = maxR * maxR;
        const aPts = innerTopo.pts;
        for (let k = 0; k < aPts.length; k++) {
          const dx = aPts[k].x - c.x;
          const dy = aPts[k].y - c.y;
          if (dx * dx + dy * dy >= maxRSq) return false;
        }
        return true;
      }
      // 4. General curve/polygon containment with exact chordal/adaptive sagitta clearance
      return ringStrictlyInsideMeta(innerTopo, outerTopo, innerClear + outerClear);
    };

    for (let i = 0; i < rawLoops.length; i++) {
      const marking = markIndices.has(i);
      const srcI = sourceBoundaryKey(rawLoops[i].sourceEntityIds[0] ?? rawLoops[i].id);
      let bestParent = -1;
      let bestArea = Infinity;
      for (let j = 0; j < i; j++) {
        if (markIndices.has(j)) continue;
        if (sourceBoundaryKey(rawLoops[j].sourceEntityIds[0] ?? rawLoops[j].id) !== srcI) continue;
        if (rawLoops[j].area <= rawLoops[i].area * 1.0001) continue;
        if (rawLoops[j].area < bestArea && isLoopStrictlyInside(rawLoops[i], rawLoops[j])) {
          bestParent = j;
          bestArea = rawLoops[j].area;
        }
      }
      if (marking && bestParent >= 0 && depth[bestParent] % 2 === 0) {
        parentIdx[i] = bestParent;
        attached.add(i);
        const paths = markings.get(bestParent) ?? [];
        paths.push(rawLoops[i]);
        markings.set(bestParent, paths);
        continue;
      }
      parentIdx[i] = bestParent;
      depth[i] = bestParent >= 0 ? depth[bestParent] + 1 : 0;
      if (!groupHoles && !marking && bestParent >= 0 && depth[i] % 2 === 1) {
        detachedHoleCount++;
      }
    }
  }

  return { rawLoops, parentIdx, depth, attached, markings, looseMarks, skipped, detachedHoleCount, legacyKerfCount, omittedKerfIds,
    groupHoles, docOrderById, sourceBoundaryKey, idSet, mmToDoc };
}

/**
 * Expand a picked outline in the same containment tree as Whole Drawing. CAM's expandPartsWithHoles
 * returns direct CAM contour IDs only. Nesting needs source IDs (also for chains and blocks), islands
 * as independent parts, and markings before the user answers the layer questions.
 */
export function nestDrawingScope(
  doc: CadDocument, selected: readonly string[] | null, stock: ReadonlySet<string> | null, options: NestExtractOptions,
) {
  const picked = new Set(nestSourceIds(doc, selected ?? [], stock ?? undefined));
  const pickedCopies = new Set<string>();
  let includeOriginals = !selected;
  if (picked.size) {
    for (const e of doc.entities) {
      const tag = e.nestCopy;
      if (!picked.has(e.id)) continue;
      if (tag?.role === 'part' && tag.place !== undefined) pickedCopies.add(`${tag.run}:${tag.place}`);
      else includeOriginals = true;
    }
  }
  const candidates = doc.entities.filter(e => {
    if (e.isoLinkId || isKerfToolpath(e) || stock?.has(e.id)) return false;
    if (picked.has(e.id)) return true;
    const tag = e.nestCopy;
    if (tag) return tag.role === 'part' && pickedCopies.has(`${tag.run}:${tag.place}`);
    return includeOriginals && !(e.type === 'polyline' && e.nestedOutput);
  });
  const all = candidates.map(e => e.id);
  if (!selected || all.every(id => picked.has(id))) return { ids: all, picked, skippedHoles: false };
  if (!picked.size) return { ids: [], picked, skippedHoles: false };

  // Always expand the original outline without treating a surrounding offset as its parent.
  const scopeOptions: NestExtractOptions = options.legacyKerf ? { ...options, legacyKerf: 'omit' } : options;
  const { rawLoops, parentIdx, depth, looseMarks, omittedKerfIds } = collectNestLoops(doc, all, scopeOptions, null);
  const included = new Set<number>();
  const closed = new Set<string>();
  const ids = new Set<string>();
  const outlines: RawExtractedLoop[] = [];
  let skippedHoles = false;
  // Parents precede children. Never decide containment of a closed curve by its centre.
  rawLoops.forEach((loop, i) => {
    for (const id of loop.sourceEntityIds) closed.add(id);
    if (!included.has(parentIdx[i])) {
      if (!loop.sourceEntityIds.some(id => picked.has(id))) return;
      if (options.groupHoles !== false && depth[i] % 2 === 1) {
        skippedHoles = true;
        return;
      }
      outlines.push(loop);
    }
    included.add(i);
    for (const id of loop.sourceEntityIds) ids.add(id);
  });
  const inside = (e: CadEntity) => {
    const c = entityCentre(e, doc);
    return c && outlines.some(({ meta: { bbox: b }, polygon }) =>
      c.x >= b.minX && c.x <= b.maxX && c.y >= b.minY && c.y <= b.maxY && pointInPolygon(c, polygon));
  };
  // Match partLocator for open marks and text, including layers the user may still choose to engrave.
  for (const { ent, originId } of looseMarks) if (inside(ent)) ids.add(originId);
  for (const e of candidates) {
    if (closed.has(e.id) || ids.has(e.id) || (omittedKerfIds?.has(e.id) && !picked.has(e.id))) continue;
    if (picked.has(e.id) || ((NEST_TEXT_TYPES.has(e.type) || e.type === 'line' || e.type === 'arc' ||
      e.type === 'polyline' || e.type === 'ellipse' || e.type === 'spline') && isEntityVisible(e, doc) && inside(e))) ids.add(e.id);
  }
  const scoped = all.filter(id => ids.has(id));
  // The other cutting layer establishes the ambiguity even when only offsets were picked.
  // Keep the question available with zero parts, without importing unselected outlines as holes.
  if (!outlines.length && omittedKerfIds && scoped.some(id => omittedKerfIds.has(id))) {
    const chosen = collectNestLoops(doc, scoped, options, null);
    const selectedKerfCount = chosen.rawLoops.filter(isLegacyKerfLoop).length;
    if (selectedKerfCount && !chosen.legacyKerfCount) {
      return {
        ids: options.legacyKerf === 'pack' ? scoped : scoped.filter(id => !omittedKerfIds.has(id)),
        picked, skippedHoles, selectedKerfCount,
      };
    }
  }
  return { ids: scoped, picked, skippedHoles };
}

function extractPartsOnce(
  doc: CadDocument,
  entityIds: readonly string[] | undefined,
  options: NestExtractOptions | undefined,
  markedLayers: ReadonlySet<string> | null,
): PartsOnce {
  const { rawLoops, parentIdx, depth, attached, markings, looseMarks, skipped, detachedHoleCount, legacyKerfCount, omittedKerfIds,
    groupHoles, docOrderById, sourceBoundaryKey, idSet, mmToDoc } = collectNestLoops(doc, entityIds, options, markedLayers);
  const holeLayers = new Map<string, number>();
  const holeLayersByPart = new Map<string, Map<string, number>>();
  const outlineLayers = new Set<string>();
  const holesByParent = new Map<number, ExtractedNestHole[]>();
  for (let i = 0; i < rawLoops.length; i++) {
    if (attached.has(i)) continue;
    // A marking shape outside every part stays a part here: the Check before cutting leaves it out by its layer.
    if (!(groupHoles && depth[i] % 2 === 1 && parentIdx[i] >= 0)) {
      outlineLayers.add(nestLayerName(rawLoops[i].layer));
      continue;
    }
    const own = nestLayerName(rawLoops[i].layer);
    if (own !== nestLayerName(rawLoops[parentIdx[i]].layer)) {
      holeLayers.set(own, (holeLayers.get(own) ?? 0) + 1);
      let pm = holeLayersByPart.get(own);
      if (!pm) {
        pm = new Map();
        holeLayersByPart.set(own, pm);
      }
      const parentId = rawLoops[parentIdx[i]].id;
      pm.set(parentId, (pm.get(parentId) ?? 0) + 1);
    }
    {
      const p = parentIdx[i];
      const list = holesByParent.get(p) ?? [];
      list.push({
        id: rawLoops[i].id,
        sourceEntityIds: rawLoops[i].sourceEntityIds,
        polygon: rawLoops[i].polygon,
        area: rawLoops[i].area,
        curvePad: rawLoops[i].holeCurvePad ?? rawLoops[i].curvePad,
        entities: rawLoops[i].entities,
        trimmedSourceGeometry: rawLoops[i].trimmedSourceGeometry,
      });
      holesByParent.set(p, list);
    }
  }

  const parts: ExtractedNestPart[] = [];
  const partOrderMeta = new Map<string, { docOrder: number; extractOrder: number }>();
  for (let i = 0; i < rawLoops.length; i++) {
    if (attached.has(i) || (groupHoles && depth[i] % 2 === 1)) continue;
    const loop = rawLoops[i];
    const holes = holesByParent.get(i) ?? [];

    // Compute accurate union hole area (avoids double-subtracting overlapping sibling holes!)
    let holeArea = 0;
    if (holes.length === 1) {
      holeArea = holes[0].area;
    } else if (holes.length > 1) {
      const hBoxes = holes.map((h) => bboxFromPoints(h.polygon));
      let anyOverlap = false;
      for (let a = 0; a < hBoxes.length && !anyOverlap; a++) {
        for (let b = a + 1; b < hBoxes.length; b++) {
          if (boxesOverlap(hBoxes[a], hBoxes[b])) {
            anyOverlap = true;
            break;
          }
        }
      }
      if (anyOverlap) {
        let unionLoops: Point2D[][] = [holes[0].polygon];
        for (let k = 1; k < holes.length; k++) {
          unionLoops = booleanLoops2D(unionLoops, [holes[k].polygon], 'union');
        }
        holeArea = polygonBooleanArea(unionLoops);
      } else {
        holeArea = holes.reduce((acc, h) => acc + h.area, 0);
      }
    }

    const sz = loop.exactCircle
      ? { width: loop.exactCircle.radius * 2, height: loop.exactCircle.radius * 2 }
      : bboxSize(loop.meta.bbox);
    const marks = markings.get(i);
    const srcIds = new Set<string>(loop.sourceEntityIds);
    if (marks) for (const mark of marks) for (const id of mark.sourceEntityIds) srcIds.add(id);
    for (const h of holes) for (const sid of h.sourceEntityIds) srcIds.add(sid);
    let trimmedSourceGeometry = loop.trimmedSourceGeometry;
    for (const h of holes) {
      if (h.trimmedSourceGeometry) trimmedSourceGeometry = { ...trimmedSourceGeometry, ...h.trimmedSourceGeometry };
    }

    let minDocOrder = Number.MAX_SAFE_INTEGER;
    for (const sid of loop.sourceEntityIds) {
      const ord = docOrderById.get(sid);
      if (ord !== undefined && ord < minDocOrder) minDocOrder = ord;
    }
    partOrderMeta.set(loop.id, { docOrder: minDocOrder, extractOrder: loop.extractOrder ?? i });

    parts.push({
      id: loop.id,
      label: '',
      sourceEntityIds: [...srcIds],
      sourceKind: loop.sourceKind,
      layer: loop.layer,
      color: loop.color,
      outerPolygon: loop.collisionPolygon ?? loop.polygon,
      holes,
      outerEntities: loop.entities,
      ...(marks ? { markingEntities: marks.flatMap((m) => m.entities) } : {}),
      trimmedSourceGeometry,
      width: sz.width,
      height: sz.height,
      grossArea: loop.exactCircle ? Math.PI * loop.exactCircle.radius * loop.exactCircle.radius : loop.area,
      netArea: Math.max(
        0,
        (loop.exactCircle ? Math.PI * loop.exactCircle.radius * loop.exactCircle.radius : loop.area) - holeArea,
      ),
      curvePad: loop.curvePad,
      exactCircle: loop.exactCircle,
      blockNames: loop.blockNames,
    });
  }

  // Open lines and texts on a marking layer travel with the part they lie on (by their centre).
  if (looseMarks.length > 0) {
    const locate = partLocator(parts);
    for (const { ent, originId } of looseMarks) {
      const c = entityCentre(ent, doc);
      const part = c ? locate(c) : null;
      if (!part) {
        skipped.push({ entityId: originId, entityType: ent.type, layer: ent.layer, reason: 'Marking layer (not cut), not on a part' });
        continue;
      }
      (part.markingEntities ??= []).push(ent);
      if (!part.sourceEntityIds.includes(originId)) part.sourceEntityIds.push(originId);
    }
  }

  // Restore original drawing/file order (rather than size-sorted order used internally for hole containment)
  parts.sort((a, b) => {
    const oa = partOrderMeta.get(a.id);
    const ob = partOrderMeta.get(b.id);
    const da = oa?.docOrder ?? Number.MAX_SAFE_INTEGER;
    const db = ob?.docOrder ?? Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    return (oa?.extractOrder ?? 0) - (ob?.extractOrder ?? 0);
  });

  // Discover own part names & suggested quantities (read-only: never converts text or bend lines into cutting geometry!).
  // Priority:
  //   1. text on a marking layer inside the part,
  //   2. block name,
  //   3. unambiguous visible inner text on non-dim layers (multiple distinct name texts inside = ambiguous -> keep number),
  //   4. unambiguous nearby text beside/above/below the part in the same source boundary (ambiguous -> keep number).
  const DIM_PAIR_TEXT_RE = /^\d+(?:[.,]\d+)?\s*[×x]\s*\d+(?:[.,]\d+)?(?:\s*[×x]\s*\d+(?:[.,]\d+)?)?(?:\s*(?:mm|cm|m|in|ft))?$/i;
  const innerTextsByPartId = new Map<string, Set<string>>();
  const innerQtyByPartId = new Map<string, Array<{ qty: number; source: string }>>();
  const sharedQtyText = new Set<string>();
  const outsideMarks = new Set<string>();
  const textInsideAnyPart = new Set<string>();
  const nearbyTextCandidates: Array<{
    ent: CadEntity;
    text: string;
    parsedName?: string;
    parsedQty?: number;
    boundary: string;
    box: { minX: number; minY: number; maxX: number; maxY: number };
    textH: number;
  }> = [];

  if (parts.length > 0) {
    const locate = partLocator(parts);
    const partBoundaries = new Set<string>(parts.map((p) => sourceBoundaryKey(p.sourceEntityIds[0] ?? p.id)));
    const partBoxById = new Map<string, { minX: number; minY: number; maxX: number; maxY: number }>();
    for (const p of parts) {
      partBoxById.set(p.id, bboxFromPoints(p.outerPolygon));
    }
    const inBox = (ptCheck: Point2D, b: { minX: number; minY: number; maxX: number; maxY: number }): boolean =>
      ptCheck.x >= b.minX && ptCheck.x <= b.maxX && ptCheck.y >= b.minY && ptCheck.y <= b.maxY;
    for (const ent of doc.entities) {
      if (ent.nestCopy) continue;
      if (!NEST_TEXT_TYPES.has(ent.type)) continue;
      if (!isEntityVisible(ent, doc)) continue;
      const boundary = sourceBoundaryKey(ent.id);
      if (!partBoundaries.has(boundary)) continue;
      const cleanLayer = nestLayerName(ent.layer);
      if (isBendInstruction(ent) || SKIP_NAME_TEXT_LAYER_RE.test(cleanLayer)) continue;
      const text = textStringOfEntity(ent);
      if (!text || BEND_OR_DIM_TEXT_RE.test(text) || DIM_PAIR_TEXT_RE.test(text)) continue;
      const parsed = parsePartTextNameAndQty(text);
      if (!parsed.name && parsed.qty === undefined) continue;
      const c = entityCentre(ent, doc);
      const anchorPt = 'position' in ent && ent.position ? ent.position : c;
      const rawH = 'height' in ent && typeof ent.height === 'number' && Number.isFinite(ent.height) ? ent.height : mmToDoc(4);
      const insideCenter = c ? locate(c) : null;
      const insideAnchor = anchorPt ? locate(anchorPt) : null;
      let insidePart: ExtractedNestPart | null = null;
      if (insideCenter && insideAnchor && insideCenter.id === insideAnchor.id) {
        insidePart = insideCenter;
      } else if (insideCenter && !insideAnchor && anchorPt) {
        // Round discs / curved parts often have left-aligned text whose center is inside the circle while its
        // bottom-left anchor sits inside the circle's bounding box just outside the curved arc.
        const pb = partBoxById.get(insideCenter.id);
        if (pb && inBox(anchorPt, pb)) insidePart = insideCenter;
      } else if (insideAnchor && !insideCenter && c) {
        const pb = partBoxById.get(insideAnchor.id);
        if (pb && inBox(c, pb)) insidePart = insideAnchor;
      }
      if (insidePart && sourceBoundaryKey(insidePart.sourceEntityIds[0] ?? insidePart.id) === boundary) {
        textInsideAnyPart.add(ent.id);
        if (!idSet || idSet.has(ent.id)) {
          if (parsed.name) {
            let set = innerTextsByPartId.get(insidePart.id);
            if (!set) {
              set = new Set<string>();
              innerTextsByPartId.set(insidePart.id, set);
            }
            set.add(parsed.name);
          }
          if (parsed.qty !== undefined) {
            let qList = innerQtyByPartId.get(insidePart.id);
            if (!qList) {
              qList = [];
              innerQtyByPartId.set(insidePart.id, qList);
            }
            qList.push({ qty: parsed.qty, source: text });
          }
        }
        continue;
      }
      // A mark may have its centre on one part and its anchor on another. Let the same
      // distance check decide it as for other outside text, never the mark's centre alone.
      if (parsed.qty !== undefined) outsideMarks.add(ent.id);
      // Candidate nearby text outside every part (allowed even on NOTES/TEXT layers or outside selection idSet)
      try {
        const bb = entityBBox(ent, doc);
        if (!Number.isFinite(bb.minX) || !Number.isFinite(bb.maxX)) continue;
        const textH = Math.max(rawH, bb.maxY - bb.minY, mmToDoc(4));
        nearbyTextCandidates.push({
          ent,
          text,
          parsedName: parsed.name,
          parsedQty: parsed.qty,
          boundary,
          box: bb,
          textH,
        });
      } catch {
        // Ignore unmeasurable text
      }
    }
  }

  // First pass: assign Priorities 1–3 (marking text, block name, unambiguous inner text) + suggested quantities
  const resolvedNames = new Map<string, string>();
  const resolvedQtys = new Map<string, { qty: number; source: string }>();
  const ambiguousInnerParts = new Set<string>();
  const pickUnambiguousQty = (entries: ReadonlyArray<{ qty: number; source: string }> | undefined) => {
    if (!entries || entries.length === 0) return undefined;
    const distinct = new Set(entries.map((e) => e.qty));
    return distinct.size === 1 ? entries[0] : undefined;
  };
  for (let idx = 0; idx < parts.length; idx++) {
    const part = parts[idx];
    let discoveredName: string | undefined;
    const markQtys: Array<{ qty: number; source: string }> = [];

    // 1. Marking texts inside this part (prefer non-bend marking layer and non-bend-angle text)
    if (part.markingEntities && part.markingEntities.length > 0) {
      let bestPriority = 99;
      for (const me of part.markingEntities) {
        if (isBendInstruction(me)) continue;
        const text = textStringOfEntity(me);
        if (!text) continue;
        const parsed = parsePartTextNameAndQty(text);
        // A marking laid out with a packed copy already gave its quantity in that nest: each copy is one part
        // (nest-genaabn-antal-01). Reading "x6" again on all six copies would make 36.
        if (parsed.qty !== undefined && !me.nestCopy && !outsideMarks.has(me.id)) markQtys.push({ qty: parsed.qty, source: text });
        if (!parsed.name) continue;
        // The shared 13-language bend words (PLEGADO, BUIGLIJN, 折弯…) besides the short stems this list always had.
        const isBendLayer = BEND_LAYER_NAME_RE.test(nestLayerName(me.layer)) || classifyCadName(nestLayerName(me.layer)) === 'bend';
        const isBendNote = BEND_OR_DIM_TEXT_RE.test(text);
        const prio = !isBendLayer && !isBendNote ? 0 : !isBendNote ? 1 : !isBendLayer ? 2 : 3;
        if (prio < bestPriority) {
          bestPriority = prio;
          discoveredName = parsed.name;
          // Keep reading quantities even after finding the preferred name.
        }
      }
    }

    // 1b. The part's own cut-list name (Box Maker plates, Properties → Cut list part): the same name as in the cut list
    if (!discoveredName) {
      const metaNames = new Set(part.outerEntities.map((e) => e.cutListMeta?.partName?.trim()).filter((n): n is string => Boolean(n)));
      if (metaNames.size === 1) discoveredName = [...metaNames][0];
    }

    // 2. Block name (innermost non-anonymous block)
    if (!discoveredName) {
      discoveredName = resolveBlockPartName(part.blockNames);
    }

    // 3. Unambiguous visible inner text strictly inside the part (read-only; never cut or added to markingEntities)
    if (!discoveredName) {
      const innerSet = innerTextsByPartId.get(part.id);
      if (innerSet && innerSet.size === 1) {
        discoveredName = [...innerSet][0];
      } else if (innerSet && innerSet.size > 1) {
        ambiguousInnerParts.add(part.id);
      }
    }

    const counts = [...markQtys, ...(innerQtyByPartId.get(part.id) ?? [])];
    const chosenQty = pickUnambiguousQty(counts);
    if (chosenQty) resolvedQtys.set(part.id, chosenQty);
    else if (counts.length) part.ambiguousQty = true;
    if (discoveredName) resolvedNames.set(part.id, discoveredName);
  }

  // Second pass (Priority 4): unambiguous nearby text beside/above/below parts without a name or qty yet
  if (nearbyTextCandidates.length > 0 && parts.length > 0) {
    const partBoxes = parts.map((p) => ({
      part: p,
      boundary: sourceBoundaryKey(p.sourceEntityIds[0] ?? p.id),
      box: bboxFromPoints(p.outerPolygon),
      maxDim: Math.max(p.width, p.height),
    }));
    const boxDist = (
      a: { minX: number; minY: number; maxX: number; maxY: number },
      b: { minX: number; minY: number; maxX: number; maxY: number },
    ): number => {
      const dx = a.maxX < b.minX ? b.minX - a.maxX : b.maxX < a.minX ? a.minX - b.maxX : 0;
      const dy = a.maxY < b.minY ? b.minY - a.maxY : b.maxY < a.minY ? a.minY - b.maxY : 0;
      return Math.hypot(dx, dy);
    };

    const nearbyByPartId = new Map<string, Set<string>>();
    const nearbyQtyByPartId = new Map<string, Array<{ qty: number; source: string }>>();
    // Texts that lie nearly as close to a second part: settled below once the clear texts are known.
    const betweenParts: Array<{ cand: (typeof nearbyTextCandidates)[number]; hits: Array<{ partId: string; dist: number }>; band: number }> = [];
    for (const cand of nearbyTextCandidates) {
      if (textInsideAnyPart.has(cand.ent.id)) continue;
      const hits: Array<{ partId: string; dist: number; maxReach: number }> = [];
      for (const pb of partBoxes) {
        if (pb.boundary !== cand.boundary) continue;
        const maxReach = Math.max(
          cand.textH * 5,
          Math.min(pb.maxDim * 0.65, Math.max(cand.textH * 8, mmToDoc(120))),
        );
        const d = boxDist(cand.box, pb.box);
        if (d <= maxReach) {
          hits.push({ partId: pb.part.id, dist: d, maxReach });
        }
      }
      if (hits.length === 0) continue;
      hits.sort((a, b) => a.dist - b.dist);
      // Ambiguous if a second part is nearly as close to this text as the closest part
      if (hits.length >= 2) {
        const best = hits[0].dist;
        const second = hits[1].dist;
        const band = Math.max(best * 1.5, best + cand.textH * 1.5);
        if (second <= band) {
          if (cand.parsedQty !== undefined) {
            for (const hit of hits) {
              if (hit.dist > band) break;
              sharedQtyText.add(hit.partId);
            }
          }
          if (cand.parsedName) betweenParts.push({ cand, hits, band });
          continue;
        }
      }
      const winnerId = hits[0].partId;
      if (cand.parsedName) {
        let set = nearbyByPartId.get(winnerId);
        if (!set) {
          set = new Set<string>();
          nearbyByPartId.set(winnerId, set);
        }
        set.add(cand.parsedName);
      }
      if (cand.parsedQty !== undefined) {
        let qList = nearbyQtyByPartId.get(winnerId);
        if (!qList) {
          qList = [];
          nearbyQtyByPartId.set(winnerId, qList);
        }
        qList.push({ qty: cand.parsedQty, source: cand.text });
      }
    }

    // A name between two parts (K2: PIASTRA-B 6 mm above its plate and 20 mm below a clip with its own name) belongs
    // to the closer part when every other part nearly as close already has a name of its own and the closer part has
    // none. When that is not so, the text still names nobody: the part keeps its number and can be renamed.
    // Judged on the clear names only, so the drawing order never changes the answer; two such texts for one part
    // name it neither.
    const named = new Set(parts.filter((p) => resolvedNames.has(p.id) || nearbyByPartId.get(p.id)?.size === 1).map((p) => p.id));
    const settled = new Map<string, Set<string>>();
    for (const { cand, hits, band } of betweenParts) {
      const [best, ...others] = hits;
      const rivals = others.filter((h) => h.dist <= band);
      if (rivals.length === 0 || rivals[0].dist <= best.dist + cand.textH * 0.5) continue;
      if (named.has(best.partId) || nearbyByPartId.has(best.partId) || ambiguousInnerParts.has(best.partId)) continue;
      if (!rivals.every((h) => named.has(h.partId))) continue;
      const set = settled.get(best.partId) ?? new Set<string>();
      set.add(cand.parsedName!);
      settled.set(best.partId, set);
    }
    for (const [partId, set] of settled) nearbyByPartId.set(partId, set);

    for (const part of parts) {
      if (!resolvedNames.has(part.id) && !ambiguousInnerParts.has(part.id)) {
        const cands = nearbyByPartId.get(part.id);
        if (cands && cands.size === 1) {
          resolvedNames.set(part.id, [...cands][0]);
        }
      }
      // A packed copy lies next to the drawing it was nested from: an original's text beside it is not its quantity.
      if (!resolvedQtys.has(part.id) && !part.outerEntities.some((e) => e.nestCopy?.role === 'part')) {
        const counts = nearbyQtyByPartId.get(part.id);
        const q = pickUnambiguousQty(counts);
        if (sharedQtyText.has(part.id) || (counts && !q)) part.ambiguousQty = true;
        if (q && !part.ambiguousQty) resolvedQtys.set(part.id, q);
      }
    }
  }

  for (let idx = 0; idx < parts.length; idx++) {
    const part = parts[idx];
    const single = part.outerEntities.length === 1 ? part.outerEntities[0] : undefined;
    part.cutSize = single ? panelSize(single) : panelSize(undefined, part.outerPolygon, nestPartGrainDeg(part));
    const discoveredName = resolvedNames.get(part.id);
    if (discoveredName) {
      part.partName = discoveredName;
      part.label = discoveredName;
    } else {
      const { width, height } = part.cutSize ?? part;
      part.label = makePartLabel(part.sourceKind, idx, width, height, part.holes.length, doc.settings.units);
    }
    const q = resolvedQtys.get(part.id);
    if (q) {
      part.suggestedQty = q.qty;
      part.suggestedQtySource = q.source;
    }
  }

  // An exchange file can lose both placement tags and sheet frames. A selection can contain fewer than N
  // copies or include the original. Never pool separate files, materials or parts with a known placement.
  const sheetFrames: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  for (const ent of doc.entities) {
    if (ent.type === 'polyline' && isNestSheetFrameTrace(ent)) sheetFrames.push(bboxFromPoints(ent.vertices));
  }
  const onSheet = (part: ExtractedNestPart): boolean => {
    const b = bboxFromPoints(part.outerPolygon);
    return sheetFrames.some((f) => b.minX >= f.minX && b.maxX <= f.maxX && b.minY >= f.minY && b.maxY <= f.maxY);
  };
  const sameText = new Map<string, ExtractedNestPart[]>();
  for (const part of parts) {
    if (!part.suggestedQty || part.suggestedQty < 2 || part.outerEntities.some(e => e.nestCopy)) continue;
    const source = sourceBoundaryKey(part.sourceEntityIds[0] ?? part.id);
    const imported = source === '__base__' ? doc.importedCadFormat : options?.exchangeSources?.has(source);
    if (!imported && (!sheetFrames.length || !onSheet(part))) continue;
    const key = JSON.stringify([source, part.layer, part.suggestedQtySource, part.partName, repeatedPartShape(part)]);
    const list = sameText.get(key);
    if (list) list.push(part);
    else sameText.set(key, [part]);
  }
  for (const list of sameText.values()) {
    if (list.length < 2) continue;
    const repeatedQty = { groupId: list[0].id, qty: list[0].suggestedQty! };
    for (const part of list) {
      part.repeatedQty = repeatedQty;
      delete part.suggestedQty;
      delete part.suggestedQtySource;
    }
  }

  return { result: { parts, skipped, detachedHoleCount, legacyKerfCount, omittedKerfIds }, holeLayers, holeLayersByPart, outlineLayers };
}

/** Compare dimensions and hole positions independently of where and how a part was rotated on the sheet. */
function repeatedPartShape(part: ExtractedNestPart): string[] {
  const centre = pt(0, 0);
  for (const p of part.outerPolygon) {
    centre.x += p.x;
    centre.y += p.y;
  }
  centre.x /= part.outerPolygon.length;
  centre.y /= part.outerPolygon.length;
  const ring = (points: readonly Point2D[], area: number) => {
    let near = Infinity;
    let far = 0;
    for (const p of points) {
      const r = dist(p, centre);
      near = Math.min(near, r);
      far = Math.max(far, r);
    }
    return [area, polygonPerimeter(points), near, far].map(n => n.toPrecision(6)).join('/');
  };
  return [ring(part.outerPolygon, part.grossArea), ...part.holes.map(h => ring(h.polygon, h.area)).sort()];
}

// ============================================================================
// Exact CAD Entity Transformation Helper (Preserves Circles, Arcs, Bulges, Holes)
// ============================================================================

function transformEntityForPlacement(
  ent: CadEntity,
  rotCenter: Point2D,
  angleRad: number,
  shiftX: number,
  shiftY: number,
  outputLayer?: string,
): CadEntity {
  const rotated = Math.abs(angleRad) > 1e-12 ? rotateEntity(ent, rotCenter, angleRad) : ent;
  const moved = translateEntity(rotated, shiftX, shiftY);
  const fresh: CadEntity = {
    ...moved,
    id: createId(),
    layer: outputLayer && outputLayer.trim() ? outputLayer.trim() : moved.layer,
  };
  if ('dxfHandle' in fresh) delete (fresh as { dxfHandle?: string }).dxfHandle;
  return fresh;
}

// ============================================================================
// Clean Sheet-Local Document Builder for Bed-Zeroed DXF & G-Code Export
// ============================================================================

export interface SheetExportDocumentResult {
  exportDoc: CadDocument;
  partEntityIds: string[];
  suffix: string;
}

/**
 * Builds an isolated, bed-zeroed `(0, 0)` CadDocument containing ONLY the requested sheet's
 * nested entities (no leaked original `blocks`, `paperSpaceEntities`, or world-coordinate offsets!).
 */
export function buildSheetLocalExportDocument(
  sourceDoc: CadDocument,
  nestResult: NestResult,
  sheetFilter: number | 'all' | readonly number[],
  options?: {
    includeFrames?: boolean;
    /** Number the studio's frames even when detailed part labels are off. */
    includeSheetNumber?: boolean;
    includeLabels?: boolean;
    /** Remnant only: its outline and cut-outs on NEST_SHEET (dashed, not printed, never cut). Off unless asked for. */
    includeRemnantOutline?: boolean;
    lang?: AppLanguage;
    partLabelById?: ReadonlyMap<string, string>;
    useDrawingCoords?: boolean;
  },
): SheetExportDocumentResult | null {
  if (nestResult.placedCount === 0 || nestResult.sheets.length === 0) return null;

  const includeFrames = options?.includeFrames ?? false;
  const includeLabels = options?.includeLabels ?? false;
  const useDrawingCoords = options?.useDrawingCoords ?? false;
  const lang: AppLanguage = options?.lang ?? 'en';

  const entityById = new Map<string, CadEntity>();
  for (const e of nestResult.addedEntities) entityById.set(e.id, e);

  const selectedIndices = Array.isArray(sheetFilter)
    ? new Set<number>(sheetFilter)
    : typeof sheetFilter === 'number'
      ? new Set<number>([sheetFilter])
      : null;

  const selectedSheets = selectedIndices
    ? nestResult.sheets.filter((s) => selectedIndices.has(s.sheetIndex))
    : nestResult.sheets;
  if (selectedSheets.length === 0) return null;

  const refSheet = selectedSheets[0];
  const shiftX = useDrawingCoords ? 0 : -refSheet.originX;
  const shiftY = useDrawingCoords ? 0 : -refSheet.originY;

  const pickedPlacements = selectedIndices
    ? nestResult.placements.filter((pl) => selectedIndices.has(pl.sheetIndex))
    : nestResult.placements;

  const sanitizeExportLayerName = (rawLayer: string): string => {
    const stripped = rawLayer.replace(/^__nfl:(?:hid:)?[^:]+:/, '');
    const legal = stripped.replace(/[:<>/\\"?*|=;`,]/g, '_').trim();
    return legal || '0';
  };

  const partEntities: CadEntity[] = [];
  const usedPartLayers = new Map<string, string>(); // sanitizedLower -> sourceLayerName
  const usedExtraLayers = new Set<string>();

  for (const pl of pickedPlacements) {
    for (const eid of pl.placedEntityIds) {
      const ent = entityById.get(eid);
      if (!ent) continue;
      const zeroed = translateEntity(ent, shiftX, shiftY);
      // Without a frame CAM uses this corner. Combined exports share the first selected sheet's offset.
      const tag = zeroed.nestCopy;
      if (tag?.sheetBox && (shiftX !== 0 || shiftY !== 0)) {
        const box = tag.sheetBox;
        zeroed.nestCopy = { ...tag, sheetBox: { ...box, x: box.x + shiftX, y: box.y + shiftY } };
      }
      if ('dxfHandle' in zeroed) delete (zeroed as { dxfHandle?: string }).dxfHandle;
      const cleanLayer = sanitizeExportLayerName(zeroed.layer);
      const cleanEnt = cleanLayer === zeroed.layer ? zeroed : { ...zeroed, layer: cleanLayer };
      partEntities.push(cleanEnt);
      if (!usedPartLayers.has(cleanLayer.toLowerCase())) {
        usedPartLayers.set(cleanLayer.toLowerCase(), zeroed.layer);
      }
    }
  }

  const extraEntities: CadEntity[] = [];
  const frameSet = new Set(nestResult.frameEntityIds);
  const labelSet = new Set(nestResult.labelEntityIds);
  const baseProps = makeBaseProps(sourceDoc);
  const mmToExportDoc = (mm: number) => mm / (UNIT_TO_MM[sourceDoc.settings.units] ?? 1);
  const dimPrec = sourceDoc.settings.units === 'm' || sourceDoc.settings.units === 'ft' ? 3 : sourceDoc.settings.units === 'in' ? 2 : 1;

  const keepFrameOrLabel = (e: CadEntity): boolean => {
    if (!selectedIndices) return true;
    for (const sh of selectedSheets) {
      if (e.type === 'polyline' && e.vertices.length > 0) {
        if (Math.abs(e.vertices[0].x - sh.originX) < 1e-3 && Math.abs(e.vertices[0].y - sh.originY) < 1e-3) return true;
      } else if (e.type === 'text') {
        if (Math.abs(e.position.x - sh.originX) < 1e-3) return true;
      }
    }
    return false;
  };

  if (includeFrames) {
    let emittedFrames = 0;
    for (const fid of frameSet) {
      const fe = entityById.get(fid);
      if (fe && keepFrameOrLabel(fe)) {
        const zeroed = { ...translateEntity(fe, shiftX, shiftY), layer: NEST_SHEET_FRAME_LAYER };
        extraEntities.push(zeroed);
        usedExtraLayers.add(NEST_SHEET_FRAME_LAYER);
        emittedFrames++;
      }
    }
    // Synthesize sheet boundary frame on NEST_SHEET if drawSheetFrames was off during preview
    if (emittedFrames === 0 && !nestResult.remnant) {
      for (const sh of selectedSheets) {
        const ox = sh.originX + shiftX;
        const oy = sh.originY + shiftY;
        extraEntities.push({
          ...baseProps,
          id: createId(),
          layer: NEST_SHEET_FRAME_LAYER,
          color: '#64748b',
          linetype: 'DASHED',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: ox, y: oy },
            { x: ox + sh.width, y: oy },
            { x: ox + sh.width, y: oy + sh.height },
            { x: ox, y: oy + sh.height },
          ],
        });
        usedExtraLayers.add(NEST_SHEET_FRAME_LAYER);
      }
    }
  }
  // The remnant's own outline and cut-outs as a reference on NEST_SHEET, so the operator can line the plate up. Taken
  // from the drawing with its arcs and circles; the sampled outline only when the drawing objects are not there.
  if (options?.includeRemnantOutline && nestResult.remnant) {
    const sheet = selectedSheets[0];
    const ref = { layer: NEST_SHEET_FRAME_LAYER, color: '#64748b', linetype: 'DASHED' as const };
    const srcById = new Map(sourceDoc.entities.map((e) => [e.id, e]));
    let emitted = 0;
    for (const id of nestResult.remnant.sourceEntityIds ?? []) {
      const src = srcById.get(id);
      if (!src || !['polyline', 'line', 'arc', 'circle', 'ellipse', 'spline'].includes(src.type)) continue;
      const moved = translateEntity(src, shiftX, shiftY);
      const clean: CadEntity = { ...moved, ...baseProps, ...ref, id: createId() } as CadEntity;
      for (const k of ['dxfHandle', 'nestCopy', 'camKerf', 'groupId', 'nestedOutput'] as const) delete (clean as unknown as Record<string, unknown>)[k];
      extraEntities.push(clean);
      emitted++;
    }
    if (emitted === 0 && sheet) {
      const ox = sheet.originX + shiftX;
      const oy = sheet.originY + shiftY;
      for (const ring of [nestResult.remnant.outerLocal, ...nestResult.remnant.holesLocal]) {
        if (ring.length < 3) continue;
        extraEntities.push({
          ...baseProps,
          ...ref,
          id: createId(),
          type: 'polyline',
          closed: true,
          vertices: ring.map((p) => ({ x: p.x + ox, y: p.y + oy })),
        });
      }
    }
    usedExtraLayers.add(NEST_SHEET_FRAME_LAYER);
  }
  if (includeFrames && options?.includeSheetNumber && !includeLabels && !nestResult.remnant) {
    for (const sh of selectedSheets) {
      const tag = `${trUi('Sheet', lang, 'nest')} ${(sh.materialSheetIndex ?? sh.sheetIndex) + 1}`;
      const text = sh.material ? `${sh.material} · ${tag}` : tag;
      const height = Math.min(sh.height * 0.045, sh.width * 0.95 / measureNestTitleCapUnits(text));
      extraEntities.push({
        ...baseProps,
        id: createId(),
        layer: NEST_SHEET_LABEL_LAYER,
        color: '#94a3b8',
        type: 'text',
        position: { x: sh.originX + shiftX, y: sh.originY + shiftY + sh.height + height * 0.6 },
        text, height, rotation: 0, align: 'left',
      });
      usedExtraLayers.add(NEST_SHEET_LABEL_LAYER);
    }
  }
  if (includeLabels) {
    const partIndexById = new Map<string, number>();
    const partNameById = new Map<string, string>();
    nestResult.extractedParts.forEach((p, idx) => {
      partIndexById.set(p.id, idx);
      if (p.partName) partNameById.set(p.id, p.partName);
    });
    const partDisplayName = (partId: string): string => {
      const custom = options?.partLabelById?.get(partId)?.trim();
      return custom || partNameById.get(partId) || `#${(partIndexById.get(partId) ?? 0) + 1}`;
    };
    // Always generate fresh localized sheet titles on NEST_LABELS (reflecting active UI language and live part renames)
    for (const sh of selectedSheets) {
      const ox = sh.originX + shiftX;
      const oy = sh.originY + shiftY;
      // Preserve exact file order from sh.parts (matching nestSheetOverview)
      const orderedParts = sh.parts.length > 0
        ? sh.parts.map((p) => ({ label: partDisplayName(p.partId), count: p.count }))
        : (() => {
            const countByName = new Map<string, number>();
            for (const pl of pickedPlacements) {
              if (pl.sheetIndex !== sh.sheetIndex) continue;
              const nm = partDisplayName(pl.partId);
              countByName.set(nm, (countByName.get(nm) ?? 0) + 1);
            }
            return [...countByName.entries()].map(([label, count]) => ({ label, count }));
          })();
      const titleLayout = layoutNestSheetTitle({
        sheet: sh,
        units: sourceDoc.settings.units,
        dimPrec,
        remnant: Boolean(nestResult.remnant),
        parts: orderedParts,
        lang,
      });
      extraEntities.push({
        ...baseProps,
        id: createId(),
        layer: NEST_SHEET_LABEL_LAYER,
        color: '#94a3b8',
        type: 'text',
        position: { x: ox, y: oy + sh.height + titleLayout.yOffset },
        text: titleLayout.text,
        height: titleLayout.height,
        rotation: 0,
        align: 'left',
      });
      usedExtraLayers.add(NEST_SHEET_LABEL_LAYER);
    }
    // Also place per-part name labels strictly inside each part on NEST_LABELS (shrinks, uses #N, or omits)
    const sheetByIdx = new Map(nestResult.sheets.map((s) => [s.sheetIndex, s]));
    for (const pl of pickedPlacements) {
      const sh = sheetByIdx.get(pl.sheetIndex);
      if (!sh || pl.previewOuter.length < 3) continue;
      const labelTxt = partDisplayName(pl.partId);
      const numTag = `#${(partIndexById.get(pl.partId) ?? 0) + 1}`;
      const candidates = labelTxt !== numTag ? [labelTxt, numTag] : [numTag];
      const maxH = Math.max(mmToExportDoc(3), Math.min(Math.min(pl.width, pl.height) * 0.22, mmToExportDoc(16)));
      const minH = mmToExportDoc(2.2);
      const fitted = fitPartLabelInContour(pl.previewOuter, pl.previewHoles, {
        candidates,
        maxFontSize: maxH,
        minFontSize: minH,
      });
      if (!fitted) continue;
      extraEntities.push({
        ...baseProps,
        id: createId(),
        layer: NEST_SHEET_LABEL_LAYER,
        color: '#94a3b8',
        type: 'text',
        position: { x: fitted.x + sh.originX + shiftX, y: fitted.y + sh.originY + shiftY },
        text: fitted.text,
        height: fitted.fontSize,
        rotation: 0,
        align: 'center',
      });
      usedExtraLayers.add(NEST_SHEET_LABEL_LAYER);
    }
  }

  // Create a completely clean sheet-only CadDocument (zero leaked blocks, zero internal __nfl: layers,
  // preserving source linetype settings & patterns so dashed bend/engraving lines stay dashed in DXF!).
  // Without a material, resolve the sheet number through the shared `nestSheetNumbers` helper so Nesting Studio,
  // CNC / CAM and inspectNestExport agree.
  const sheetNumbers = nestSheetNumbers({ entities: nestResult.addedEntities });
  const runId = nestResult.addedEntities.find((e) => e.nestCopy?.role === 'part' && typeof e.nestCopy.run === 'string' && e.nestCopy.run.length > 0)?.nestCopy?.run;
  const suffixArg: number | 'all' =
    selectedSheets.length === 1
      ? (selectedSheets[0].material && typeof selectedSheets[0].materialSheetIndex === 'number'
          ? selectedSheets[0].materialSheetIndex
          : (runId
              ? (sheetNumbers.get(nestSheetKey({ run: runId, sheet: selectedSheets[0].sheetIndex })) ?? selectedSheets[0].sheetIndex)
              : selectedSheets[0].sheetIndex))
      : 'all';
  const suffix = nestSheetSuffix(suffixArg);
  const cleanDoc = createBlankDocument(`${sourceDoc.name}_${suffix}`, sourceDoc.settings.units);
  cleanDoc.settings = {
    ...cleanDoc.settings,
    ltscale: sourceDoc.settings.ltscale,
    ...(sourceDoc.settings.linetypeUnits ? { linetypeUnits: sourceDoc.settings.linetypeUnits } : {}),
    ...(sourceDoc.settings.linetypePatterns ? { linetypePatterns: { ...sourceDoc.settings.linetypePatterns } } : {}),
    ...(sourceDoc.settings.linetypeDefinitions ? { linetypeDefinitions: { ...sourceDoc.settings.linetypeDefinitions } } : {}),
  };
  cleanDoc.blocks = {};
  cleanDoc.layouts = [];

  const srcLayerByLower = new Map<string, (typeof nestResult.doc.layers)[number]>();
  for (const l of sourceDoc.layers) srcLayerByLower.set(l.name.toLowerCase(), l);
  for (const l of nestResult.doc.layers) srcLayerByLower.set(l.name.toLowerCase(), l);

  const layerMap = new Map(cleanDoc.layers.map((l) => [l.name.toLowerCase(), l]));
  for (const [cleanLower, rawSrcLayer] of usedPartLayers) {
    const cleanName = sanitizeExportLayerName(rawSrcLayer);
    const srcMeta = srcLayerByLower.get(rawSrcLayer.toLowerCase()) ?? srcLayerByLower.get(cleanLower);
    const existing = layerMap.get(cleanLower);
    if (existing) {
      if (srcMeta) {
        existing.color = srcMeta.color;
        existing.linetype = srcMeta.linetype;
        if (srcMeta.linetypeName) existing.linetypeName = srcMeta.linetypeName;
        existing.lineweight = srcMeta.lineweight;
      }
      existing.visible = true;
      existing.frozen = false;
      existing.locked = false;
      existing.printable = true;
    } else {
      const added = {
        name: cleanName,
        color: srcMeta?.color ?? '#38bdf8',
        visible: true,
        locked: false,
        frozen: false,
        linetype: srcMeta?.linetype ?? 'CONTINUOUS',
        ...(srcMeta?.linetypeName ? { linetypeName: srcMeta.linetypeName } : {}),
        lineweight: srcMeta?.lineweight ?? 0.25,
        printable: true,
      };
      cleanDoc.layers.push(added);
      layerMap.set(cleanLower, added);
    }
  }
  for (const extraName of usedExtraLayers) {
    const lk = extraName.toLowerCase();
    if (!layerMap.has(lk)) {
      const srcMeta = srcLayerByLower.get(lk);
      const isFrameLayer = extraName === NEST_SHEET_FRAME_LAYER;
      const added = srcMeta
        ? { ...srcMeta, visible: true, frozen: false, printable: false }
        : {
            name: extraName,
            color: isFrameLayer ? '#64748b' : '#94a3b8',
            visible: true,
            locked: false,
            frozen: false,
            linetype: (isFrameLayer ? 'DASHED' : 'CONTINUOUS') as 'DASHED' | 'CONTINUOUS',
            lineweight: 0.25,
            printable: false,
          };
      cleanDoc.layers.push(added);
      layerMap.set(lk, added);
    }
  }
  cleanDoc.entities = [...extraEntities, ...partEntities];

  return {
    exportDoc: cleanDoc,
    partEntityIds: partEntities.map((e) => e.id),
    suffix,
  };
}

// ============================================================================
// True-Shape Packing Core (Multi-Pass + Gravity Slide Compaction + Part-in-Hole)
// ============================================================================

interface RotVariant {
  deg: number;
  rad: number;
  rotCenter: Point2D;
  normShiftX: number;
  normShiftY: number;
  outerMeta: PolyMeta;
  holeMetas: PolyMeta[];
  holeCurvePads: number[];
  /** Extra boundary pad needed for non-cardinal curved arcs (0 for exact circles whose cardinal ±R vertices are exact). */
  edgePad: number;
  /** Pairwise outward chordal sagitta added to inter-part clearance. */
  curvePad: number;
  /** Local circle center + radius when outer contour is an exact circle (enables exact O(1) analytic circle clearance!). */
  localCircle?: { cx: number; cy: number; r: number };
  w: number;
  h: number;
  /** Distinctive interior/concave vertex offsets for notch/pocket candidate seeding. */
  concaveXs: number[];
  concaveYs: number[];
}

interface PreparedPart {
  part: ExtractedNestPart;
  variants: RotVariant[];
  maxDim: number;
  perimeter: number;
}

interface PlacedItem {
  prepared: PreparedPart;
  variant: RotVariant;
  x: number;
  y: number;
  outerMeta: PolyMeta;
  holeMetas: PolyMeta[];
  holeCurvePads: number[];
  worldCircle?: { cx: number; cy: number; r: number };
  nestedInHole: boolean;
  hostItemIndex: number;
}

/** Remnant outline and cut-outs (sheet-local) that every placement on a remnant sheet must clear. */
interface SheetShape {
  outer: PolyMeta;
  holes: PolyMeta[];
  /** Edge clearance: sheet margin plus the remnant's own curve pad. Each part adds its own curve pad. */
  clearance: number;
  /** Outline vertex and cut-out bounding coordinates, used as placement seeds for notches and slanted edges. */
  seedXs: number[];
  seedYs: number[];
  netArea: number;
}

interface SheetPlan {
  items: PlacedItem[];
  usedArea: number;
  maxUsedX: number;
  maxUsedY: number;
  /** Present on a remnant sheet: placements must stay inside `outer` and clear of `holes`. */
  shape?: SheetShape;
  /** Lazily built bucket grid over `items`; only speeds up collision queries, never changes their answer. */
  grid?: SheetGrid;
}

/**
 * Uniform bucket grid over the placed items of one sheet. Items are only ever appended to `SheetPlan.items`,
 * so the grid catches up incrementally from `count`. A query returns a superset of the items whose bounding box
 * comes within the clearance of the query box; the exact pairwise test still decides.
 */
interface SheetGrid {
  items: PlacedItem[];
  count: number;
  cell: number;
  minX: number;
  minY: number;
  buckets: Map<number, number[]>;
  /** Items spanning too many cells; always tested. */
  wide: number[];
  maxCurvePad: number;
  seen: Int32Array;
  stamp: number;
}

/** Below this many items a plain scan is as fast as the grid. */
const SHEET_GRID_MIN_ITEMS = 48;
const SHEET_GRID_MAX_SPAN = 64;
const SHEET_GRID_KEY = 1 << 20;

function sheetGridKey(gx: number, gy: number): number {
  return gx * SHEET_GRID_KEY + gy;
}

function syncSheetGrid(sheet: SheetPlan): SheetGrid | null {
  const items = sheet.items;
  if (items.length < SHEET_GRID_MIN_ITEMS) return null;
  let grid = sheet.grid;
  if (!grid || grid.items !== items || grid.count > items.length) {
    let sum = 0;
    let minX = Infinity;
    let minY = Infinity;
    for (const it of items) {
      const b = it.outerMeta.bbox;
      sum += Math.max(b.maxX - b.minX, b.maxY - b.minY);
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
    }
    const cell = Math.max(1e-6, (sum / items.length) * 1.5);
    grid = {
      items,
      count: 0,
      cell,
      minX: Number.isFinite(minX) ? minX : 0,
      minY: Number.isFinite(minY) ? minY : 0,
      buckets: new Map(),
      wide: [],
      maxCurvePad: 0,
      seen: new Int32Array(Math.max(64, items.length * 2)),
      stamp: 0,
    };
    sheet.grid = grid;
  }
  if (grid.seen.length < items.length) {
    const next = new Int32Array(items.length * 2);
    next.set(grid.seen);
    grid.seen = next;
  }
  for (let i = grid.count; i < items.length; i++) {
    const it = items[i];
    const b = it.outerMeta.bbox;
    grid.maxCurvePad = Math.max(grid.maxCurvePad, it.variant.curvePad);
    const gx0 = Math.floor((b.minX - grid.minX) / grid.cell);
    const gx1 = Math.floor((b.maxX - grid.minX) / grid.cell);
    const gy0 = Math.floor((b.minY - grid.minY) / grid.cell);
    const gy1 = Math.floor((b.maxY - grid.minY) / grid.cell);
    if (
      (gx1 - gx0 + 1) * (gy1 - gy0 + 1) > SHEET_GRID_MAX_SPAN ||
      Math.abs(gx0) >= SHEET_GRID_KEY / 2 ||
      Math.abs(gx1) >= SHEET_GRID_KEY / 2 ||
      Math.abs(gy0) >= SHEET_GRID_KEY / 2 ||
      Math.abs(gy1) >= SHEET_GRID_KEY / 2
    ) {
      grid.wide.push(i);
      continue;
    }
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = sheetGridKey(gx, gy);
        const bucket = grid.buckets.get(key);
        if (bucket) bucket.push(i);
        else grid.buckets.set(key, [i]);
      }
    }
  }
  grid.count = items.length;
  return grid;
}

interface StrategyResult {
  strategyName: string;
  sheets: SheetPlan[];
  unplaced: PreparedPart[];
  totalUsedArea: number;
  lastSheetBoundArea: number;
  utilizationPct: number;
  timedOut: boolean;
}

function polygonPerimeter(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    sum += dist(pts[i], pts[(i + 1) % pts.length]);
  }
  return sum;
}

/**
 * Canonical ordered cyclic ring key (preserves exact edge connectivity!).
 * Rotates the cyclic sequence to start at the lexicographically smallest quantized vertex
 * and picks the lexicographically smaller of forward/reverse traversal.
 */
function canonicalOrderedRingKey(pts: readonly Point2D[], q: (v: number) => number): string {
  const n = pts.length;
  if (n === 0) return '';
  const tokens: string[] = new Array(n);
  let minTok = '';
  for (let i = 0; i < n; i++) {
    const t = `${q(pts[i].x)},${q(pts[i].y)}`;
    tokens[i] = t;
    if (i === 0 || t < minTok) minTok = t;
  }
  let best = '';
  for (let start = 0; start < n; start++) {
    if (tokens[start] !== minTok) continue;
    let fwd = '';
    let rev = '';
    for (let k = 0; k < n; k++) {
      if (k > 0) {
        fwd += ';';
        rev += ';';
      }
      fwd += tokens[(start + k) % n];
      rev += tokens[(start - k + n) % n];
    }
    const cand = fwd < rev ? fwd : rev;
    if (!best || cand < best) best = cand;
  }
  return best;
}

/**
 * Exact ordered-connectivity fingerprint of outer ring AND every interior hole ring.
 * Returns `null` for ultra-high-vertex contours (>256 total vertices) so we never drop a rotation on subsampling!
 */
function variantGeometryFingerprint(w: number, h: number, pts: readonly Point2D[], holes: readonly PolyMeta[]): string | null {
  let totalVerts = pts.length;
  for (const hm of holes) totalVerts += hm.pts.length;
  if (totalVerts > 256) return null;

  const scale = Math.max(w, h, 1e-6);
  const q = (v: number) => Math.round((v / scale) * 10000);
  const outerKey = canonicalOrderedRingKey(pts, q);
  const holeKeys = holes.map((hm) => canonicalOrderedRingKey(hm.pts, q)).sort();
  return `${q(w)}x${q(h)}:${pts.length}:${outerKey}|H:${holeKeys.join('|')}`;
}

/** Extract interior/concave vertex coordinates from a normalized polygon to seed narrow notches & steps. */
function extractInteriorVertexCoords(pts: readonly Point2D[], w: number, h: number): { xs: number[]; ys: number[] } {
  if (pts.length > 48 || pts.length < 5) return { xs: [], ys: [] };
  const epsX = w * 0.015;
  const epsY = h * 0.015;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of pts) {
    if (p.x > epsX && p.x < w - epsX) xs.push(p.x);
    if (p.y > epsY && p.y < h - epsY) ys.push(p.y);
  }
  return { xs, ys };
}

function buildRotatedVariants(
  part: ExtractedNestPart,
  rotationsDeg: readonly number[],
  sheetW: number,
  sheetH: number,
  effMargin: number,
): RotVariant[] {
  const origBox = bboxFromPoints(part.outerPolygon);
  const rotCenter = part.exactCircle
    ? { ...part.exactCircle.center }
    : pt((origBox.minX + origBox.maxX) * 0.5, (origBox.minY + origBox.maxY) * 0.5);
  const seenDegs = new Set<number>();
  const seenFingerprints = new Set<string>();
  const out: RotVariant[] = [];

  // Exact circle with no holes is 100% rotationally symmetric
  const effectiveDegs =
    part.exactCircle && part.holes.length === 0 ? [rotationsDeg[0] ?? 0] : rotationsDeg;

  // For exact circles sampled with N divisible by 4, cardinal vertices hit ±r exactly (edgePad = 0!).
  // For arcs/bulges/ellipses/splines, pad sheet border by curvePad so curved outer edges NEVER cross the sheet margin.
  const edgePad = part.exactCircle ? 0 : part.curvePad;

  for (const rawDeg of effectiveDegs) {
    const deg = ((rawDeg % 360) + 360) % 360;
    const key = Math.round(deg * 1000);
    if (seenDegs.has(key)) continue;
    seenDegs.add(key);

    const rad = (deg * Math.PI) / 180;
    const rOuter = part.outerPolygon.map((p) => rotatePoint(p, rotCenter, rad));
    const rBox = part.exactCircle
      ? {
          minX: rotCenter.x - part.exactCircle.radius,
          minY: rotCenter.y - part.exactCircle.radius,
          maxX: rotCenter.x + part.exactCircle.radius,
          maxY: rotCenter.y + part.exactCircle.radius,
        }
      : bboxFromPoints(rOuter);
    const sz = bboxSize(rBox);
    const totalMargin = effMargin + edgePad;
    if (sz.width + totalMargin * 2 > sheetW + 1e-6 || sz.height + totalMargin * 2 > sheetH + 1e-6) {
      continue;
    }

    const normShiftX = -rBox.minX;
    const normShiftY = -rBox.minY;
    const normOuter = rOuter.map((p) => pt(p.x + normShiftX, p.y + normShiftY));
    const holeMetas = part.holes.map((h) => {
      const rh = h.polygon.map((p) => {
        const rp = rotatePoint(p, rotCenter, rad);
        return pt(rp.x + normShiftX, rp.y + normShiftY);
      });
      return buildPolyMeta(rh);
    });

    // Skip ONLY geometrically identical symmetric rotations (full outer + hole vertex match)
    const fp = variantGeometryFingerprint(sz.width, sz.height, normOuter, holeMetas);
    if (fp !== null) {
      if (seenFingerprints.has(fp)) continue;
      seenFingerprints.add(fp);
    }

    const concave = extractInteriorVertexCoords(normOuter, sz.width, sz.height);
    const localCircle = part.exactCircle
      ? { cx: part.exactCircle.radius, cy: part.exactCircle.radius, r: part.exactCircle.radius }
      : undefined;

    out.push({
      deg,
      rad,
      rotCenter,
      normShiftX,
      normShiftY,
      outerMeta: buildPolyMeta(normOuter),
      holeMetas,
      holeCurvePads: part.holes.map((h) => h.curvePad),
      edgePad,
      curvePad: part.curvePad,
      localCircle,
      w: sz.width,
      h: sz.height,
      concaveXs: concave.xs,
      concaveYs: concave.ys,
    });
  }
  return out;
}

/** Allocation-free even-odd point-in-ring test (same rule as `pointInPolygon`). */
function pointInRingXY(px: number, py: number, pts: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-18) + xi) inside = !inside;
  }
  return inside;
}

/**
 * True when the shifted part leaves the remnant outline or comes closer than the clearance to its edge or to a
 * cut-out. Distances are true point-to-segment distances, so slanted and concave edges get the same margin as
 * straight ones.
 */
function violatesSheetShape(shape: SheetShape, variant: RotVariant, x: number, y: number): boolean {
  const cand = variant.outerMeta;
  const outer = shape.outer;
  const clearance = shape.clearance + variant.curvePad;
  if (clearance <= ZERO_GAP_TOL) {
    if (!shiftedPolyFitsInsideHoleZeroGap(cand, x, y, outer)) return true;
    const holes = shape.holes;
    for (let h = 0; h < holes.length; h++) {
      if (shiftedPolyCollidesZeroGap(cand, x, y, holes[h])) return true;
    }
    return false;
  }
  const pad = clearance - 1e-6;
  const ob = outer.bbox;
  const cMinX = cand.bbox.minX + x;
  const cMinY = cand.bbox.minY + y;
  const cMaxX = cand.bbox.maxX + x;
  const cMaxY = cand.bbox.maxY + y;
  if (cMinX < ob.minX + pad || cMaxX > ob.maxX - pad || cMinY < ob.minY + pad || cMaxY > ob.maxY - pad) return true;

  const aPts = cand.pts;
  if (!pointInRingXY(aPts[0].x + x, aPts[0].y + y, outer.pts)) return true;

  const bPts = outer.pts;
  const na = aPts.length;
  const nb = bPts.length;
  const aEB = cand.edgeBoxes;
  const bEB = outer.edgeBoxes;
  const checkPad = pad > 1e-6;
  const padSq = pad * pad;
  for (let i = 0; i < na; i++) {
    const ao = i * 4;
    const eMinX = aEB[ao] + x;
    const eMinY = aEB[ao + 1] + y;
    const eMaxX = aEB[ao + 2] + x;
    const eMaxY = aEB[ao + 3] + y;
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    const ax1 = a1.x + x;
    const ay1 = a1.y + y;
    const ax2 = a2.x + x;
    const ay2 = a2.y + y;
    for (let j = 0; j < nb; j++) {
      const bo = j * 4;
      if (eMaxX + pad < bEB[bo] || bEB[bo + 2] + pad < eMinX || eMaxY + pad < bEB[bo + 1] || bEB[bo + 3] + pad < eMinY) {
        continue;
      }
      const b1 = bPts[j];
      const b2 = bPts[(j + 1) % nb];
      if (segmentsIntersectInclusiveXY(ax1, ay1, ax2, ay2, b1.x, b1.y, b2.x, b2.y)) return true;
      if (
        checkPad &&
        (distSqPointToSegment(ax1, ay1, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(ax2, ay2, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(b1.x, b1.y, ax1, ay1, ax2, ay2) < padSq ||
          distSqPointToSegment(b2.x, b2.y, ax1, ay1, ax2, ay2) < padSq)
      ) {
        return true;
      }
    }
  }

  const holes = shape.holes;
  for (let h = 0; h < holes.length; h++) {
    if (shiftedPolyCollidesXY(cand, x, y, holes[h], clearance)) return true;
  }
  return false;
}

/** `shiftedPolyCollides` without the two point objects it allocates for the containment test. */
function shiftedPolyCollidesXY(a: PolyMeta, ox: number, oy: number, b: PolyMeta, minClearance: number): boolean {
  if (minClearance <= ZERO_GAP_TOL) {
    return shiftedPolyCollidesZeroGap(a, ox, oy, b);
  }
  const pad = Math.max(0, minClearance) - 1e-6;
  const bb = b.bbox;
  if (
    a.bbox.maxX + ox + pad < bb.minX ||
    bb.maxX + pad < a.bbox.minX + ox ||
    a.bbox.maxY + oy + pad < bb.minY ||
    bb.maxY + pad < a.bbox.minY + oy
  ) {
    return false;
  }
  const aPts = a.pts;
  const bPts = b.pts;
  const na = aPts.length;
  const nb = bPts.length;
  const aEB = a.edgeBoxes;
  const bEB = b.edgeBoxes;
  const checkPad = pad > 1e-6;
  const padSq = pad * pad;
  for (let i = 0; i < na; i++) {
    const ao = i * 4;
    const eMinX = aEB[ao] + ox;
    const eMinY = aEB[ao + 1] + oy;
    const eMaxX = aEB[ao + 2] + ox;
    const eMaxY = aEB[ao + 3] + oy;
    if (eMaxX + pad < bb.minX || bb.maxX + pad < eMinX || eMaxY + pad < bb.minY || bb.maxY + pad < eMinY) continue;
    const a1 = aPts[i];
    const a2 = aPts[(i + 1) % na];
    const ax1 = a1.x + ox;
    const ay1 = a1.y + oy;
    const ax2 = a2.x + ox;
    const ay2 = a2.y + oy;
    for (let j = 0; j < nb; j++) {
      const bo = j * 4;
      if (eMaxX + pad < bEB[bo] || bEB[bo + 2] + pad < eMinX || eMaxY + pad < bEB[bo + 1] || bEB[bo + 3] + pad < eMinY) {
        continue;
      }
      const b1 = bPts[j];
      const b2 = bPts[(j + 1) % nb];
      if (segmentsIntersectInclusiveXY(ax1, ay1, ax2, ay2, b1.x, b1.y, b2.x, b2.y)) return true;
      if (
        checkPad &&
        (distSqPointToSegment(ax1, ay1, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(ax2, ay2, b1.x, b1.y, b2.x, b2.y) < padSq ||
          distSqPointToSegment(b1.x, b1.y, ax1, ay1, ax2, ay2) < padSq ||
          distSqPointToSegment(b2.x, b2.y, ax1, ay1, ax2, ay2) < padSq)
      ) {
        return true;
      }
    }
  }
  if (pointInRingXY(aPts[0].x + ox, aPts[0].y + oy, bPts)) return true;
  if (pointInRingXY(bPts[0].x - ox, bPts[0].y - oy, aPts)) return true;
  return false;
}

function collidesOnSheet(
  variant: RotVariant,
  x: number,
  y: number,
  sheet: SheetPlan,
  effSpacing: number,
  skipHostIndex = -1,
): boolean {
  if (sheet.shape && violatesSheetShape(sheet.shape, variant, x, y)) return true;
  const items = sheet.items;
  const grid = syncSheetGrid(sheet);
  if (grid) return collidesOnSheetGrid(grid, variant, x, y, effSpacing, skipHostIndex);
  for (let i = 0; i < items.length; i++) {
    if (i === skipHostIndex) continue;
    if (placedItemCollides(variant, x, y, items[i], effSpacing)) return true;
  }
  return false;
}

function collidesOnSheetGrid(
  grid: SheetGrid,
  variant: RotVariant,
  x: number,
  y: number,
  effSpacing: number,
  skipHostIndex: number,
): boolean {
  const items = grid.items;
  for (const i of grid.wide) {
    if (i !== skipHostIndex && placedItemCollides(variant, x, y, items[i], effSpacing)) return true;
  }
  // Every pairwise test rejects boxes further apart than its clearance, so this reach finds all that could hit.
  const reach = effSpacing + variant.curvePad + grid.maxCurvePad + 1e-6;
  const vb = variant.outerMeta.bbox;
  const gx0 = Math.floor((vb.minX + x - reach - grid.minX) / grid.cell);
  const gx1 = Math.floor((vb.maxX + x + reach - grid.minX) / grid.cell);
  const gy0 = Math.floor((vb.minY + y - reach - grid.minY) / grid.cell);
  const gy1 = Math.floor((vb.maxY + y + reach - grid.minY) / grid.cell);
  if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > grid.buckets.size) {
    // A query box larger than the occupied grid: scanning every item is cheaper.
    for (let i = 0; i < items.length; i++) {
      if (i !== skipHostIndex && placedItemCollides(variant, x, y, items[i], effSpacing)) return true;
    }
    return false;
  }
  const stamp = ++grid.stamp;
  if (stamp >= 0x7fffffff) {
    grid.seen.fill(0);
    grid.stamp = 1;
  }
  const mark = grid.stamp;
  const seen = grid.seen;
  for (let gx = gx0; gx <= gx1; gx++) {
    for (let gy = gy0; gy <= gy1; gy++) {
      const bucket = grid.buckets.get(sheetGridKey(gx, gy));
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const i = bucket[k];
        if (seen[i] === mark) continue;
        seen[i] = mark;
        if (i !== skipHostIndex && placedItemCollides(variant, x, y, items[i], effSpacing)) return true;
      }
    }
  }
  return false;
}

function placedItemCollides(
  variant: RotVariant,
  x: number,
  y: number,
  placed: PlacedItem,
  effSpacing: number,
): boolean {
  const vCirc = variant.localCircle;
  // Fast & exact O(1) analytic circle-circle clearance check!
  if (vCirc && placed.worldCircle) {
    const dx = x + vCirc.cx - placed.worldCircle.cx;
    const dy = y + vCirc.cy - placed.worldCircle.cy;
    const minD = vCirc.r + placed.worldCircle.r + effSpacing - 1e-6;
    return dx * dx + dy * dy < minD * minD;
  }
  // Conservative pairwise clearance includes exact curve chordal sagitta of BOTH parts!
  const safeClearance = effSpacing + variant.curvePad + placed.variant.curvePad;
  return shiftedPolyCollides(variant.outerMeta, x, y, placed.outerMeta, safeClearance);
}

/**
 * Slide-compacts a verified valid placement `(startX, startY)` tightly against true polygon contours
 * along gravity axes (bottom-left or left-bottom), including gentle slope-rolling into concave/curved pockets.
 */
function compactPlacement(
  variant: RotVariant,
  startX: number,
  startY: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  sheet: SheetPlan,
  effSpacing: number,
  gravity: NestGravity,
  slideSteps: number,
  tol: number,
  isValidFn?: (x: number, y: number) => boolean,
): { x: number; y: number } {
  const valid = isValidFn ?? ((px: number, py: number) => !collidesOnSheet(variant, px, py, sheet, effSpacing));
  let cx = startX;
  let cy = startY;

  const slideX = () => {
    if (cx <= minX + tol) return;
    if (valid(minX, cy)) {
      cx = minX;
      return;
    }
    let lo = minX;
    let hi = cx;
    for (let k = 0; k < slideSteps && hi - lo > tol; k++) {
      const mid = (lo + hi) * 0.5;
      if (valid(mid, cy)) hi = mid;
      else lo = mid;
    }
    cx = hi;
  };

  const slideY = () => {
    if (cy <= minY + tol) return;
    if (valid(cx, minY)) {
      cy = minY;
      return;
    }
    let lo = minY;
    let hi = cy;
    for (let k = 0; k < slideSteps && hi - lo > tol; k++) {
      const mid = (lo + hi) * 0.5;
      if (valid(cx, mid)) hi = mid;
      else lo = mid;
    }
    cy = hi;
  };

  for (let pass = 0; pass < 3; pass++) {
    const prevX = cx;
    const prevY = cy;
    if (gravity === 'bottom-left') {
      slideY();
      slideX();
    } else {
      slideX();
      slideY();
    }

    const stepBase = Math.min(variant.w, variant.h) * (pass === 0 ? 0.12 : 0.04);
    if (stepBase > tol * 2) {
      const nudges: Array<[number, number]> =
        gravity === 'bottom-left'
          ? [
              [-stepBase, -stepBase],
              [stepBase, -stepBase],
              [-stepBase * 0.5, -stepBase],
              [stepBase * 0.5, -stepBase],
            ]
          : [
              [-stepBase, -stepBase],
              [-stepBase, stepBase],
              [-stepBase, -stepBase * 0.5],
              [-stepBase, stepBase * 0.5],
            ];
      for (const [dx, dy] of nudges) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx >= minX - 1e-6 && nx <= maxX + 1e-6 && ny >= minY - 1e-6 && ny <= maxY + 1e-6) {
          const clampedX = Math.max(minX, Math.min(maxX, nx));
          const clampedY = Math.max(minY, Math.min(maxY, ny));
          if (valid(clampedX, clampedY)) {
            cx = clampedX;
            cy = clampedY;
            break;
          }
        }
      }
    }

    if (Math.hypot(cx - prevX, cy - prevY) <= tol) break;
  }

  return { x: cx, y: cy };
}

function scorePlacement(
  x: number,
  y: number,
  w: number,
  h: number,
  sheet: SheetPlan,
  sheetW: number,
  sheetH: number,
  gravity: NestGravity,
): number {
  if (gravity === 'bottom-left') {
    const newMaxY = Math.max(sheet.maxUsedY, y + h);
    return newMaxY * sheetW * 4 + y * sheetW * 2 + x;
  }
  const newMaxX = Math.max(sheet.maxUsedX, x + w);
  return newMaxX * sheetH * 4 + x * sheetH * 2 + y;
}

function finalizePlacedItem(
  prepared: PreparedPart,
  variant: RotVariant,
  x: number,
  y: number,
  nestedInHole: boolean,
  hostItemIndex: number,
): PlacedItem {
  const shiftedOuter = variant.outerMeta.pts.map((p) => pt(p.x + x, p.y + y));
  const shiftedHoles = variant.holeMetas.map((hm) =>
    buildPolyMeta(hm.pts.map((p) => pt(p.x + x, p.y + y))),
  );
  const worldCircle = variant.localCircle
    ? { cx: x + variant.localCircle.cx, cy: y + variant.localCircle.cy, r: variant.localCircle.r }
    : undefined;
  return {
    prepared,
    variant,
    x,
    y,
    outerMeta: buildPolyMeta(shiftedOuter),
    holeMetas: shiftedHoles,
    holeCurvePads: variant.holeCurvePads,
    worldCircle,
    nestedInHole,
    hostItemIndex,
  };
}

function tryPlaceInHoleOnSheet(
  prepared: PreparedPart,
  sheet: SheetPlan,
  effSpacing: number,
  gravity: NestGravity,
  slideSteps: number,
  tol: number,
  deadlineMs: number,
): PlacedItem | null {
  let best: { x: number; y: number; variant: RotVariant; hostIdx: number; score: number } | null = null;

  for (let hostIdx = 0; hostIdx < sheet.items.length; hostIdx++) {
    if (nestNow() > deadlineMs) break;
    const host = sheet.items[hostIdx];
    if (host.holeMetas.length === 0) continue;

    for (let hIdx = 0; hIdx < host.holeMetas.length; hIdx++) {
      const hole = host.holeMetas[hIdx];
      const holePad = host.holeCurvePads[hIdx] ?? 0;
      const hw = hole.bbox.maxX - hole.bbox.minX;
      const hh = hole.bbox.maxY - hole.bbox.minY;

      for (const v of prepared.variants) {
        const safeHoleGap = effSpacing + v.curvePad + holePad;
        if (v.w + safeHoleGap * 2 > hw + 1e-6 || v.h + safeHoleGap * 2 > hh + 1e-6) continue;

        const minX = hole.bbox.minX + safeHoleGap;
        const maxX = hole.bbox.maxX - safeHoleGap - v.w;
        const minY = hole.bbox.minY + safeHoleGap;
        const maxY = hole.bbox.maxY - safeHoleGap - v.h;
        if (maxX < minX - 1e-6 || maxY < minY - 1e-6) continue;

        const isValidInHole = (px: number, py: number): boolean => {
          if (!shiftedPolyFitsInsideHole(v.outerMeta, px, py, hole, safeHoleGap)) return false;
          for (let oh = 0; oh < host.holeMetas.length; oh++) {
            if (oh === hIdx) continue;
            const ohPad = host.holeCurvePads[oh] ?? 0;
            if (shiftedPolyCollides(v.outerMeta, px, py, host.holeMetas[oh], effSpacing + v.curvePad + ohPad)) {
              return false;
            }
          }
          return !collidesOnSheet(v, px, py, sheet, effSpacing, hostIdx);
        };

        const xs = new Set<number>([minX, (minX + maxX) * 0.5, maxX]);
        const ys = new Set<number>([minY, (minY + maxY) * 0.5, maxY]);
        for (const it of sheet.items) {
          if (it.hostItemIndex !== hostIdx) continue;
          const b = it.outerMeta.bbox;
          const gap = effSpacing + v.curvePad + it.variant.curvePad;
          if (b.maxX + gap <= maxX + 1e-6) xs.add(b.maxX + gap);
          if (b.maxY + gap <= maxY + 1e-6) ys.add(b.maxY + gap);
        }

        for (const sy of ys) {
          for (const sx of xs) {
            const cx = Math.max(minX, Math.min(maxX, sx));
            const cy = Math.max(minY, Math.min(maxY, sy));
            if (!isValidInHole(cx, cy)) continue;
            const compacted = compactPlacement(
              v,
              cx,
              cy,
              minX,
              minY,
              maxX,
              maxY,
              sheet,
              effSpacing,
              gravity,
              slideSteps,
              tol,
              isValidInHole,
            );
            const sc = compacted.y * 10000 + compacted.x;
            if (!best || sc < best.score) {
              best = { x: compacted.x, y: compacted.y, variant: v, hostIdx, score: sc };
            }
          }
        }
      }
    }
  }

  if (!best) return null;
  return finalizePlacedItem(prepared, best.variant, best.x, best.y, true, best.hostIdx);
}

function dedupeCoords(coords: number[], minVal: number, maxVal: number, tol: number): number[] {
  const valid: number[] = [];
  for (const c of coords) {
    if (c >= minVal - 1e-6 && c <= maxVal + 1e-6) {
      valid.push(Math.max(minVal, Math.min(maxVal, c)));
    }
  }
  valid.sort((a, b) => a - b);
  const out: number[] = [];
  for (const c of valid) {
    if (out.length === 0 || c - out[out.length - 1] > tol) out.push(c);
  }
  return out;
}

/**
 * Ultra-fast lightweight skyline placement used ONLY after soft time budget expires,
 * so remaining parts pack densely onto open sheets instead of spilling into 1-part sheets!
 */
function pickBestEmptyVariant(
  variants: readonly RotVariant[],
  sheet: SheetPlan,
  sheetW: number,
  sheetH: number,
  effMargin: number,
  gravity: NestGravity,
): { x: number; y: number; variant: RotVariant } | null {
  let best: { x: number; y: number; variant: RotVariant; score: number } | null = null;
  let bestArea = Infinity;
  for (const v of variants) {
    const minX = effMargin + v.edgePad;
    const maxX = sheetW - effMargin - v.edgePad - v.w;
    const minY = effMargin + v.edgePad;
    const maxY = sheetH - effMargin - v.edgePad - v.h;
    if (maxX < minX - 1e-6 || maxY < minY - 1e-6) continue;
    const area = v.w * v.h;
    const sc = scorePlacement(minX, minY, v.w, v.h, sheet, sheetW, sheetH, gravity);
    if (!best || area < bestArea * 0.995 || (area <= bestArea * 1.005 && sc < best.score)) {
      best = { x: minX, y: minY, variant: v, score: sc };
      if (area < bestArea) bestArea = area;
    }
  }
  return best ? { x: best.x, y: best.y, variant: best.variant } : null;
}

function selectFallbackVariants(variants: readonly RotVariant[], baseDeg = 0): RotVariant[] {
  if (variants.length <= 4) return [...variants];
  // Center the 4 cardinal offsets around the part's optimal axis-aligned angle `baseDeg`
  // so even parts drawn at -45° or 23° still get [baseDeg, baseDeg+180°, baseDeg+90°, baseDeg+270°]!
  const targets = [0, 180, 90, 270].map((off) => (baseDeg + off) % 360);
  const picked: RotVariant[] = [];
  const usedIdx = new Set<number>();
  for (const tgt of targets) {
    let bestIdx = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < variants.length; i++) {
      if (usedIdx.has(i)) continue;
      const raw = Math.abs(variants[i].deg - tgt);
      const diff = Math.min(raw, 360 - raw);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      usedIdx.add(bestIdx);
      picked.push(variants[bestIdx]);
    }
  }
  return picked;
}

/**
 * Remnant seeds: put the part's bounding box against each outline corner and each cut-out box corner (at the
 * clearance), so the search finds L-notches, slanted edges and the space around holes even on an empty remnant.
 */
function pushShapeCornerSeeds(shape: SheetShape, v: RotVariant, out: Array<[number, number]>): void {
  const c = shape.clearance + v.curvePad;
  const pts = shape.outer.pts;
  const step = Math.max(1, Math.ceil(pts.length / 48));
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i];
    out.push([p.x + c, p.y + c], [p.x - c - v.w, p.y + c], [p.x + c, p.y - c - v.h], [p.x - c - v.w, p.y - c - v.h]);
  }
  for (const h of shape.holes) {
    const b = h.bbox;
    out.push([b.maxX + c, b.minY], [b.minX, b.maxY + c], [b.minX - c - v.w, b.minY], [b.minX, b.minY - c - v.h]);
  }
}

function tryPlaceFastFallback(
  prepared: PreparedPart,
  sheet: SheetPlan,
  sheetW: number,
  sheetH: number,
  effSpacing: number,
  effMargin: number,
  gravity: NestGravity,
): PlacedItem | null {
  const nonHoleItems = sheet.items.filter((it) => !it.nestedInHole);
  // Empty sheet uses the EXACT same minimum-bbox orientation rule as full search!
  // A remnant has no free bottom-left corner by definition, so it always takes the seeded search below.
  if (nonHoleItems.length === 0 && !sheet.shape) {
    const emptyHit = pickBestEmptyVariant(prepared.variants, sheet, sheetW, sheetH, effMargin, gravity);
    return emptyHit ? finalizePlacedItem(prepared, emptyHit.variant, emptyHit.x, emptyHit.y, false, -1) : null;
  }

  // Anchor fallback cardinal angles to a same-part placement on the sheet (or this part's own optimal empty-sheet angle)
  const samePartPlaced = nonHoleItems.find((it) => it.prepared.part.id === prepared.part.id);
  const anchorDeg =
    samePartPlaced?.variant.deg ??
    pickBestEmptyVariant(prepared.variants, sheet, sheetW, sheetH, effMargin, gravity)?.variant.deg ??
    nonHoleItems[0]?.variant.deg ??
    0;
  const fallbackVariants = selectFallbackVariants(prepared.variants, anchorDeg);
  const tol = Math.max(1e-5, Math.min(sheetW, sheetH) * 0.001);

  for (let vi = 0; vi < fallbackVariants.length; vi++) {
    const v = fallbackVariants[vi];
    const minX = effMargin + v.edgePad;
    const maxX = sheetW - effMargin - v.edgePad - v.w;
    const minY = effMargin + v.edgePad;
    const maxY = sheetH - effMargin - v.edgePad - v.h;
    if (maxX < minX - 1e-6 || maxY < minY - 1e-6) continue;

    // Try recent skyline edges + opposite-corner / midpoint seeds so interlocking shapes (triangles, L-brackets)
    // still interlock densely even in fast timeout fallback mode!
    const recentCount = Math.min(nonHoleItems.length, 10);
    const cands: Array<[number, number]> = [];
    for (let k = nonHoleItems.length - 1; k >= nonHoleItems.length - recentCount; k--) {
      const it = nonHoleItems[k];
      const b = it.outerMeta.bbox;
      const gap = effSpacing + v.curvePad + it.variant.curvePad;
      if (gravity === 'bottom-left') {
        cands.push(
          [b.maxX + gap, b.minY],
          [minX, b.maxY + gap],
          [(b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5],
        );
      } else {
        cands.push(
          [b.minX, b.maxY + gap],
          [b.maxX + gap, minY],
          [(b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5],
        );
      }
    }
    const maxPad = effSpacing + v.curvePad;
    cands.push(
      [minX, sheet.maxUsedY + maxPad],
      [sheet.maxUsedX + maxPad, minY],
      [maxX, maxY],
      [maxX, minY],
      [minX, maxY],
      [minX, minY],
    );
    if (sheet.shape) pushShapeCornerSeeds(sheet.shape, v, cands);

    for (const [rx, ry] of cands) {
      if (rx < minX - 1e-6 || rx > maxX + 1e-6 || ry < minY - 1e-6 || ry > maxY + 1e-6) continue;
      const cx = Math.max(minX, Math.min(maxX, rx));
      const cy = Math.max(minY, Math.min(maxY, ry));
      if (!collidesOnSheet(v, cx, cy, sheet, effSpacing)) {
        const compacted = compactPlacement(v, cx, cy, minX, minY, maxX, maxY, sheet, effSpacing, gravity, 5, tol);
        return finalizePlacedItem(prepared, v, compacted.x, compacted.y, false, -1);
      }
    }
  }
  return null;
}

function tryPlaceOnSheet(
  prepared: PreparedPart,
  sheet: SheetPlan,
  sheetW: number,
  sheetH: number,
  effSpacing: number,
  effMargin: number,
  gravity: NestGravity,
  allowPartInHole: boolean,
  quality: NestQuality,
  deadlineMs: number,
  seedWindow = Infinity,
): PlacedItem | null {
  const slideSteps = quality === 'fast' ? 8 : quality === 'high' ? 13 : 10;
  const tol = Math.max(1e-5, Math.min(sheetW, sheetH) * 0.00025);
  const coordMergeTol = Math.max(1e-5, Math.min(sheetW, sheetH) * 0.0008);

  // 1. Try nesting inside a hole of an already-placed part (reclaims scrap at 0 sheet area cost!)
  if (allowPartInHole && sheet.items.length > 0 && nestNow() <= deadlineMs) {
    const holePlaced = tryPlaceInHoleOnSheet(prepared, sheet, effSpacing, gravity, slideSteps, tol, deadlineMs);
    if (holePlaced) return holePlaced;
  }

  let best: { x: number; y: number; variant: RotVariant; score: number } | null = null;

  // Empty sheet fast path: shared minimum-bbox orientation rule (not for a remnant: its corner may be cut away)
  if (sheet.items.length === 0 && !sheet.shape) {
    const emptyHit = pickBestEmptyVariant(prepared.variants, sheet, sheetW, sheetH, effMargin, gravity);
    return emptyHit ? finalizePlacedItem(prepared, emptyHit.variant, emptyHit.x, emptyHit.y, false, -1) : null;
  }

  const maxAxisCoords = quality === 'fast' ? 22 : quality === 'high' ? 38 : 30;
  const maxDistinctCompactions = quality === 'fast' ? 4 : quality === 'high' ? 9 : 6;
  const maxTotalCompactions = quality === 'fast' ? 6 : quality === 'high' ? 16 : 10;

  const placedItems = sheet.items.filter((it) => !it.nestedInHole);
  // Fill Sheet appends copies in gravity order, so the newest parts form the open front. Seeding from them alone keeps
  // each attempt independent of how many parts already sit on a large sheet.
  const seedItems = placedItems.length > seedWindow ? placedItems.slice(placedItems.length - seedWindow) : placedItems;

  const buildCappedAxis = (
    essential: number[],
    primary: number[],
    secondary: number[],
    minVal: number,
    maxVal: number,
  ): number[] => {
    const essClean = dedupeCoords(essential, minVal, maxVal, coordMergeTol);
    const pClean = dedupeCoords([...essClean, ...primary], minVal, maxVal, coordMergeTol);
    if (pClean.length >= maxAxisCoords) {
      const sampled: number[] = [...essClean];
      const budget = Math.max(2, maxAxisCoords - sampled.length);
      for (let k = 0; k < budget; k++) {
        const idx = Math.min(pClean.length - 1, Math.floor((k * pClean.length) / budget));
        sampled.push(pClean[idx]);
      }
      return dedupeCoords(sampled, minVal, maxVal, coordMergeTol);
    }
    const merged = dedupeCoords([...pClean, ...secondary], minVal, maxVal, coordMergeTol);
    if (merged.length <= maxAxisCoords) return merged;
    const sClean = dedupeCoords(secondary, minVal, maxVal, coordMergeTol);
    const budget = Math.max(0, maxAxisCoords - pClean.length);
    const extra: number[] = [];
    if (budget > 0 && sClean.length > 0) {
      for (let k = 0; k < budget; k++) {
        const idx = Math.min(sClean.length - 1, Math.floor((k * sClean.length) / budget));
        extra.push(sClean[idx]);
      }
    }
    return dedupeCoords([...pClean, ...extra], minVal, maxVal, coordMergeTol);
  };

  for (let vi = 0; vi < prepared.variants.length; vi++) {
    if (vi > 0 && nestNow() > deadlineMs) break;
    const v = prepared.variants[vi];
    const minX = effMargin + v.edgePad;
    const maxX = sheetW - effMargin - v.edgePad - v.w;
    const minY = effMargin + v.edgePad;
    const maxY = sheetH - effMargin - v.edgePad - v.h;
    if (maxX < minX - 1e-6 || maxY < minY - 1e-6) continue;

    // Essential coordinates: sheet bounds & active open skyline (NEVER dropped!)
    const essentialXs: number[] = [minX, maxX, sheet.maxUsedX + effSpacing + v.curvePad];
    const essentialYs: number[] = [minY, maxY, sheet.maxUsedY + effSpacing + v.curvePad];
    const primaryXs: number[] = [];
    const primaryYs: number[] = [];
    const secondaryXs: number[] = [];
    const secondaryYs: number[] = [];

    for (const it of seedItems) {
      const b = it.outerMeta.bbox;
      const gap = effSpacing + v.curvePad + it.variant.curvePad;
      primaryXs.push(b.maxX + gap, b.minX);
      primaryYs.push(b.maxY + gap, b.minY);
      secondaryXs.push(
        b.maxX - v.w,
        b.minX - gap - v.w,
        (b.minX + b.maxX) * 0.5 - v.w * 0.5,
        (b.minX + b.maxX) * 0.5,
      );
      secondaryYs.push(
        b.maxY - v.h,
        b.minY - gap - v.h,
        (b.minY + b.maxY) * 0.5 - v.h * 0.5,
        (b.minY + b.maxY) * 0.5,
      );
      // Contour-derived concave/notch vertex candidates (unlocks narrow notches, steps & C-brackets!)
      for (const vx of it.variant.concaveXs) {
        const wx = it.x + vx;
        primaryXs.push(wx + gap, wx - gap - v.w);
      }
      for (const vy of it.variant.concaveYs) {
        const wy = it.y + vy;
        primaryYs.push(wy + gap, wy - gap - v.h);
      }
    }

    if (sheet.shape) {
      // Remnant outline corners and cut-out edges are where parts touch a concave or slanted border.
      const c = sheet.shape.clearance + v.curvePad;
      for (const sx of sheet.shape.seedXs) primaryXs.push(sx + c, sx - c - v.w);
      for (const sy of sheet.shape.seedYs) primaryYs.push(sy + c, sy - c - v.h);
    }

    const scanSteps = sheet.shape
      ? quality === 'high' ? 16 : quality === 'balanced' ? 12 : 8
      : quality === 'high' ? 10 : quality === 'balanced' ? 6 : 4;
    if (maxX > minX + coordMergeTol) {
      for (let s = 1; s < scanSteps; s++) secondaryXs.push(minX + ((maxX - minX) * s) / scanSteps);
    }
    if (maxY > minY + coordMergeTol) {
      for (let s = 1; s < scanSteps; s++) secondaryYs.push(minY + ((maxY - minY) * s) / scanSteps);
    }

    const xs = buildCappedAxis(essentialXs, primaryXs, secondaryXs, minX, maxX);
    const ys = buildCappedAxis(essentialYs, primaryYs, secondaryYs, minY, maxY);

    const seeds: Array<{ x: number; y: number; est: number }> = [];
    for (let yi = 0; yi < ys.length; yi++) {
      const cy = ys[yi];
      for (let xi = 0; xi < xs.length; xi++) {
        const cx = xs[xi];
        seeds.push({ x: cx, y: cy, est: scorePlacement(cx, cy, v.w, v.h, sheet, sheetW, sheetH, gravity) });
      }
    }
    seeds.sort((a, b) => a.est - b.est);

    let distinctCompactions = 0;
    let totalCompactions = 0;
    const testedRegions = new Set<string>();

    for (
      let i = 0;
      i < seeds.length && distinctCompactions < maxDistinctCompactions && totalCompactions < maxTotalCompactions;
      i++
    ) {
      if ((i & 31) === 31 && nestNow() > deadlineMs) break;
      const s = seeds[i];
      if (collidesOnSheet(v, s.x, s.y, sheet, effSpacing)) continue;

      totalCompactions++;
      const compacted = compactPlacement(
        v,
        s.x,
        s.y,
        minX,
        minY,
        maxX,
        maxY,
        sheet,
        effSpacing,
        gravity,
        slideSteps,
        tol,
      );

      const regKey = `${Math.round(compacted.x / Math.max(1e-3, v.w * 0.2))}:${Math.round(compacted.y / Math.max(1e-3, v.h * 0.2))}`;
      if (!testedRegions.has(regKey)) {
        testedRegions.add(regKey);
        distinctCompactions++;
      }

      const sc = scorePlacement(compacted.x, compacted.y, v.w, v.h, sheet, sheetW, sheetH, gravity);
      if (!best || sc < best.score) {
        best = { x: compacted.x, y: compacted.y, variant: v, score: sc };
      }
    }

    // Uncapped primary-edge rescue sweep: if capped grid found nothing on a crowded sheet, check exact edges of placed items within deadline!
    if (!best && placedItems.length > maxAxisCoords / 2 && nestNow() <= deadlineMs) {
      let rescueHits = 0;
      for (let k = 0; k < placedItems.length && rescueHits < 3; k++) {
        if ((k & 7) === 7 && nestNow() > deadlineMs) break;
        const it = placedItems[k];
        const b = it.outerMeta.bbox;
        const gap = effSpacing + v.curvePad + it.variant.curvePad;
        const rescuePts: Array<[number, number]> = [
          [b.maxX + gap, b.minY],
          [b.minX, b.maxY + gap],
          [b.maxX + gap, minY],
          [minX, b.maxY + gap],
        ];
        for (const [rx, ry] of rescuePts) {
          if (rx < minX - 1e-6 || rx > maxX + 1e-6 || ry < minY - 1e-6 || ry > maxY + 1e-6) continue;
          const cx = Math.max(minX, Math.min(maxX, rx));
          const cy = Math.max(minY, Math.min(maxY, ry));
          if (!collidesOnSheet(v, cx, cy, sheet, effSpacing)) {
            const compacted = compactPlacement(v, cx, cy, minX, minY, maxX, maxY, sheet, effSpacing, gravity, 8, tol);
            const sc = scorePlacement(compacted.x, compacted.y, v.w, v.h, sheet, sheetW, sheetH, gravity);
            if (!best || sc < best.score) {
              best = { x: compacted.x, y: compacted.y, variant: v, score: sc };
            }
            rescueHits++;
            if (rescueHits >= 3) break;
          }
        }
      }
    }
  }

  if (!best) {
    // If we broke out of the multi-angle loop due to deadline before reaching cardinal 180°/90°/270°,
    // give the fast cardinal fallback one quick shot on this sheet before spilling to a new sheet!
    if (nestNow() > deadlineMs) {
      return tryPlaceFastFallback(prepared, sheet, sheetW, sheetH, effSpacing, effMargin, gravity);
    }
    return null;
  }
  return finalizePlacedItem(prepared, best.variant, best.x, best.y, false, -1);
}

function runSingleOrderingStrategy(
  strategyName: string,
  orderedJobs: readonly PreparedPart[],
  sheetW: number,
  sheetH: number,
  effSpacing: number,
  effMargin: number,
  gravity: NestGravity,
  allowPartInHole: boolean,
  quality: NestQuality,
  deadlineMs: number,
  shape?: SheetShape,
): StrategyResult {
  const sheets: SheetPlan[] = [];
  const unplaced: PreparedPart[] = [];
  let totalUsedArea = 0;
  let timedOut = false;

  for (const job of orderedJobs) {
    if (job.variants.length === 0) {
      unplaced.push(job);
      continue;
    }

    const overBudget = nestNow() > deadlineMs;
    if (overBudget) timedOut = true;

    let placedItem: PlacedItem | null = null;
    let placedSheetIdx = -1;

    if (overBudget) {
      // Fast fallback mode: check the LAST 2 open sheets (newest first!) so remaining parts pack densely
      // without EVER exploding into 1-part sheets!
      const startSheet = Math.max(0, sheets.length - 2);
      for (let sIdx = sheets.length - 1; sIdx >= startSheet; sIdx--) {
        const hit = tryPlaceFastFallback(job, sheets[sIdx], sheetW, sheetH, effSpacing, effMargin, gravity);
        if (hit) {
          placedItem = hit;
          placedSheetIdx = sIdx;
          break;
        }
      }
    } else {
      // Full First-Fit Decreasing with true-shape compaction across open sheets
      for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
        const hit = tryPlaceOnSheet(
          job,
          sheets[sIdx],
          sheetW,
          sheetH,
          effSpacing,
          effMargin,
          gravity,
          allowPartInHole,
          quality,
          deadlineMs,
        );
        if (hit) {
          placedItem = hit;
          placedSheetIdx = sIdx;
          break;
        }
        if (nestNow() > deadlineMs) {
          timedOut = true;
          // Still check the last open sheet with fast fallback before opening a fresh sheet!
          if (sIdx < sheets.length - 1) {
            const lastHit = tryPlaceFastFallback(job, sheets[sheets.length - 1], sheetW, sheetH, effSpacing, effMargin, gravity);
            if (lastHit) {
              placedItem = lastHit;
              placedSheetIdx = sheets.length - 1;
            }
          }
          break;
        }
      }
    }

    // Open at most ONE fresh sheet if no existing sheet could fit this part (a remnant is one physical piece)
    if (!placedItem && !(shape && sheets.length > 0)) {
      const fresh: SheetPlan = { items: [], usedArea: 0, maxUsedX: effMargin, maxUsedY: effMargin, shape };
      const hit = overBudget
        ? tryPlaceFastFallback(job, fresh, sheetW, sheetH, effSpacing, effMargin, gravity)
        : tryPlaceOnSheet(
            job,
            fresh,
            sheetW,
            sheetH,
            effSpacing,
            effMargin,
            gravity,
            allowPartInHole,
            quality,
            deadlineMs,
          );
      if (hit) {
        sheets.push(fresh);
        placedItem = hit;
        placedSheetIdx = sheets.length - 1;
      }
    }

    if (placedItem && placedSheetIdx >= 0) {
      const sh = sheets[placedSheetIdx];
      sh.items.push(placedItem);
      sh.usedArea += job.part.netArea;
      sh.maxUsedX = Math.max(sh.maxUsedX, placedItem.x + placedItem.variant.w + placedItem.variant.edgePad);
      sh.maxUsedY = Math.max(sh.maxUsedY, placedItem.y + placedItem.variant.h + placedItem.variant.edgePad);
      totalUsedArea += job.part.netArea;
    } else {
      unplaced.push(job);
    }
  }

  const sheetArea = Math.max(1e-12, shape ? shape.netArea : sheetW * sheetH);
  const totalSheetArea = Math.max(1e-12, sheets.length * sheetArea);
  const utilizationPct = sheets.length === 0 ? 0 : Number(((totalUsedArea / totalSheetArea) * 100).toFixed(2));
  const lastSheet = sheets[sheets.length - 1];
  const lastSheetBoundArea = lastSheet ? lastSheet.maxUsedX * lastSheet.maxUsedY : 0;

  return {
    strategyName,
    sheets,
    unplaced,
    totalUsedArea,
    lastSheetBoundArea,
    utilizationPct,
    timedOut,
  };
}

function isBetterStrategy(cand: StrategyResult, best: StrategyResult): boolean {
  const candOver100 = !Number.isFinite(cand.utilizationPct) || cand.utilizationPct > 100;
  const bestOver100 = !Number.isFinite(best.utilizationPct) || best.utilizationPct > 100;
  if (candOver100 !== bestOver100) return !candOver100;
  if (cand.unplaced.length !== best.unplaced.length) return cand.unplaced.length < best.unplaced.length;
  if (cand.sheets.length !== best.sheets.length) return cand.sheets.length < best.sheets.length;
  if (Math.abs(cand.lastSheetBoundArea - best.lastSheetBoundArea) > 1e-4) {
    return cand.lastSheetBoundArea < best.lastSheetBoundArea;
  }
  return cand.utilizationPct > best.utilizationPct;
}

/**
 * Guard against impossible >100% utilization (e.g., overlapping placements or double-counted area).
 * Exact 100.00% is valid (e.g., exact grid fill with zero gap/margin); anything above 100% throws.
 */
export function assertValidNestUtilization(
  sheets: ReadonlyArray<{ sheetIndex: number; utilizationPct: number }>,
  utilizationPct: number,
): void {
  for (const s of sheets) {
    if (!Number.isFinite(s.utilizationPct) || s.utilizationPct > 100) {
      throw new Error(
        `Nesting stopped: sheet ${s.sheetIndex + 1} utilization is ${Number.isFinite(s.utilizationPct) ? `${s.utilizationPct.toFixed(2)}%` : String(s.utilizationPct)} (exceeds 100%).`,
      );
    }
  }
  if (!Number.isFinite(utilizationPct) || utilizationPct > 100) {
    throw new Error(
      `Nesting stopped: utilization is ${Number.isFinite(utilizationPct) ? `${utilizationPct.toFixed(2)}%` : String(utilizationPct)} (exceeds 100%).`,
    );
  }
}

/**
 * Main True-Shape 2D Multi-Sheet Nesting Engine (FR-038).
 */
/** The clock of the nesting run in progress (see `NestOptions.clock`). Runs are synchronous, so one at a time. */
let nestNow: () => number = Date.now;

export function nestParts2D(
  doc: CadDocument,
  requestedIds: readonly string[],
  options: NestOptions,
): NestResult {
  const stock = options.sheetContour?.sourceEntityIds;
  const entityIds = nestSourceIds(doc, requestedIds, stock?.length ? new Set(stock) : undefined);
  const outerClock = nestNow;
  nestNow = options.clock ?? Date.now;
  try {
    if (options.materialGroups && options.materialGroups.length > 0 && !options.sheetContour) {
      return nestPartsByMaterialGroups(doc, entityIds, options);
    }
    return nestParts2DOnClock(doc, entityIds, options);
  } finally {
    nestNow = outerClock;
  }
}

function nestPartsByMaterialGroups(
  doc: CadDocument,
  entityIds: readonly string[],
  options: NestOptions,
): NestResult {
  const wallStartMs = Date.now();
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const minSheet = mmToDoc(1);
  const sheetW = Number.isFinite(options.sheetWidth) ? Math.max(minSheet, options.sheetWidth) : mmToDoc(1250);
  const sheetH = Number.isFinite(options.sheetHeight) ? Math.max(minSheet, options.sheetHeight) : mmToDoc(2500);
  const sheetGap = options.sheetGap ?? Math.max(mmToDoc(20), sheetW * 0.08);
  const rawOrigin = options.origin ?? options.originOffset;
  const baseOrigin: Point2D = {
    x: rawOrigin && Number.isFinite(rawOrigin.x) ? rawOrigin.x : 0,
    y: rawOrigin && Number.isFinite(rawOrigin.y) ? rawOrigin.y : 0,
  };

  const extraction = extractNestableParts(doc, entityIds, {
    groupHoles: options.groupHoles ?? true,
    attachMarkings: options.attachMarkings ?? true,
    autoChainOpenContours: options.autoChainOpenContours ?? true,
    chainTolerance: options.chainTolerance,
    resolveBlocks: options.resolveBlocks ?? true,
    excludeNonCuttingLayers: options.excludeNonCuttingLayers ?? false,
    layerChoices: options.layerChoices,
    undecidedLayers: options.undecidedLayers,
    legacyKerf: options.legacyKerf,
  });

  const qtyOfPart = (p: ExtractedNestPart): number => {
    const raw =
      options.quantities?.[p.id] ??
      (p.sourceEntityIds.length === 1 ? options.quantities?.[p.sourceEntityIds[0]] : undefined) ??
      1;
    return Number.isFinite(raw) ? Math.max(0, Math.min(NEST_MAX_PART_QTY, Math.floor(raw))) : 0;
  };

  // Partition parts strictly across material groups so no part can ever be nested or counted twice.
  const assignedPartIds = new Set<string>();
  const activeGroups: Array<{ name: string; partIdSet: Set<string> }> = [];
  for (const grp of options.materialGroups ?? []) {
    const set = new Set<string>();
    for (const pid of grp.partIds) {
      if (assignedPartIds.has(pid)) continue;
      const part = extraction.parts.find((p) => p.id === pid);
      if (part && qtyOfPart(part) > 0) {
        assignedPartIds.add(pid);
        set.add(pid);
      }
    }
    if (set.size > 0) activeGroups.push({ name: grp.name, partIdSet: set });
  }

  if (activeGroups.length === 0) {
    return nestParts2DOnClock(doc, entityIds, { ...options, materialGroups: undefined });
  }

  const sharedRun = createId();
  const perGroupBudget = Math.max(400, Math.floor((options.timeBudgetMs ?? 4500) / activeGroups.length));
  let cursorX = baseOrigin.x;
  let globalSheetIdx = 0;
  let globalPlaceIdx = 0;

  const allSheets: NestSheetSummary[] = [];
  const allPlacements: NestedPartPlacement[] = [];
  const allAdded: CadEntity[] = [];
  const allFrameIds: string[] = [];
  const allLabelIds: string[] = [];
  const allUnplacedIds: string[] = [];
  const allUnplacedReasons: Record<string, string> = {};
  const allGrainLocked: string[] = [];
  let totalUsedArea = 0;
  let totalLeftOut: NestLeftOut = NO_LEFT_OUT;
  let anyTimedOut = false;
  let anyFillCapped = false;
  let fillStopReason: NestFillStopReason | undefined;
  let fillAddedTotal = 0;
  let lastFillLimit: number | undefined;
  let lastFillBudget: number | undefined;
  let lastStrategy = '';
  let effSpacing = 0;
  let effMargin = 0;

  const layerMap = new Map(doc.layers.map((l) => [l.name.toLowerCase(), l]));
  const nextLayers = [...doc.layers];

  for (const grp of activeGroups) {
    const groupQuantities: Record<string, number> = {};
    for (const p of extraction.parts) {
      groupQuantities[p.id] = grp.partIdSet.has(p.id) ? qtyOfPart(p) : 0;
    }

    const sub = nestParts2DOnClock(doc, entityIds, {
      ...options,
      materialGroups: undefined,
      materialLabel: grp.name,
      quantities: groupQuantities,
      origin: { x: cursorX, y: baseOrigin.y },
      timeBudgetMs: perGroupBudget,
    });

    effSpacing = sub.effectiveSpacing;
    effMargin = sub.effectiveMargin;
    lastStrategy = sub.strategyUsed;
    if (sub.timedOut) anyTimedOut = true;
    if (sub.fillCapped) {
      anyFillCapped = true;
      fillStopReason = sub.fillStopReason;
    }
    if (sub.fillAdded) fillAddedTotal += sub.fillAdded;
    if (sub.fillLimit !== undefined) lastFillLimit = sub.fillLimit;
    if (sub.fillTimeBudgetMs !== undefined) lastFillBudget = sub.fillTimeBudgetMs;

    for (const l of sub.doc.layers) {
      if (!layerMap.has(l.name.toLowerCase())) {
        layerMap.set(l.name.toLowerCase(), l);
        nextLayers.push(l);
      }
    }

    const sheetOffset = globalSheetIdx;
    const placeOffset = globalPlaceIdx;
    const localSheetCount = sub.sheets.length;

    for (const sh of sub.sheets) {
      allSheets.push({
        ...sh,
        sheetIndex: sheetOffset + sh.sheetIndex,
        material: grp.name,
        materialSheetIndex: sh.sheetIndex,
        materialSheetCount: localSheetCount,
      });
      totalUsedArea += sh.usedArea;
    }

    for (const pl of sub.placements) {
      allPlacements.push({
        ...pl,
        sheetIndex: sheetOffset + pl.sheetIndex,
      });
    }

    for (const ent of sub.addedEntities) {
      if (ent.nestCopy) {
        allAdded.push({
          ...ent,
          nestCopy: {
            ...ent.nestCopy,
            run: sharedRun,
            material: grp.name,
            ...(typeof ent.nestCopy.sheet === 'number' ? { sheet: sheetOffset + ent.nestCopy.sheet } : {}),
            ...(typeof ent.nestCopy.place === 'number' ? { place: placeOffset + ent.nestCopy.place } : {}),
          },
        });
      } else {
        allAdded.push(ent);
      }
    }

    allFrameIds.push(...sub.frameEntityIds);
    allLabelIds.push(...sub.labelEntityIds);
    allUnplacedIds.push(...sub.unplacedIds);
    Object.assign(allUnplacedReasons, sub.unplacedReasons);
    if (sub.grainLockedPartIds) allGrainLocked.push(...sub.grainLockedPartIds);
    totalLeftOut = addLeftOut(totalLeftOut, sub.leftOut);

    globalSheetIdx += localSheetCount;
    globalPlaceIdx += sub.placements.length;
    if (sub.sheetsUsed > 0) {
      cursorX += sub.sheetsUsed * (sheetW + sheetGap) + sheetGap * 0.5;
    }
  }

  const sheetsUsed = allSheets.length;
  // Stamp the combined totalLeftOut onto every sheet frame/label of this shared run so inspectNestExport matches dialog leftOut.
  const allAddedSynced = allAdded.map((ent) =>
    ent.nestCopy?.role === 'sheet'
      ? { ...ent, nestCopy: { ...ent.nestCopy, left: totalLeftOut } }
      : ent,
  );
  const totalSheetArea = Math.max(1e-12, sheetsUsed * sheetW * sheetH);
  const utilizationPct = sheetsUsed === 0 ? 0 : Number(((totalUsedArea / totalSheetArea) * 100).toFixed(2));
  assertValidNestUtilization(allSheets, utilizationPct);
  const wastePct = sheetsUsed === 0 ? 0 : Number(Math.max(0, 100 - utilizationPct).toFixed(2));

  return {
    doc: { ...doc, layers: nextLayers, entities: [...doc.entities, ...allAddedSynced] },
    sheetsUsed,
    utilizationPct,
    wastePct,
    placedCount: allPlacements.length,
    unplacedIds: allUnplacedIds,
    unplacedReasons: allUnplacedReasons,
    ...(allGrainLocked.length > 0 ? { grainLockedPartIds: allGrainLocked } : {}),
    leftOut: totalLeftOut,
    placements: allPlacements,
    sheets: allSheets,
    addedEntities: allAddedSynced,
    frameEntityIds: allFrameIds,
    labelEntityIds: allLabelIds,
    effectiveSheetWidth: sheetW,
    effectiveSheetHeight: sheetH,
    effectiveSpacing: effSpacing,
    effectiveMargin: effMargin,
    extractedParts: extraction.parts,
    skippedEntities: extraction.skipped,
    doubtfulLayers: extraction.doubtfulLayers ?? [],
    strategyUsed: lastStrategy,
    timedOut: anyTimedOut,
    ...(anyFillCapped ? { fillCapped: true, fillStopReason } : {}),
    ...(fillAddedTotal > 0 ? { fillAdded: fillAddedTotal } : {}),
    ...(lastFillLimit !== undefined ? { fillLimit: lastFillLimit } : {}),
    ...(lastFillBudget !== undefined ? { fillTimeBudgetMs: lastFillBudget } : {}),
    durationMs: Date.now() - wallStartMs,
  };
}

function nestParts2DOnClock(
  doc: CadDocument,
  entityIds: readonly string[],
  options: NestOptions,
): NestResult {
  const wallStartMs = Date.now();
  const startMs = nestNow();
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const minSheet = mmToDoc(1);

  const remnantFrame = prepareRemnantFrame(options.sheetContour);
  const sheetW = remnantFrame
    ? remnantFrame.width
    : Number.isFinite(options.sheetWidth) ? Math.max(minSheet, options.sheetWidth) : mmToDoc(1250);
  const sheetH = remnantFrame
    ? remnantFrame.height
    : Number.isFinite(options.sheetHeight) ? Math.max(minSheet, options.sheetHeight) : mmToDoc(2500);
  const defaultSpacing = mmToDoc(5);
  const baseSpacing = Number.isFinite(options.spacing ?? defaultSpacing)
    ? Math.max(0, options.spacing ?? defaultSpacing)
    : defaultSpacing;
  const kerfAllowance = Number.isFinite(options.kerfAllowance ?? 0) ? Math.max(0, options.kerfAllowance ?? 0) : 0;
  const effSpacing = baseSpacing + kerfAllowance;
  const effMargin =
    options.sheetMargin !== undefined && Number.isFinite(options.sheetMargin)
      ? Math.max(0, options.sheetMargin)
      : effSpacing;

  const rotations = options.allowedRotationsDeg?.length ? options.allowedRotationsDeg : [0, 90, 180, 270];
  const sheetGap = options.sheetGap ?? Math.max(mmToDoc(20), sheetW * 0.08);
  const rawOrigin = remnantFrame ? remnantFrame.origin : options.origin ?? options.originOffset;
  const origin: Point2D = {
    x: rawOrigin && Number.isFinite(rawOrigin.x) ? rawOrigin.x : 0,
    y: rawOrigin && Number.isFinite(rawOrigin.y) ? rawOrigin.y : 0,
  };
  const sheetShape = remnantFrame ? buildSheetShape(remnantFrame, effMargin) : undefined;
  const quality: NestQuality = options.quality ?? 'balanced';
  const gravity: NestGravity = options.gravity ?? 'bottom-left';
  const allowPartInHole = options.allowPartInHole ?? true;
  const timeBudgetMs = Math.max(200, options.timeBudgetMs ?? 4500);
  const deadlineMs = startMs + timeBudgetMs;

  const extraction = extractNestableParts(doc, entityIds, {
    groupHoles: options.groupHoles ?? true,
    attachMarkings: options.attachMarkings ?? true,
    autoChainOpenContours: options.autoChainOpenContours ?? true,
    chainTolerance: options.chainTolerance,
    resolveBlocks: options.resolveBlocks ?? true,
    excludeNonCuttingLayers: options.excludeNonCuttingLayers ?? false,
    layerChoices: options.layerChoices,
    undecidedLayers: options.undecidedLayers,
    legacyKerf: options.legacyKerf,
  });

  const jobs: PreparedPart[] = [];
  const preparedByPartId = new Map<string, PreparedPart>();

  const grainLocked = new Set<string>();
  for (const part of extraction.parts) {
    const ownRots =
      options.partRotationsDeg?.[part.id] ??
      (part.sourceEntityIds.length === 1 ? options.partRotationsDeg?.[part.sourceEntityIds[0]] : undefined);
    // A fixed grain lies parallel to the sheet's grain; the user's own rotation for that row still wins.
    const grain = ownRots ? undefined : nestPartGrainDeg(part);
    if (grain !== undefined) grainLocked.add(part.id);
    const partRots = ownRots ?? (grain !== undefined ? grainRotationsDeg(grain, options.sheetGrain) : rotations);

    const variants = buildRotatedVariants(part, partRots, sheetW, sheetH, effMargin);
    const prepared: PreparedPart = {
      part,
      variants,
      maxDim: Math.max(part.width, part.height),
      perimeter: polygonPerimeter(part.outerPolygon),
    };
    preparedByPartId.set(part.id, prepared);

    const rawQty =
      options.quantities?.[part.id] ??
      (part.sourceEntityIds.length === 1 ? options.quantities?.[part.sourceEntityIds[0]] : undefined) ??
      1;
    if (Number.isFinite(rawQty) && rawQty <= 0) continue;
    const qty = Math.min(NEST_MAX_PART_QTY, Math.max(1, Math.floor(Number.isFinite(rawQty) ? rawQty : 1)));
    for (let q = 0; q < qty; q++) jobs.push(prepared);
  }

  const strategies: Array<{ name: string; order: PreparedPart[]; grav: NestGravity }> = [
    { name: 'area-desc', order: [...jobs].sort((a, b) => b.part.grossArea - a.part.grossArea), grav: gravity },
  ];

  if (quality !== 'fast' && jobs.length > 1) {
    strategies.push(
      { name: 'max-dim-desc', order: [...jobs].sort((a, b) => b.maxDim - a.maxDim || b.part.grossArea - a.part.grossArea), grav: gravity },
      { name: 'height-desc', order: [...jobs].sort((a, b) => b.part.height - a.part.height || b.part.width - a.part.width), grav: gravity },
      { name: 'width-desc', order: [...jobs].sort((a, b) => b.part.width - a.part.width || b.part.height - a.part.height), grav: gravity },
    );
  }
  if (quality === 'high' && jobs.length > 1) {
    const altGrav: NestGravity = gravity === 'bottom-left' ? 'left-bottom' : 'bottom-left';
    strategies.push(
      { name: 'perimeter-desc', order: [...jobs].sort((a, b) => b.perimeter - a.perimeter), grav: gravity },
      { name: `area-desc-${altGrav}`, order: [...jobs].sort((a, b) => b.part.grossArea - a.part.grossArea), grav: altGrav },
    );
  }

  let bestResult: StrategyResult | null = null;
  let anyTimedOut = false;

  for (let si = 0; si < strategies.length; si++) {
    if (si > 0 && nestNow() > deadlineMs) {
      anyTimedOut = true;
      break;
    }
    const strat = strategies[si];
    const res = runSingleOrderingStrategy(
      strat.name,
      strat.order,
      sheetW,
      sheetH,
      effSpacing,
      effMargin,
      strat.grav,
      allowPartInHole,
      quality,
      deadlineMs,
      sheetShape,
    );
    if (res.timedOut) anyTimedOut = true;
    if (!bestResult || isBetterStrategy(res, bestResult)) {
      bestResult = res;
    }
    if (jobs.length <= 1) break;
  }

  const finalPlan: StrategyResult = bestResult ?? {
    strategyName: 'empty',
    sheets: [],
    unplaced: [],
    totalUsedArea: 0,
    lastSheetBoundArea: 0,
    utilizationPct: 0,
    timedOut: false,
  };

  // Optional Fill Sheet mode with explicit cap & stop-reason disclosure
  let fillCapped: boolean | undefined;
  let fillStopReason: NestFillStopReason | undefined;
  let fillAdded: number | undefined;
  let fillLimit: number | undefined;
  let fillBudgetMs: number | undefined;

  if (options.fillSheet && extraction.parts.length > 0) {
    const fillCandidates = [...preparedByPartId.values()]
      .filter((p) => {
        const rawQty =
          options.quantities?.[p.part.id] ??
          (p.part.sourceEntityIds.length === 1 ? options.quantities?.[p.part.sourceEntityIds[0]] : undefined) ??
          1;
        return p.variants.length > 0 && (!Number.isFinite(rawQty) || rawQty > 0);
      })
      .sort((a, b) => b.part.grossArea - a.part.grossArea);

    if (fillCandidates.length > 0) {
      if (finalPlan.sheets.length === 0) {
        finalPlan.sheets.push({ items: [], usedArea: 0, maxUsedX: effMargin, maxUsedY: effMargin, shape: sheetShape });
      }
      // No placement can overlap another, so the free area divided by the smallest part's area is a count the fill can
      // never exceed. Reaching it means the sheet is full, not that a limit cut the fill short.
      const minPartArea = Math.min(...fillCandidates.map((c) => c.part.netArea));
      const usableSheetArea = sheetShape
        ? sheetShape.netArea
        : Math.max(0, sheetW - 2 * effMargin) * Math.max(0, sheetH - 2 * effMargin);
      let freeArea = 0;
      for (const sh of finalPlan.sheets) freeArea += Math.max(0, usableSheetArea - sh.usedArea);
      const areaBound =
        minPartArea > 1e-9 ? Math.floor(freeArea / minPartArea + 1e-9) : Number.POSITIVE_INFINITY;
      const explicitLimit =
        options.maxFillCopies !== undefined && Number.isFinite(options.maxFillCopies)
          ? Math.max(1, Math.min(NEST_FILL_MAX_LIMIT, Math.floor(options.maxFillCopies)))
          : undefined;
      const copyLimit = explicitLimit ?? NEST_FILL_DEFAULT_LIMIT;
      const maxFillCopies = Math.min(copyLimit, areaBound);
      fillLimit = copyLimit;
      const fillStartMs = nestNow();
      fillBudgetMs = Math.max(200, options.fillTimeBudgetMs ?? timeBudgetMs);
      const fillDeadlineMs = Math.max(deadlineMs, fillStartMs + fillBudgetMs);
      let added = 0;

      // One pass adds copies to one sheet until nothing more fits, the copy limit is reached or time runs out.
      type FillPlacer = (cand: PreparedPart, sheet: SheetPlan, placedSoFar: number) => PlacedItem | null;
      // Parts fill the sheet from the gravity side, so a pass can be compared with the best earlier pass of the same
      // gravity by how many parts each has within the same filled depth. A pass far behind there is dropped instead of
      // using up the time; passes that went on to win were never more than about 7 % behind.
      const FILL_PASS_BEHIND_RATIO = 0.85;
      const depthOf = (it: PlacedItem, grav: NestGravity) =>
        grav === 'left-bottom' ? it.x + it.variant.w + it.variant.edgePad : it.y + it.variant.h + it.variant.edgePad;
      const sortedDepths = (sheet: SheetPlan, grav: NestGravity) =>
        sheet.items.map((it) => depthOf(it, grav)).sort((a, b) => a - b);
      const countWithin = (depths: number[], limitDepth: number) => {
        let lo = 0;
        let hi = depths.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (depths[mid] <= limitDepth + 1e-9) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      const runFillPass = (
        sheet: SheetPlan,
        limit: number,
        place: FillPlacer,
        grav: NestGravity,
        rivalDepths?: number[],
      ): { added: number; timedOut: boolean } => {
        let passAdded = 0;
        let rrIdx = 0;
        let consecutiveMisses = 0;
        while (passAdded < limit && consecutiveMisses < fillCandidates.length) {
          if (nestNow() > fillDeadlineMs) return { added: passAdded, timedOut: true };
          const cand = fillCandidates[rrIdx % fillCandidates.length];
          rrIdx++;
          const hit = place(cand, sheet, passAdded);
          if (hit) {
            sheet.items.push(hit);
            sheet.usedArea += cand.part.netArea;
            sheet.maxUsedX = Math.max(sheet.maxUsedX, hit.x + hit.variant.w + hit.variant.edgePad);
            sheet.maxUsedY = Math.max(sheet.maxUsedY, hit.y + hit.variant.h + hit.variant.edgePad);
            passAdded++;
            consecutiveMisses = 0;
            if (rivalDepths && passAdded % 64 === 0 && passAdded >= 256) {
              const rival = countWithin(rivalDepths, grav === 'left-bottom' ? sheet.maxUsedX : sheet.maxUsedY);
              if (sheet.items.length < rival * FILL_PASS_BEHIND_RATIO) return { added: passAdded, timedOut: false };
            }
          } else {
            if (nestNow() > fillDeadlineMs) return { added: passAdded, timedOut: true };
            consecutiveMisses++;
          }
        }
        return { added: passAdded, timedOut: false };
      };
      const cloneSheet = (sheet: SheetPlan): SheetPlan => ({ ...sheet, items: [...sheet.items], grid: undefined });
      // The row pass keeps each part's rotation and packs it in tidy rows, which is what fills a sheet with identical
      // rectangles or squares. The search pass interlocks irregular parts. Each quality runs every pass of the level
      // below plus its own, and the fullest result is kept, so High never places fewer parts than Balanced or Fast.
      const passesFor = (w: number, h: number): Array<{ grav: NestGravity; place: FillPlacer }> => {
        const rowPlacer =
          (grav: NestGravity): FillPlacer =>
          (cand, sheet) =>
            tryPlaceFastFallback(cand, sheet, w, h, effSpacing, effMargin, grav);
        const searchPlacer =
          (grav: NestGravity, startQuality: NestQuality): FillPlacer =>
          (cand, sheet, placedSoFar) =>
            tryPlaceOnSheet(
              cand,
              sheet,
              w,
              h,
              effSpacing,
              effMargin,
              grav,
              allowPartInHole,
              placedSoFar >= 24 ? 'fast' : startQuality,
              fillDeadlineMs,
              FILL_SEED_WINDOW,
            );
        const altGravity: NestGravity = gravity === 'bottom-left' ? 'left-bottom' : 'bottom-left';
        const passes: Array<{ grav: NestGravity; place: FillPlacer }> = [
          { grav: gravity, place: rowPlacer(gravity) },
          { grav: gravity, place: searchPlacer(gravity, 'fast') },
        ];
        if (quality !== 'fast') passes.push({ grav: gravity, place: searchPlacer(gravity, 'balanced') });
        if (quality === 'high') {
          passes.push(
            { grav: altGravity, place: rowPlacer(altGravity) },
            { grav: altGravity, place: searchPlacer(altGravity, 'balanced') },
          );
        }
        return passes;
      };

      // The same steel sheet gives the same count whether it is entered as 2500 × 1250 or 1250 × 2500: the passes
      // also run on the sheet turned a quarter (parts already on it turned with it), and the result is turned back.
      // Turning keeps every gap and margin. It needs a quarter-turned variant of every part, so a sheet with a part
      // locked to 0° or 180° is only filled as entered.
      const quarterTurn = (q: Point2D, dir: 1 | -1) => (dir === 1 ? pt(-q.y, q.x) : pt(q.y, -q.x));
      const pointKey = (pts: readonly Point2D[], tol: number) =>
        pts
          .map((q) => `${Math.round(q.x / tol)},${Math.round(q.y / tol)}`)
          .sort()
          .join(';');
      const turnedCache: Record<1 | -1, Map<RotVariant, RotVariant | null>> = { 1: new Map(), [-1]: new Map() };
      // The part's own variant that equals `v` turned a quarter (outline and holes, normalised like every variant).
      const turnedVariant = (prepared: PreparedPart, v: RotVariant, dir: 1 | -1): RotVariant | null => {
        const cache = turnedCache[dir];
        const hit = cache.get(v);
        if (hit !== undefined) return hit;
        let found: RotVariant | null = null;
        if (v.localCircle && v.holeMetas.length === 0) {
          found = v;
        } else {
          const tol = Math.max(1e-4, Math.max(v.w, v.h) * 1e-5);
          const outer = v.outerMeta.pts.map((q) => quarterTurn(q, dir));
          const box = bboxFromPoints(outer);
          const norm = (pts: readonly Point2D[]) => pts.map((q) => pt(q.x - box.minX, q.y - box.minY));
          const wantOuter = pointKey(norm(outer), tol);
          const holesKey = (holes: readonly (readonly Point2D[])[]) => holes.map((h) => pointKey(h, tol)).sort().join('|');
          const wantHoles = holesKey(v.holeMetas.map((hm) => norm(hm.pts.map((q) => quarterTurn(q, dir)))));
          found =
            prepared.variants.find(
              (cand) =>
                Math.abs(cand.w - v.h) <= tol &&
                Math.abs(cand.h - v.w) <= tol &&
                cand.holeMetas.length === v.holeMetas.length &&
                pointKey(cand.outerMeta.pts, tol) === wantOuter &&
                holesKey(cand.holeMetas.map((hm) => hm.pts)) === wantHoles,
            ) ?? null;
        }
        cache.set(v, found);
        return found;
      };
      // dir 1 maps a sheet of width w and height h onto one of width h and height w; dir -1 maps it back.
      const turnSheet = (sheet: SheetPlan, w: number, h: number, dir: 1 | -1): SheetPlan | null => {
        const items: PlacedItem[] = [];
        let maxUsedX = effMargin;
        let maxUsedY = effMargin;
        for (const it of sheet.items) {
          const v = turnedVariant(it.prepared, it.variant, dir);
          if (!v) return null;
          const x = dir === 1 ? h - it.y - it.variant.h : it.y;
          const y = dir === 1 ? it.x : w - it.x - it.variant.w;
          const placed = finalizePlacedItem(it.prepared, v, x, y, it.nestedInHole, it.hostItemIndex);
          items.push(placed);
          maxUsedX = Math.max(maxUsedX, x + v.w + v.edgePad);
          maxUsedY = Math.max(maxUsedY, y + v.h + v.edgePad);
        }
        return { items, usedArea: sheet.usedArea, maxUsedX, maxUsedY, shape: sheet.shape };
      };
      const canTurnCandidates = () =>
        fillCandidates.every((c) => c.variants.every((v) => turnedVariant(c, v, 1) && turnedVariant(c, v, -1)));
      // A one-sheet job is laid out afresh on the turned sheet with the strategy that won, so the turned fill solves
      // exactly the problem the same sheet entered the other way round would solve. Other sheets turn rigidly.
      const freshTurnedStart = (): SheetPlan | null => {
        if (finalPlan.sheets.length !== 1 || sheetShape) return null;
        if (finalPlan.sheets[0].items.length === 0) {
          return { items: [], usedArea: 0, maxUsedX: effMargin, maxUsedY: effMargin, shape: undefined };
        }
        const strat = strategies.find((st) => st.name === finalPlan.strategyName);
        if (!strat) return null;
        const res = runSingleOrderingStrategy(
          strat.name,
          strat.order,
          sheetH,
          sheetW,
          effSpacing,
          effMargin,
          strat.grav,
          allowPartInHole,
          quality,
          fillDeadlineMs,
        );
        return res.sheets.length === 1 && res.unplaced.length === finalPlan.unplaced.length ? res.sheets[0] : null;
      };

      // Fill every active sheet with remaining space (Sheet 1 on single-sheet jobs, plus any leftover space on later sheets)
      for (let si = 0; si < finalPlan.sheets.length && added < maxFillCopies; si++) {
        const original = finalPlan.sheets[si];
        const limit = maxFillCopies - added;
        let best: { sheet: SheetPlan; added: number; timedOut: boolean } | null = null;
        const turned =
          !sheetShape && canTurnCandidates()
            ? (si === 0 ? freshTurnedStart() : null) ?? turnSheet(original, sheetW, sheetH, 1)
            : null;
        const layouts: Array<{ start: SheetPlan; w: number; h: number; turned: boolean }> = [
          { start: original, w: sheetW, h: sheetH, turned: false },
        ];
        if (turned) layouts.push({ start: turned, w: sheetH, h: sheetW, turned: true });
        let outOfTime = false;
        for (const layout of layouts) {
          // The fullest earlier pass per gravity, as sorted fill depths, for dropping a pass that falls far behind.
          const rivals = new Map<NestGravity, { added: number; depths: number[] }>();
          for (const { grav, place } of passesFor(layout.w, layout.h)) {
            const trial = cloneSheet(layout.start);
            const rival = rivals.get(grav);
            const pass = runFillPass(trial, limit, place, grav, rival?.depths);
            if (!rival || pass.added > rival.added) rivals.set(grav, { added: pass.added, depths: sortedDepths(trial, grav) });
            if (!best || pass.added > best.added) {
              const back = layout.turned ? turnSheet(trial, layout.w, layout.h, -1) : trial;
              if (back) best = { sheet: back, added: pass.added, timedOut: pass.timedOut };
            }
            // Nothing can beat a pass that used up the whole copy limit, and no later pass has time left.
            if (pass.timedOut) outOfTime = true;
            if (outOfTime || (best && best.added >= limit)) break;
          }
          if (outOfTime || (best && best.added >= limit)) break;
        }
        if (best) {
          finalPlan.totalUsedArea += best.sheet.usedArea - original.usedArea;
          finalPlan.sheets[si] = best.sheet;
          added += best.added;
        }
        // Only a cut-short result means there may be room left; an extra pass that ran out of time behind a
        // finished, fuller pass does not.
        if (best?.timedOut) {
          anyTimedOut = true;
          fillCapped = true;
          fillStopReason = 'time-budget';
          break;
        }
      }

      if (!fillStopReason) {
        if (added >= copyLimit && copyLimit < areaBound) {
          fillCapped = true;
          fillStopReason = 'max-copies';
        } else {
          fillCapped = false;
          fillStopReason = 'sheet-full';
        }
      }
      fillAdded = added;
      while (finalPlan.sheets.length > 0 && finalPlan.sheets[finalPlan.sheets.length - 1].items.length === 0) {
        finalPlan.sheets.pop();
      }
    }
  }

  // Emit exact CAD entities, sheet frames, optional labels, and structured summaries
  const base = makeBaseProps(doc);
  // One tag per run: an export can tell the packed copies (and their originals) from the rest of the drawing.
  const nestRun = createId();
  // Objects on a part that are neither cut nor carried as marking (notes, centre lines, dimensions, text on a cutting
  // layer) are left out: count them per layer for every copy placed, so Nesting Studio can name them.
  const marks = marksOnParts(doc, extraction.parts, extraction.omittedKerfIds);
  const byLayerAll: NonNullable<NestLeftOut['byLayer']> = [];
  const sheetMarks = finalPlan.sheets.map((sh) => {
    let texts = 0;
    let lines = 0;
    let other = 0;
    const byLayer: NonNullable<NestLeftOut['byLayer']> = [];
    for (const item of sh.items) {
      const m = marks.get(item.prepared.part.id);
      if (m) {
        texts += m.texts;
        lines += m.lines;
        other += m.other;
        addLeftOutLayers(byLayer, m.byLayer.map((l) => ({ ...l, layer: nestLayerName(l.layer) })));
      }
    }
    addLeftOutLayers(byLayerAll, byLayer);
    return { texts, lines, other, byLayer };
  });
  const leftOut: NestLeftOut = {
    unplaced: finalPlan.unplaced.length,
    texts: sheetMarks.reduce((a, m) => a + m.texts, 0),
    lines: sheetMarks.reduce((a, m) => a + m.lines, 0),
    other: sheetMarks.reduce((a, m) => a + m.other, 0),
    byLayer: byLayerAll,
  };
  const sheetTag: NestCopyTag = { run: nestRun, role: 'sheet', left: leftOut };
  const placements: NestedPartPlacement[] = [];
  const placedEntities: CadEntity[] = [];
  const frames: CadEntity[] = [];
  const labels: CadEntity[] = [];
  const sheetSummaries: NestSheetSummary[] = [];
  const sheetArea = Math.max(1e-12, sheetShape ? sheetShape.netArea : sheetW * sheetH);
  const dimPrec = doc.settings.units === 'm' || doc.settings.units === 'ft' ? 3 : doc.settings.units === 'in' ? 2 : 1;

  const partOrderById = new Map<string, number>();
  extraction.parts.forEach((p, idx) => partOrderById.set(p.id, idx));

  const sheetLang: AppLanguage = options.lang ?? 'en';
  const nameOverrides = options.partNameOverrides;
  const effectiveLabel = (p: ExtractedNestPart): string => {
    const ov = nameOverrides?.[p.id]?.trim();
    if (ov) return ov;
    if (p.partName) return p.partName;
    if (sheetLang === 'en') return p.label;
    return p.label.replace(/^(Part|Disc|Ellipse|Spline|Contour|Block) #/, (_m, kind: string) => `${trUi(kind, sheetLang, 'nestPart')} #`);
  };

  for (let sIdx = 0; sIdx < finalPlan.sheets.length; sIdx++) {
    const sh = finalPlan.sheets[sIdx];
    const ox = origin.x + sIdx * (sheetW + sheetGap);
    const oy = origin.y;
    const shUtil = Number(((sh.usedArea / sheetArea) * 100).toFixed(2));
    // Frames and labels name their sheet, so an export finds the sheet's corner where the frame is now.
    const frameTag: NestCopyTag = { ...sheetTag, sheet: sIdx };

    const shPartCounts = new Map<string, NestSheetPartCount>();
    for (const item of sh.items) {
      const p = item.prepared.part;
      const existing = shPartCounts.get(p.id);
      if (existing) {
        existing.count++;
      } else {
        shPartCounts.set(p.id, {
          partId: p.id,
          label: effectiveLabel(p),
          width: p.cutSize?.width ?? p.width,
          height: p.cutSize?.height ?? p.height,
          count: 1,
          ...(nestPartKerf(p) !== undefined ? { kerf: nestPartKerf(p) } : {}),
        });
      }
    }
    const shParts = [...shPartCounts.values()].sort(
      (a, b) => (partOrderById.get(a.partId) ?? 999999) - (partOrderById.get(b.partId) ?? 999999),
    );

    sheetSummaries.push({
      sheetIndex: sIdx,
      ...(options.materialLabel
        ? { material: options.materialLabel, materialSheetIndex: sIdx, materialSheetCount: finalPlan.sheets.length }
        : {}),
      originX: ox,
      originY: oy,
      width: sheetW,
      height: sheetH,
      placedCount: sh.items.length,
      parts: shParts,
      usedArea: sh.usedArea,
      utilizationPct: shUtil,
      wastePct: Number(Math.max(0, 100 - shUtil).toFixed(2)),
      textsLeft: sheetMarks[sIdx].texts,
      linesLeft: sheetMarks[sIdx].lines,
      otherLeft: sheetMarks[sIdx].other,
      leftByLayer: sheetMarks[sIdx].byLayer,
    });

    // A remnant needs no frame: its own outline in the drawing is the sheet boundary.
    if ((options.drawSheetFrames ?? true) && !sheetShape) {
      frames.push({
        ...base,
        id: createId(),
        nestCopy: options.materialLabel ? { ...frameTag, material: options.materialLabel } : frameTag,
        layer: 'DEFPOINTS',
        color: '#64748b',
        linetype: 'DASHED',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: ox, y: oy },
          { x: ox + sheetW, y: oy },
          { x: ox + sheetW, y: oy + sheetH },
          { x: ox, y: oy + sheetH },
        ],
      });
    }

    if (options.drawSheetLabels) {
      const titleLayout = layoutNestSheetTitle({
        sheet: {
          sheetIndex: sIdx,
          ...(options.materialLabel ? { material: options.materialLabel, materialSheetIndex: sIdx } : {}),
          width: sheetW,
          height: sheetH,
          placedCount: sh.items.length,
          utilizationPct: shUtil,
        },
        units: doc.settings.units,
        dimPrec,
        remnant: Boolean(sheetShape),
        parts: shParts,
        lang: sheetLang,
      });
      const labelEnt: TextEntity = {
        ...base,
        id: createId(),
        nestCopy: options.materialLabel ? { ...frameTag, material: options.materialLabel } : frameTag,
        layer: 'DEFPOINTS',
        color: '#94a3b8',
        type: 'text',
        position: { x: ox, y: oy + sheetH + titleLayout.yOffset },
        text: titleLayout.text,
        height: titleLayout.height,
        rotation: 0,
        align: 'left',
      };
      labels.push(labelEnt);
    }

    for (const item of sh.items) {
      const shiftX = item.variant.normShiftX + item.x + ox;
      const shiftY = item.variant.normShiftY + item.y + oy;
      const emittedIds: string[] = [];
      const customPartName = nameOverrides?.[item.prepared.part.id]?.trim() || item.prepared.part.partName;
      const partTag: NestCopyTag = {
        run: nestRun,
        role: 'part',
        sourceIds: item.prepared.part.sourceEntityIds,
        place: placements.length,
        sheet: sIdx,
        // Keep generated labels language-neutral until the sheet is printed.
        partName: customPartName || item.prepared.part.label,
        ...(customPartName ? { customPartName: true } : {}),
        ...(options.materialLabel ? { material: options.materialLabel } : {}),
        // The sheet's corner and size: CNC / CAM Studio zeroes each sheet's file there (cam-plader-nulpunkt-01).
        sheetBox: { x: ox, y: oy, w: sheetW, h: sheetH },
        ...(options.sheetContour?.sourceEntityIds && { remnantIds: options.sheetContour.sourceEntityIds }),
      };

      for (const ent of item.prepared.part.outerEntities) {
        const transformed = transformEntityForPlacement(
          ent,
          item.variant.rotCenter,
          item.variant.rad,
          shiftX,
          shiftY,
          options.outputLayer,
        );
        const tagged: CadEntity = transformed.type === 'polyline'
          ? { ...transformed, nestedOutput: true, nestCopy: partTag }
          : { ...transformed, nestCopy: partTag };
        placedEntities.push(tagged);
        emittedIds.push(tagged.id);
      }

      // Marking keeps its own layer (never the dedicated cutting layer) and is tagged so nothing ever cuts it.
      const markTag: NestCopyTag = { ...partTag, mark: true };
      const previewMarks: Point2D[][] = [];
      for (const ent of item.prepared.part.markingEntities ?? []) {
        const transformed = transformEntityForPlacement(ent, item.variant.rotCenter, item.variant.rad, shiftX, shiftY);
        const strokes =
          options.markTextAs === 'strokes' && (transformed.type === 'text' || transformed.type === 'mtext')
            ? explodeTextToPolylines(transformed, doc)
            : [];
        // A text whose letters have no stroke font stays a text.
        for (const out of strokes.length > 0 ? strokes : [transformed]) {
          const tagged: CadEntity = out.type === 'polyline' ? { ...out, nestedOutput: true, nestCopy: markTag } : { ...out, nestCopy: markTag };
          placedEntities.push(tagged);
          emittedIds.push(tagged.id);
          const path = markPreviewPath(tagged, doc, ox, oy);
          if (path) previewMarks.push(path);
        }
      }

      for (const hole of item.prepared.part.holes) {
        for (const hEnt of hole.entities) {
          const transformed = transformEntityForPlacement(
            hEnt,
            item.variant.rotCenter,
            item.variant.rad,
            shiftX,
            shiftY,
            options.outputLayer,
          );
          const tagged: CadEntity = transformed.type === 'polyline'
            ? { ...transformed, nestedOutput: true, nestCopy: partTag }
            : { ...transformed, nestCopy: partTag };
          placedEntities.push(tagged);
          emittedIds.push(tagged.id);
        }
      }

      placements.push({
        sourceId: item.prepared.part.sourceEntityIds[0] ?? item.prepared.part.id,
        partId: item.prepared.part.id,
        partLabel: item.prepared.part.label,
        placedEntityId: emittedIds[0] ?? createId(),
        placedEntityIds: emittedIds,
        sheetIndex: sIdx,
        x: item.x + ox,
        y: item.y + oy,
        localX: item.x,
        localY: item.y,
        width: item.variant.w,
        height: item.variant.h,
        rotationDeg: item.variant.deg,
        nestedInHole: item.nestedInHole || undefined,
        previewOuter: item.outerMeta.pts,
        previewHoles: item.holeMetas.map((hm) => hm.pts),
        ...(previewMarks.length > 0 ? { previewMarks } : {}),
      });
    }
  }

  const unplacedIds: string[] = [];
  const unplacedReasons: Record<string, string> = {};
  const usableW = Math.max(0, sheetW - effMargin * 2);
  const usableH = Math.max(0, sheetH - effMargin * 2);

  for (const up of finalPlan.unplaced) {
    const sid = up.part.sourceEntityIds[0] ?? up.part.id;
    unplacedIds.push(sid);
    unplacedReasons[up.part.id] = sheetShape
      ? up.variants.length === 0
        ? `Larger than the remnant inside its margin (${usableW.toFixed(dimPrec)}×${usableH.toFixed(dimPrec)} ${doc.settings.units} at most)`
        : 'Does not fit in the space left on the remnant (outline, cut-outs and margin)'
      : up.variants.length === 0
        ? grainLocked.has(up.part.id) && Math.max(up.part.width, up.part.height) <= Math.max(usableW, usableH)
          ? `Fixed grain: does not fit with the grain along the sheet's grain, and it is not turned (${usableW.toFixed(dimPrec)}×${usableH.toFixed(dimPrec)} ${doc.settings.units})`
          : `Exceeds usable sheet area (${usableW.toFixed(dimPrec)}×${usableH.toFixed(dimPrec)} ${doc.settings.units})`
        : 'Could not find a valid placement on the sheet';
  }

  const sheetsUsed = finalPlan.sheets.length;
  const totalSheetArea = Math.max(1e-12, sheetsUsed * sheetArea);
  const utilizationPct = sheetsUsed === 0 ? 0 : Number(((finalPlan.totalUsedArea / totalSheetArea) * 100).toFixed(2));
  assertValidNestUtilization(sheetSummaries, utilizationPct);
  const wastePct = sheetsUsed === 0 ? 0 : Number(Math.max(0, 100 - utilizationPct).toFixed(2));
  const addedEntities = [...frames, ...labels, ...placedEntities];

  let nextLayers = doc.layers;
  // Sheet frames and labels go on DEFPOINTS (never printed). An opened file may not have that layer (gns-lag-blokke-01).
  if ([...frames, ...labels].some((e) => e.layer === 'DEFPOINTS') && !doc.layers.some((l) => l.name.toUpperCase() === 'DEFPOINTS')) {
    nextLayers = [
      ...nextLayers,
      { name: 'DEFPOINTS', color: '#64748b', linetype: 'CONTINUOUS', lineweight: 0.13, visible: true, frozen: false, locked: false, printable: false },
    ];
  }
  if (options.outputLayer && options.outputLayer.trim()) {
    const layerName = options.outputLayer.trim();
    if (!nextLayers.some((l) => l.name.toLowerCase() === layerName.toLowerCase())) {
      nextLayers = [
        ...nextLayers,
        {
          name: layerName,
          color: '#38bdf8',
          visible: true,
          locked: false,
          frozen: false,
          linetype: 'CONTINUOUS',
          lineweight: 0.25,
          printable: true,
        },
      ];
    }
  }

  return {
    doc: { ...doc, layers: nextLayers, entities: [...doc.entities, ...addedEntities] },
    sheetsUsed,
    utilizationPct,
    wastePct,
    placedCount: placements.length,
    unplacedIds,
    unplacedReasons,
    ...(grainLocked.size > 0 ? { grainLockedPartIds: [...grainLocked] } : {}),
    leftOut,
    placements,
    sheets: sheetSummaries,
    addedEntities,
    frameEntityIds: frames.map((f) => f.id),
    labelEntityIds: labels.map((l) => l.id),
    effectiveSheetWidth: sheetW,
    effectiveSheetHeight: sheetH,
    effectiveSpacing: effSpacing,
    effectiveMargin: effMargin,
    extractedParts: extraction.parts,
    skippedEntities: extraction.skipped,
    doubtfulLayers: extraction.doubtfulLayers ?? [],
    strategyUsed: finalPlan.strategyName,
    timedOut: anyTimedOut,
    fillCapped,
    fillStopReason,
    fillAdded,
    fillLimit,
    fillTimeBudgetMs: fillBudgetMs,
    durationMs: Date.now() - wallStartMs,
    remnant: remnantFrame && sheetShape
      ? {
          outerLocal: remnantFrame.outerLocal,
          holesLocal: remnantFrame.holesLocal,
          netArea: sheetShape.netArea,
          ...(options.sheetContour?.sourceEntityIds?.length ? { sourceEntityIds: [...options.sheetContour.sourceEntityIds] } : {}),
        }
      : undefined,
  };
}

/** A marking object as a sheet-local path for the preview: its curve, or the box of a text. */
function markPreviewPath(e: CadEntity, doc: CadDocument, ox: number, oy: number): Point2D[] | null {
  const local = (p: Point2D) => pt(p.x - ox, p.y - oy);
  if (e.type === 'line') return [local(e.p1), local(e.p2)];
  if (e.type === 'polyline') return samplePolyline(e.vertices, e.closed).map(local);
  if (e.type === 'circle') return sampleCircleFixed(e.center, e.radius, 48).pts.map(local).concat([local({ x: e.center.x + e.radius, y: e.center.y })]);
  if (e.type === 'arc') return sampleArcFixed(e.center, e.radius, e.startAngle, e.endAngle, Boolean(e.clockwise), 24).pts.map(local);
  const c = entityCentre(e, doc);
  if (!c) return null;
  try {
    const b = entityBBox(e, doc);
    return [pt(b.minX, b.minY), pt(b.maxX, b.minY), pt(b.maxX, b.maxY), pt(b.minX, b.maxY), pt(b.minX, b.minY)].map(local);
  } catch {
    return null;
  }
}

interface RemnantFrame {
  origin: Point2D;
  width: number;
  height: number;
  outerLocal: Point2D[];
  holesLocal: Point2D[][];
  curvePad: number;
}

/** Normalises a remnant contour to the sheet-local frame (bounding-box minimum at 0, 0). Null when unusable. */
function prepareRemnantFrame(contour: NestSheetContour | undefined): RemnantFrame | null {
  if (!contour || !Array.isArray(contour.outer)) return null;
  const outer = dedupeRing(contour.outer.filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)));
  if (outer.length < 3 || Math.abs(signedPolygonArea(outer)) <= 1e-12) return null;
  const box = bboxFromPoints(outer);
  const ox = box.minX;
  const oy = box.minY;
  const toLocal = (p: Point2D) => pt(p.x - ox, p.y - oy);
  const holesLocal: Point2D[][] = [];
  for (const h of contour.holes ?? []) {
    const ring = dedupeRing((h ?? []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)));
    if (ring.length >= 3 && Math.abs(signedPolygonArea(ring)) > 1e-12) holesLocal.push(ring.map(toLocal));
  }
  return {
    origin: pt(ox, oy),
    width: Math.max(1e-9, box.maxX - box.minX),
    height: Math.max(1e-9, box.maxY - box.minY),
    outerLocal: outer.map(toLocal),
    holesLocal,
    curvePad: Number.isFinite(contour.curvePad) ? Math.max(0, contour.curvePad ?? 0) : 0,
  };
}

function buildSheetShape(frame: RemnantFrame, effMargin: number): SheetShape {
  const outer = buildPolyMeta(frame.outerLocal);
  const holes = frame.holesLocal.map((h) => buildPolyMeta(h));
  const seedXs: number[] = [];
  const seedYs: number[] = [];
  const step = Math.max(1, Math.ceil(outer.pts.length / 64));
  for (let i = 0; i < outer.pts.length; i += step) {
    seedXs.push(outer.pts[i].x);
    seedYs.push(outer.pts[i].y);
  }
  for (const h of holes) seedXs.push(h.bbox.minX, h.bbox.maxX);
  for (const h of holes) seedYs.push(h.bbox.minY, h.bbox.maxY);
  let netArea = Math.abs(signedPolygonArea(frame.outerLocal));
  for (const h of frame.holesLocal) netArea -= Math.abs(signedPolygonArea(h));
  return {
    outer,
    holes,
    clearance: effMargin + frame.curvePad,
    seedXs,
    seedYs,
    netArea: Math.max(1e-12, netArea),
  };
}
